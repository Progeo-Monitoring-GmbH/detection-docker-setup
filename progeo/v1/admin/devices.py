"""Admins of the devices, their commands, mappings, noise profiles, measure
points and SMS."""

from django.contrib import admin

from progeo.v1.admin.base import (
    DeviceColumnMixin,
    LocationColumnMixin,
    MultiDBModelAdmin,
    register_models,
)
from progeo.v1.admin_tools import (
    LocationTextFilter,
    MultiDBInlineMixin,
    ReadOnlyAdminMixin,
    ReadOnlyInline,
    admin_link,
    changelist_link,
    links,
    pretty_json,
    related,
    shorten,
)
from progeo.v1.models import (
    DeviceSms,
    ProgeoAlarm,
    ProgeoCouplingRun,
    ProgeoDevice,
    ProgeoDeviceCommand,
    ProgeoMeasurement,
    ProgeoMeasurePoint,
    ProgeoNoiseProfile,
    ProgeoSensorMapping,
)


class SensorMappingInline(MultiDBInlineMixin, ReadOnlyInline):
    model = ProgeoSensorMapping
    fields = ("valid_from", "origin", "inputs", "source_name", "created")
    readonly_fields = fields

    @admin.display(description="Inputs")
    def inputs(self, obj):
        return len(obj.positions) if isinstance(obj.positions, dict) else "formula"


class NoiseProfileInline(MultiDBInlineMixin, ReadOnlyInline):
    model = ProgeoNoiseProfile
    fields = ("name", "is_active", "activated_at", "sum_e", "sum_w", "source_count", "created")
    readonly_fields = fields


class DeviceLocationTextFilter(LocationTextFilter):
    field = "location"


class ProgeoDeviceAdmin(LocationColumnMixin, MultiDBModelAdmin):
    list_display = (
        "id", "label", "model", "raw_hash", "location_display", "project_id", "firmware_bundle", "sensor_count",
        "data_interval", "last_command_poll",
    )
    list_display_links = ("id", "label")
    list_filter = (
        "type", DeviceLocationTextFilter, "has_internet", "notify_on_measurements", "pull_resistance",
        ("last_command_poll", admin.DateFieldListFilter),
    )
    search_fields = (
        "raw_hash", "hardware", "mac", "chip_id", "device_ip", "firmware_bundle", "project_id__exact",
        "location__name",
    )
    list_prefetch_related = ("location",)
    raw_id_fields = ("location",)
    readonly_fields = ("related_links", "created", "last_command_poll", "last_fetched", "last_updated")
    inlines = (SensorMappingInline, NoiseProfileInline)
    ordering = ("-pk",)

    @admin.display(description="Name")
    def label(self, obj):
        return obj.display_name

    @admin.display(description="Model", ordering="hardware")
    def model(self, obj):
        from progeo.helper.device_overview import device_model_of

        return device_model_of(obj) or obj.type or "-"

    @admin.display(description="Related data")
    def related_links(self, obj):
        if obj is None or obj.pk is None:
            return "-"
        mine = {"device__id__exact": obj.pk}
        return links(
            changelist_link(ProgeoMeasurement, "Measurements", **mine),
            changelist_link(ProgeoAlarm, "Alarms", device_pk=obj.pk),
            changelist_link(ProgeoDeviceCommand, "Commands", **mine),
            changelist_link(ProgeoMeasurePoint, "Measure points", **mine),
            changelist_link(ProgeoSensorMapping, "Sensor mappings", **mine),
            changelist_link(ProgeoNoiseProfile, "Noise profiles", **mine),
            changelist_link(ProgeoCouplingRun, "Ankopplung runs", **mine),
        )


class ProgeoDeviceCommandAdmin(DeviceColumnMixin, MultiDBModelAdmin):
    """Command history: what was sent, whether it worked and when. The
    encrypted payload/result never show here (customer data)."""
    list_display = (
        "created", "device_display", "command", "status", "sent_at", "finished_at", "created_by", "error_short",
    )
    list_filter = ("status", "command", ("created", admin.DateFieldListFilter))
    search_fields = ("device__raw_hash", "device__hardware", "device__mac", "error")
    list_prefetch_related = ("device", "created_by")
    date_hierarchy = "created"
    fields = (
        "device", "command", "status", "created", "sent_at", "finished_at", "created_by", "summary_pretty", "error",
    )
    readonly_fields = fields
    ordering = ("-pk",)

    def has_add_permission(self, request):
        return False

    def has_change_permission(self, request, obj=None):
        return False

    @admin.display(description="Error")
    def error_short(self, obj):
        return shorten(obj.error) or "-"

    @admin.display(description="Summary")
    def summary_pretty(self, obj):
        return pretty_json(obj.summary)


class ProgeoSensorMappingAdmin(ReadOnlyAdminMixin, DeviceColumnMixin, MultiDBModelAdmin):
    """Which sensor each input of a device measures, from valid_from on -
    versions are written by the Klemmliste import and the mapping editor
    (helper/sensor_mapping.py), so they are only viewed here."""
    list_display = ("device_display", "valid_from", "origin", "inputs", "manual_inputs", "source_name", "created")
    list_filter = ("origin", ("valid_from", admin.DateFieldListFilter))
    search_fields = ("device__raw_hash", "device__hardware", "device__mac", "source_name", "device__project_id__exact")
    list_prefetch_related = ("device",)
    fields = (
        "device", "valid_from", "origin", "source_name", "created_by_id", "created", "positions_pretty",
        "manual_pretty",
    )
    readonly_fields = fields
    ordering = ("device_id", "-valid_from", "-pk")

    @admin.display(description="Inputs")
    def inputs(self, obj):
        return len(obj.positions) if isinstance(obj.positions, dict) else "formula"

    @admin.display(description="Set by hand")
    def manual_inputs(self, obj):
        return len(obj.manual or [])

    @admin.display(description="Positions (input: sensor)")
    def positions_pretty(self, obj):
        return pretty_json(obj.positions)

    @admin.display(description="Inputs set by hand")
    def manual_pretty(self, obj):
        return pretty_json(obj.manual)


