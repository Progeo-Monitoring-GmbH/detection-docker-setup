"""Access requests, one-time login links and the outbound overview.

Public (no login, throttled per IP):
  POST access-requests/                 form -> confirmation mail (double opt-in)
  POST access-requests/verify/check/    is the confirmation token valid?
  POST access-requests/verify/          token + password -> pending user + JWT
  POST login-link/                      mail a login link (answer never tells)
  POST login-link/exchange/             token (+ otp with 2FA) -> JWT (single use);
                                        an invitation token -> "password_setup_required"
  GET  login-options/                   what the login page offers (pattern login on?)
  POST pattern-login/                   a drawn pattern -> JWT (PATTERN_LOGIN_ENABLED)
  POST qr-login/                        the login QR code's token -> JWT (reusable until revoked)
  POST invite/check/                    is the invitation token valid?
  POST invite/confirm/                  token + password (+ otp) -> password + JWT (single use)
  POST password-reset/                  mail a reset link (2FA users; answer never tells)
  POST password-reset/check/            is the reset (or change) token valid? needs it the 2FA code?
  POST password-reset/confirm/          token + otp + password -> new password + JWT
  POST migration/check/                 is the migration (set-password) token valid?
  POST migration/confirm/               token + password (+ otp) -> first password + JWT
Authenticated:
  GET  access-requests/me/              status of the own request (pending panel)
Staff:
  GET  staff/access-requests/           list; POST .../<id>/approve|reject/ {note, language, project_ids}
  GET  staff/messaging/                 test modes, breaker, limits, log, suppressions
  POST staff/messaging/breaker/reset/   POST staff/messaging/suppressions/<id>/delete/

Mail sending itself lives in helper/access_requests.py, helper/login_links.py
and helper/outbound.py - these views only validate and answer.
"""
from datetime import timedelta

from django.conf import settings
from django.utils import timezone
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.throttling import SimpleRateThrottle
from rest_framework.views import APIView

from progeo.authentication import login_name
from progeo.decorator import staff_permissions_denied
from progeo.helper import access_requests, login_links, outbound, password_reset, pattern_login
from progeo.helper.basics import RequestFailed, RequestSuccess, elog
from progeo.v1.models import AccessRequest, EmailSuppression, OutboundMessage
from progeo.v1.serializers import ProgeoTokenObtainPairSerializer

DB = "default"


class _IpThrottle(SimpleRateThrottle):
    """Per client IP. A broken cache must not lock people out - the mail
    limits (helper/outbound.py) still stop any flood behind it."""

    def get_cache_key(self, request, view):
        return self.cache_format % {"scope": self.scope, "ident": self.get_ident(request)}

    def allow_request(self, request, view):
        try:
            return super().allow_request(request, view)
        except Exception as exc:  # noqa: BLE001 - see docstring
            elog(f"Throttle {self.scope} unavailable ({exc}) - request allowed")
            return True


class AccessRequestThrottle(_IpThrottle):
    scope = "access_request"
    rate = "5/hour"


class TokenCheckThrottle(_IpThrottle):
    scope = "access_token_check"
    rate = "30/hour"


class LoginLinkThrottle(_IpThrottle):
    scope = "login_link"
    rate = "10/hour"


class PatternLoginThrottle(_IpThrottle):
    """Outer limit for a display many people log in at - wrong patterns are
    slowed down long before it (helper/login_throttle.py)."""

    scope = "pattern_login"
    rate = "120/hour"


class PasswordResetThrottle(_IpThrottle):
    scope = "password_reset"
    rate = "5/hour"


def _token_pair(user) -> dict:
    """The JWTs of a login by link (login link, invite, migration, password
    reset, verified access request) - the favorites are loaded in the
    background like after /api/token/ (helper/login_warmup.py)."""
    from progeo.helper import login_warmup

    login_warmup.schedule(user)
    refresh = ProgeoTokenObtainPairSerializer.get_token(user)
    return {"refresh": str(refresh), "access": str(refresh.access_token)}


def _data(request) -> dict:
    return request.data if isinstance(request.data, dict) else {}


