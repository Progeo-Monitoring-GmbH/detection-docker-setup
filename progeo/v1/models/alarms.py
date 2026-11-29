"""Alarms, the daily alarm reports and the escalations."""

import datetime

import auto_prefetch
from django.conf import settings
from django.contrib.auth.models import User
from django.db import models
from django.db.models.signals import post_save
from django.dispatch import receiver
from django.utils import timezone

from progeo.helper.json_encoder import LegacyJSONEncoder
from progeo.v1.models.accounts import Account
from progeo.v1.models.base import ProgeoModel
from progeo.v1.models.locations import ProgeoLocation
from progeo.v1.models.measurements import ProgeoMeasurement


class ProgeoAlarm(ProgeoModel, auto_prefetch.Model):
    class Status(models.IntegerChoices):
        NEU = 0, "neu"
        QUITTIERT = 1, "quittiert"
        STOERUNG = 2, "stoerung"
        GELOEST = 3, "geloest"

    class Severity(models.TextChoices):
        BEOBACHTEN = "beobachten", "Beobachten"
        ALARM = "alarm", "Alarm"
        KRITISCH = "kritisch", "Kritisch"

    # Same saturation point as SensorHeatmap2D.tsx/alarmHeatColor() on the
    # frontend: heat=1 (fully "kritisch") at 3x the alarm threshold.
    HEAT_FULL_MULTIPLIER = 3

    # A sensor that re-triggers within this gap after its previous alarm
    # normalized is still the same (flapping) episode, not a new event.
    EPISODE_GAP = datetime.timedelta(hours=1)

    # No database constraint: in the project databases ProgeoMeasurement is
    # partitioned by year (helper/project_db_partitions.py), and Postgres can
    # only reference a partitioned table by a key that includes the
    # partition column. Django still cascades the delete.
    measurement = models.ForeignKey(
        ProgeoMeasurement, on_delete=models.CASCADE, related_name='alarms', db_constraint=False
    )

    triggered_at = models.DateTimeField(null=True, blank=True)
    threshold = models.FloatField(null=True, blank=True)
    sensor_id = models.IntegerField(null=True, blank=True)
    max_value = models.FloatField(null=True, blank=True)
    # Sensors above the alarm threshold, as pairs of {"sensor_id": int,
    # "max_value": float}. Unlike `sensor_id`/`max_value` (single strongest
    # sensor), this keeps every over-threshold sensor of the alarm so the UI
    # can show which sensors triggered together.
    sensor_max_values = models.JSONField(default=list, blank=True, encoder=LegacyJSONEncoder)
    # Development of the alarm: one entry per evaluated measurement, so the
    # timeline can color-code the alarm's progress over time like the heatmap.
    # Each entry: {"ts": iso, "value": float, "sensor_id": int}
    max_values = models.JSONField(default=list, blank=True, encoder=LegacyJSONEncoder)

    evaluated_at = models.DateTimeField(null=True, blank=True)
    evaluated_by = models.ForeignKey(User, on_delete=models.SET_NULL, null=True, blank=True)

    still_active_at = models.DateTimeField(null=True, blank=True)
    normalized_at = models.DateTimeField(null=True, blank=True)

    status = models.IntegerField(choices=Status.choices, default=Status.NEU)

    def prolong_until_now(self):
        self.still_active_at = timezone.now()
        self.save()

    @property
    def peak_value(self):
        """
        Highest value ever recorded for this alarm: prefers the per-measurement
        development history (`max_values`), then the over-threshold sensor
        pairs (`sensor_max_values`), then falls back to the single `max_value`
        snapshot. Mirrors alarmPeakValue() in frontend/src/main/alarmUtils.ts.
        """
        def _numeric_values(entries, key):
            for entry in entries or []:
                value = entry.get(key) if isinstance(entry, dict) else None
                if isinstance(value, (int, float)):
                    yield value

        history_peak = max(_numeric_values(self.max_values, "value"), default=None)
        if history_peak is not None:
            return history_peak

        sensor_peak = max(_numeric_values(self.sensor_max_values, "max_value"), default=None)
        if sensor_peak is not None:
            return sensor_peak

        return self.max_value

    @property
    def severity(self):
        """4-tier severity derived from how far `peak_value` sits above the
        alarm threshold, on the same heat scale the heatmap coloring uses."""
        threshold = self.threshold if self.threshold and self.threshold > 0 else 100
        peak = self.peak_value or 0
        heat = min(1.0, max(0.0, peak / (threshold * self.HEAT_FULL_MULTIPLIER)))
        if heat < 0.35:
            return self.Severity.BEOBACHTEN
        if heat < 0.65:
            return self.Severity.ALARM
        return self.Severity.KRITISCH

    def __str__(self):
        _id = f"[{self.pk}] " if settings.DEBUG else ""
        if self.normalized_at:
            normalized = f"✅ NORMALIZED after {self.normalized_at - self.triggered_at}s" if self.triggered_at else "✅ NORMALIZED"
        else:
            normalized = "⚠️ STILL ACTIVE"

        if self.status == self.Status.NEU:
            status = "🔔 TRIGGERED"
        elif self.status == self.Status.QUITTIERT:
            status = "✅ OK"
        elif self.status == self.Status.STOERUNG:
            status = "⚠️ STOERUNG"
        elif self.status == self.Status.GELOEST:
            status = "🌤 GELOEST"
        else:
            status = f"UNKNOWN({self.status})"

        return (f"{_id} {normalized} | {status} - Measurement {self.measurement.id}, sensor-id: {self.sensor_id}, "
                f"Threshold: {self.threshold}, Max: {self.max_value}")


