"""Mails and outbound messages, bounces and the staged notification cases."""

import auto_prefetch
from django.conf import settings
from django.db import models
from django.utils import timezone

from progeo.v1.models.base import KEY_LEN, ProgeoModel
from progeo.v1.models.locations import ProgeoLocation


class EMail(ProgeoModel, auto_prefetch.Model):
    # Optional link to the location (project) this mail belongs to, e.g. a
    # disconnect notification for that project. Kept nullable so generic
    # system mails can be stored without a location.
    location = models.ForeignKey(
        ProgeoLocation,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="emails",
    )
    raw_hash = models.CharField(max_length=KEY_LEN, null=False, unique=True)
    created = models.DateTimeField(auto_now_add=True)
    sent_to = models.TextField(null=False)
    subject = models.CharField(null=True, blank=True, max_length=255)
    message = models.TextField(null=False)
    files = models.TextField(null=False)
    # Send outcome: True = delivered, False = skipped/failed (kept for the log).
    sent = models.BooleanField(default=False)
    # Not sent on purpose: the location's notifications are disabled
    # (ProgeoLocation.notifications_disabled) - created, but held back.
    withheld = models.BooleanField(default=False)
    # Human-readable reason when the mail could not be sent (SMTP missing,
    # connection error, no recipient, ...).
    error = models.TextField(null=True, blank=True)

    def __str__(self):
        _id = f"[{self.pk}] " if settings.DEBUG else ""
        status = "✅" if self.sent else "⚠️"
        return (f"{_id} {status} 📧 {self.created.strftime('%d.%m.%y %H:%M')} => {self.sent_to[:50]}, "
                f"Length={len(self.message)}, Files={self.files}")


class OutboundMessage(models.Model):
    """Central log of every outbound mail/SMS/messenger message, one row per
    original recipient (helper/outbound.py). Lives in "default" only - unlike
    EMail, which sits in the project databases and is de-duplicated by
    content - so the rate limiter can count from it and bounces can be matched
    by Message-ID. SMS and messenger messages are logged only here (the
    location's Benachrichtigungen timeline reads them by location_id)."""

    class Channel(models.TextChoices):
        MAIL = "mail", "E-Mail"
        SMS = "sms", "SMS"
        # Signal / WhatsApp / Matrix - one limit for all of them.
        MESSENGER = "messenger", "Messenger"

    class Status(models.TextChoices):
        SENT = "sent", "Versendet"
        # The location's notifications are disabled: logged, never sent.
        WITHHELD = "withheld", "Zurückgehalten (Objekt-Benachrichtigungen aus)"
        # Old rows only: the removed MAIL_TEST_MODE delivered to a test address.
        REDIRECTED = "redirected", "Umgeleitet (Testmodus)"
        # SMS_DRY_RUN / MESSENGER_DRY_RUN: logged, never handed to the gateway.
        DRY_RUN = "dry_run", "Nicht versendet (Testmodus)"
        RATE_LIMITED = "rate_limited", "Limit erreicht"
        SUPPRESSED = "suppressed", "Adresse gesperrt (Bounce)"
        # Circuit breaker tripped / too many recipients in one call.
        BLOCKED = "blocked", "Blockiert"
        FAILED = "failed", "Fehlgeschlagen"
        BOUNCED = "bounced", "Unzustellbar"

    # Statuses that count against the limits: everything that was (or in the
    # test modes would have been) handed to the gateway.
    COUNTED_STATUSES = (Status.SENT, Status.REDIRECTED, Status.DRY_RUN, Status.FAILED, Status.BOUNCED)

    channel = models.CharField(max_length=16, choices=Channel.choices)
    status = models.CharField(max_length=16, choices=Status.choices)
    created = models.DateTimeField(default=timezone.now)
    # Normalized original recipient (lowercase mail / phone number).
    recipient = models.CharField(max_length=255)
    # Where it really went (old rows: the test address of the removed MAIL_TEST_MODE).
    actual_recipient = models.CharField(max_length=255, blank=True, default="")
    # alarm, timeout, test, login_link, invite, access_request, system, ...
    category = models.CharField(max_length=32, blank=True, default="system")
    subject = models.CharField(max_length=255, blank=True, default="")
    message_id = models.CharField(max_length=255, blank=True, default="", db_index=True)
    # Location ids are global (ProgeoLocation is mirrored), no FK across databases.
    location_id = models.IntegerField(null=True, blank=True)
    error = models.TextField(null=True, blank=True)
    bounced_at = models.DateTimeField(null=True, blank=True)
    bounce_reason = models.TextField(null=True, blank=True)
    # The NotificationCase the message belongs to - a bounce reaches the case.
    case_id = models.IntegerField(null=True, blank=True, db_index=True)

    class Meta:
        ordering = ["-created"]
        indexes = [
            models.Index(fields=["channel", "recipient", "created"], name="progeo_outb_channel_1f0c4e_idx"),
            models.Index(fields=["channel", "created"], name="progeo_outb_channel_8a2d17_idx"),
            models.Index(fields=["category", "location_id", "created"], name="progeo_outb_categor_5b9e30_idx"),
        ]

    def __str__(self):
        return f"{'📧' if self.channel == self.Channel.MAIL else '📱'} {self.status} {self.created:%d.%m.%y %H:%M} => {self.recipient}"


