"""Admins of the measure events (helper/measure_events): the search runs,
the events they found, the staff ratings and the cross-project index.

All read only: the detector writes scans and events, the review pages the
ratings - and both keep the index in "default" in step. A row deleted here
would leave the index behind, so nothing is deleted either."""

from django.contrib import admin

from progeo.v1.admin.base import (
    DeviceColumnMixin,
    LocationColumnMixin,
    MultiDBModelAdmin,
    UserColumnMixin,
    register_models,
)
from progeo.v1.admin_tools import (
    MultiDBInlineMixin,
    ReadOnlyInline,
    ViewOnlyAdminMixin,
    pretty_json,
    shorten,
)
from progeo.v1.models import (
    ProgeoMeasureEvent,
    ProgeoMeasureEventIndex,
    ProgeoMeasureEventReview,
    ProgeoMeasureEventScan,
)


def _ratings(ratings):
    if not isinstance(ratings, dict) or not ratings:
        return "-"
    return ", ".join(f"{klass} {level}" for klass, level in ratings.items())


class ProgeoMeasureEventScanAdmin(ViewOnlyAdminMixin, DeviceColumnMixin, MultiDBModelAdmin):
    """Search runs of the detector over a device (or a project) and period."""
    list_display = (
        "id", "started_at", "status", "project_id", "device_display", "period_from", "period_to",
        "detector_version", "finished_at", "created_by",
    )
    list_display_links = ("id", "started_at")
    list_filter = ("status", "detector_version", ("started_at", admin.DateFieldListFilter))
    search_fields = ("project_id__exact", "device__raw_hash", "device__mac")
    list_prefetch_related = ("device", "created_by")
    fields = (
        "status", "project_id", "device", "period_from", "period_to", "detector_version", "started_at",
        "finished_at", "created_by", "params_pretty", "stats_pretty",
    )
    readonly_fields = fields
    ordering = ("-pk",)

    @admin.display(description="Parameters")
    def params_pretty(self, obj):
        return pretty_json(obj.params)

    @admin.display(description="Statistics")
    def stats_pretty(self, obj):
        return pretty_json(obj.stats)


class MeasureEventReviewInline(MultiDBInlineMixin, ReadOnlyInline):
    model = ProgeoMeasureEventReview
    fields = ("user", "sensor_order", "ratings_text", "comment", "updated_at")
    readonly_fields = fields

    @admin.display(description="Ratings")
    def ratings_text(self, obj):
        return _ratings(obj.ratings)


class ProgeoMeasureEventAdmin(ViewOnlyAdminMixin, DeviceColumnMixin, MultiDBModelAdmin):
    """Events found in a device's measurement series (or marked by hand,
    origin "manual") - with the ratings of the reviewers."""
    list_display = (
        "id", "onset_at", "device_display", "predicted", "magnitude", "sensors", "complete", "origin",
        "review_count", "detector_version",
    )
    list_display_links = ("id", "onset_at")
    list_filter = ("predicted", "origin", "complete", ("onset_at", admin.DateFieldListFilter))
    search_fields = ("id__exact", "device__raw_hash", "device__mac", "device__project_id__exact")
    list_prefetch_related = ("device",)
    fields = (
        "device", "scan", "origin", "created_by", "onset_at", "peak_at", "end_at", "complete", "sensor_orders",
        "pair_indices", "predicted", "magnitude", "detector_version", "review_count", "scores_pretty",
        "features_pretty", "created", "updated",
    )
    readonly_fields = fields
    inlines = (MeasureEventReviewInline,)
    ordering = ("-pk",)

    @admin.display(description="Sensors")
    def sensors(self, obj):
        return ", ".join(str(order) for order in obj.sensor_orders or []) or "-"

    @admin.display(description="Scores")
    def scores_pretty(self, obj):
        return pretty_json(obj.scores)

    @admin.display(description="Features")
    def features_pretty(self, obj):
        return pretty_json(obj.features)


class ProgeoMeasureEventReviewAdmin(ViewOnlyAdminMixin, UserColumnMixin, MultiDBModelAdmin):
    """One reviewer's rating of one sensor of an event (sensor empty: an
    old rating of the whole event)."""
    list_display = ("updated_at", "event", "sensor_order", "user_display", "ratings_text", "comment_short")
    list_filter = (("updated_at", admin.DateFieldListFilter),)
    search_fields = ("event__id__exact", "user__username", "comment")
    list_prefetch_related = ("event", "user")
    fields = ("event", "user", "sensor_order", "ratings_pretty", "comment", "created_at", "updated_at")
    readonly_fields = fields
    ordering = ("-updated_at", "-pk")

    @admin.display(description="Ratings")
    def ratings_text(self, obj):
        return _ratings(obj.ratings)

    @admin.display(description="Comment")
    def comment_short(self, obj):
        return shorten(obj.comment) or "-"

    @admin.display(description="Ratings")
    def ratings_pretty(self, obj):
        return pretty_json(obj.ratings)


class ProgeoMeasureEventIndexAdmin(ViewOnlyAdminMixin, LocationColumnMixin, admin.ModelAdmin):
    """The events of all projects in "default" (the cross-project review
    list) - the event itself lives in its project's database."""
    list_display = (
        "onset_at", "project_id", "event_id", "device_label", "location_display", "predicted",
        "predicted_score", "magnitude", "origin", "review_count", "complete",
    )
    list_display_links = ("onset_at", "event_id")
    list_filter = ("predicted", "origin", "complete", ("onset_at", admin.DateFieldListFilter))
    search_fields = ("project_id__exact", "event_id__exact", "device_label", "location__name")
    list_select_related = ("location",)
    fields = (
        "project_id", "event_id", "device_id", "device_label", "location", "onset_at", "sensor_count",
        "predicted", "predicted_score", "magnitude", "complete", "origin", "review_count", "reviewer_ids",
        "mean_ratings_pretty", "updated",
    )
    readonly_fields = fields
    ordering = ("-onset_at", "-pk")

    @admin.display(description="Mean ratings (0..100)")
    def mean_ratings_pretty(self, obj):
        return pretty_json(obj.mean_ratings)


# ==============================================================================================


register_models.extend([
    {"model": ProgeoMeasureEventScan, "admin": ProgeoMeasureEventScanAdmin, "custom": True},
    {"model": ProgeoMeasureEvent, "admin": ProgeoMeasureEventAdmin, "custom": True},
    {"model": ProgeoMeasureEventReview, "admin": ProgeoMeasureEventReviewAdmin, "custom": True},
    {"model": ProgeoMeasureEventIndex, "admin": ProgeoMeasureEventIndexAdmin, "custom": True},
])
