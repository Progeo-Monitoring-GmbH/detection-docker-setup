"""ProGeo accounts on our own Matrix server (compose profile "messenger").

Users never register there: the Matrix Authentication Service signs them in
through the portal (OpenID Connect, progeo/oidc.py) and creates the account
on the first login, named matrix_localpart(user). The profile shows the
resulting Matrix ID and per chat app a QR code: for Element X its
provisioning link (opens the app with our server and the user's name), for
FluffyChat - which has no such link - its download page, the server is
typed in. Every login in an app passes the portal's token endpoint
(app_authorized): UserProfile.matrix_connected_at confirms the connection.
"""
import base64
import io
import re
from urllib.parse import urlencode

from django.conf import settings
from django.db.models.signals import post_delete, post_save, pre_save
from django.dispatch import receiver
from oauth2_provider.signals import app_authorized

# The portal's OpenID Connect client for MAS (manage.py matrix_oidc_client)
# and MAS's id of the portal as login provider - the same in
# docker/matrix/mas_init.py, never to be changed (MAS links accounts to it).
OIDC_CLIENT_ID = "progeo-matrix"
MAS_PROVIDER_ID = "01M6GBK9WNWPFWH861CMP1EMFX"
# Localparts the server uses itself: the backend's bot and the Signal bridge
# (its bot and the "signal_<id>" ghosts of Signal contacts).
RESERVED_LOCALPARTS = {"progeo-bot", "signalbot", "admin", "root"}
RESERVED_PREFIXES = ("signal_", "_")
# Matrix allows a-z 0-9 . _ = - / + in localparts. "=" never occurs in a
# Django username, so the "=<pk>" suffix can't collide with a real name.
_INVALID = re.compile(r"[^a-z0-9._-]")
ELEMENT_PROVISIONING_LINK = "https://mobile.element.io/element"
FLUFFYCHAT_LINK = "https://fluffychat.im/"


def matrix_domain() -> str:
    return (getattr(settings, "MATRIX_DOMAIN", "") or "").strip()


def enabled() -> bool:
    """Our own Matrix server is set up (MATRIX_DOMAIN)."""
    return bool(matrix_domain())


def may_use_matrix(user) -> bool:
    """Real, active portal users - not the public demo, not a pending access
    request (they have no portal access yet either)."""
    from progeo.helper.access_requests import is_pending_user
    from progeo.helper.demo import is_demo_user

    return bool(user and user.is_authenticated and user.is_active
                and not is_demo_user(user) and not is_pending_user(user))


def matrix_localpart(user) -> str:
    """The user's Matrix name: the username where it is a valid localpart as
    it is, else lower-cased, invalid characters replaced and "=<pk>" appended
    ("Kai" and "kai" are two Django users) - unique and stable as long as the
    username is."""
    name = (user.username or "").strip()
    localpart = _INVALID.sub("_", name.lower())
    if (localpart != name or not localpart or localpart in RESERVED_LOCALPARTS
            or localpart.startswith(RESERVED_PREFIXES)):
        localpart = f"{localpart or 'user'}={user.pk}"
    return localpart


def matrix_user_id(user) -> str:
    """The Matrix ID of the user's account. A Matrix account can't be renamed:
    after a change of the username it keeps the name of the first login."""
    return f"@{_linked_localpart(user) or matrix_localpart(user)}:{matrix_domain()}"


def provisioning_link(login_hint: str | None = None) -> str:
    """Element X provisioning link: opens the app (or its store page) with
    our server preset; `login_hint` reaches the portal's authorize endpoint
    (MAS forward_login_hint)."""
    params = {"account_provider": matrix_domain()}
    if login_hint:
        params["login_hint"] = login_hint
    return f"{ELEMENT_PROVISIONING_LINK}?{urlencode(params)}"


def login_link(user) -> str:
    """Provisioning link with the user's name - the login then runs through
    the portal's login page (password, 2FA)."""
    return provisioning_link(user.username)