def _page_language(data) -> str | None:
    """The language chosen on the public page (its language switch): the
    language of the mail it triggers - "de"/"en"/"nl", else None (the user's)."""
    from progeo.helper.emailhelper import normalize_language

    return normalize_language(data.get("language"))


def _time(value):
    return value.strftime("%d.%m.%Y %H:%M") if value else None


# ---------------------------------------------------------------------------- public

class AccessRequestCreateView(APIView):
    authentication_classes = []
    permission_classes = [AllowAny]
    throttle_classes = [AccessRequestThrottle]

    def post(self, request, *args, **kwargs):
        errors = access_requests.create_request(_data(request))
        if errors:
            return RequestFailed({"reason": "invalid", "fields": errors})
        return RequestSuccess()


class AccessRequestVerifyCheckView(APIView):
    authentication_classes = []
    permission_classes = [AllowAny]
    throttle_classes = [TokenCheckThrottle]

    def post(self, request, *args, **kwargs):
        access_request = access_requests.find_by_token(str(_data(request).get("token") or ""))
        if access_request is None:
            return RequestFailed({"reason": "invalid_token"})
        return RequestSuccess({"email": access_request.email, "first_name": access_request.first_name})


class AccessRequestVerifyView(APIView):
    authentication_classes = []
    permission_classes = [AllowAny]
    throttle_classes = [TokenCheckThrottle]

    def post(self, request, *args, **kwargs):
        data = _data(request)
        user, error = access_requests.verify(str(data.get("token") or ""), str(data.get("password") or ""))
        if error:
            return RequestFailed(error)
        return RequestSuccess(_token_pair(user))


class LoginLinkRequestView(APIView):
    authentication_classes = []
    permission_classes = [AllowAny]
    throttle_classes = [LoginLinkThrottle]

    def post(self, request, *args, **kwargs):
        data = _data(request)
        login_links.request_login_link(str(data.get("email") or ""), _page_language(data))
        # Same answer whether or not the address belongs to a user.
        return RequestSuccess()


class LoginLinkExchangeView(APIView):
    authentication_classes = []
    permission_classes = [AllowAny]
    throttle_classes = [TokenCheckThrottle]

    def post(self, request, *args, **kwargs):
        data = _data(request)
        token = str(data.get("token") or "")
        if login_links.find_invite_link(token) is not None:
            # An invitation (mailed to /login/link/ before): the password
            # first - it never logs in by itself (InviteConfirmView).
            return RequestFailed({"reason": "password_setup_required", "forward": f"/account/invite/{token}"})
        try:
            result = login_links.redeem(token, otp=data.get("otp"), request=request)
        except login_links.SecondFactorRequired as exc:
            # Ask for the code - the link stays valid meanwhile.
            return RequestFailed({"reason": exc.reason, "otp_required": True})
        if result is None:
            return RequestFailed({"reason": "invalid_token"})
        user, _purpose = result
        user.last_login = timezone.now()
        user.save(using=DB, update_fields=["last_login"])
        return RequestSuccess({**_token_pair(user), "forward": "/"})


class LoginOptionsView(APIView):
    """What the login page offers besides e-mail and password."""

    authentication_classes = []
    permission_classes = [AllowAny]

    def get(self, request, *args, **kwargs):
        return RequestSuccess({
            "pattern_login": pattern_login.enabled(),
            "pattern_min_points": pattern_login.MIN_POINTS,
        })


class PatternLoginView(APIView):
    """A drawn pattern -> JWT (helper/pattern_login.py). The answer to a
    wrong pattern never tells why; too many of them: 429 (LoginThrottled)."""

    authentication_classes = []
    permission_classes = [AllowAny]
    throttle_classes = [PatternLoginThrottle]

    def post(self, request, *args, **kwargs):
        if not pattern_login.enabled():
            return RequestFailed({"reason": "disabled"}, status=404)
        user = pattern_login.login(_data(request).get("pattern"), request)
        if user is None:
            return RequestFailed({"reason": "invalid_pattern"})
        user.last_login = timezone.now()
        user.save(using=DB, update_fields=["last_login"])
        return RequestSuccess({**_token_pair(user), "forward": "/"})


