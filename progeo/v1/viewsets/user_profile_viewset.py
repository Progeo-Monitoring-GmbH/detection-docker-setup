from django.contrib.auth.password_validation import validate_password
from django.core.exceptions import ValidationError
from django.core.validators import validate_email
from django.utils import translation
from rest_framework import viewsets
from rest_framework.authentication import SessionAuthentication
from rest_framework.decorators import action
from rest_framework.permissions import IsAuthenticated
from rest_framework_simplejwt.authentication import JWTAuthentication

from progeo.authentication import ExpiringTokenAuthentication
from progeo.helper import login_throttle, pattern_login, two_factor
from progeo.helper.basics import RequestFailed, RequestSuccess, ilog, wlog
from progeo.helper.tokens import valid_drf_token

LANGUAGE_SESSION_KEY = "django_language"


def _failed(code, reason, **extra):
    """A failure with a machine-readable `code` - the frontend translates it;
    `reason` stays English for other clients."""
    return RequestFailed({"reason": reason, "code": code, **extra})


def _stored_language(user):
    profile = getattr(user, "profile", None)
    return getattr(profile, "language", None) or None


def _save_language(user, language) -> None:
    """The portal language is also the language of the user's mails and
    messenger messages (UserProfile.language)."""
    from progeo.v1.models import UserProfile

    if not language or _stored_language(user) == language:
        return
    profile, _ = UserProfile.objects.get_or_create(user_id=user.pk)
    profile.language = language
    profile.save(update_fields=["language"])


def _matrix_user(request):
    """(user, error): the request's user when it may use our chat."""
    from progeo.helper import matrix_accounts

    if not matrix_accounts.enabled():
        return None, _failed("matrix_disabled", "this server has no ProGeo chat")
    if not matrix_accounts.may_use_matrix(request.user):
        return None, _failed("matrix_not_allowed", "this account cannot use the ProGeo chat")
    return request.user, None


def _password_invalid(exc):
    """validate_password failed: the validators' codes (password_too_short, ...)."""
    return _failed("password_invalid", " ".join(exc.messages), password_codes=[error.code for error in exc.error_list])


def _contact_fields(user) -> dict:
    """Mobile and messenger of `user` (UserProfile), the messengers this
    server can send on and the user's account on our Matrix server (ID, login
    link and its QR code - helper/matrix_accounts.py), if there is one."""
    from progeo.helper.matrix_accounts import account_info
    from progeo.helper.messenger import configured_services

    profile = getattr(user, "profile", None)
    return {
        "mobile": profile.mobile if profile is not None else None,
        "messenger": profile.messenger if profile is not None else None,
        "messenger_id": profile.messenger_id if profile is not None else None,
        "messenger_services": configured_services(),
        "matrix": account_info(user),
    }


def _messenger_invalid(service, address):
    """A RequestFailed when `service`/`address` can't be stored, else None."""
    from progeo.v1.models import Messenger

    if service and service not in Messenger.values:
        return _failed("messenger_invalid", f"unknown messenger '{service}'")
    if service == Messenger.MATRIX and not (address.startswith("@") and ":" in address):
        return _failed("matrix_id_invalid", "a Matrix ID looks like @name:server")
    return None


def _clean_mobile(user, raw):
    """(error, mobile): the mobile number as E.164 (helper/phone_numbers.py),
    None when empty; an unchanged legacy value is kept."""
    from progeo.helper.phone_numbers import InvalidPhoneNumber, clean_phone

    profile = getattr(user, "profile", None)
    try:
        return None, clean_phone(raw, profile.mobile if profile is not None else None)
    except InvalidPhoneNumber:
        return _failed("phone_invalid", "invalid phone number"), None


# Requests for access to another object (Mein Konto) per user and hour.
PROJECT_ACCESS_REQUESTS_PER_HOUR = 3
PROJECT_ACCESS_FIELD_LIMITS = {"project": 200, "message": 2000}


def _within_request_limit(user) -> bool:
    """Counts one access request of `user`; False once the hourly limit is used up."""
    from django.core.cache import cache

    key = f"project-access-request:{user.pk}"
    try:
        if cache.add(key, 1, timeout=3600):
            return True
        return cache.incr(key) <= PROJECT_ACCESS_REQUESTS_PER_HOUR
    except Exception as exc:  # noqa: BLE001 - cache (Redis) unavailable: the mail limits still hold
        wlog(f"project access request limit of user {user.pk} not checked: {exc!r}")
        return True