# ---------------------------------------------------------------------------- QR code login
#
# The quick way into the chat: Mein Konto shows a QR code that holds the
# Element X provisioning link with a one-time token as login_hint
# ("progeo-qr:<token>"). The phone's camera opens Element X, Element asks MAS,
# MAS forwards the login_hint to /auth/oidc/authorize/ (forward_login_hint),
# and there the token stands in for the portal session - for this one
# authorization of the chat client only (progeo/oidc.py). No portal session
# is created on the phone. The token is a LoginLink (purpose "matrix"): only
# its SHA-256 is stored, single use, MATRIX_QR_LOGIN_MINUTES valid, a new
# code revokes the older unused ones. It was shown in a signed-in portal
# session (after 2FA), so it needs no second factor itself.

QR_LOGIN_PREFIX = "progeo-qr:"
# Element X in the stores (the provisioning link leads there too when the app is missing).
ELEMENT_X_STORES = {
    "ios": "https://apps.apple.com/app/element-x-secure-chat-call/id1631335820",
    "android": "https://play.google.com/store/apps/details?id=io.element.android.x",
}


def create_qr_login(user) -> dict:
    """A new one-time chat login for `user`: {link, qr, expires_at, valid_seconds}."""
    from datetime import timedelta

    from django.db import transaction
    from django.utils import timezone

    from progeo.helper.login_links import hash_token, new_token
    from progeo.v1.models import LoginLink

    minutes = settings.MATRIX_QR_LOGIN_MINUTES
    expires_at = timezone.now() + timedelta(minutes=minutes)
    token = new_token()
    with transaction.atomic(using="default"):
        LoginLink.objects.using("default").filter(
            user_id=user.pk, purpose=LoginLink.Purpose.MATRIX, used_at__isnull=True,
        ).delete()
        LoginLink.objects.using("default").create(
            user_id=user.pk, purpose=LoginLink.Purpose.MATRIX, token_hash=hash_token(token), expires_at=expires_at,
        )
    link = provisioning_link(f"{QR_LOGIN_PREFIX}{token}")
    return {"link": link, "qr": qr_data_uri(link), "expires_at": expires_at.isoformat(),
            "valid_seconds": minutes * 60}


def redeem_qr_login(login_hint):
    """The user of a valid, unused chat login token in `login_hint` (marked
    used), or None."""
    from django.contrib.auth.models import User
    from django.db import transaction
    from django.utils import timezone

    from progeo.helper.login_links import hash_token
    from progeo.v1.models import LoginLink

    hint = str(login_hint or "")
    if not hint.startswith(QR_LOGIN_PREFIX):
        return None
    with transaction.atomic(using="default"):
        link = (
            LoginLink.objects.using("default").select_for_update()
            .filter(token_hash=hash_token(hint[len(QR_LOGIN_PREFIX):]), purpose=LoginLink.Purpose.MATRIX,
                    used_at__isnull=True, expires_at__gt=timezone.now())
            .first()
        )
        if link is None:
            return None
        link.used_at = timezone.now()
        link.save(using="default", update_fields=["used_at"])
    user = User.objects.using("default").filter(pk=link.user_id).first()
    return user if may_use_matrix(user) else None


# ---------------------------------------------------------------------------- setup: test message, primary channel

TEST_MESSAGES = {
    "de": ("Hallo {name}! Das ist eine Testnachricht vom ProGeo-Portal. Ihr ProGeo Chat ist eingerichtet - "
           "Alarme und Störungsmeldungen können ab jetzt hier ankommen."),
    "en": ("Hello {name}! This is a test message from the ProGeo portal. Your ProGeo chat is set up - "
           "alarms and fault notifications can arrive here from now on."),
    "nl": ("Hallo {name}! Dit is een testbericht van het ProGeo-portaal. Uw ProGeo-chat is ingericht - "
           "alarmen en storingsmeldingen kunnen vanaf nu hier binnenkomen."),
}


def user_language(user) -> str:
    from progeo.v1.models import UserProfile

    stored = UserProfile.objects.using("default").filter(user_id=user.pk).values_list("language", flat=True).first()
    language = (stored or "").strip().lower()[:2]
    return language if language in TEST_MESSAGES else "de"


def send_test_message(user) -> dict:
    """The bot writes to the user's Matrix account (opens a direct chat on
    the first message - the user accepts the invitation in the app)."""
    from progeo.helper import messenger

    text = TEST_MESSAGES[user_language(user)].format(name=user.first_name or user.username)
    return messenger.send_message("matrix", matrix_user_id(user), text, category="test")


