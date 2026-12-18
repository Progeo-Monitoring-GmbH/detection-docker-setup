"""Admins of the measurements, rain events and outdoor climate."""

from django.contrib import admin
from django.utils.html import format_html, format_html_join

from progeo.helper.basics import okaylog
from progeo.v1.admin.base import (
    DeviceColumnMixin,
    LocationColumnMixin,
    MultiDBModelAdmin,
    register_models,
)
from progeo.v1.admin_tools import IdFilter, LocationTextFilter, pretty_json
from progeo.v1.models import ProgeoMeasurement, ProgeoOutdoorClimate, ProgeoRainEvent, ProgeoSettingChange


class MeasurementLocationTextFilter(LocationTextFilter):
    field = "device__location"


class MeasurementLocationFilter(IdFilter):
    title = "location id"
    parameter_name = "location_pk"
    field = "device__location_id"


class ProgeoMeasurementAdmin(DeviceColumnMixin, MultiDBModelAdmin):
    """Archived measurements are only shown to staff (ProgeoMeasurement.
    shows_archived) - archived and brought back here, in the database picked
    in the header. No date hierarchy: its year/month links scan the whole
    table (millions of rows); the date filter uses the partition key."""
    list_display = (
        "id", "last_fetched", "device_display", "project_id", "sensors", "max_pair", "battery", "temperature",
        "archived", "is_watching",
    )
    list_display_links = ("id", "last_fetched")
    list_filter = (
        "archived", "is_watching", ("last_fetched", admin.DateFieldListFilter), MeasurementLocationTextFilter,
        MeasurementLocationFilter,
    )
    search_fields = ("id__exact", "project_id__exact", "device__raw_hash__exact")
    list_prefetch_related = ("device",)
    raw_id_fields = ("device",)
    readonly_fields = ("potentials_table", "raw_data_pretty", "last_fetched", "last_updated")
    # Sorting by another column sorts the whole table (no index; the pk is
    # chronological, so -pk is "newest first").
    sortable_by = ("id",)
    ordering = ("-pk",)
    actions = ("archive_measurements", "unarchive_measurements")

    def save_model(self, request, obj, form, change):
        # last_fetched is the measurement time (and partition key): RootModel.
        # save() would set it to now - a corrected measurement jumped to today.
        okaylog(f"save_model | db={self._db(request)} | obj={obj}, change={change}", tag="[MultiDB]")
        obj.save(using=self._db(request), last_fetched=not change)

    @admin.action(description="Archive the selected measurements (only staff see them)")
    def archive_measurements(self, request, queryset):
        count = queryset.update(archived=True)
        split = self._split_alarms(request, queryset)
        self.message_user(request, f"{count} measurement(s) archived, {split} alarm(s) split off.")

    @admin.action(description="Unarchive the selected measurements")
    def unarchive_measurements(self, request, queryset):
        count = queryset.update(archived=False)
        split = self._split_alarms(request, queryset)
        self.message_user(request, f"{count} measurement(s) unarchived, {split} alarm(s) split off.")

    def _split_alarms(self, request, queryset):
        """An alarm never spans archived and real measurements
        (helper/alarm_archive_split.py) - split those of the selection's devices."""
        from django.db.models import Max, Min

        from progeo.helper.alarm_archive_split import split_alarms_at_archive

        span = queryset.aggregate(since=Min("last_fetched"), until=Max("last_fetched"))
        devices = set(queryset.order_by().values_list("device_id", flat=True).distinct())
        return split_alarms_at_archive(self._db(request), devices, since=span["since"], until=span["until"])

    @admin.display(description="Sensors")
    def sensors(self, obj):
        return len(obj.get_pairs(raw=True)) or "-"

    @admin.display(description="Max |W−E|")
    def max_pair(self, obj):
        return max(obj.get_pairs(raw=True), default="-")

    @admin.display(description="Values per input (raw, no Störungsprofil)")
    def potentials_table(self, obj):
        potentials = obj.get_potentials(raw=True)
        rows = zip(potentials["eigenpotenzial"], potentials["wirkpotenzial"], potentials["pairs"], strict=False)
        body = format_html_join(
            "", "<tr><td>{}</td><td>{}</td><td>{}</td><td><b>{}</b></td></tr>",
            ((index, eigen, wirk, pair) for index, (eigen, wirk, pair) in enumerate(rows, 1)),
        )
        if not body:
            return "-"
        return format_html(
            '<table class="admin-potentials"><thead><tr><th>Input</th><th>E</th><th>W</th><th>|W−E|</th></tr>'
            "</thead><tbody>{}</tbody></table>", body,
        )

    @admin.display(description="Raw data")
    def raw_data_pretty(self, obj):
        return pretty_json(obj.raw_data)


