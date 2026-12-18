"""Measure events: disturbances vs. leaks found in the measurement series of a
device (helper/measure_events), the staff ratings of them, and the index in
"default" that lists them across projects.

Scan, Event and Review live in the project database (project_dbs.project_models);
the Index lives in "default" and holds no foreign key to a project model."""

from django.conf import settings
from django.contrib.auth.models import User
from django.contrib.postgres.fields import ArrayField
from django.contrib.postgres.indexes import GinIndex
from django.db import models

from progeo.helper.measure_events.params import CLASSES
from progeo.v1.models.devices import ProgeoDevice
from progeo.v1.models.locations import ProgeoLocation

CLASS_CHOICES = [(klass, klass) for klass in CLASSES]


class EventOrigin(models.TextChoices):
    """Where an event comes from: found by a search run, a region a reviewer
    marked by hand (store.create_manual_event), or a heatmap maximum that
    stood out (store.save_heatmap_event, helper/heatmap_peak_events.py) - a
    search run never changes or deletes one that it didn't find itself."""

    DETECTED = "detected", "detected"
    MANUAL = "manual", "manual"
    HEATMAP = "heatmap", "heatmap"


class ProgeoMeasureEventScan(models.Model):
    """One search run of the detector over a device (or a project) and period."""

    class Status(models.TextChoices):
        RUNNING = "running", "running"
        DONE = "done", "done"
        FAILED = "failed", "failed"

    project_id = models.IntegerField(null=True, blank=True)
    device = models.ForeignKey(ProgeoDevice, on_delete=models.CASCADE, null=True, blank=True, related_name="+")
    period_from = models.DateTimeField(null=True, blank=True)
    period_to = models.DateTimeField(null=True, blank=True)
    detector_version = models.CharField(max_length=32)
    params = models.JSONField(default=dict)
    status = models.CharField(max_length=16, choices=Status.choices, default=Status.RUNNING)
    stats = models.JSONField(default=dict)
    started_at = models.DateTimeField(auto_now_add=True)
    finished_at = models.DateTimeField(null=True, blank=True)
    # Users are mirrored into every project database (project_dbs.mirrored_models).
    created_by = models.ForeignKey(User, on_delete=models.SET_NULL, null=True, blank=True, related_name="+")

    def __str__(self):
        _id = f"[{self.pk}] " if settings.DEBUG else ""
        return f"{_id} scan {self.status} - device {self.device_id}"


class ProgeoMeasureEvent(models.Model):
    """A detected event. Once reviewed (review_count > 0) it is frozen: onset,
    peak, end and sensors never change, so the ratings keep their meaning.
    A manual one (origin "manual": a region marked by a reviewer, created_by)
    is never touched by a search run at all."""

    scan = models.ForeignKey(
        ProgeoMeasureEventScan, on_delete=models.SET_NULL, null=True, blank=True, related_name="events"
    )
    device = models.ForeignKey(ProgeoDevice, on_delete=models.CASCADE, related_name="measure_events")
    onset_at = models.DateTimeField()
    peak_at = models.DateTimeField()
    end_at = models.DateTimeField(null=True, blank=True)
    complete = models.BooleanField(default=False)
    # For humans (sensor_order = index + 1); pair_indices select the window of the export.
    sensor_orders = ArrayField(models.IntegerField(), default=list)
    pair_indices = ArrayField(models.IntegerField(), default=list)
    features = models.JSONField(default=dict)
    scores = models.JSONField(default=dict)
    predicted = models.CharField(max_length=16, choices=CLASS_CHOICES)
    magnitude = models.FloatField(default=0)
    detector_version = models.CharField(max_length=32)
    # Distinct reviewers (store.reviewer_count) - a reviewer rating several sensors counts once.
    review_count = models.PositiveIntegerField(default=0)
    origin = models.CharField(max_length=16, choices=EventOrigin.choices, default=EventOrigin.DETECTED)
    # The reviewer who marked a manual event (users are mirrored into every project database).
    created_by = models.ForeignKey(User, on_delete=models.SET_NULL, null=True, blank=True, related_name="+")
    created = models.DateTimeField(auto_now_add=True)
    updated = models.DateTimeField(auto_now=True)

    class Meta:
        indexes = [models.Index(fields=["device", "onset_at"], name="progeo_mevent_device_onset")]

    def __str__(self):
        _id = f"[{self.pk}] " if settings.DEBUG else ""
        return f"{_id} {self.predicted} at {self.onset_at} - device {self.device_id}"