class ProgeoNoiseProfileAdmin(DeviceColumnMixin, MultiDBModelAdmin):
    """Störungsprofile - read only: they are edited and switched on the
    Analyse tab, which also refreshes the cached active masks
    (helper/noise_profiles.changed)."""
    list_display = (
        "name", "device_display", "is_active", "activated_at", "sum_e", "sum_w", "source_count", "created_by",
        "created",
    )
    list_filter = ("is_active", ("activated_at", admin.DateFieldListFilter))
    search_fields = ("name", "device__raw_hash", "device__hardware", "device__mac")
    list_prefetch_related = ("device", "created_by")
    fields = (
        "device", "name", "is_active", "activated_at", "sum_e", "sum_w", "source_from", "source_to",
        "source_count", "created", "updated", "created_by", "mask_e", "mask_w",
    )
    readonly_fields = fields
    ordering = ("-pk",)

    def has_add_permission(self, request):
        return False

    def has_change_permission(self, request, obj=None):
        return False


class ProgeoCouplingRunAdmin(DeviceColumnMixin, MultiDBModelAdmin):
    """Ankopplung runs of the geologger sections - read only, written by
    the GeobaseWEB import (legacy/geobase/imports.py)."""
    list_display = ("id", "device_display", "measured", "electrodes", "created")
    list_filter = (("measured", admin.DateFieldListFilter),)
    search_fields = ("device__raw_hash", "device__mac")
    list_prefetch_related = ("device",)
    fields = ("device", "measured", "created", "eigenpotenzial", "wirkpotenzial", "raw_data_pretty")
    readonly_fields = fields
    ordering = ("-measured",)

    @admin.display(description="Electrodes")
    def electrodes(self, obj):
        return len(obj.eigenpotenzial or [])

    @admin.display(description="Raw data")
    def raw_data_pretty(self, obj):
        return pretty_json(obj.raw_data)

    def has_add_permission(self, request):
        return False

    def has_change_permission(self, request, obj=None):
        return False


class MeasurePointShapeFilter(admin.SimpleListFilter):
    title = "shape"
    parameter_name = "shape"

    def lookups(self, request, model_admin):
        return (("line", "Band (line, smartex dm)"), ("point", "Point"))

    def queryset(self, request, queryset):
        if self.value() == "line":
            return queryset.filter(x_end__isnull=False)
        if self.value() == "point":
            return queryset.filter(x_end__isnull=True)
        return queryset


class ProgeoMeasurePointAdmin(LocationColumnMixin, DeviceColumnMixin, MultiDBModelAdmin):
    list_display = (
        "id", "location_display", "sensor_order", "name", "lageplan_display", "device_display", "last_value",
        "threshold", "disabled", "is_line",
    )
    list_display_links = ("id", "sensor_order")
    list_filter = ("disabled", MeasurePointShapeFilter, LocationTextFilter)
    search_fields = ("name", "sensor_order__exact", "location__name", "location__project_id__exact")
    list_prefetch_related = ("location", "lageplan", "device")
    raw_id_fields = ("location", "lageplan", "device")
    readonly_fields = ("last_fetched", "last_updated")
    ordering = ("location__name", "sensor_order")

    @admin.display(description="Lageplan", ordering="lageplan_id")
    def lageplan_display(self, obj):
        plan = related(obj, "lageplan")
        return admin_link(plan, plan.name or f"#{plan.pk}") if plan else "-"

    @admin.display(description="Band", boolean=True)
    def is_line(self, obj):
        return obj.x_end is not None


class DeviceSmsAdmin(ReadOnlyAdminMixin, admin.ModelAdmin):
    """SMS the M5 devices handed to the backend (helper/device_sms.py) - the
    text itself is in OutboundMessage (category device_*)."""
    list_display = ("created", "device_hash", "kind", "to", "status_code", "sent", "ref")
    list_filter = ("kind", "sent", "status_code", ("created", admin.DateFieldListFilter))
    search_fields = ("device_hash", "to", "ref")
    date_hierarchy = "created"
    ordering = ("-pk",)


# ==============================================================================================


register_models.extend([
    {"model": ProgeoDevice, "admin": ProgeoDeviceAdmin, "custom": True},
    {"model": ProgeoDeviceCommand, "admin": ProgeoDeviceCommandAdmin, "custom": True},
    {"model": ProgeoSensorMapping, "admin": ProgeoSensorMappingAdmin, "custom": True},
    {"model": ProgeoNoiseProfile, "admin": ProgeoNoiseProfileAdmin, "custom": True},
    {"model": ProgeoCouplingRun, "admin": ProgeoCouplingRunAdmin, "custom": True},
    {"model": ProgeoMeasurePoint, "admin": ProgeoMeasurePointAdmin, "custom": True},
    {"model": DeviceSms, "admin": DeviceSmsAdmin, "custom": True},
])