class EmailSuppression(models.Model):
    """Address that bounced (hard, or soft too often): nothing is sent there
    any more until staff remove the row (helper/bounces.py)."""

    address = models.CharField(max_length=255, unique=True)
    reason = models.TextField(blank=True, default="")
    # Soft bounces in a row; SOFT_LIMIT of them suppress the address.
    soft_bounces = models.IntegerField(default=0)
    hard = models.BooleanField(default=False)
    active = models.BooleanField(default=False)
    created = models.DateTimeField(default=timezone.now)
    last_bounce_at = models.DateTimeField(null=True, blank=True)

    SOFT_LIMIT = 3

    def __str__(self):
        return f"🚫 {self.address} ({'active' if self.active else 'watching'})"


class NotificationCase(models.Model):
    """One problem of one location the subscribers are told about in stages
    (helper/notification_cases.py, docs/notifications.md): "offline" (devices
    stopped sending) or "alarm" (unacknowledged alarms). Lives in "default"
    like OutboundMessage, so the monitoring needs no project database. At
    most one open case per location and kind; closed cases stay (history)."""

    class Kind(models.TextChoices):
        OFFLINE = "offline", "Offline"
        ALARM = "alarm", "Alarm"

    class State(models.TextChoices):
        OPEN = "open", "Offen"
        RESOLVED = "resolved", "Erledigt"

    class Resolution(models.TextChoices):
        BACK_ONLINE = "back_online", "Wieder online"
        ACKNOWLEDGED = "acknowledged", "Quittiert"
        ALARMS_GONE = "alarms_gone", "Alarme entfernt"
        MANUAL = "manual", "Manuell geschlossen"

    kind = models.CharField(max_length=16, choices=Kind.choices)
    state = models.CharField(max_length=16, choices=State.choices, default=State.OPEN, db_index=True)
    # Database holding the location's devices/alarms/access rows (project
    # database with the split on). Location ids are global, no FK.
    db = models.CharField(max_length=100, default="default")
    location_id = models.IntegerField(db_index=True)
    project_id = models.IntegerField(null=True, blank=True)
    location_name = models.CharField(max_length=255, blank=True, default="")
    # 0 = detected, nothing sent yet; then the stage last sent.
    stage = models.IntegerField(default=0)
    opened_at = models.DateTimeField(default=timezone.now)
    last_contact_at = models.DateTimeField(null=True, blank=True)
    next_contact_at = models.DateTimeField(null=True, blank=True, db_index=True)
    # Offline: {device_id: {"label", "last_seen" (iso), "back_since" (iso|None)}}.
    devices = models.JSONField(default=dict, blank=True)
    # Alarm: ids of the alarms (in `db`) the case reports.
    alarm_ids = models.JSONField(default=list, blank=True)
    # Addresses that got a stage mail - the "wieder online" mail goes to them only.
    notified = models.JSONField(default=list, blank=True)
    # Offline: since when every device of the case is back (stability wait).
    back_since = models.DateTimeField(null=True, blank=True)
    # No mails until then (staff mute; the baseline of the first run: far future).
    muted_until = models.DateTimeField(null=True, blank=True)
    # The last stage reached nobody (no recipient, all suppressed/bounced).
    unreachable_since = models.DateTimeField(null=True, blank=True)
    # Noticed via the mail link (offline: does not stop the reminders).
    acknowledged_at = models.DateTimeField(null=True, blank=True)
    acknowledged_by_id = models.IntegerField(null=True, blank=True)
    acknowledged_via = models.CharField(max_length=16, blank=True, default="")
    escalation_id = models.IntegerField(null=True, blank=True)
    resolved_at = models.DateTimeField(null=True, blank=True)
    resolution = models.CharField(max_length=16, choices=Resolution.choices, blank=True, default="")
    # Offline: the "wieder online" mail is due (sent inside the window) / was sent.
    online_mail_due = models.BooleanField(default=False)
    online_mail_sent_at = models.DateTimeField(null=True, blank=True)
    updated = models.DateTimeField(default=timezone.now)

    class Meta:
        ordering = ["-opened_at"]
        constraints = [
            models.UniqueConstraint(
                fields=["kind", "db", "location_id"], condition=models.Q(state="open"),
                name="progeo_notifcase_one_open",
            ),
        ]
        indexes = [
            models.Index(fields=["kind", "db", "location_id", "resolved_at"], name="progeo_notifcase_reopen"),
        ]

    def __str__(self):
        return f"🔔 {self.kind} {self.project_id or self.location_id} stage {self.stage} ({self.state})"

    @property
    def is_open(self):
        return self.state == self.State.OPEN


