"""Serializers of the measurements and rain events."""

from rest_framework import serializers

from progeo.v1.models import ProgeoMeasurement, ProgeoRainEvent
from progeo.v1.serializers.base import ProgeoBaseSerializer


class ProgeoMeasurementSerializer(ProgeoBaseSerializer):
    """A measurement with its sample values and what derives from them:
    samples, pair_abs_values, pair_count, max_sample, avg_sample and
    non_zero_sample (to_representation - computed once per measurement)."""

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
        ]

    def to_representation(self, instance):
        data = super().to_representation(instance)
        # The potentials once (cleaned by the noise profile) - every field
        # below derives from them.
        eigen, wirk = instance.potentials()
        samples = instance.interleaved(eigen, wirk)
        pairs = instance.pair_values(eigen, wirk)
        data["samples"] = samples
        data["pair_abs_values"] = pairs
        data["pair_count"] = len(pairs)
        data["max_sample"] = max(samples) if samples else 0.0
        data["avg_sample"] = sum(samples) / len(samples) if samples else 0.0
        data["non_zero_sample"] = sum(1 for value in samples if value != 0)
        return data


class ProgeoRainEventSerializer(serializers.ModelSerializer):
    """A rain event of a location (ProgeoRainEvent) - ISO datetimes, like the
    alarms the timeline draws it next to."""

    start = serializers.DateTimeField(format=None, read_only=True)
    end = serializers.DateTimeField(format=None, read_only=True)
    duration_hours = serializers.FloatField(read_only=True)

    class Meta:
        model = ProgeoRainEvent
        fields = ["id", "location", "start", "end", "duration_hours", "amount"]
