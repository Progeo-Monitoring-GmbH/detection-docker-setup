"""Serializers of the devices and measure points."""

from rest_framework import serializers

from progeo.v1.models import ProgeoDevice, ProgeoMeasurePoint
from progeo.v1.serializers.base import ProgeoBaseSerializer


class DeviceSerializer(ProgeoBaseSerializer):
    clazz = serializers.SerializerMethodField("get_clazz_name")
    display_name = serializers.ReadOnlyField()
    # {"script": "gprs_4060_h.php", "role": "main"/"second"} for a legacy GPRS
    # controller (configured via /v1/device/<pk>/legacy-config/), else None.
    legacy_gprs = serializers.SerializerMethodField()

    class Meta:
        model = ProgeoDevice
        fields = "__all__"
        # Staff only, via POST /v1/device/<pk>/notify_on_measurements/ - it mails every staff user.
        read_only_fields = ("notify_on_measurements",)

    @staticmethod
    def get_clazz_name(_):
        return "ProgeoDevice"

    def get_fields(self):
        fields = super().get_fields()
        # The model ("M5 AIN4") unlocks the paid device SMS route: only staff
        # may set it, for a customer it is read-only (ignored on write).
        request = self.context.get("request")
        if request is not None and not (
            getattr(request.user, "is_staff", False) or getattr(request.user, "is_superuser", False)
        ):
            fields["hardware"].read_only = True
        return fields

    @staticmethod
    def get_legacy_gprs(device):
        from progeo.v1.legacy.gprs_config import legacy_role

        role = legacy_role(device)
        return {"script": f"gprs_{role[0]}.php", "role": role[1]} if role else None


# ############################################################################################


class ProgeoMeasurePointSerializer(ProgeoBaseSerializer):
    reference = serializers.SerializerMethodField("is_reference")

    class Meta:
        model = ProgeoMeasurePoint
        exclude = ["last_fetched"]

    def is_reference(self, obj):
        reference_sensor_order = self.context.get("reference_sensor_order")
        return obj.sensor_order == reference_sensor_order
