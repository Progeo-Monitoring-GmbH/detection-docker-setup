"""Serializers of the measurements and rain events."""

from rest_framework import serializers

from progeo.v1.models import ProgeoMeasurement, ProgeoRainEvent
from progeo.v1.serializers.base import ProgeoBaseSerializer


class ProgeoMeasurementSerializer(ProgeoBaseSerializer):
    samples = serializers.SerializerMethodField("get_samples")
    pair_abs_values = serializers.SerializerMethodField("get_pair_abs_values")
    pair_count = serializers.SerializerMethodField("get_pair_count")
    max_sample = serializers.SerializerMethodField("get_max_sample")
    avg_sample = serializers.SerializerMethodField("get_avg_sample")
    non_zero_sample = serializers.SerializerMethodField("get_non_zero_sample")
    data_interval = serializers.IntegerField(source="device.data_interval", read_only=True)
    device_mac = serializers.CharField(source="device.mac", read_only=True)
    device_hash = serializers.CharField(source="device.raw_hash", read_only=True)

    class Meta:
        model = ProgeoMeasurement
        fields = [
            "id",
            "device",
            "device_mac",
            "device_hash",
            "data_interval",
            "last_fetched",
            "project_id",
            "is_watching",
            # Only staff get archived measurements at all (ProgeoMeasurement.for_account).
            "archived",
            "samples",
            "pair_abs_values",
            "pair_count",
            "max_sample",
            "avg_sample",
            "non_zero_sample",
        ]

    @staticmethod
    def _extract_samples(raw_data):
        if not isinstance(raw_data, dict):
            return []

        measure_data = raw_data.get("measure")
        if isinstance(measure_data, dict):
            samples_raw = measure_data.get("samples")
        else:
            samples_raw = raw_data.get("samples")

        if isinstance(samples_raw, list):
            result = []
            for value in samples_raw:
                try:
                    result.append(float(value))
                except (TypeError, ValueError):
                    continue
            return result

        if isinstance(samples_raw, str):
            result = []
            for value in samples_raw.split(","):
                item = value.strip()
                if not item:
                    continue
                try:
                    result.append(float(item))
                except (TypeError, ValueError):
                    continue
            return result

        return []

    def get_samples(self, obj):
        if hasattr(obj, "get_sample_values"):
            return obj.get_sample_values()
        return self._extract_samples(getattr(obj, "raw_data", None))

    def get_pair_abs_values(self, obj):
        if hasattr(obj, "get_pairs"):
            return obj.get_pairs()
        return []


    def get_pair_count(self, obj):
        return len(self.get_pair_abs_values(obj))

    def get_max_sample(self, obj):
        samples = self.get_samples(obj)
        return max(samples) if samples else 0.0

    def get_avg_sample(self, obj):
        samples = self.get_samples(obj)
        if not samples:
            return 0.0
        return sum(samples) / len(samples)

    def get_non_zero_sample(self, obj):
        samples = self.get_samples(obj)
        return len([value for value in samples if value != 0])


class ProgeoRainEventSerializer(serializers.ModelSerializer):
    """A rain event of a location (ProgeoRainEvent) - ISO datetimes, like the
    alarms the timeline draws it next to."""

    start = serializers.DateTimeField(format=None, read_only=True)
    end = serializers.DateTimeField(format=None, read_only=True)
    duration_hours = serializers.FloatField(read_only=True)

    class Meta:
        model = ProgeoRainEvent
        fields = ["id", "location", "start", "end", "duration_hours", "amount"]