def _staff_recipient():
    from django.conf import settings

    return (getattr(settings, "ACCESS_REQUEST_NOTIFY", "") or getattr(settings, "NOTIFY_STAFF_ADDRESS", "") or "").strip()


def _archived_setting(user, hide=None) -> dict:
    """{"hide_archived_measurements": bool} for staff (who see archived
    measurements unless they hide them), {} for everyone else."""
    from progeo.helper.location_access import is_staff_admin
    from progeo.v1.models import UserProfile

    if not is_staff_admin(user):
        return {}
    if hide is None:
        hide = UserProfile.objects.filter(user_id=user.pk, hide_archived_measurements=True).exists()
    return {"hide_archived_measurements": hide}


QR_CODE_PERMISSION = "module_profile_qr_code"


def qr_code_data_uri(payload: str) -> str:
    from progeo.v1.viewsets.setup_viewset import qr_code_data_uri as encode

    return encode(payload)


def _token_pair(user) -> dict:
    """Fresh JWTs - their claims (two_factor_setup_required) follow a 2FA change."""
    from progeo.v1.serializers import ProgeoTokenObtainPairSerializer

    refresh = ProgeoTokenObtainPairSerializer.get_token(user)
    return {"refresh": str(refresh), "access": str(refresh.access_token)}


def _logout_elsewhere(request, user) -> dict:
    """After a password or 2FA change: every login of `user` ends - all its
    refresh tokens are blacklisted - and this device gets a fresh token pair
    (returned; the frontend swaps it in) and keeps its session."""
    from django.contrib.auth import update_session_auth_hash

    from progeo.helper.tokens import revoke_user_tokens

    revoke_user_tokens(user)
    if hasattr(request, "session"):
        update_session_auth_hash(request._request, user)
    return _token_pair(user)