def make_primary(user) -> int:
    """Matrix as the user's messenger, and the messenger channel switched on
    for every location the user gets notifications of (alarm / offline) -
    in addition to the channels chosen there. Returns the number of
    subscriptions that got the channel."""
    from progeo.helper.notifications import switch_on_transport
    from progeo.v1.models import Messenger, ProgeoAccess, UserProfile

    profile, _ = UserProfile.objects.using("default").get_or_create(user_id=user.pk)
    profile.messenger = Messenger.MATRIX
    profile.messenger_id = matrix_user_id(user)
    profile.save(using="default", update_fields=["messenger", "messenger_id"])
    return switch_on_transport(user, ProgeoAccess.NotifiTrans.MESSENGER)


# ---------------------------------------------------------------------------- statistics

def _server_account_count():
    """Active accounts on the Matrix server (MAS admin API), cached 10 min;
    None without the admin API or when MAS doesn't answer."""
    from django.core.cache import cache

    if not admin_configured():
        return None
    key = "matrix:server-account-count"
    cached = cache.get(key)
    if cached is not None:
        return cached
    try:
        response, data = _mas_request(
            "GET", f"{MAS_ADMIN_URL}/api/admin/v1/users?count=only&filter[status]=active",
            headers={"Authorization": f"Bearer {_admin_token()}"},
        )
    except MatrixAdminError:
        return None
    count = ((data or {}).get("meta") or {}).get("count") if isinstance(data, dict) else None
    if not response.ok or not isinstance(count, int):
        return None
    cache.set(key, count, 600)
    return count


def stats() -> dict:
    """The chat in numbers (staff statistics)."""
    from datetime import timedelta

    from django.utils import timezone

    from progeo.v1.models import Messenger, UserProfile

    now = timezone.now()
    connected = UserProfile.objects.using("default").filter(matrix_connected_at__isnull=False, user__is_active=True)
    return {
        "enabled": enabled(),
        "server_accounts": _server_account_count(),
        "connected": connected.count(),
        "active_7d": connected.filter(matrix_connected_at__gte=now - timedelta(days=7)).count(),
        "active_30d": connected.filter(matrix_connected_at__gte=now - timedelta(days=30)).count(),
        "primary": UserProfile.objects.using("default").filter(messenger=Messenger.MATRIX, user__is_active=True).count(),
    }


def qr_data_uri(payload: str) -> str:
    """`payload` as a PNG QR code data URI (for an <img>)."""
    import qrcode

    buffer = io.BytesIO()
    qrcode.make(payload, border=2).save(buffer, format="PNG")
    return "data:image/png;base64," + base64.b64encode(buffer.getvalue()).decode("ascii")


def connected_at(user):
    """When the user last signed in to a chat app on our server, or None -
    read fresh (the token endpoint sets it in another request)."""
    from progeo.v1.models import UserProfile

    return (
        UserProfile.objects.using("default").filter(user_id=user.pk)
        .values_list("matrix_connected_at", flat=True).first()
    )


def account_info(user) -> dict | None:
    """What the profile shows about the user's Matrix account, or None:
    Matrix ID, last app login and per app the link + its QR code."""
    if not enabled() or not may_use_matrix(user):
        return None
    apps = {"element_x": login_link(user), "fluffychat": FLUFFYCHAT_LINK}
    profile = getattr(user, "profile", None)
    download = provisioning_link()
    return {
        "user_id": matrix_user_id(user),
        "homeserver": matrix_domain(),
        "connected_at": connected_at(user),
        "apps": {app: {"link": link, "qr": qr_data_uri(link)} for app, link in apps.items()},
        # Setup dialog step 1: the app (store or app with our server preset).
        "download": {"link": download, "qr": qr_data_uri(download), "stores": ELEMENT_X_STORES},
        # Matrix is the user's messenger already.
        "primary": getattr(profile, "messenger", None) == "matrix",
    }


