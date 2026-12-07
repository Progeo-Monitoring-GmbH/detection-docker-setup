from datetime import timedelta

from django.conf import settings
from django.contrib.auth import get_user_model
from django.contrib.auth.backends import ModelBackend
from django.core.exceptions import PermissionDenied
from django.db import DEFAULT_DB_ALIAS
from django.utils import timezone
from django.utils.translation import gettext_lazy as _
from rest_framework import exceptions
from rest_framework.authentication import (
    BaseAuthentication,
    TokenAuthentication,
    get_authorization_header,
)
from rest_framework.permissions import BasePermission

from progeo.v1.models import LimitedToken


class CaseInsensitiveEmailBackend(ModelBackend):
    """Login with the email address (case-insensitive) - not the username:
    customers know their address, usernames were generated and differed
    between the old and the new platform. Several users with one address:
    the oldest (provisioning refuses to create such duplicates)."""

    def authenticate(self, request, username=None, password=None, **kwargs):
        UserModel = get_user_model()
        if username is None:
            username = kwargs.get(UserModel.USERNAME_FIELD)
        if username is None or password is None:
            return None
        username = str(username).strip()

        from progeo.helper import login_throttle

        wait = login_throttle.retry_after(username, request)
        if wait:
            # Refused unchecked and uncounted. PermissionDenied ends the
            # backend chain (see below); the token endpoints answer the mark
            # with 429 (login_throttle.raise_if_throttled).
            login_throttle.mark(request, wait)
            raise PermissionDenied("Too many failed logins")

        user = (
            UserModel.objects.filter(email__iexact=username).exclude(email="")
            .order_by("id")
            .first()
        ) if username else None
        if user is None:
            # Run the default password hasher to mitigate user enumeration
            # via timing attacks (same behavior as ModelBackend).
            UserModel().set_password(password)
            login_throttle.record_failure(username, request)
            return None

        if user.check_password(password) and self.user_can_authenticate(user):
            if not self._pending_allowed(request, user):
                # PermissionDenied ends the backend chain - returning None
                # would let the plain ModelBackend log the user in after all.
                raise PermissionDenied("Account pending review")
            if not self._two_factor_allowed(request, user):
                raise PermissionDenied("Two-factor code required")
            login_throttle.clear_failures(username)
            return user
        login_throttle.record_failure(username, request)
        return None

    # A user whose access request is still pending may only log in to the
    # JWT endpoint (it shows the "being checked" panel) - never per DRF token,
    # which PendingAccessMiddleware can't see.
    PENDING_LOGIN_PATHS = ("/api/token/",)

    # A user with 2FA logs in by password only where the code is checked as
    # well (ProgeoTokenObtainPairSerializer, ExtendedObtainAuthToken, the
    # admin login form) - never where a password comes without a place for it.
    TWO_FACTOR_LOGIN_PATHS = ("/api/token/", "/auth/login/", "/aadmin/login/")

    @classmethod
    def _two_factor_allowed(cls, request, user):
        from progeo.helper.two_factor import is_enabled

        if not is_enabled(user):
            return True
        return getattr(request, "path", "") in cls.TWO_FACTOR_LOGIN_PATHS

    @classmethod
    def _pending_allowed(cls, request, user):
        from progeo.helper.access_requests import is_pending_user

        if not is_pending_user(user):
            return True
        return getattr(request, "path", "") in cls.PENDING_LOGIN_PATHS


TRANSFER_TOKEN_PURPOSE = "transfer"


class TransferPrincipal:
    """request.user of a request authenticated by a transfer token: it may
    deliver data to the ingest endpoints (TransferTokenAuthentication) and
    nothing else - no user, no staff, no permission, no account membership,
    even if the token row names a user (legacy tokens do)."""

    is_authenticated = True
    is_anonymous = False
    is_active = True
    is_staff = False
    is_superuser = False
    pk = id = None

    def __init__(self, token):
        self.token = token
        self.username = f"transfer-token:{token.pk}"

    def has_perm(self, perm, obj=None):
        return False

    def has_perms(self, perm_list, obj=None):
        return False

    def has_module_perms(self, app_label):
        return False

    def get_username(self):
        return self.username

    def __str__(self):
        return self.username