class UserProfileViewSet(viewsets.ViewSet):
    authentication_classes = [JWTAuthentication, ExpiringTokenAuthentication, SessionAuthentication]
    permission_classes = [IsAuthenticated]

    @staticmethod
    def _is_minimally_strong_password(password):
        """helper/password_rules.py - "Add user" on /staff/ asks the same."""
        from progeo.helper.password_rules import is_minimally_strong

        return is_minimally_strong(password)

    @staticmethod
    def _normalize_language(raw_language):
        from progeo.helper.emailhelper import normalize_language

        return normalize_language(raw_language)

    @action(detail=False, url_path="profile", methods=["GET"])
    def profile(self, request, *args, **kwargs):
        user = request.user
        language = (self._normalize_language(_stored_language(user))
                    or self._normalize_language(request.session.get(LANGUAGE_SESSION_KEY)) or "de")
        return RequestSuccess({
            "username": user.username,
            "first_name": user.first_name,
            "last_name": user.last_name,
            "email": user.email,
            **_contact_fields(user),
            "language": language,
            # Explicitly saved (portal language switch / Mein Konto): the
            # portal applies it on other devices, too.
            "language_saved": bool(self._normalize_language(_stored_language(user))),
            "two_factor_enabled": two_factor.is_enabled(user),
            # Login by drawing a pattern: {available, set, min_points}.
            "pattern_login": _pattern_status(user),
            "has_usable_password": user.has_usable_password(),
            # "QR-Code zeigen" instead of "QR-Code generieren" (qr_code below).
            "qr_code_exists": valid_drf_token(user) is not None,
            **_archived_setting(user),
        })

    @action(detail=False, url_path="qr-code", methods=["POST"])
    def qr_code(self, request, *args, **kwargs):
        """The user's own DRF token as a login QR code: the portal's
        /login/qr/#<token> (helper/tokens.qr_login_url) - a phone's camera
        opens it and is logged in, a device app takes the token from it.
        Needs module_profile_qr_code (staff too, decorator.holds_permission).
        Creates the token if there is none; the token itself is only inside
        the image. {qr, created}."""
        from progeo.decorator import (
            missing_held_permissions,
            permission_denied_response,
        )
        from progeo.helper.tokens import drf_token_for_qr_code, qr_login_url

        missing = missing_held_permissions(request.user, QR_CODE_PERMISSION)
        if missing:
            return permission_denied_response(missing)
        token, created = drf_token_for_qr_code(request.user)
        return RequestSuccess({"qr": qr_code_data_uri(qr_login_url(token)), "created": created})

    @action(detail=False, url_path="qr-code/revoke", methods=["POST"])
    def qr_code_revoke(self, request, *args, **kwargs):
        """For a leaked QR code: the token stops working at once and a new one
        takes its place, returned as its QR code. Every client that logged in
        with the old token (a scanned code, /auth/login/) is logged out.
        Needs module_profile_qr_code. {qr}."""
        from progeo.decorator import (
            missing_held_permissions,
            permission_denied_response,
        )
        from progeo.helper.tokens import qr_login_url, replace_drf_token

        missing = missing_held_permissions(request.user, QR_CODE_PERMISSION)
        if missing:
            return permission_denied_response(missing)
        token = replace_drf_token(request.user)
        return RequestSuccess({"qr": qr_code_data_uri(qr_login_url(token))})

    @action(detail=False, url_path="archived_measurements", methods=["POST"])
    def archived_measurements(self, request, *args, **kwargs):
        """Staff only: hide the archived measurements (they see them by
        default) - POST {hide: bool}. Every measurement view follows it
        (ProgeoMeasurement.shows_archived)."""
        from progeo.helper.location_access import is_staff_admin
        from progeo.v1.models import UserProfile

        user = request.user
        if not is_staff_admin(user):
            return _failed("staff_only", "only staff see archived measurements")
        hide = request.data.get("hide") if isinstance(request.data, dict) else None
        if not isinstance(hide, bool):
            return RequestFailed({"reason": "hide must be true or false"})

        profile, _ = UserProfile.objects.get_or_create(user_id=user.pk)
        profile.hide_archived_measurements = hide
        if profile.is_empty():
            profile.delete()
        else:
            profile.save(update_fields=["hide_archived_measurements"])
        return RequestSuccess(_archived_setting(user, hide))

    @action(detail=False, url_path="matrix", methods=["GET"])
    def matrix_connection(self, request, *args, **kwargs):
        """{"connected_at": <last chat app login> | null} - polled by Mein Konto
        while it shows the chat QR codes (no QR rendering, unlike profile)."""
        from progeo.helper.matrix_accounts import connected_at

        return RequestSuccess({"connected_at": connected_at(request.user)})

    @action(detail=False, url_path="language", methods=["POST"])
    def language(self, request, *args, **kwargs):
        """POST {language: "de"|"en"|"nl"} - the top bar's language switch: also
        the language of the user's mails and messenger messages."""
        language = self._normalize_language((request.data or {}).get("language")
                                            if isinstance(request.data, dict) else None)
        if not language:
            return RequestFailed({"reason": "language must be de, en or nl"})
        request.session[LANGUAGE_SESSION_KEY] = language
        _save_language(request.user, language)
        return RequestSuccess({"language": language})

    @action(detail=False, url_path="matrix/qr", methods=["POST"])
    def matrix_qr(self, request, *args, **kwargs):
        """A fresh one-time chat login QR code (helper/matrix_accounts.create_qr_login):
        {link, qr, expires_at, valid_seconds}. Older unused codes stop working."""
        from progeo.helper import matrix_accounts

        user, error = _matrix_user(request)
        if error:
            return error
        return RequestSuccess(matrix_accounts.create_qr_login(user))

    @action(detail=False, url_path="matrix/test", methods=["POST"])
    def matrix_test(self, request, *args, **kwargs):
        """The bot sends a test message to the user's chat account - at most
        one per minute (the messenger limits apply on top)."""
        from django.core.cache import cache

        from progeo.helper import matrix_accounts, messenger

        user, error = _matrix_user(request)
        if error:
            return error
        if not matrix_accounts.connected_at(user):
            return _failed("matrix_not_connected", "sign in to a chat app first")
        try:
            if not cache.add(f"matrix-test:{user.pk}", 1, timeout=60):
                return _failed("matrix_test_wait", "one test message per minute")
        except Exception as exc:  # noqa: BLE001 - cache (Redis) unavailable: the messenger limits still hold
            wlog(f"[matrix] test message limit not checked: {exc!r}")
        try:
            result = matrix_accounts.send_test_message(user)
        except messenger.MessengerError as exc:
            return _failed("matrix_test_failed", str(exc))
        return RequestSuccess({"dry_run": bool(result.get("dry_run")), "user_id": matrix_accounts.matrix_user_id(user)})

    @action(detail=False, url_path="matrix/primary", methods=["POST"])
    def matrix_primary(self, request, *args, **kwargs):
        """Matrix as the user's messenger, and the messenger channel on for
        every location the user gets notifications of -> {subscriptions}."""
        from progeo.helper import matrix_accounts

        user, error = _matrix_user(request)
        if error:
            return error
        changed = matrix_accounts.make_primary(user)
        user.refresh_from_db()
        return RequestSuccess({"subscriptions": changed, **_contact_fields(user)})

    @action(detail=False, url_path="settings", methods=["POST"])
    def update_settings(self, request, *args, **kwargs):
        from progeo.v1.models import UserProfile

        user = request.user
        data = request.data if isinstance(request.data, dict) else {}

        next_email = (data.get("email") or "").strip()
        next_language = self._normalize_language(data.get("language"))

        if not next_email:
            return RequestFailed({"reason": "email is required"})

        try:
            validate_email(next_email)
        except ValidationError:
            return RequestFailed({"reason": "invalid email address"})

        contact = {}
        if "mobile" in data:
            invalid, contact["mobile"] = _clean_mobile(user, data.get("mobile"))
            if invalid:
                return invalid
        if "messenger" in data:
            from progeo.helper import matrix_accounts
            from progeo.v1.models import Messenger

            contact["messenger"] = (data.get("messenger") or "").strip() or None
            contact["messenger_id"] = (data.get("messenger_id") or "").strip() or None
            # With our own Matrix server the user's account there is the address.
            if contact["messenger"] == Messenger.MATRIX and matrix_accounts.enabled():
                if not matrix_accounts.may_use_matrix(user):
                    return _failed("matrix_not_allowed", "this account cannot use the ProGeo chat")
                contact["messenger_id"] = matrix_accounts.matrix_user_id(user)
            invalid = _messenger_invalid(contact["messenger"], contact["messenger_id"] or "")
            if invalid:
                return invalid

        user.email = next_email
        # first_name/last_name are optional (Kontaktdaten) - only touched
        # when the key is present, so callers that don't send them (e.g. the
        # header's quick language switch, if it ever posts here) don't wipe them.
        update_fields = ["email"]
        if "first_name" in data:
            user.first_name = (data.get("first_name") or "").strip()
            update_fields.append("first_name")
        if "last_name" in data:
            user.last_name = (data.get("last_name") or "").strip()
            update_fields.append("last_name")
        user.save(update_fields=update_fields)

        if contact:
            profile, _ = UserProfile.objects.get_or_create(user_id=user.pk)
            for field, value in contact.items():
                setattr(profile, field, value)
            if profile.is_empty():
                profile.delete()
            else:
                profile.save()
            user.refresh_from_db()

        if next_language:
            request.session[LANGUAGE_SESSION_KEY] = next_language
            translation.activate(next_language)
            _save_language(user, next_language)

        return RequestSuccess({
            "email": user.email,
            "first_name": user.first_name,
            "last_name": user.last_name,
            **_contact_fields(user),
            "language": next_language or self._normalize_language(request.session.get(LANGUAGE_SESSION_KEY)) or "de",
        })

    @action(detail=False, url_path="password/change", methods=["POST"])
    def change_password(self, request, *args, **kwargs):
        user = request.user
        data = request.data if isinstance(request.data, dict) else {}

        current_password = data.get("current_password")
        new_password = data.get("new_password")

        if not current_password or not new_password:
            return _failed("missing_fields", "current_password and new_password are required")

        if not user.check_password(current_password):
            return _failed("wrong_password", "Current password is incorrect")

        if not self._is_minimally_strong_password(new_password):
            return _failed(
                "weak_password",
                "Password must be at least 8 characters long and include at least three character sets "
                "(lowercase, uppercase, digits, special characters)",
            )

        try:
            validate_password(new_password, user=user)
        except ValidationError as exc:
            return _password_invalid(exc)

        user.set_password(new_password)
        user.save(update_fields=["password"])
        return RequestSuccess({"message": "Password updated", **_logout_elsewhere(request, user)})

    @action(detail=False, url_path="password/link", methods=["POST"])
    def password_link(self, request, *args, **kwargs):
        """Mein Konto, normal users: the password is changed with a link mailed
        to the own address instead of the current password
        (helper/password_reset.request_change) - the link needs no 2FA code
        unless the user has 2FA. Staff and superusers keep the current
        password (403), the demo and accounts waiting for review have none.
        -> {email} (where the link goes). Blocked while logged in as another
        user (ImpersonationMiddleware, /v1/user/password/)."""
        from rest_framework.response import Response

        from progeo.helper import password_reset

        user = request.user
        refusal = password_reset.change_refusal(user)
        if refusal == "no_email":
            return _failed("no_email", "Your account has no e-mail address for the link")
        if refusal is not None:
            return Response({"success": False, "code": refusal,
                             "reason": "Change the password with the current one"}, status=403)
        data = request.data if isinstance(request.data, dict) else {}
        language = (self._normalize_language(data.get("language"))
                    or self._normalize_language(_stored_language(user)))
        password_reset.request_change(user, language)
        ilog(f"[password_reset] Change link requested by user {user.pk}")
        return RequestSuccess({"email": user.email})

    @action(detail=False, url_path="notification-channel", methods=["POST"])
    def notification_channel(self, request, *args, **kwargs):
        """The notifications tab's channel choice: POST {mobile, channel}
        with channel "sms" (default) or "matrix". Stores the mobile number
        (E.164). "sms" needs a number and switches SMS on for every location
        the user gets notifications of; "matrix" only stores the number - the
        chat setup dialog then makes Matrix the primary channel
        (matrix/primary). -> {channel, subscriptions, mobile, ...}."""
        from progeo.v1.models import ProgeoAccess, UserProfile

        user = request.user
        data = request.data if isinstance(request.data, dict) else {}
        channel = (data.get("channel") or "sms").strip().lower()
        if channel not in ("sms", "matrix"):
            return _failed("channel_invalid", "channel must be sms or matrix")
        invalid, mobile = _clean_mobile(user, data.get("mobile"))
        if invalid:
            return invalid
        if channel == "sms" and not mobile:
            return _failed("mobile_required", "SMS needs a mobile number")
        if channel == "matrix":
            _user, error = _matrix_user(request)
            if error:
                return error

        profile, _ = UserProfile.objects.get_or_create(user_id=user.pk)
        profile.mobile = mobile
        if profile.is_empty():
            profile.delete()
        else:
            profile.save(update_fields=["mobile"])

        changed = 0
        if channel == "sms":
            from progeo.helper.notifications import switch_on_transport

            changed = switch_on_transport(user, ProgeoAccess.NotifiTrans.SMS)
        user.refresh_from_db()
        return RequestSuccess({"channel": channel, "subscriptions": changed, **_contact_fields(user)})

    @action(detail=False, url_path="request-access", methods=["POST"])
    def request_project_access(self, request, *args, **kwargs):
        """Mein Konto "Zugriff auf weiteres Projekt anfragen": POST {project,
        message?} - mailed to the ProGeo staff (ACCESS_REQUEST_NOTIFY, else
        NOTIFY_STAFF_ADDRESS), who grant the access on the object's Rechte
        tab. At most PROJECT_ACCESS_REQUESTS_PER_HOUR per user and hour."""
        from progeo.helper import outbound
        from progeo.helper.demo import is_demo_user
        from progeo.helper.emailhelper import portal_url
        from progeo.helper.location_access import user_accounts
        from progeo.tasks import send_template_mail_task

        user = request.user
        if is_demo_user(user):
            return _failed("demo_read_only", "the demo keeps nothing")
        data = request.data if isinstance(request.data, dict) else {}
        values = {field: str(data.get(field) or "").strip() for field in PROJECT_ACCESS_FIELD_LIMITS}
        if not values["project"]:
            return _failed("project_required", "project is required")
        for field, limit in PROJECT_ACCESS_FIELD_LIMITS.items():
            if len(values[field]) > limit:
                return _failed("too_long", f"{field}: at most {limit} characters", field=field)
        recipient = _staff_recipient()
        if not recipient:
            return _failed("no_staff_address", "no staff address configured")
        if not _within_request_limit(user):
            return _failed("too_many_requests", "too many requests - please try again later")

        name = " ".join(part for part in (user.first_name, user.last_name) if part) or user.username
        accounts = ", ".join(sorted({account.name for account in user_accounts(user) if account.name}))
        outbound.dispatch(
            send_template_mail_task, [recipient], "project_access_request",
            {"name": name, "username": user.username, "email": user.email, "accounts": accounts,
             "project": values["project"], "message": values["message"], "review_url": portal_url("/staff/")},
            "access_request", "de",
        )
        return RequestSuccess({"sent": True})

    @action(detail=False, url_path="delete-account", methods=["POST"])
    def delete_account(self, request, *args, **kwargs):
        """Self-service deletion of the own account: POST {confirm: true,
        password} - or {code} (2FA) for users without a password. Every login
        ends, the user and its data (access rules, profile, 2FA, chat
        account) are deleted. Not for the demo user, nor for the last active
        superuser."""
        from django.contrib.auth.models import User

        from progeo.helper.demo import is_demo_user
        from progeo.helper.tokens import revoke_user_tokens

        user = request.user
        data = request.data if isinstance(request.data, dict) else {}
        if is_demo_user(user):
            return _failed("demo_read_only", "the demo keeps nothing")
        if data.get("confirm") is not True:
            return _failed("confirm_required", "confirm must be true")
        if user.is_superuser and not User.objects.using("default").filter(is_superuser=True, is_active=True) \
                .exclude(pk=user.pk).exists():
            return _failed("last_superuser", "the last superuser cannot delete itself")
        if user.has_usable_password():
            if login_throttle.is_locked(user.username, request) or not user.check_password(data.get("password") or ""):
                login_throttle.record_failure(user.username, request)
                return _failed("wrong_password", "Current password is incorrect")
        elif two_factor.is_enabled(user) and not self._code_ok(request, user, data.get("code")):
            return _failed("invalid_code", "Invalid code")

        username = user.username
        revoke_user_tokens(user)
        User.objects.using("default").filter(pk=user.pk).first().delete(using="default")
        if hasattr(request, "session"):
            request.session.flush()
        ilog(f"[user] {username} deleted their own account")
        return RequestSuccess({"deleted": True})

    # ------------------------------------------------------------------ 2FA
    # helper/two_factor.py. Codes that are wrong count as failed logins
    # (login_throttle), so the profile is no way around the lockout.

    def _code_ok(self, request, user, code, allow_recovery=True):
        if login_throttle.is_locked(user.username, request):
            return False
        if two_factor.verify(user, code, allow_recovery=allow_recovery):
            return True
        login_throttle.record_failure(user.username, request)
        return False

    @action(detail=False, url_path="2fa", methods=["GET"])
    def two_factor_status(self, request, *args, **kwargs):
        user = request.user
        return RequestSuccess({
            "enabled": two_factor.is_enabled(user),
            # Mandatory for this user (staff with TWO_FACTOR_REQUIRED_FOR_STAFF).
            "required": _staff_must_keep(user),
            "recovery_codes_left": two_factor.recovery_codes_left(user),
            "has_usable_password": user.has_usable_password(),
        })

    @action(detail=False, url_path="2fa/setup", methods=["POST"])
    def two_factor_setup(self, request, *args, **kwargs):
        """A new key to scan. With a password set, it has to be entered -
        a borrowed session alone must not bind its own authenticator."""
        user = request.user
        data = request.data if isinstance(request.data, dict) else {}
        if user.has_usable_password() and (
            login_throttle.is_locked(user.username, request) or not user.check_password(data.get("password") or "")
        ):
            login_throttle.record_failure(user.username, request)
            return _failed("wrong_password", "Current password is incorrect")
        try:
            setup = two_factor.start_setup(user)
        except ValueError:
            return _failed("already_enabled", "Two-factor authentication is already enabled")
        return RequestSuccess(setup)

    @action(detail=False, url_path="2fa/confirm", methods=["POST"])
    def two_factor_confirm(self, request, *args, **kwargs):
        """The first code from the app enables 2FA: the recovery codes come
        back once, every other login of the user ends, and this device gets
        fresh tokens."""
        user = request.user
        data = request.data if isinstance(request.data, dict) else {}
        codes = two_factor.confirm_setup(user, data.get("code"))
        if codes is None:
            return _failed("invalid_code", "Invalid code")
        return RequestSuccess({"recovery_codes": codes, **_logout_elsewhere(request, user)})

    @action(detail=False, url_path="2fa/disable", methods=["POST"])
    def two_factor_disable(self, request, *args, **kwargs):
        user = request.user
        data = request.data if isinstance(request.data, dict) else {}
        if _staff_must_keep(user):
            return _failed("mandatory_for_staff", "Two-factor authentication is mandatory for staff")
        if not self._code_ok(request, user, data.get("code")):
            return _failed("invalid_code", "Invalid code")
        two_factor.disable(user)
        return RequestSuccess({"enabled": False, **_logout_elsewhere(request, user)})

    @action(detail=False, url_path="2fa/recovery-codes", methods=["POST"])
    def two_factor_recovery_codes(self, request, *args, **kwargs):
        user = request.user
        data = request.data if isinstance(request.data, dict) else {}
        if not self._code_ok(request, user, data.get("code"), allow_recovery=False):
            return _failed("invalid_code", "Invalid code")
        return RequestSuccess({"recovery_codes": two_factor.regenerate_recovery_codes(user)})

    @action(detail=False, url_path="password/set", methods=["POST"])
    def set_password(self, request, *args, **kwargs):
        """New password without the current one - with a 2FA code instead
        (users invited per link never had one). Without 2FA: no."""
        user = request.user
        data = request.data if isinstance(request.data, dict) else {}
        if not two_factor.is_enabled(user):
            return _failed("two_factor_required", "Two-factor authentication required")
        new_password = data.get("new_password") or ""
        if not self._is_minimally_strong_password(new_password):
            return _failed(
                "weak_password",
                "Password must be at least 8 characters long and include at least three character sets "
                "(lowercase, uppercase, digits, special characters)",
            )
        try:
            validate_password(new_password, user=user)
        except ValidationError as exc:
            return _password_invalid(exc)
        if not self._code_ok(request, user, data.get("code")):
            return _failed("invalid_code", "Invalid code")
        user.set_password(new_password)
        user.save(update_fields=["password"])
        return RequestSuccess({"message": "Password updated", **_logout_elsewhere(request, user)})

    # ------------------------------------------------------------ pattern login
    # helper/pattern_login.py - only with PATTERN_LOGIN_ENABLED.

    @action(detail=False, url_path="pattern", methods=["GET"])
    def pattern_status(self, request, *args, **kwargs):
        return RequestSuccess(_pattern_status(request.user))

    @action(detail=False, url_path="pattern/set", methods=["POST"])
    def pattern_set(self, request, *args, **kwargs):
        """Stores the drawn pattern as the user's login. With a password set,
        it has to be entered - a borrowed session alone must not leave a
        login behind. A wrong one counts as a failed login."""
        user = request.user
        data = request.data if isinstance(request.data, dict) else {}
        if not pattern_login.available(user):
            return _failed("pattern_unavailable", "Pattern login is not available for this account")
        if user.has_usable_password() and (
            login_throttle.is_locked(user.username, request) or not user.check_password(data.get("password") or "")
        ):
            login_throttle.record_failure(user.username, request)
            return _failed("wrong_password", "Current password is incorrect")
        error = pattern_login.set_pattern(user, data.get("pattern"))
        if error in PATTERN_ERRORS:
            return _failed(error, PATTERN_ERRORS[error])
        if error:
            return _failed("pattern_unavailable", "Pattern login is not available for this account")
        return RequestSuccess(_pattern_status(user))

    @action(detail=False, url_path="pattern/delete", methods=["POST"])
    def pattern_delete(self, request, *args, **kwargs):
        """Removes the user's pattern - always possible, also once the
        pattern login is switched off or the account may not use it any more."""
        pattern_login.delete_pattern(request.user)
        return RequestSuccess(_pattern_status(request.user))


PATTERN_ERRORS = {
    "invalid_pattern": f"A pattern connects at least {pattern_login.MIN_POINTS} points",
    "pattern_taken": "This pattern cannot be used - choose another one",
    "too_many_changes": "The pattern was changed too often - try again later",
    "try_later": "The pattern cannot be saved right now - try again later",
}


def _pattern_status(user) -> dict:
    """Pattern login of `user`: may it be used here, is a pattern set."""
    return {
        "available": pattern_login.available(user),
        "set": pattern_login.has_pattern(user),
        "min_points": pattern_login.MIN_POINTS,
    }


def _staff_must_keep(user) -> bool:
    """Staff can't switch 2FA off while TWO_FACTOR_REQUIRED_FOR_STAFF is on."""
    from django.conf import settings

    return bool(
        getattr(settings, "TWO_FACTOR_REQUIRED_FOR_STAFF", False)
        and (getattr(user, "is_staff", False) or getattr(user, "is_superuser", False))
    )