class AlarmDailyReport(ProgeoModel, auto_prefetch.Model):
    """Daily alarm report: aggregates the important alarm data of one day.

    One row per account + day, created by the `generate_daily_alarm_report`
    celery task. The JSON payloads bundle per-location and per-sensor counts,
    an hourly distribution and the top alarms of that day, so the report view
    can render graphs and comparisons without querying every alarm.
    """

    account = models.ForeignKey(Account, on_delete=models.CASCADE, null=True, blank=True)
    date = models.DateField(null=True, blank=True, db_index=True)

    # Totals
    total_count = models.IntegerField(default=0)
    active_count = models.IntegerField(default=0)
    normalized_count = models.IntegerField(default=0)
    acknowledged_count = models.IntegerField(default=0)
    stoppage_count = models.IntegerField(default=0)

    # Metrics
    avg_duration_seconds = models.FloatField(null=True, blank=True)
    max_value = models.FloatField(null=True, blank=True)
    peak_sensor_id = models.IntegerField(null=True, blank=True)
    max_value_at = models.DateTimeField(null=True, blank=True)

    # Connectivity of the account's projects (locations) on this day.
    # Per location: {"status": "online"|"disconnected"|"dead",
    #   "device_count": int, "measurement_count": int,
    #   "start_of_day_measurements": int, "end_of_day_measurements": int,
    #   "first_measurement_at": iso|null, "last_measurement_at": iso|null,
    #   "emailed_disconnect": bool}
    projects = models.JSONField(default=dict, blank=True, encoder=LegacyJSONEncoder)
    online_count = models.IntegerField(default=0)
    disconnected_count = models.IntegerField(default=0)
    dead_count = models.IntegerField(default=0)

    # Bundled payloads (kept as JSON for flexibility)
    # {location_id: {"name": str, "project_id": int, "count": int, "active": int}}
    locations = models.JSONField(default=dict, blank=True, encoder=LegacyJSONEncoder)
    # {sensor_id: {"count": int, "max_value": float}}
    sensors = models.JSONField(default=dict, blank=True, encoder=LegacyJSONEncoder)
    # [{"hour": 0..23, "count": int}, ...]
    hourly = models.JSONField(default=list, blank=True, encoder=LegacyJSONEncoder)
    # [{"id": int, "location_id": int, "location_name": str, "sensor_ids": [int],
    #   "max_value": float, "triggered_at": iso, "status": int, "active": bool}, ...]
    top_alarms = models.JSONField(default=list, blank=True, encoder=LegacyJSONEncoder)

    class Meta:
        unique_together = [("account", "date")]
        base_manager_name = "prefetch_manager"

    def __str__(self):
        return f"📊 {self.date} - {self.total_count} alarms"

    @property
    def is_complete(self):
        return self.total_count > 0


