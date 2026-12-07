"""Accounts, users and logins: profiles, login links, 2FA, access requests,
transfer tokens, demo sessions, usage events and the module permissions proxy."""

import auto_prefetch
from django.conf import settings
from django.contrib.auth.models import User
from django.db import models
from django.utils import timezone
from polymorphic.models import PolymorphicModel

from progeo.helper.basics import get_templates
from progeo.helper.json_encoder import LegacyJSONEncoder
from progeo.v1.helper import calc_hash_from_dict
from progeo.v1.models.base import (
    KEY_LEN,
    MODULE_PERMISSION_DEFINITIONS,
    ProgeoModel,
    ProgeoPolyModel,
)


class Account(ProgeoModel, auto_prefetch.Model):
    users = models.ManyToManyField(User, related_name="accounts")
    name = models.CharField(null=False, max_length=100)
    raw_hash = models.CharField(max_length=KEY_LEN, null=False, unique=True)
    db_name = models.CharField(null=False, default="db_name", max_length=100)

    def get_short(self):
        return self.name[:3]

    def get_templates(self, regex=None):
        return get_templates(self.pk, regex)

    def __str__(self):
        _id = f"[{self.pk}] " if settings.DEBUG else ""
        return f"{_id}| 👤 {self.name}"


class Messenger(models.TextChoices):
    """Messenger services a user can be notified on (helper/messenger.py)."""
    SIGNAL = "signal", "Signal"
    WHATSAPP = "whatsapp", "WhatsApp"
    MATRIX = "matrix", "Matrix"


class UserProfile(models.Model):
    """Extra contact data of a user that does not fit on auth.User (mobile,
    messenger)."""

    user = models.OneToOneField(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name="profile",
    )
    mobile = models.CharField(max_length=50, null=True, blank=True, help_text="Mobile number for SMS notifications")
    # The messenger the user wants ProgeoAccess MESSENGER notifications on.
    messenger = models.CharField(max_length=16, choices=Messenger.choices, null=True, blank=True)
    # Matrix ID (@name:server) - or for Signal/WhatsApp another number than
    # `mobile`; empty = `mobile`.
    messenger_id = models.CharField(max_length=255, null=True, blank=True)
    # Last login in a chat app on our Matrix server (the portal handed MAS a
    # token, helper/matrix_accounts.py) - Mein Konto confirms the connection.
    matrix_connected_at = models.DateTimeField(null=True, blank=True)
    # Staff only: archived measurements left out of every view
    # (ProgeoMeasurement.shows_archived) - the switch in the top bar.
    hide_archived_measurements = models.BooleanField(default=False)
    # "de" / "en" / "nl": the language of the user's mails and messenger messages
    # (helper/emailhelper.recipient_language) - set with the portal language.
    language = models.CharField(max_length=8, null=True, blank=True)
    # `created` of the DRF token issued as the user's login QR code
    # (helper/tokens.mark_qr_token): that token never expires
    # (authentication.is_expired_drf_token) - only revoking it ends it. The
    # timestamp, not the key: no second copy of the secret.
    qr_token_created = models.DateTimeField(null=True, blank=True)

    def __str__(self):
        return f"[{self.pk}] {self.user.username} - {self.mobile or 'no mobile'}"

    def messenger_address(self):
        """Where the messenger notifications go, or None when incomplete."""
        if not self.messenger:
            return None
        address = (self.messenger_id or "").strip()
        if not address and self.messenger in (Messenger.SIGNAL, Messenger.WHATSAPP):
            address = (self.mobile or "").strip()
        return address or None

    def is_empty(self):
        return not (
            self.mobile or self.messenger or self.messenger_id or self.matrix_connected_at
            or self.hide_archived_measurements or self.language
        )


class LoginLink(models.Model):
    """One-time login link (magic link) of a user. Only the SHA-256 of the
    token is stored - the token itself exists only in the mail. Deliberately
    not a LimitedToken: those are transfer tokens (TransferTokenAuthentication)."""

    class Purpose(models.TextChoices):
        LOGIN = "login", "Anmeldelink"
        INVITE = "invite", "Einladung"
        RESET = "reset", "Passwort zurücksetzen"
        # "Passwort ändern" in Mein Konto (helper/password_reset.request_change):
        # asked for while logged in, so the link needs no 2FA code (with 2FA it
        # still does) - a mailbox alone never gets one.
        CHANGE = "change", "Passwort ändern (aus dem Konto)"
        # Chat login by QR code (helper/matrix_accounts.create_qr_login): the
        # token rides in the login_hint of the Element X link, MAS forwards it
        # to /auth/oidc/authorize/ - it signs in to the chat, never the portal.
        MATRIX = "matrix", "Chat-Anmeldung (QR-Code)"
        # Migration campaign (helper/migration_invites.py): the info mail's
        # link to set the password - then the user is signed in.
        MIGRATION = "migration", "Umzug: Passwort festlegen"

    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name="login_links")
    purpose = models.CharField(max_length=16, choices=Purpose.choices)
    token_hash = models.CharField(max_length=64, unique=True)
    created = models.DateTimeField(default=timezone.now)
    expires_at = models.DateTimeField()
    used_at = models.DateTimeField(null=True, blank=True)

    def __str__(self):
        return f"🔗 {self.purpose} {self.user_id} (used={bool(self.used_at)})"