class ProgeoMeasureEventReview(models.Model):
    """The rating of one reviewer for ONE sensor of the event (sensor_order,
    one of the event's sensor_orders): a level per class
    (params.RATING_LEVELS), at least one. Validated by params.clean_ratings.
    One row per (event, user, sensor) - rating that sensor again replaces it;
    a rating of several sensors at once is one row each (store.save_review).
    sensor_order NULL: a review from before the per-sensor rating, of the
    whole event (all its sensors) - kept, never created any more."""

    event = models.ForeignKey(ProgeoMeasureEvent, on_delete=models.CASCADE, related_name="reviews")
    user = models.ForeignKey(User, on_delete=models.SET_NULL, null=True, blank=True, related_name="+")
    sensor_order = models.IntegerField(null=True, blank=True)
    ratings = models.JSONField(default=dict)
    comment = models.TextField(blank=True, default="")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-updated_at"]
        constraints = [
            models.UniqueConstraint(fields=["event", "user", "sensor_order"], name="progeo_mevent_review_sensor"),
            # NULLs are distinct in the one above: one whole-event review per reviewer.
            models.UniqueConstraint(fields=["event", "user"], condition=models.Q(sensor_order__isnull=True),
                                    name="progeo_mevent_review_whole"),
        ]

    def __str__(self):
        _id = f"[{self.pk}] " if settings.DEBUG else ""
        sensor = "all sensors" if self.sensor_order is None else f"sensor {self.sensor_order}"
        return f"{_id} review of event {self.event_id} ({sensor}) by user {self.user_id}"


class ProgeoMeasureEventIndex(models.Model):
    """One row per event in "default", for the cross-project list. No foreign
    key to a project model (project_id / event_id / device_id are plain
    numbers); kept up to date with the event and its reviews."""

    project_id = models.IntegerField()
    event_id = models.IntegerField()
    device_id = models.IntegerField()
    device_label = models.CharField(max_length=64, blank=True, default="")
    location = models.ForeignKey(ProgeoLocation, on_delete=models.SET_NULL, null=True, blank=True)
    onset_at = models.DateTimeField()
    sensor_count = models.IntegerField(default=0)
    predicted = models.CharField(max_length=16, choices=CLASS_CHOICES)
    predicted_score = models.FloatField(default=0)
    magnitude = models.FloatField(default=0)
    complete = models.BooleanField(default=False)
    origin = models.CharField(max_length=16, choices=EventOrigin.choices, default=EventOrigin.DETECTED)
    # Distinct reviewers (any sensor).
    review_count = models.PositiveIntegerField(default=0)
    # Filter "not yet rated by me": ~Q(reviewer_ids__contains=[user.id]) - distinct users.
    reviewer_ids = ArrayField(models.IntegerField(), default=list, blank=True)
    # {class: mean 0..100} over all review rows (each sensor's rating counts once).
    mean_ratings = models.JSONField(default=dict)
    updated = models.DateTimeField(auto_now=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["project_id", "event_id"], name="progeo_mevent_index_unique"),
        ]
        indexes = [
            models.Index(fields=["review_count"], name="progeo_mevent_index_count"),
            GinIndex(fields=["reviewer_ids"], name="progeo_mevent_index_reviewers"),
        ]

    def __str__(self):
        return f"event {self.event_id} of project {self.project_id}: {self.predicted}"
