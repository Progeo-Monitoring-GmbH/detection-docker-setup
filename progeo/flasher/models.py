"""The models of the LUA Flasher module (docs/specs/lua_flasher.md) - in "default"
only (progeo/router.py).

- RouterRecord: a Teltonika router the app set up, keyed by its serial
  number; the fields of the app's RouterStore.json, unknown ones in `extra`.
- RouterCredentials: its credentials, one encrypted row per version - never
  changed, never deleted (an old version may be the only way back in).
- RouterReport, RouterBackup: installation reports and the router's own
  backup (sysupgrade archive, encrypted), unique by (router, created). A
  report keeps its JSON as sent plus the values read from it (reports.py).
- FlasherProfile, FlasherProfileVersion: a device's configuration (LUA
  device_config.lua as JSON, M5 config.py as text); the content of every
  version encrypted in FlasherProfileVersion, the profile row keeps what is
  needed to list and filter (device hash, project number, version).
- FlasherAssignment: a profile or a router a staff member assigned to one
  user - the app loads them (GET assigned/), also beyond the user's locations.
- FlasherPhoto: a photo of an installation the app took, for a router and/or
  a device profile - the file under MEDIA_ROOT (staff only, /media/).
- FlasherAudit: who wrote what and who was handed credentials - never values.
"""

import uuid

from django.contrib.auth.models import User
from django.db import models
from django.db.models.signals import post_delete
from django.dispatch import receiver


class RouterRecord(models.Model):
    serial = models.CharField(max_length=32, unique=True)
    model = models.CharField(max_length=255, null=True, blank=True)
    product_code = models.CharField(max_length=255, null=True, blank=True)
    imei = models.CharField(max_length=255, null=True, blank=True)
    mac = models.CharField(max_length=255, null=True, blank=True)
    batch = models.CharField(max_length=255, null=True, blank=True)
    firmware = models.CharField(max_length=255, null=True, blank=True)
    cert_fingerprint = models.CharField(max_length=255, null=True, blank=True)
    username = models.CharField(max_length=255, null=True, blank=True)
    # {"ssid", "lan_ip", ...} - without keys (the app removes them, and so does
    # routers.clean_record).
    access = models.JSONField(null=True, blank=True)
    pending_access = models.JSONField(null=True, blank=True)
    factory_access = models.JSONField(null=True, blank=True)
    # Any JSON scalar - the templates are parked in the app (DRAFT.md 4).
    template_id = models.JSONField(null=True, blank=True)
    template_version = models.JSONField(null=True, blank=True)
    overrides = models.JSONField(null=True, blank=True)
    # As the app sent it (ISO time with offset) - handed back unchanged.
    last_seen = models.CharField(max_length=64, null=True, blank=True)
    note = models.TextField(null=True, blank=True)
    # Fields the server does not know (yet): stored and handed back.
    extra = models.JSONField(default=dict, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True, db_index=True)
    updated_by = models.ForeignKey(User, on_delete=models.SET_NULL, null=True, blank=True, related_name="+")

    class Meta:
        verbose_name = "router"
        ordering = ("-updated_at",)

    def __str__(self):
        return f"{self.serial} ({self.model or '?'})"