class MigrationInvite(models.Model):
    """One user of the old platform in the one-time migration campaign
    (helper/migration_invites.py): queued -> sent (info mail with the
    set-password link) -> completed (password set). Kept as the campaign's
    record; the link itself is a LoginLink (purpose "migration")."""

    class Status(models.TextChoices):
        QUEUED = "queued", "Wartet auf Versand"
        SENT = "sent", "Versendet"
        FAILED = "failed", "Nicht versendet"
        COMPLETED = "completed", "Passwort festgelegt"
        SKIPPED = "skipped", "Übersprungen"

    user = models.OneToOneField(User, on_delete=models.CASCADE, related_name="migration_invite")
    status = models.CharField(max_length=16, choices=Status.choices, default=Status.QUEUED, db_index=True)
    queued_at = models.DateTimeField(default=timezone.now)
    sent_at = models.DateTimeField(null=True, blank=True)
    completed_at = models.DateTimeField(null=True, blank=True)
    attempts = models.IntegerField(default=0)
    error = models.TextField(blank=True, default="")

    class Meta:
        ordering = ["queued_at", "id"]

    def __str__(self):
        return f"✉️ {self.user_id} {self.status}"


class TwoFactorDevice(models.Model):
    """The second factor of a user: a TOTP key for an authenticator app
    (helper/two_factor.py). It counts once `confirmed_at` is set - the user
    typed a valid code after scanning it. `recovery_codes` holds the SHA-256
    hashes of the unused one-time recovery codes; `last_step` is the time step
    of the last accepted code, so no code is accepted twice. `secret` is
    stored encrypted (helper/two_factor.py)."""

    user = models.OneToOneField(User, on_delete=models.CASCADE, related_name="two_factor")
    # Encrypted ("fernet:..."), see helper/two_factor.py.
    secret = models.CharField(max_length=255)
    confirmed_at = models.DateTimeField(null=True, blank=True)
    last_step = models.BigIntegerField(default=0)
    recovery_codes = models.JSONField(default=list, blank=True)
    created = models.DateTimeField(default=timezone.now)

    def __str__(self):
        return f"🔐 {self.user_id} (confirmed={bool(self.confirmed_at)})"


class LoginPattern(models.Model):
    """The pattern a user draws to log in (helper/pattern_login.py, only with
    PATTERN_LOGIN_ENABLED). The pattern is the whole login - no name is asked -
    so it exists only once: `pattern_hash` is a keyed hash (SECRET_KEY) of the
    point sequence, the points themselves are not stored."""

    user = models.OneToOneField(User, on_delete=models.CASCADE, related_name="login_pattern")
    pattern_hash = models.CharField(max_length=64, unique=True)
    created = models.DateTimeField(default=timezone.now)
    last_used_at = models.DateTimeField(null=True, blank=True)

    def __str__(self):
        return f"🔢 {self.user_id}"


class AccessRequest(models.Model):
    """Someone asked for a portal account (public form). The user exists only
    once the mail address is confirmed, and until staff approve the request it
    sees nothing but the "being checked" panel (PendingAccessMiddleware)."""

    class Status(models.TextChoices):
        UNVERIFIED = "unverified", "E-Mail nicht bestätigt"
        PENDING = "pending", "In Prüfung"
        APPROVED = "approved", "Freigegeben"
        REJECTED = "rejected", "Abgelehnt"

    status = models.CharField(max_length=16, choices=Status.choices, default=Status.UNVERIFIED, db_index=True)
    first_name = models.CharField(max_length=100)
    last_name = models.CharField(max_length=100)
    company = models.CharField(max_length=200, blank=True, default="")
    email = models.CharField(max_length=255, db_index=True)
    phone = models.CharField(max_length=50, blank=True, default="")
    project = models.CharField(max_length=200, blank=True, default="")
    message = models.TextField(blank=True, default="")
    privacy_accepted_at = models.DateTimeField()
    created = models.DateTimeField(default=timezone.now)
    verify_token_hash = models.CharField(max_length=64, blank=True, default="", db_index=True)
    verify_expires_at = models.DateTimeField(null=True, blank=True)
    verified_at = models.DateTimeField(null=True, blank=True)
    user = models.OneToOneField(User, on_delete=models.SET_NULL, null=True, blank=True, related_name="access_request")
    reviewed_at = models.DateTimeField(null=True, blank=True)
    reviewed_by = models.ForeignKey(User, on_delete=models.SET_NULL, null=True, blank=True, related_name="+")
    review_note = models.TextField(blank=True, default="")
    # "de" / "en" / "nl": the language the form was filled in - preselects the
    # language staff choose when deciding (the user's mail language then).
    language = models.CharField(max_length=8, blank=True, default="")

    class Meta:
        ordering = ["-created"]

    def __str__(self):
        return f"🙋 {self.email} ({self.status})"


