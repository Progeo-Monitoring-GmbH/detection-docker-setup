"""Admins of the alarms, daily alarm reports and escalations."""

from django.contrib import admin
from django.utils.html import format_html

from progeo.v1.admin.base import (
    AccountDBModelAdmin,
    LocationColumnMixin,
    MultiDBModelAdmin,
    register_models,
)
from progeo.v1.admin_tools import (
    IdFilter,
    LocationTextFilter,
    ReadOnlyAdminMixin,
    admin_link,
    badge,
    change_url,
    location_label,
    pretty_json,
    related,
)
from progeo.v1.models import (
    AlarmDailyReport,
    ProgeoAlarm,
    ProgeoEscalation,
    ProgeoEscalationEntry,
    ProgeoMeasurement,
)

# ==============================================================================================
# Alarms


class ActiveAlarmFilter(admin.SimpleListFilter):
    title = "state"
    parameter_name = "state"

    def lookups(self, request, model_admin):
        return (("active", "Still active"), ("normalized", "Normalized"))

    def queryset(self, request, queryset):
        if self.value() == "active":
            return queryset.filter(normalized_at__isnull=True)
        if self.value() == "normalized":
            return queryset.filter(normalized_at__isnull=False)
        return queryset


class AlarmLocationTextFilter(LocationTextFilter):
    field = "measurement__device__location"


class AlarmDeviceFilter(IdFilter):
    title = "device"
    parameter_name = "device_pk"
    field = "measurement__device_id"


class AlarmLocationFilter(IdFilter):
    title = "location id"
    parameter_name = "location_pk"
    field = "measurement__device__location_id"


ALARM_STATUS_TONES = {
    ProgeoAlarm.Status.NEU: "warn",
    ProgeoAlarm.Status.QUITTIERT: "ok",
    ProgeoAlarm.Status.STOERUNG: "bad",
    ProgeoAlarm.Status.GELOEST: "muted",
}
SEVERITY_TONES = {
    ProgeoAlarm.Severity.BEOBACHTEN: "muted",
    ProgeoAlarm.Severity.ALARM: "warn",
    ProgeoAlarm.Severity.KRITISCH: "bad",
}


class ProgeoAlarmAdmin(MultiDBModelAdmin):
    """Alarms - the status is changed in the portal (acknowledging sends
    notifications and closes cases), so there are no bulk actions here."""
    list_display = (
        "id", "triggered_at", "status_badge", "severity_badge", "sensor_id", "peak", "threshold", "is_active",
        "normalized_at", "location_display", "measurement_link",
    )
    list_display_links = ("id", "triggered_at")
    list_filter = (
        ActiveAlarmFilter, "status", ("triggered_at", admin.DateFieldListFilter), AlarmLocationTextFilter,
        AlarmDeviceFilter, AlarmLocationFilter,
    )
    search_fields = ("sensor_id__exact", "measurement__id__exact", "measurement__project_id__exact")
    list_prefetch_related = ("measurement__device__location",)
    date_hierarchy = "triggered_at"
    raw_id_fields = ("measurement", "evaluated_by")
    readonly_fields = ("severity_badge", "peak", "location_display", "sensor_max_values_pretty", "max_values_pretty")
    ordering = ("-pk",)

    @admin.display(description="Status", ordering="status")
    def status_badge(self, obj):
        return badge(obj.get_status_display(), ALARM_STATUS_TONES.get(obj.status))

    @admin.display(description="Severity")
    def severity_badge(self, obj):
        return badge(obj.severity.label, SEVERITY_TONES.get(obj.severity))

    @admin.display(description="Peak")
    def peak(self, obj):
        return obj.peak_value

    @admin.display(description="Active", boolean=True)
    def is_active(self, obj):
        return obj.normalized_at is None

    @admin.display(description="Location")
    def location_display(self, obj):
        location = related(obj, "measurement", "device", "location")
        return admin_link(location, location_label(location)) if location else "-"

    @admin.display(description="Measurement", ordering="measurement_id")
    def measurement_link(self, obj):
        url = change_url(ProgeoMeasurement, obj.measurement_id)
        return format_html('<a href="{}">#{}</a>', url, obj.measurement_id) if url else obj.measurement_id

    @admin.display(description="Sensors over the threshold")
    def sensor_max_values_pretty(self, obj):
        return pretty_json(obj.sensor_max_values)

    @admin.display(description="Development")
    def max_values_pretty(self, obj):
        return pretty_json(obj.max_values)


class AlarmDailyReportAdmin(ReadOnlyAdminMixin, AccountDBModelAdmin):
    """Daily alarm reports - written by the generate_daily_alarm_report task."""
    list_display = (
        "date", "account", "total_count", "active_count", "acknowledged_count", "normalized_count",
        "stoppage_count", "online_count", "disconnected_count", "dead_count",
    )
    list_filter = ("account", ("date", admin.DateFieldListFilter))
    date_hierarchy = "date"
    ordering = ("-date", "-pk")
    default_related = ("account",)
    fields = (
        "date", "account", "total_count", "active_count", "normalized_count", "acknowledged_count",
        "stoppage_count", "avg_duration_seconds", "max_value", "peak_sensor_id", "max_value_at",
        "online_count", "disconnected_count", "dead_count",
        "projects_pretty", "locations_pretty", "sensors_pretty", "hourly_pretty", "top_alarms_pretty",
    )
    readonly_fields = fields

    @admin.display(description="Projects")
    def projects_pretty(self, obj):
        return pretty_json(obj.projects)

    @admin.display(description="Locations")
    def locations_pretty(self, obj):
        return pretty_json(obj.locations)

    @admin.display(description="Sensors")
    def sensors_pretty(self, obj):
        return pretty_json(obj.sensors)

    @admin.display(description="Hourly")
    def hourly_pretty(self, obj):
        return pretty_json(obj.hourly)

    @admin.display(description="Top alarms")
    def top_alarms_pretty(self, obj):
        return pretty_json(obj.top_alarms)


# ==============================================================================================
# Escalations, notifications, outbound messages ("default")


class ProgeoEscalationEntryInline(admin.TabularInline):
    """The protocol - read-only, like in the frontend."""
    model = ProgeoEscalationEntry
    extra = 0
    can_delete = False
    readonly_fields = ("created", "kind", "author", "text", "data")

    def has_add_permission(self, request, obj=None):
        return False


class ProgeoEscalationAdmin(LocationColumnMixin, admin.ModelAdmin):
    list_display = ("created", "project_id", "location_display", "title", "status", "assigned_to", "closed_at")
    list_filter = ("status", ("created", admin.DateFieldListFilter))
    search_fields = ("title", "project_id__exact", "location__name")
    list_select_related = ("location", "assigned_to")
    raw_id_fields = ("location", "assigned_to", "created_by", "closed_by")
    inlines = [ProgeoEscalationEntryInline]


# ==============================================================================================


register_models.extend([
    {"model": ProgeoAlarm, "admin": ProgeoAlarmAdmin, "custom": True},
    {"model": AlarmDailyReport, "admin": AlarmDailyReportAdmin, "custom": True},
    {"model": ProgeoEscalation, "admin": ProgeoEscalationAdmin, "custom": True},
])