class RouterCredentials(models.Model):
    """One version of a router's credentials (POST .../credentials/). Append
    only: a new row when the content differs from the newest one."""

    router = models.ForeignKey(RouterRecord, on_delete=models.PROTECT, related_name="credentials")
    version = models.PositiveIntegerField()
    # crypto.encrypt_json of the whole body (username, password, pending_password, ...).
    secret = models.TextField()
    # The fields that differ from the version before (names only).
    changed_fields = models.JSONField(default=list, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    created_by = models.ForeignKey(User, on_delete=models.SET_NULL, null=True, blank=True, related_name="+")

    class Meta:
        verbose_name = "router credentials version"
        verbose_name_plural = "router credentials versions"
        ordering = ("router", "-version")
        constraints = [
            models.UniqueConstraint(fields=["router", "version"], name="flasher_credentials_version_unique"),
        ]

    def __str__(self):
        return f"{self.router.serial} v{self.version}"


class Rating(models.TextChoices):
    """A modem's quality and a Wi-Fi measurement's rating, as the app sends them."""

    EXCELLENT = "excellent", "sehr gut"
    GOOD = "good", "gut"
    FAIR = "fair", "mäßig"
    POOR = "poor", "schlecht"
    NONE = "none", "keine"


class RouterReport(models.Model):
    """An installation report (RouterController.sendReport), as the app sent it
    (`data`, the source of truth) - and the values read from it to list,
    filter and sort by (reports.extract, filled when it is stored)."""

    router = models.ForeignKey(RouterRecord, on_delete=models.CASCADE, related_name="reports")
    created = models.DateTimeField()
    # The app's "created" as it sent it.
    created_text = models.CharField(max_length=64)
    data = models.JSONField()
    received_at = models.DateTimeField(auto_now_add=True)
    received_by = models.ForeignKey(User, on_delete=models.SET_NULL, null=True, blank=True, related_name="+")

    # Read from `data` (reports.COLUMNS) - None where the report has no value.
    firmware = models.CharField("Firmware", max_length=255, null=True, blank=True)
    # The best modem (quality), the first of equals.
    mobile_operator = models.CharField("Netzbetreiber", max_length=255, null=True, blank=True)
    mobile_technology = models.CharField("Mobilfunk-Technik", max_length=32, null=True, blank=True)
    mobile_band = models.CharField("Band", max_length=32, null=True, blank=True)
    mobile_rsrp = models.FloatField("RSRP (dBm)", null=True, blank=True)
    mobile_sinr = models.FloatField("SINR (dB)", null=True, blank=True)
    mobile_quality = models.CharField("Mobilfunk", max_length=16, choices=Rating.choices, null=True, blank=True,
                                      db_index=True)
    # wifi_measurement.summary of the app's Wi-Fi measurement.
    wifi_rating = models.CharField("WLAN", max_length=16, choices=Rating.choices, null=True, blank=True,
                                   db_index=True)
    wifi_rssi_median_dbm = models.FloatField("RSSI Median (dBm)", null=True, blank=True)
    wifi_rssi_min_dbm = models.FloatField("RSSI Minimum (dBm)", null=True, blank=True)
    wifi_rtt_median_ms = models.FloatField("RTT Median (ms)", null=True, blank=True)
    wifi_rtt_p95_ms = models.FloatField("RTT p95 (ms)", null=True, blank=True)
    wifi_loss_pct = models.FloatField("Paketverlust (%)", null=True, blank=True)
    wifi_duration_s = models.FloatField("Messdauer (s)", null=True, blank=True)
    wifi_points = models.PositiveIntegerField("Messpunkte", null=True, blank=True)
    # What was wrong with wifi_measurement (field names, no values).
    wifi_problem = models.CharField("Fehler in der WLAN-Messung", max_length=255, null=True, blank=True)

    class Meta:
        verbose_name = "router report"
        ordering = ("-created",)
        constraints = [
            models.UniqueConstraint(fields=["router", "created"], name="flasher_report_unique"),
        ]

    def __str__(self):
        return f"{self.router.serial} {self.created_text}"


class RouterBackup(models.Model):
    """A RutOS backup (sysupgrade archive) - it holds WiFi keys and password
    hashes, so its content is encrypted (crypto.encrypt_bytes)."""

    router = models.ForeignKey(RouterRecord, on_delete=models.CASCADE, related_name="backups")
    created = models.DateTimeField()
    created_text = models.CharField(max_length=64)
    file_name = models.CharField(max_length=255)
    size = models.PositiveIntegerField()
    sha256 = models.CharField(max_length=64)
    content = models.TextField()
    received_at = models.DateTimeField(auto_now_add=True)
    received_by = models.ForeignKey(User, on_delete=models.SET_NULL, null=True, blank=True, related_name="+")

    class Meta:
        verbose_name = "router backup"
        ordering = ("-created",)
        constraints = [
            models.UniqueConstraint(fields=["router", "created"], name="flasher_backup_unique"),
        ]

    def __str__(self):
        return f"{self.router.serial} {self.file_name}"


class FlasherProfile(models.Model):
    """A device profile. Its content (config / config_py) is the newest
    FlasherProfileVersion's - version == the profile's version."""

    class Kind(models.TextChoices):
        LUA = "lua", "LUA (microBOX)"
        M5 = "m5", "M5Stack"
        # The Rx tester on the Waveshare ESP32-S3-Touch-LCD-3.49 (repo ESP32S3_LCD349_Rx).
        LCD349 = "lcd349", "ESP32-S3 LCD 3.49 (Rx)"

    # The UUID the app gives it.
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    kind = models.CharField(max_length=8, choices=Kind.choices)
    name = models.CharField(max_length=255)
    # Read from the configuration (not secret) - to filter and check access.
    device_hash = models.CharField(max_length=64, null=True, blank=True, db_index=True)
    project_id = models.CharField(max_length=32, db_index=True)
    # As the app sent it.
    board_read_at = models.JSONField(null=True, blank=True)
    version = models.PositiveIntegerField(default=0)
    deleted_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(db_index=True)
    updated_by = models.ForeignKey(User, on_delete=models.SET_NULL, null=True, blank=True, related_name="+")

    class Meta:
        verbose_name = "device profile"
        ordering = ("-updated_at",)

    def __str__(self):
        return f"{self.name} ({self.kind}, v{self.version})"


class FlasherProfileVersion(models.Model):
    """One version of a profile: append only (a deletion is a version too)."""

    profile = models.ForeignKey(FlasherProfile, on_delete=models.PROTECT, related_name="versions")
    version = models.PositiveIntegerField()
    kind = models.CharField(max_length=8, choices=FlasherProfile.Kind.choices)
    name = models.CharField(max_length=255)
    device_hash = models.CharField(max_length=64, null=True, blank=True)
    project_id = models.CharField(max_length=32)
    board_read_at = models.JSONField(null=True, blank=True)
    # crypto.encrypt_json({"config": ..., "config_py": ...}).
    content = models.TextField()
    deleted = models.BooleanField(default=False)
    created_at = models.DateTimeField(auto_now_add=True)
    created_by = models.ForeignKey(User, on_delete=models.SET_NULL, null=True, blank=True, related_name="+")

    class Meta:
        verbose_name = "device profile version"
        ordering = ("profile", "-version")
        constraints = [
            models.UniqueConstraint(fields=["profile", "version"], name="flasher_profile_version_unique"),
        ]

    def __str__(self):
        return f"{self.name} v{self.version}{' (gelöscht)' if self.deleted else ''}"


class FlasherAssignment(models.Model):
    """A profile OR a router assigned to one user by staff (/staff/flasher/).
    The user's app loads what is assigned to it (GET assigned/) - a profile
    also outside the user's locations, a router with its credentials only
    when `include_credentials` (else module_routers_credentials decides)."""

    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name="flasher_assignments")
    profile = models.ForeignKey(FlasherProfile, on_delete=models.CASCADE, null=True, blank=True,
                                related_name="assignments")
    router = models.ForeignKey(RouterRecord, on_delete=models.CASCADE, null=True, blank=True,
                               related_name="assignments")
    # Routers only: the user's app gets the newest credentials too.
    include_credentials = models.BooleanField(default=False)
    assigned_at = models.DateTimeField(auto_now_add=True)
    assigned_by = models.ForeignKey(User, on_delete=models.SET_NULL, null=True, blank=True, related_name="+")

    class Meta:
        verbose_name = "assignment"
        ordering = ("user", "-assigned_at")
        constraints = [
            models.CheckConstraint(
                condition=(models.Q(profile__isnull=False, router__isnull=True)
                           | models.Q(profile__isnull=True, router__isnull=False)),
                name="flasher_assignment_profile_xor_router",
            ),
            models.UniqueConstraint(fields=["user", "profile"], condition=models.Q(profile__isnull=False),
                                    name="flasher_assignment_profile_unique"),
            models.UniqueConstraint(fields=["user", "router"], condition=models.Q(router__isnull=False),
                                    name="flasher_assignment_router_unique"),
        ]

    def __str__(self):
        target = self.profile.name if self.profile_id else self.router.serial
        return f"{self.user.username}: {target}"


