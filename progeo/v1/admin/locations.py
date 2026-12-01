"""Admins of the locations, Lageplans, the readiness scoreboard and the
screen review."""

from django.contrib import admin
from django.utils import timezone

from progeo.v1.admin.base import LocationColumnMixin, MultiDBModelAdmin, register_models
from progeo.v1.admin_tools import (
    LocationTextFilter,
    TextInputFilter,
    changelist_link,
    links,
    pretty_json,
    related,
    shorten,
)
from progeo.v1.models import (
    EMail,
    NotificationCase,
    OutboundMessage,
    ProgeoAccess,
    ProgeoAlarm,
    ProgeoDevice,
    ProgeoEscalation,
    ProgeoLageplan,
    ProgeoLocation,
    ProgeoMeasurement,
    ProgeoMeasurePoint,
    ProgeoQA,
    ProgeoRainEvent,
    ProgeoReadinessSnapshot,
    ScreenReviewMark,
    ScreenReviewNote,
)

# ==============================================================================================
# Locations, devices, measurements (project databases)


class LocationNameFilter(TextInputFilter):
    title = "name"
    parameter_name = "name"
    field = "name"


class ReadinessFilter(admin.SimpleListFilter):
    """The readiness score (helper/location_readiness.py) in bands."""
    title = "readiness"
    parameter_name = "readiness"
    BANDS = {"100": (100, 100), "75": (75, 99), "50": (50, 74), "0": (0, 49)}

    def lookups(self, request, model_admin):
        return (("100", "100 (ready)"), ("75", "75-99"), ("50", "50-74"), ("0", "below 50"), ("none", "never checked"))

    def queryset(self, request, queryset):
        if self.value() == "none":
            return queryset.filter(readiness_score__isnull=True)
        if self.value() in self.BANDS:
            low, high = self.BANDS[self.value()]
            return queryset.filter(readiness_score__gte=low, readiness_score__lte=high)
        return queryset


class MergeStateFilter(admin.SimpleListFilter):
    """Merged projects (helper/location_merge.py)."""
    title = "merge"
    parameter_name = "merge"

    def lookups(self, request, model_admin):
        return (("part", "Merged into a main project"), ("main", "Main project of merged parts"), ("none", "Not merged"))

    def queryset(self, request, queryset):
        mains = queryset.model.objects.filter(merged_at__isnull=False, parent_location__isnull=False)
        mains = mains.values("parent_location_id")
        if self.value() == "part":
            return queryset.filter(merged_at__isnull=False)
        if self.value() == "main":
            return queryset.filter(pk__in=mains)
        if self.value() == "none":
            return queryset.filter(merged_at__isnull=True).exclude(pk__in=mains)
        return queryset