class TransferTokenAuthentication(BaseAuthentication):
    """Data transfer by devices / forwarders with a LimitedToken - the ONLY
    place these tokens count (the ingest actions list this class; it is not
    a default authentication class). The token comes as `?token=<raw_hash>`
    (e.g. POST /v1/device/sample/imei/?token=... of the forwarders) or as
    "Authorization: Token <raw_hash>"; POST /v1/device/sample/query/ takes it
    in the body (BodyTransferTokenAuthentication).

    request.user becomes a TransferPrincipal (no authority anywhere),
    request.auth the token. Refused: unknown, disabled and demo-link tokens,
    and "transfer" tokens past their valid_until. Legacy tokens keep working
    whatever their user or valid_until (never maintained). Every use is
    counted on the token (check_counter, last_fetched) - one token per
    device shows which devices send (manage.py transfer_tokens)."""

    keyword = "Token"

    def authenticate(self, request):
        auth = get_authorization_header(request).split()

        if not auth or auth[0].lower() != self.keyword.lower().encode():
            key = request.query_params.get("token")
            if not key:
                return None
            return self.authenticate_credentials(request, key)

        if len(auth) == 1:
            raise exceptions.AuthenticationFailed(_("Invalid token header. No credentials provided."))
        if len(auth) > 2:
            raise exceptions.AuthenticationFailed(_("Invalid token header. Token string should not contain spaces."))
        try:
            key = auth[1].decode()
        except UnicodeError:
            raise exceptions.AuthenticationFailed(
                _("Invalid token header. Token string should not contain invalid characters.")
            ) from None
        return self.authenticate_credentials(request, key)

    def authenticate_credentials(self, request, key):
        from progeo.helper.demo import DEMO_TOKEN_PURPOSE

        # Every LimitedToken lives in "default" (transfer tokens and demo links).
        using = DEFAULT_DB_ALIAS
        token = LimitedToken.objects.using(using).filter(raw_hash=key).first()
        if token is None:
            raise exceptions.AuthenticationFailed(_("Invalid token."))
        if token.disabled:
            raise exceptions.AuthenticationFailed(_("Token revoked."))
        if token.purpose == DEMO_TOKEN_PURPOSE:
            # A demo link is swapped for a JWT at /v1/demo/login/ - never a transfer token.
            raise exceptions.AuthenticationFailed(_("Invalid token."))
        if token.purpose == TRANSFER_TOKEN_PURPOSE and token.valid_until and token.valid_until <= timezone.now():
            raise exceptions.AuthenticationFailed(_("Token expired."))
        _count_use(token, using)
        return (TransferPrincipal(token), token)

    def authenticate_header(self, request):
        return self.keyword


TOKEN_FIELD = "token"


class BodyTransferTokenAuthentication(TransferTokenAuthentication):
    """TransferTokenAuthentication for an ingest action whose senders put the
    token into the request itself: the body field "token" (form or JSON) or
    "Authorization: Token" - not the URL, whose query string lands in access
    logs, proxies and monitoring. POST /v1/device/sample/query/.

    ?token= still counts while settings.LEGACY_QUERY_URL_TOKEN is on (senders
    not yet switched), each use logged with the token's id - never the token -
    so the log shows who still has to move it. Off: refused, with what to do.
    Body and URL with two different tokens: refused (which one was meant?)."""

    def authenticate(self, request):
        auth = get_authorization_header(request).split()
        if auth and auth[0].lower() == self.keyword.lower().encode():
            return super().authenticate(request)

        body_key = _body_token(request)
        url_key = request.query_params.get(TOKEN_FIELD)
        if body_key:
            if url_key and url_key != body_key:
                raise exceptions.AuthenticationFailed(_("Two different tokens in the body and the URL."))
            return self.authenticate_credentials(request, body_key)
        if not url_key:
            return None
        if not settings.LEGACY_QUERY_URL_TOKEN:
            raise exceptions.AuthenticationFailed(
                _('Send the token in the body (field "token") or as "Authorization: Token", not in the URL.')
            )
        principal, token = self.authenticate_credentials(request, url_key)
        from progeo.helper.basics import wlog

        wlog(f"token {token.pk} came in the URL of {request.path} - move it into the body (field "
             f'"{TOKEN_FIELD}")', tag="[transfer]")
        return principal, token


def _body_token(request):
    """The "token" field of a form or JSON object body - None for any other body."""
    data = request.data
    value = data.get(TOKEN_FIELD) if hasattr(data, "get") else None
    if not isinstance(value, str):
        return None
    return value.strip() or None


def _count_use(token, using):
    """check_counter + 1 and last_fetched (RootModel: last access) - one
    UPDATE, no model save (that would clear caches on every device request)."""
    from django.db.models import F

    try:
        LimitedToken.objects.using(using).filter(pk=token.pk).update(
            check_counter=F("check_counter") + 1, last_fetched=timezone.now(),
        )
    except Exception as exc:  # noqa: BLE001 - counting must never refuse data
        from progeo.helper.basics import elog

        elog(f"[transfer] Could not count use of token {token.pk}: {exc}")