class ProgeoRainEventAdmin(LocationColumnMixin, MultiDBModelAdmin):
    """Rain events - read only: the hourly fetch_rain_events task replaces
    them from the weather service (helper/weather.py)."""
    list_display = ("start", "end", "duration", "amount", "location_display", "updated")
    list_filter = (LocationTextFilter, ("start", admin.DateFieldListFilter))
    search_fields = ("location__name", "location__project_id__exact")
    list_prefetch_related = ("location",)
    date_hierarchy = "start"
    fields = ("location", "start", "end", "amount", "created", "updated")
    readonly_fields = fields
    ordering = ("-start",)

    def has_add_permission(self, request):
        return False

    def has_change_permission(self, request, obj=None):
        return False

    @admin.display(description="Hours")
    def duration(self, obj):
        return obj.duration_hours


class ProgeoOutdoorClimateAdmin(LocationColumnMixin, MultiDBModelAdmin):
    """Hourly outdoor climate of the locations (Open-Meteo) - read only: the
    fetch task writes it (helper/outdoor_climate.py), the measure-event
    detector reads it. No date hierarchy: one row per location and hour."""
    list_display = ("hour", "location_display", "temperature", "humidity", "dew_point", "source", "created")
    list_filter = (LocationTextFilter, "source", ("hour", admin.DateFieldListFilter))
    search_fields = ("location__name", "location__project_id__exact")
    list_prefetch_related = ("location",)
    fields = ("location", "hour", "temperature", "humidity", "dew_point", "source", "created")
    readonly_fields = fields
    ordering = ("-hour", "location_id")

    def has_add_permission(self, request):
        return False

    def has_change_permission(self, request, obj=None):
        return False


class ProgeoSettingChangeAdmin(LocationColumnMixin, MultiDBModelAdmin):
    """Changes of a location's alarm threshold / a device's pull resistance -
    read only: save signals record them (helper/setting_changes.py), the
    Zeitreihe and the Analyse page draw a line at each."""
    list_display = ("changed_at", "location_display", "field", "device_id", "old_value", "new_value", "changed_by_id")
    list_filter = (LocationTextFilter, "field", ("changed_at", admin.DateFieldListFilter))
    search_fields = ("location__name", "location__project_id__exact")
    list_prefetch_related = ("location",)
    fields = ("location", "field", "device_id", "old_value", "new_value", "changed_at", "changed_by_id")
    readonly_fields = fields
    ordering = ("-changed_at",)

    def has_add_permission(self, request):
        return False

    def has_change_permission(self, request, obj=None):
        return False


# ==============================================================================================


register_models.extend([
    {"model": ProgeoRainEvent, "admin": ProgeoRainEventAdmin, "custom": True},
    {"model": ProgeoOutdoorClimate, "admin": ProgeoOutdoorClimateAdmin, "custom": True},
    {"model": ProgeoSettingChange, "admin": ProgeoSettingChangeAdmin, "custom": True},
    {"model": ProgeoMeasurement, "admin": ProgeoMeasurementAdmin, "custom": True},
])
