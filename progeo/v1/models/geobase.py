"""What the legacy GeobaseWEB endpoints received (progeo/v1/legacy/geobase):
one row per request - replaces the PHP's logcatch.txt, loglive_<st>.txt,
logwdog.txt and datelog.txt. Lives in "default" only."""

from django.db import models
from django.utils import timezone


class GeobaseEvent(models.Model):
    class Kind(models.TextChoices):
        UPLOAD = "upload", "upload"            # catch.php accepted a file (detail.stored: where, None = dropped)
        REJECTED = "rejected", "rejected"      # catch.php refused it (type, size, no file)
        LIVE = "live", "live"                  # live_<st>.php?E0=... (hourly status)
        ACK = "ack", "ack"                     # ack_<st>.php (automatic measurement starts)
        EXEC = "exec", "exec"                  # exec_<st>.php (database mailed)
        WDOG = "wdog", "wdog"                  # wdog.php
        REPLY = "reply", "reply"               # stabi reply.php (message mailed)
        CONFIG = "config", "config"            # a config file was fetched
        IMPORT = "import", "import"            # an upload was imported into measurements
        ERROR = "error", "error"               # something failed (detail.reason)

    site = models.CharField(max_length=20)
    station = models.CharField(max_length=10, blank=True, default="")
    kind = models.CharField(max_length=10, choices=Kind.choices)
    # File name (catch.php) or the E0 status (live_<st>.php).
    name = models.CharField(max_length=255, blank=True, default="")
    remote_ip = models.GenericIPAddressField(null=True, blank=True)
    detail = models.JSONField(default=dict, blank=True)
    created = models.DateTimeField(default=timezone.now, db_index=True)

    class Meta:
        indexes = [models.Index(fields=["site", "kind", "-created"], name="geobase_event_site_kind")]

    def __str__(self):
        return f"{self.created:%Y-%m-%d %H:%M:%S} {self.site}/{self.station or '-'} {self.kind} {self.name}"