class QrLoginThrottle(_IpThrottle):
    """Per client IP - a crew on site may share one (mobile network)."""

    scope = "qr_login"
    rate = "60/hour"


class QrLoginView(APIView):
    """POST {token} - the login QR code of Mein Konto / the staff export
    (/login/qr/#<token>, helper/tokens.qr_login_url): the user's JWT pair.
    The code's token logs in to the API anyway (DRF token); this only lets a
    phone that scanned it use the portal at once. Reusable until revoked."""

    authentication_classes = []
    permission_classes = [AllowAny]
    throttle_classes = [QrLoginThrottle]

    def post(self, request, *args, **kwargs):
        from progeo.helper.tokens import user_for_qr_token

        user = user_for_qr_token(_data(request).get("token"))
        if user is None:
            return RequestFailed({"reason": "invalid_token"})
        user.last_login = timezone.now()
        user.save(using=DB, update_fields=["last_login"])
        return RequestSuccess({**_token_pair(user), "forward": "/"})


class PasswordResetRequestView(APIView):
    authentication_classes = []
    permission_classes = [AllowAny]
    throttle_classes = [PasswordResetThrottle]

    def post(self, request, *args, **kwargs):
        data = _data(request)
        password_reset.request_reset(str(data.get("email") or ""), _page_language(data))
        # Same answer whether or not the address belongs to a user (or has 2FA).
        return RequestSuccess()


class PasswordResetCheckView(APIView):
    authentication_classes = []
    permission_classes = [AllowAny]
    throttle_classes = [TokenCheckThrottle]

    def post(self, request, *args, **kwargs):
        link = password_reset.find_link(str(_data(request).get("token") or ""))
        if link is None:
            return RequestFailed({"reason": "invalid_token"})
        # A change link from Mein Konto needs no 2FA code - unless the user has 2FA.
        return RequestSuccess({"username": login_name(link.user), "first_name": link.user.first_name,
                               "otp_required": password_reset.otp_required(link)})


class PasswordResetConfirmView(APIView):
    authentication_classes = []
    permission_classes = [AllowAny]
    throttle_classes = [TokenCheckThrottle]

    def post(self, request, *args, **kwargs):
        data = _data(request)
        user, error = password_reset.confirm(
            str(data.get("token") or ""), data.get("otp"), str(data.get("password") or ""), request,
        )
        if error:
            return RequestFailed(error)
        user.last_login = timezone.now()
        user.save(using=DB, update_fields=["last_login"])
        return RequestSuccess({**_token_pair(user), "forward": "/"})


class InviteCheckView(APIView):
    """The invitation link (/account/invite/<token>, helper/login_links.py):
    only reads - mail scanners open the link too."""

    authentication_classes = []
    permission_classes = [AllowAny]
    throttle_classes = [TokenCheckThrottle]

    def post(self, request, *args, **kwargs):
        link = login_links.find_invite_link(str(_data(request).get("token") or ""))
        if link is None:
            return RequestFailed({"reason": "invalid_token"})
        user = link.user
        return RequestSuccess({"username": login_name(user), "first_name": user.first_name, "email": user.email})


class InviteConfirmView(APIView):
    """The invited user sets a password - only that redeems the invitation
    and signs them in."""

    authentication_classes = []
    permission_classes = [AllowAny]
    throttle_classes = [TokenCheckThrottle]

    def post(self, request, *args, **kwargs):
        data = _data(request)
        user, error = login_links.confirm_invite(
            str(data.get("token") or ""), str(data.get("password") or ""), data.get("otp"), request,
        )
        if error:
            return RequestFailed(error)
        return RequestSuccess({**_token_pair(user), "forward": "/"})


class MigrationCheckView(APIView):
    """The set-password link of the migration info mail (helper/migration_invites.py):
    only reads - mail scanners open the link too."""

    authentication_classes = []
    permission_classes = [AllowAny]
    throttle_classes = [TokenCheckThrottle]

    def post(self, request, *args, **kwargs):
        from progeo.helper import migration_invites

        link = migration_invites.find_link(str(_data(request).get("token") or ""))
        if link is None:
            return RequestFailed({"reason": "invalid_token"})
        user = link.user
        return RequestSuccess({"username": login_name(user), "first_name": user.first_name, "email": user.email})