class NotificationCaseEvent(models.Model):
    """Protocol of a NotificationCase - written only, never changed."""

    class Kind(models.TextChoices):
        OPENED = "opened", "Erkannt"
        REOPENED = "reopened", "Wieder geöffnet"
        DEVICES = "devices", "Geräte geändert"
        ALARMS = "alarms", "Alarme hinzugekommen"
        STAGE = "stage", "Stufe versendet"
        ESCALATED = "escalated", "Eskaliert"
        UNREACHABLE = "unreachable", "Niemand erreicht"
        BOUNCE = "bounce", "Unzustellbar"
        ACKNOWLEDGED = "acknowledged", "Kenntnisnahme"
        UNSUBSCRIBED = "unsubscribed", "Abgemeldet"
        MUTED = "muted", "Stumm geschaltet"
        UNMUTED = "unmuted", "Stummschaltung aufgehoben"
        ONLINE_MAIL = "online_mail", "Wieder-online-Mail"
        RESOLVED = "resolved", "Erledigt"
        # Staff switched the location's notifications on/off.
        SWITCHED = "switched", "Objekt-Benachrichtigungen geschaltet"

    case = models.ForeignKey(NotificationCase, on_delete=models.CASCADE, related_name="events")
    kind = models.CharField(max_length=16, choices=Kind.choices)
    created = models.DateTimeField(default=timezone.now)
    text = models.TextField(blank=True, default="")
    data = models.JSONField(default=dict, blank=True)
    # Staff user (mute, manual close) - links of the mails have no login.
    author_id = models.IntegerField(null=True, blank=True)

    class Meta:
        ordering = ["created", "id"]

    def __str__(self):
        return f"🔔 #{self.case_id} {self.kind}: {self.text[:40]}"


class NotificationToken(models.Model):
    """The acknowledge/unsubscribe link of one recipient in one mail of a
    case. Only the SHA-256 of the token is stored - the token itself exists
    only in the mail. Valid NOTIFY_LINK_DAYS, also after the case closed
    (the page then says so)."""

    token_hash = models.CharField(max_length=64, unique=True)
    case = models.ForeignKey(NotificationCase, on_delete=models.CASCADE, related_name="tokens")
    # The subscriber (ProgeoAccess user); None for the location's contact mail.
    user_id = models.IntegerField(null=True, blank=True)
    address = models.CharField(max_length=255)
    created = models.DateTimeField(default=timezone.now)
    expires_at = models.DateTimeField()
    acknowledged_at = models.DateTimeField(null=True, blank=True)
    unsubscribed_at = models.DateTimeField(null=True, blank=True)

    def __str__(self):
        return f"🔗 case {self.case_id} -> {self.address}"


class NotificationOptOut(models.Model):
    """Someone unsubscribed from a kind of notification of a location (mail
    link). Proof of the unsubscribe for everybody; for addresses without a
    ProgeoAccess subscription (the location's contact mail, the Objektleitung
    in escalation stages) it is also what keeps them off the list -
    subscribers lose the type bit of their ProgeoAccess row instead."""

    address = models.CharField(max_length=255)
    location_id = models.IntegerField()
    kind = models.CharField(max_length=16, choices=NotificationCase.Kind.choices)
    user_id = models.IntegerField(null=True, blank=True)
    created = models.DateTimeField(default=timezone.now)
    # "link", "one_click" (List-Unsubscribe-Post of the mail client)
    via = models.CharField(max_length=16, blank=True, default="")

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["address", "location_id", "kind"], name="progeo_notif_optout_unique"),
        ]

    def __str__(self):
        return f"🚫 {self.address} {self.kind} @ {self.location_id}"