def photo_path(photo, file_name):
    """media/flasher/photos/<year>/<month>/<id>.<ext> - the month it arrived."""
    from django.utils import timezone

    extension = file_name.rsplit(".", 1)[-1].lower() if "." in file_name else "jpg"
    return f"flasher/photos/{timezone.now():%Y/%m}/{photo.pk}.{extension}"


class FlasherPhoto(models.Model):
    """A photo the app took (photos.py): of a router (serial) and/or of a
    device profile (the app's profile id - the profile may exist only on the
    phone, so no foreign key - with its device hash and name at the time).
    The id is the app's: a repeated upload is stored once."""

    id = models.UUIDField(primary_key=True, editable=False)
    router = models.ForeignKey(RouterRecord, on_delete=models.SET_NULL, null=True, blank=True,
                               related_name="photos")
    serial = models.CharField("Seriennummer", max_length=32, null=True, blank=True, db_index=True)
    profile_id = models.UUIDField("Profil-ID", null=True, blank=True, db_index=True)
    device_hash = models.CharField("Device-Hash", max_length=64, null=True, blank=True, db_index=True)
    profile_name = models.CharField("Profil", max_length=255, null=True, blank=True)
    caption = models.TextField("Beschreibung", blank=True, default="")
    taken_at = models.DateTimeField("Aufgenommen")
    # The app's "taken_at" as it sent it.
    taken_at_text = models.CharField(max_length=64)
    image = models.FileField("Bild", upload_to=photo_path, max_length=255)
    content_type = models.CharField(max_length=32)
    size = models.PositiveIntegerField("Größe (Bytes)")
    width = models.PositiveIntegerField("Breite")
    height = models.PositiveIntegerField("Höhe")
    sha256 = models.CharField(max_length=64)
    received_at = models.DateTimeField("Empfangen", auto_now_add=True)
    received_by = models.ForeignKey(User, on_delete=models.SET_NULL, null=True, blank=True, related_name="+")

    class Meta:
        verbose_name = "photo"
        ordering = ("-taken_at",)

    def __str__(self):
        subject = self.serial or self.profile_name or self.device_hash or str(self.pk)
        return f"{subject} {self.taken_at_text}"