class MigrationConfirmView(APIView):
    """Set the first password with the migration link - and sign in."""

    authentication_classes = []
    permission_classes = [AllowAny]
    throttle_classes = [TokenCheckThrottle]

    def post(self, request, *args, **kwargs):
        from progeo.helper import migration_invites

        data = _data(request)
        user, error = migration_invites.confirm(
            str(data.get("token") or ""), str(data.get("password") or ""), data.get("otp"), request,
        )
        if error:
            return RequestFailed(error)
        return RequestSuccess({**_token_pair(user), "forward": "/"})


class AccessRequestMeView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request, *args, **kwargs):
        access_request = AccessRequest.objects.using(DB).filter(user_id=request.user.pk).first()
        if access_request is None:
            return RequestSuccess({"status": None, "email": request.user.email, "created": None, "demo_url": None})
        return RequestSuccess({
            "status": access_request.status,
            "email": access_request.email,
            "created": _time(access_request.created),
            # While waiting: the public, read-only demo (a separate demo user -
            # the requester's own account stays locked until approval).
            "demo_url": access_requests.pending_demo_url()
            if access_request.status == AccessRequest.Status.PENDING else None,
        })


# ---------------------------------------------------------------------------- staff

class _StaffView(APIView):
    permission_classes = [IsAuthenticated]

    def initial(self, request, *args, **kwargs):
        super().initial(request, *args, **kwargs)
        self.denied = staff_permissions_denied(request.user, "module_admin_staff_enabled")


class StaffAccessRequestListView(_StaffView):
    def get(self, request, *args, **kwargs):
        if self.denied:
            return self.denied
        queryset = AccessRequest.objects.using(DB).select_related("reviewed_by")
        if request.query_params.get("status", "pending") != "all":
            queryset = queryset.filter(status=AccessRequest.Status.PENDING)
        order = {AccessRequest.Status.PENDING: 0, AccessRequest.Status.UNVERIFIED: 1}
        rows = sorted(queryset[:500], key=lambda row: (order.get(row.status, 2), -row.created.timestamp()))
        return RequestSuccess({"requests": [access_requests.serialize(row) for row in rows]})


def _requested_accounts(raw):
    """(accounts, error) of an approval's `account_ids` (a list of Account
    ids - the user becomes a member of each). Unknown ids refuse it."""
    from progeo.v1.models import Account

    if raw in (None, "", []):
        return [], None
    if not isinstance(raw, list) or any(isinstance(value, bool) for value in raw):
        return None, RequestFailed({"reason": "account_ids must be a list of account ids"})
    try:
        ids = list(dict.fromkeys(int(value) for value in raw))
    except (TypeError, ValueError):
        return None, RequestFailed({"reason": "account_ids must be a list of account ids"})
    accounts = {account.pk: account for account in Account.objects.using(DB).filter(pk__in=ids)}
    unknown = [account_id for account_id in ids if account_id not in accounts]
    if unknown:
        return None, RequestFailed({"reason": f"Unbekannte Accounts: {', '.join(map(str, unknown))}",
                                    "unknown_accounts": unknown})
    return [accounts[account_id] for account_id in ids], None