@receiver(app_authorized)
def remember_chat_login(sender, request, token, **kwargs):
    """The portal issued MAS a token: the user just signed in to a chat app."""
    if token.user_id is None or getattr(token.application, "client_id", None) != OIDC_CLIENT_ID:
        return
    from django.utils import timezone

    from progeo.v1.models import UserProfile

    UserProfile.objects.update_or_create(user_id=token.user_id, defaults={"matrix_connected_at": timezone.now()})
    _forget_linked_localpart(token.user_id)


# ---------------------------------------------------------------------------- the account follows the portal user
#
# Deleting a portal user deactivates its chat account and has its content
# erased (GDPR), deactivating one deactivates it (reversible), reactivating
# reactivates it - through MAS's admin API (client credentials, scope
# urn:mas:admin; the admin API listens on progeo-mas:8081, which nginx never
# proxies). Matrix never frees an ID: a later user with the same username
# can't get that chat account.
#
# The account is found by the portal user's pk (MAS's link to the login
# provider, subject = the "sub" of progeo/oidc.py), never by its name: after a
# change of the username the names differ, and the name may be another user's.

PORTAL_ADMIN_CLIENT_ID = "01M6GQTJFXK52DY0ZYC0EEZK2Y"  # = docker/matrix/mas_init.py
MAS_URL = "http://progeo-mas:8080"
MAS_ADMIN_URL = "http://progeo-mas:8081"
ACCOUNT_ACTIONS = ("deactivate", "erase", "reactivate")


class MatrixAdminError(Exception):
    """A MAS admin API request failed."""


def admin_configured() -> bool:
    return enabled() and bool(getattr(settings, "MATRIX_MAS_ADMIN_SECRET", ""))


def _mas_request(method: str, url: str, timeout: float = 15, **kwargs):
    import requests

    try:
        response = requests.request(method, url, timeout=timeout, **kwargs)
    except requests.RequestException as exc:
        raise MatrixAdminError(f"Could not reach MAS: {type(exc).__name__}: {exc}") from exc
    try:
        data = response.json() if response.text else {}
    except ValueError:
        data = {}
    return response, data


def _admin_token(timeout: float = 15) -> str:
    response, data = _mas_request(
        "POST", f"{MAS_URL}/oauth2/token", timeout=timeout,
        data={"grant_type": "client_credentials", "scope": "urn:mas:admin"},
        auth=(PORTAL_ADMIN_CLIENT_ID, settings.MATRIX_MAS_ADMIN_SECRET),
    )
    token = data.get("access_token") if isinstance(data, dict) else None
    if not response.ok or not token:
        raise MatrixAdminError(f"MAS refused the admin token: HTTP {response.status_code} {response.text[:200]}")
    return token


def _linked_account(user_pk: int, headers: dict, timeout: float = 15) -> dict | None:
    """MAS's user ({id, attributes}) that the portal user `user_pk` signs in
    to, or None (never used the chat)."""
    from urllib.parse import quote

    response, data = _mas_request(
        "GET", f"{MAS_ADMIN_URL}/api/admin/v1/upstream-oauth-links", headers=headers, timeout=timeout,
        params={"filter[provider]": MAS_PROVIDER_ID, "filter[subject]": str(user_pk)},
    )
    links = data.get("data") if isinstance(data, dict) else None
    if not response.ok or not isinstance(links, list):
        raise MatrixAdminError(f"MAS could not look up the account of user {user_pk}: "
                               f"HTTP {response.status_code} {response.text[:200]}")
    mas_id = (links[0].get("attributes") or {}).get("user_id") if links else None
    if not mas_id:
        return None
    response, data = _mas_request("GET", f"{MAS_ADMIN_URL}/api/admin/v1/users/{quote(mas_id, safe='')}",
                                  headers=headers, timeout=timeout)
    account = data.get("data") if isinstance(data, dict) else None
    if not response.ok or not isinstance(account, dict) or not account.get("id"):
        raise MatrixAdminError(f"MAS could not look up the account of user {user_pk}: "
                               f"HTTP {response.status_code} {response.text[:200]}")
    return account


def _linked_localpart_key(user_pk: int) -> str:
    return f"matrix:linked-localpart:{user_pk}"


def _forget_linked_localpart(user_pk: int) -> None:
    from django.core.cache import cache

    try:
        cache.delete(_linked_localpart_key(user_pk))
    except Exception as exc:  # noqa: BLE001 - cache (Redis) unavailable: must not break the chat login
        from progeo.helper.basics import wlog

        wlog(f"[matrix_account] cached name not cleared: {exc!r}")