@receiver(post_delete, sender=FlasherPhoto)
def _delete_photo_file(sender, instance, **kwargs):
    """A deleted photo takes its file along (admin, queryset delete)."""
    if instance.image:
        instance.image.delete(save=False)


class FlasherAudit(models.Model):
    """Who did what: every write, every time credentials (or a profile, a
    backup) were handed out - the subject, never a value."""

    class Action(models.TextChoices):
        ROUTER_SAVED = "router_saved", "Router gespeichert"
        CREDENTIALS_STORED = "credentials_stored", "Zugangsdaten gespeichert"
        CREDENTIALS_READ = "credentials_read", "Zugangsdaten ausgeliefert"
        CREDENTIALS_REVEALED = "credentials_revealed", "Zugangsdaten im Admin angezeigt"
        REPORT_STORED = "report_stored", "Bericht gespeichert"
        BACKUP_STORED = "backup_stored", "Sicherung gespeichert"
        BACKUP_DOWNLOADED = "backup_downloaded", "Sicherung heruntergeladen"
        PROFILE_SAVED = "profile_saved", "Profil gespeichert"
        PROFILE_DELETED = "profile_deleted", "Profil gelöscht"
        PROFILE_READ = "profile_read", "Profil ausgeliefert"
        PROFILE_REVEALED = "profile_revealed", "Profil im Admin angezeigt"
        ASSIGNMENT_ADDED = "assignment_added", "Zuweisung angelegt"
        ASSIGNMENT_REMOVED = "assignment_removed", "Zuweisung entfernt"
        PHOTO_STORED = "photo_stored", "Foto gespeichert"
        PHOTO_DELETED = "photo_deleted", "Foto gelöscht"

    at = models.DateTimeField(auto_now_add=True, db_index=True)
    user = models.ForeignKey(User, on_delete=models.SET_NULL, null=True, blank=True, related_name="+")
    # Kept when the user is deleted.
    username = models.CharField(max_length=150, blank=True, default="")
    action = models.CharField(max_length=32, choices=Action.choices)
    serial = models.CharField(max_length=32, null=True, blank=True, db_index=True)
    profile_id = models.UUIDField(null=True, blank=True, db_index=True)
    # Version numbers, changed field names, counts - no values.
    detail = models.JSONField(default=dict, blank=True)

    class Meta:
        verbose_name = "audit entry"
        verbose_name_plural = "audit entries"
        ordering = ("-at",)

    def __str__(self):
        return f"{self.at:%Y-%m-%d %H:%M} {self.username} {self.action}"