class StaffAccessRequestReviewView(_StaffView):
    """POST .../<pk>/approve/ or .../<pk>/reject/ (`decision` from the URL)."""

    decision = None

    def post(self, request, pk=None, *args, **kwargs):
        if self.denied:
            return self.denied
        access_request = AccessRequest.objects.using(DB).select_related("user").filter(pk=pk).first()
        if access_request is None:
            return RequestFailed({"reason": "Unbekannte Anfrage"})
        if access_request.status != AccessRequest.Status.PENDING:
            return RequestFailed({"reason": "Nur Anfragen in Prüfung können entschieden werden"})
        data = _data(request)
        note = data.get("note") or ""
        # The language of the requester's mail - and, on approval, of all
        # their later mails and messenger messages. Staff choose it.
        language = None
        if data.get("language") not in (None, ""):
            from progeo.helper.emailhelper import normalize_language

            language = normalize_language(data.get("language"))
            if language is None:
                return RequestFailed({"reason": "language must be de or en"})
        if self.decision == "approve":
            from progeo.helper.user_provisioning import (
                find_project_locations,
                parse_project_ids,
            )

            try:
                project_ids = parse_project_ids(data.get("project_ids"))
            except ValueError as exc:
                return RequestFailed({"reason": str(exc)})
            unknown = [pid for pid, rows in find_project_locations(project_ids).items() if not rows]
            if unknown:
                # Most likely a typo - nothing is approved until the numbers are right.
                return RequestFailed({"reason": f"Unbekannte Projektnummer(n): {', '.join(map(str, unknown))}",
                                      "unknown_projects": unknown})
            accounts, error = _requested_accounts(data.get("account_ids"))
            if error:
                return error
            access_requests.approve(access_request, request.user, note, project_ids=project_ids, language=language,
                                    accounts=accounts)
            return RequestSuccess({
                "request": access_requests.serialize(access_request),
                "projects": access_request.granted_projects,
                "accounts": access_request.granted_accounts,
            })
        access_requests.reject(access_request, request.user, note, language=language)
        return RequestSuccess({"request": access_requests.serialize(access_request)})


class StaffMessagingView(_StaffView):
    def get(self, request, *args, **kwargs):
        if self.denied:
            return self.denied
        now = timezone.now()
        counted = OutboundMessage.objects.using(DB).filter(status__in=OutboundMessage.COUNTED_STATUSES)
        breaker = outbound.breaker_state()
        messages = OutboundMessage.objects.using(DB).all()[:200]
        suppressions = EmailSuppression.objects.using(DB).filter(active=True).order_by("-last_bounce_at")[:200]
        return RequestSuccess({
            "mailing_enabled": bool(settings.PROGEO_CONFIG_ENABLE_MAILING),
            "sms_dry_run": outbound.sms_dry_run(),
            "messenger_dry_run": outbound.messenger_dry_run(),
            "breaker": {**breaker, "tripped_at": breaker.get("tripped_at")},
            "limits": outbound.limits(),
            "counts": {
                "mail_last_hour": counted.filter(channel="mail", created__gte=now - timedelta(hours=1)).count(),
                "sms_last_hour": counted.filter(channel="sms", created__gte=now - timedelta(hours=1)).count(),
                "sms_today": counted.filter(channel="sms", created__gte=now - timedelta(days=1)).count(),
                "messenger_last_hour": counted.filter(channel="messenger", created__gte=now - timedelta(hours=1)).count(),
                "messenger_today": counted.filter(channel="messenger", created__gte=now - timedelta(days=1)).count(),
            },
            "messages": [{
                "id": row.pk, "channel": row.channel, "status": row.status, "category": row.category,
                "recipient": row.recipient, "actual_recipient": row.actual_recipient, "subject": row.subject,
                "created": _time(row.created), "error": row.error, "bounce_reason": row.bounce_reason,
            } for row in messages],
            "suppressions": [{
                "id": row.pk, "address": row.address, "reason": row.reason,
                "bounce_count": row.soft_bounces + (1 if row.hard else 0),
                "last_bounce_at": _time(row.last_bounce_at), "created": _time(row.created),
            } for row in suppressions],
        })


class StaffBreakerResetView(_StaffView):
    def post(self, request, *args, **kwargs):
        if self.denied:
            return self.denied
        outbound.reset_breaker(request.user)
        return RequestSuccess()


class StaffSuppressionDeleteView(_StaffView):
    def post(self, request, pk=None, *args, **kwargs):
        if self.denied:
            return self.denied
        deleted, _ = EmailSuppression.objects.using(DB).filter(pk=pk).delete()
        if not deleted:
            return RequestFailed({"reason": "Unbekannter Eintrag"})
        return RequestSuccess()