class ProgeoLocationAdmin(MultiDBModelAdmin):
    list_display = (
        "id", "name", "project_id", "project_type", "city", "account", "readiness_score", "notifications_disabled",
        "is_merged",
    )
    list_display_links = ("id", "name")
    list_filter = (
        LocationNameFilter, "project_type", "account", "notifications_disabled", "rain_check_enabled", "purgeable",
        ReadinessFilter, MergeStateFilter, "language",
    )
    search_fields = ("name", "project_id__exact", "customer_project_nr", "city", "address", "plz")
    # child_locations: str(location) (in every row's checkbox label) asks for
    # them twice - prefetched, both are answered from the cache.
    list_prefetch_related = ("account", "child_locations")
    raw_id_fields = ("account", "parent_location")
    ordering = ("name",)
    readonly_fields = (
        "related_links", "readiness_score", "readiness_at", "readiness_checks_pretty", "db_size",
        "db_measurement_count", "db_stats_at", "last_fetched", "last_updated",
    )
    fieldsets = (
        (None, {"fields": (
            "related_links", "name", ("project_id", "customer_project_nr"), "project_type", "account", "language",
            "parent_location",
        )}),
        ("Address", {"fields": ("address", ("plz", "city"), "country", ("latitude", "longitude"))}),
        ("Contacts", {"fields": ("manager", "telefon", "mail", "contact_person", "airtable_url")}),
        ("Alarm settings", {"fields": (
            "alarm_threshold", "alarm_priority", "alarm_integration_depth", "alarm_umfeld", "alarm_distance",
            "alarm_timeout", "alarm_m_status",
        )}),
        ("Switches", {"fields": ("notifications_disabled", "rain_check_enabled", "pe_geschaltet", "purgeable")}),
        ("Merge", {"classes": ("collapse",), "fields": ("merged_at", "merge_shift")}),
        ("Readiness", {"classes": ("collapse",), "fields": ("readiness_score", "readiness_at", "readiness_checks_pretty")}),
        ("Project database", {"classes": ("collapse",), "fields": ("db_size", "db_measurement_count", "db_stats_at")}),
        ("Timestamps", {"classes": ("collapse",), "fields": ("last_fetched", "last_updated")}),
    )

    def has_change_permission(self, request, obj=None):
        return (
            request.user.has_perm("progeo.module_locations_django_edit")
            or super().has_change_permission(request, obj)
        )

    def has_delete_permission(self, request, obj=None):
        return (
            request.user.has_perm("progeo.module_locations_django_delete")
            or super().has_delete_permission(request, obj)
        )

    @admin.display(description="Merged", boolean=True, ordering="merged_at")
    def is_merged(self, obj):
        return obj.merged_at is not None

    @admin.display(description="Related data")
    def related_links(self, obj):
        """The location's rows - the project rows in its project database
        (?db= switches the admin there, helper/project_dbs.location_db)."""
        if obj is None or obj.pk is None:
            return "-"
        from progeo.helper.project_dbs import location_db

        db = location_db(obj, related(obj, "account"))
        mine = {"location__id__exact": obj.pk, "db": db}
        return links(
            changelist_link(ProgeoDevice, "Devices", **mine),
            changelist_link(ProgeoMeasurement, "Measurements", location_pk=obj.pk, db=db),
            changelist_link(ProgeoAlarm, "Alarms", location_pk=obj.pk, db=db),
            changelist_link(ProgeoLageplan, "Lageplans", **mine),
            changelist_link(ProgeoMeasurePoint, "Measure points", **mine),
            changelist_link(ProgeoAccess, "Access rules", **mine),
            changelist_link(EMail, "E-Mails", **mine),
            changelist_link(OutboundMessage, "SMS/messenger", location_id__exact=obj.pk, channel__in="sms,messenger"),
            changelist_link(ProgeoRainEvent, "Rain events", **mine),
            changelist_link(ProgeoLocation, "Merged parts", parent_location__id__exact=obj.pk),
            changelist_link(ProgeoEscalation, "Escalations", location__id__exact=obj.pk),
            changelist_link(NotificationCase, "Notification cases", location_id__exact=obj.pk),
        )

    @admin.display(description="Checks")
    def readiness_checks_pretty(self, obj):
        return pretty_json(obj.readiness_checks)

    @admin.display(description="Database size")
    def db_size(self, obj):
        if obj.db_size_bytes is None:
            return "-"
        from progeo.v1.helper import pretty_sizeof

        return pretty_sizeof(obj.db_size_bytes)


class ProgeoLageplanAdmin(LocationColumnMixin, MultiDBModelAdmin):
    list_display = (
        "id", "location_display", "name", "position", "is_active", "calibrated", "heat_areas", "heat_sigma", "heat_exponent",
        "lageplan",
    )
    list_display_links = ("id", "name")
    list_filter = ("is_active", LocationTextFilter, ("meters_per_pixel", admin.EmptyFieldListFilter))
    search_fields = ("name", "location__name", "location__project_id__exact")
    list_prefetch_related = ("location",)
    raw_id_fields = ("location",)
    readonly_fields = ("last_fetched", "last_updated")
    ordering = ("location__name", "position", "-pk")

    @admin.display(description="Metric scale", boolean=True)
    def calibrated(self, obj):
        return obj.meters_per_pixel is not None

    @admin.display(description="Heat areas")
    def heat_areas(self, obj):
        return len(obj.heat_limitations or [])