def _linked_localpart(user) -> str | None:
    """The name of the user's existing chat account, or None: never signed in,
    no admin API, or MAS doesn't answer. Cached for an hour (failures and
    accounts not there yet for a minute) - the profile asks for it."""
    from django.core.cache import cache

    from progeo.helper.basics import wlog

    if not admin_configured() or not connected_at(user):
        return None
    key = _linked_localpart_key(user.pk)
    try:
        cached = cache.get(key)
    except Exception as exc:  # noqa: BLE001 - cache (Redis) unavailable: ask MAS
        wlog(f"[matrix_account] cached name not readable: {exc!r}")
        cached = None
    if cached is not None:
        return cached or None
    try:
        # A page waits for it: give up quickly.
        account = _linked_account(user.pk, {"Authorization": f"Bearer {_admin_token(timeout=3)}"}, timeout=3)
    except MatrixAdminError as exc:
        wlog(f"[matrix_account] name of user {user.pk} not looked up: {exc}")
        account = None
    localpart = ((account or {}).get("attributes") or {}).get("username") or ""
    try:
        cache.set(key, localpart, 3600 if localpart else 60)
    except Exception as exc:  # noqa: BLE001 - cache (Redis) unavailable: asked again next time
        wlog(f"[matrix_account] name not cached: {exc!r}")
    return localpart or None


def set_account_state(user_pk: int, action: str) -> str:
    """`action` (deactivate / erase / reactivate) for the chat account of the
    portal user `user_pk` (who may be deleted already). Returns "done",
    "unchanged" or "missing" (never used the chat)."""
    from urllib.parse import quote

    if action not in ACCOUNT_ACTIONS:
        raise ValueError(action)
    headers = {"Authorization": f"Bearer {_admin_token()}"}
    user = _linked_account(user_pk, headers)
    if user is None:
        return "missing"
    localpart = (user.get("attributes") or {}).get("username") or user["id"]
    deactivated = bool((user.get("attributes") or {}).get("deactivated_at"))
    if (action == "reactivate") != deactivated:
        return "unchanged"
    path = f"{MAS_ADMIN_URL}/api/admin/v1/users/{quote(user['id'], safe='')}/"
    if action == "reactivate":
        response, _data = _mas_request("POST", path + "reactivate", headers=headers)
    else:
        response, _data = _mas_request("POST", path + "deactivate", headers=headers,
                                       json={"skip_erase": action != "erase"})
    if not response.ok:
        raise MatrixAdminError(f"MAS could not {action} {localpart}: HTTP {response.status_code} {response.text[:200]}")
    return "done"


def _schedule(user_pk: int, action: str) -> None:
    """set_account_state in the background, once the change is committed."""
    from django.db import transaction

    from progeo.helper import outbound
    from progeo.tasks import matrix_account_task

    transaction.on_commit(lambda: outbound.dispatch(matrix_account_task, user_pk, action), using="default")


@receiver(pre_save, sender="auth.User")
def _remember_active(sender, instance, using=None, update_fields=None, **kwargs):
    instance._matrix_was_active = None
    if (using != "default" or not instance.pk or not admin_configured()
            or (update_fields is not None and "is_active" not in update_fields)):
        return
    instance._matrix_was_active = (
        sender.objects.using(using).filter(pk=instance.pk).values_list("is_active", flat=True).first()
    )


@receiver(post_save, sender="auth.User")
def _follow_active(sender, instance, using=None, **kwargs):
    was_active = getattr(instance, "_matrix_was_active", None)
    if was_active is None or was_active == instance.is_active:
        return
    if not instance.is_active:
        # Shown as not connected again if the user comes back.
        from progeo.v1.models import UserProfile

        UserProfile.objects.using("default").filter(user_id=instance.pk).update(matrix_connected_at=None)
    _schedule(instance.pk, "reactivate" if instance.is_active else "deactivate")


@receiver(post_delete, sender="auth.User")
def _follow_delete(sender, instance, using=None, **kwargs):
    if using == "default" and admin_configured():
        _schedule(instance.pk, "erase")