class ProgeoEscalation(models.Model):
    """A project in escalation - opened by a superuser on one of the
    project's locations, worked on by staff (assignee, status, comments) and
    finally closed. At most one escalation per project is open (project_id;
    the location for locations without one). Lives in "default" like the
    locations it points to. Every change is written to its protocol
    (ProgeoEscalationEntry) - escalations are closed, never deleted."""

    class Status(models.TextChoices):
        OPEN = "open", "Offen"
        IN_PROGRESS = "in_progress", "In Bearbeitung"
        WAITING = "waiting", "Wartet auf Rückmeldung"
        CLOSED = "closed", "Geschlossen"

    location = models.ForeignKey(ProgeoLocation, on_delete=models.CASCADE, related_name="escalations")
    # The location's project at creation - "one open escalation per project"
    # spans all locations of the project.
    project_id = models.IntegerField(null=True, blank=True, db_index=True)
    title = models.CharField(max_length=200)
    status = models.CharField(max_length=16, choices=Status.choices, default=Status.OPEN, db_index=True)
    assigned_to = models.ForeignKey(User, on_delete=models.SET_NULL, null=True, blank=True, related_name="+")
    created_by = models.ForeignKey(User, on_delete=models.SET_NULL, null=True, blank=True, related_name="+")
    created = models.DateTimeField(default=timezone.now)
    updated = models.DateTimeField(default=timezone.now)
    closed_at = models.DateTimeField(null=True, blank=True)
    closed_by = models.ForeignKey(User, on_delete=models.SET_NULL, null=True, blank=True, related_name="+")
    # The status page as the creator saw it (escalation_viewset.clean_view_state):
    # {view, range, step, at, sensor, sensors, profile} - the escalation's quick
    # link opens it like that. None: created without one.
    view_state = models.JSONField(null=True, blank=True)

    class Meta:
        ordering = ["-created"]
        constraints = [
            models.UniqueConstraint(
                fields=["project_id"], condition=~models.Q(status="closed"),
                name="progeo_escalation_one_open_per_project",
            ),
            models.UniqueConstraint(
                fields=["location"], condition=~models.Q(status="closed"),
                name="progeo_escalation_one_open_per_location",
            ),
        ]

    def __str__(self):
        return f"🚨 {self.project_id or 'XXXX'} - {self.title} ({self.status})"

    @property
    def is_open(self):
        return self.status != self.Status.CLOSED


class ProgeoEscalationEntry(models.Model):
    """One line of an escalation's protocol: a comment of a staff user, or a
    change (creation, status, assignment, closing) - with the message given
    along with it. Written only, never changed."""

    class Kind(models.TextChoices):
        CREATED = "created", "Erstellt"
        COMMENT = "comment", "Kommentar"
        STATUS = "status", "Status"
        ASSIGNED = "assigned", "Zuweisung"
        CLOSED = "closed", "Geschlossen"

    escalation = models.ForeignKey(ProgeoEscalation, on_delete=models.CASCADE, related_name="entries")
    kind = models.CharField(max_length=16, choices=Kind.choices, default=Kind.COMMENT)
    author = models.ForeignKey(User, on_delete=models.SET_NULL, null=True, blank=True, related_name="+")
    text = models.TextField(blank=True, default="")
    # The change: {"from": ..., "to": ...} - status values or user ids.
    data = models.JSONField(default=dict, blank=True)
    created = models.DateTimeField(default=timezone.now)

    class Meta:
        ordering = ["created", "id"]

    def __str__(self):
        return f"🚨 #{self.escalation_id} {self.kind}: {self.text[:40]}"


@receiver(post_save, sender=ProgeoAlarm)
def _flag_active_alarm(sender, instance, using, **kwargs):
    # check_existing_alarms visits only the databases with active alarms
    # between its hourly sweeps (helper/alarm_check.flag_active_alarm).
    if instance.normalized_at is None:
        from progeo.helper.alarm_check import flag_active_alarm

        flag_active_alarm(using)