# ==============================================================================================
# Scoreboard, favorites, usage, screen review, configuration ("default")


class ProgeoQAAdmin(admin.ModelAdmin):
    """The readiness scoreboard's fixed checks (helper/readiness_qa.py) - one
    per location and check. Deleting a row frees the check to score again."""
    list_display = ("created", "user", "check_key", "points", "project_id", "location_name", "notified_at")
    list_display_links = ("created", "check_key")
    list_filter = (("user", admin.RelatedOnlyFieldListFilter), "check_key", ("created", admin.DateFieldListFilter))
    search_fields = ("location_name", "=project_id", "=location_id", "user__username", "check_key")
    list_select_related = ("user",)
    raw_id_fields = ("user",)
    ordering = ("-created", "-pk")


class ProgeoReadinessSnapshotAdmin(admin.ModelAdmin):
    """The daily mean readiness score of all locations (the scoreboard's overall line)."""
    list_display = ("day", "mean_score", "locations", "updated")
    ordering = ("-day",)


class ReviewDoneFilter(admin.SimpleListFilter):
    title = "state"
    parameter_name = "done"

    def lookups(self, request, model_admin):
        return (("open", "Open"), ("done", "Done"))

    def queryset(self, request, queryset):
        if self.value() == "open":
            return queryset.filter(done_at__isnull=True)
        if self.value() == "done":
            return queryset.filter(done_at__isnull=False)
        return queryset


class ScreenReviewNoteAdmin(admin.ModelAdmin):
    """Review comments on the e2e screenshots (/review/screens/)."""
    list_display = ("created", "run", "image", "action", "kind", "scope", "comment_short", "author", "is_done")
    list_display_links = ("created", "image")
    list_filter = (ReviewDoneFilter, "action", "kind", "scope")
    search_fields = ("run", "image", "comment")
    list_select_related = ("author", "done_by")
    raw_id_fields = ("author", "done_by")
    readonly_fields = ("geometry_pretty",)
    ordering = ("-created", "-pk")
    actions = ("mark_done", "reopen")

    @admin.display(description="Comment")
    def comment_short(self, obj):
        return shorten(obj.comment) or "-"

    @admin.display(description="Done", boolean=True, ordering="done_at")
    def is_done(self, obj):
        return obj.done_at is not None

    @admin.display(description="Geometry")
    def geometry_pretty(self, obj):
        return pretty_json(obj.geometry)

    @admin.action(description="Mark the selected notes done", permissions=("change",))
    def mark_done(self, request, queryset):
        count = queryset.filter(done_at__isnull=True).update(done_at=timezone.now(), done_by=request.user)
        self.message_user(request, f"{count} note(s) marked done.")

    @admin.action(description="Reopen the selected notes", permissions=("change",))
    def reopen(self, request, queryset):
        count = queryset.filter(done_at__isnull=False).update(done_at=None, done_by=None)
        self.message_user(request, f"{count} note(s) reopened.")


class ScreenReviewMarkAdmin(admin.ModelAdmin):
    list_display = ("created", "run", "image", "reviewed_by")
    search_fields = ("run", "image")
    list_select_related = ("reviewed_by",)
    raw_id_fields = ("reviewed_by",)
    ordering = ("-created", "-pk")


# ==============================================================================================


register_models.extend([
    {"model": ProgeoLocation, "admin": ProgeoLocationAdmin, "custom": True},
    {"model": ProgeoLageplan, "admin": ProgeoLageplanAdmin, "custom": True},
    {"model": ProgeoQA, "admin": ProgeoQAAdmin, "custom": True},
    {"model": ProgeoReadinessSnapshot, "admin": ProgeoReadinessSnapshotAdmin, "custom": True},
    {"model": ScreenReviewNote, "admin": ScreenReviewNoteAdmin, "custom": True},
    {"model": ScreenReviewMark, "admin": ScreenReviewMarkAdmin, "custom": True},
])