# ==============================================================================================



class LimitedToken(ProgeoPolyModel, PolymorphicModel):
    raw_hash = models.CharField(max_length=KEY_LEN, null=False, unique=True)
    raw_data = models.JSONField(default=dict, blank=True, encoder=LegacyJSONEncoder)

    user = models.ForeignKey(User, on_delete=models.CASCADE, null=True)
    account = models.ForeignKey(Account, on_delete=models.CASCADE)

    created = models.DateTimeField(auto_now_add=True)
    purpose = models.CharField(max_length=255, null=True, blank=True)
    valid_until = models.DateTimeField(null=True, blank=True)
    check_counter = models.IntegerField(default=0)
    uploaded_files = models.IntegerField(default=0)

    disabled = models.BooleanField(default=False)

    def is_valid(self, with_check=True):
        if with_check:
            self.check_counter += 1
            self.save()
        if not self.valid_until:
            return None
        return not self.disabled and self.valid_until > timezone.now()

    def renew(self):
        self.disabled = False

    def revoke(self):
        self.disabled = True
        self.save()

    def generate_raw_hash_and_save(self, using, clear_cache=False, *args):
        data = {
            "data": self.raw_data,
            "purpose": self.purpose,
        }
        self.raw_hash = calc_hash_from_dict(data)
        self.save(clear_cache=clear_cache, using=using)

    def __str__(self):
        _id = f"[{self.pk}] " if settings.DEBUG else ""
        return (f"{_id} 🔑 [{self.account.get_short()}] valid={self.is_valid(False)}, "
                f"check_counter={self.check_counter}, key={self.raw_hash}")


class DemoSession(models.Model):
    """One visit of the public demo, from the demo-link login on (see
    helper/demo.py). Its key travels in the visitor's JWT (claim
    "demo_session") - nothing else identifies the visitor: no IP address,
    no user agent. `requests`/`last_seen_at` come from every demo request
    (DemoReadOnlyMiddleware), `active_seconds` from the browser's heartbeat,
    which only runs while the tab is visible and the visitor active."""

    token = models.ForeignKey(LimitedToken, on_delete=models.CASCADE, related_name="demo_sessions")
    session_key = models.CharField(max_length=32, unique=True)
    started_at = models.DateTimeField(default=timezone.now)
    last_seen_at = models.DateTimeField(default=timezone.now)
    last_heartbeat_at = models.DateTimeField(null=True, blank=True)
    active_seconds = models.IntegerField(default=0)
    requests = models.IntegerField(default=0)
    # The demo-link login and every renewal of the expired session.
    logins = models.IntegerField(default=1)
    # Page views per portal section, e.g. {"status": 3, "analyse": 1}.
    pages = models.JSONField(default=dict, blank=True)
    last_page = models.CharField(max_length=255, blank=True, default="")
    language = models.CharField(max_length=8, blank=True, default="")

    class Meta:
        ordering = ["-started_at"]

    def __str__(self):
        return f"Demo session {self.session_key[:8]} ({self.active_seconds}s active, {self.requests} requests)"


class ProgeoActivity(models.Model):
    """One usage event of a normal user's portal session (helper/activity.py):
    a login, a page view with the time it was visible, or a click on an
    element - only with ACTIVITY_TRACKING_ENABLED and the user's consent
    ("statistics"), never for staff. Kept in "default" next to the users and
    deleted after ACTIVITY_RETENTION_DAYS. No IP address, no user agent, no
    text from the page: `path` has its ids replaced (/location/:id/analyse),
    `target` is the clicked element's data-testid (or its tag name). Once per
    session a "client" event says what the portal was used with - `target`:
    "device|browser|language|screen", coarse classes the browser worked out
    itself ("Desktop Windows|Chrome|de-DE|1920x1080"), no versions."""

    class Kind(models.TextChoices):
        LOGIN = "login", "Login"
        PAGE = "page", "Page view"
        CLICK = "click", "Click"
        CLIENT = "client", "Client"

    id = models.BigAutoField(primary_key=True)
    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name="+")
    # Random id per browser tab session (frontend/src/activity/activityTracker.ts).
    session = models.CharField(max_length=64)
    kind = models.CharField(max_length=8, choices=Kind.choices)
    path = models.CharField(max_length=255)
    target = models.CharField(max_length=100, blank=True, default="")
    # Page views: how long the page was visible (hidden tab time left out).
    duration_ms = models.PositiveIntegerField(null=True, blank=True)
    created_at = models.DateTimeField(default=timezone.now, db_index=True)

    class Meta:
        ordering = ["-created_at", "-id"]
        verbose_name_plural = "Progeo activities"
        indexes = [
            models.Index(fields=["kind", "created_at"], name="progeo_activity_kind_created"),
            models.Index(fields=["user", "created_at"], name="progeo_activity_user_created"),
        ]

    def __str__(self):
        return f"{self.kind} {self.path} {self.target}".strip()


# ==============================================================================================

class UserModulePermissions(User):
    class Meta:
        proxy = True
        permissions = MODULE_PERMISSION_DEFINITIONS