class IsTransferRequest(BasePermission):
    """The ingest actions: a transfer token - or staff (tests, debugging)."""

    def has_permission(self, request, view):
        user = getattr(request, "user", None)
        if isinstance(user, TransferPrincipal) and isinstance(request.auth, LimitedToken):
            return True
        return bool(getattr(user, "is_authenticated", False) and (user.is_staff or user.is_superuser))


class IsDeviceTransferToken(BasePermission):
    """A device's own transfer token (names its device in raw_data), sent as
    "Authorization: Token" - not as ?token= (it lands in access logs) and
    never staff. For what a device may only do for itself (SMS)."""

    def has_permission(self, request, view):
        token = getattr(request, "auth", None)
        if not (isinstance(getattr(request, "user", None), TransferPrincipal) and isinstance(token, LimitedToken)):
            return False
        if token.purpose != TRANSFER_TOKEN_PURPOSE:
            return False
        raw_data = token.raw_data if isinstance(token.raw_data, dict) else {}
        if not raw_data.get("device"):
            return False
        return request.META.get("HTTP_AUTHORIZATION", "").startswith("Token ")


class NodePrincipal:
    """request.user of a request a node server authenticated (NodeAuthentication):
    it may use the node endpoints of its own account (/v1/node/sync/...) and
    nothing else - no user, no staff, no permission."""

    is_authenticated = True
    is_anonymous = False
    is_active = True
    is_staff = False
    is_superuser = False
    pk = id = None

    def __init__(self, node):
        self.node = node
        self.username = f"node:{node.pk}"

    def has_perm(self, perm, obj=None):
        return False

    def has_perms(self, perm_list, obj=None):
        return False

    def has_module_perms(self, app_label):
        return False

    def get_username(self):
        return self.username

    def __str__(self):
        return self.username


class NodeAuthentication(BaseAuthentication):
    """A registered node server (helper/node_root.py): "Authorization: Node
    <uid>:<secret>" - the credentials its registration returned. Only the
    node sync actions list this class. request.user becomes a NodePrincipal,
    request.auth the ProgeoNode."""

    keyword = "Node"

    def authenticate(self, request):
        from progeo.helper import node_root

        auth = get_authorization_header(request).split()
        if not auth or auth[0].lower() != self.keyword.lower().encode():
            return None
        try:
            uid, _colon, secret = auth[1].decode().partition(":") if len(auth) == 2 else ("", "", "")
        except UnicodeError:
            uid = secret = ""
        node = node_root.authenticate(uid, secret)
        if node is None:
            raise exceptions.AuthenticationFailed(_("Invalid node credentials."))
        if node.disabled:
            raise exceptions.AuthenticationFailed(_("Node disabled."))
        node_root.mark_seen(node)
        return (NodePrincipal(node), node)

    def authenticate_header(self, request):
        return self.keyword


class IsNodeRequest(BasePermission):
    """The node sync actions: a registered node server, nobody else."""

    def has_permission(self, request, view):
        return isinstance(getattr(request, "user", None), NodePrincipal)


class ExpiringTokenAuthentication(TokenAuthentication):
    """DRF's token login (/auth/login/), but a token is only valid for
    DRF_TOKEN_MAX_AGE_DAYS after it was issued - an expired one is deleted,
    /auth/login/ then issues a new one. A login QR code's token never expires
    (helper/tokens.is_qr_token). Password changes delete it anyway
    (helper/tokens.py)."""

    def authenticate_credentials(self, key):
        user, token = super().authenticate_credentials(key)
        if is_expired_drf_token(token):
            token.delete()
            raise exceptions.AuthenticationFailed(_("Token expired."))
        return user, token


def is_expired_drf_token(token) -> bool:
    from django.conf import settings

    from progeo.helper.tokens import is_qr_token

    max_age_days = getattr(settings, "DRF_TOKEN_MAX_AGE_DAYS", 30)
    if not max_age_days or token.created > timezone.now() - timedelta(days=max_age_days):
        return False
    # Only old tokens pay for the lookup: a QR code's is valid until revoked.
    return not is_qr_token(token)


def login_name(user) -> str:
    """What `user` signs in with (CaseInsensitiveEmailBackend): the email
    address - the username only for an old account without one."""
    return (getattr(user, "email", "") or "").strip() or user.username
