"""Serializers of the alarms, daily alarm reports and escalations."""

from django.db.models import Prefetch, prefetch_related_objects
from django.utils import timezone
from rest_framework import serializers

from progeo.v1.models import (
    AlarmDailyReport,
    ProgeoAlarm,
    ProgeoEscalation,
    ProgeoEscalationEntry,
)
from progeo.v1.serializers.base import ProgeoBaseSerializer


class AlarmDailyReportSerializer(ProgeoBaseSerializer):
    clazz = serializers.SerializerMethodField("get_clazz_name")
    date = serializers.DateField(format="%Y-%m-%d", read_only=True)
    # Machine-readable timestamps for the frontend graph.
    last_fetched = serializers.DateTimeField(format=None, read_only=True)
    last_updated = serializers.DateTimeField(format=None, read_only=True)
    # Explicit JSON fields so the frontend receives real objects/arrays (the
    # former jsonfield.JSONField was emitted as raw JSON *strings*).
    projects = serializers.JSONField(read_only=True)
    locations = serializers.JSONField(read_only=True)
    sensors = serializers.JSONField(read_only=True)
    hourly = serializers.JSONField(read_only=True)
    top_alarms = serializers.JSONField(read_only=True)

    class Meta:
        model = AlarmDailyReport
        fields = "__all__"

    @staticmethod
    def get_clazz_name(_):
        return "AlarmDailyReport"


class ProgeoAlarmSerializer(ProgeoBaseSerializer):
    clazz = serializers.SerializerMethodField("get_clazz_name")
    device = serializers.SerializerMethodField("get_device")
    location = serializers.SerializerMethodField("get_location")
    is_active = serializers.SerializerMethodField("get_is_active")
    duration_seconds = serializers.SerializerMethodField("get_duration_seconds")
    evaluated_by = serializers.SerializerMethodField("get_evaluated_by")
    severity = serializers.SerializerMethodField("get_severity")

    # Explicit JSON fields so the frontend receives real arrays/objects
    # (required e.g. for the sensor pair list; the former jsonfield.JSONField
    # was emitted as raw JSON *strings*).
    max_values = serializers.JSONField(read_only=True)
    sensor_max_values = serializers.JSONField(read_only=True)

    # The project-wide DATETIME_FORMAT is a display-only pretty format
    # ("%d.%m.%Y, %H:%M") that is useless for the frontend timeline. Emit
    # machine-readable ISO-8601 datetimes instead (the UI formats them).
    triggered_at = serializers.DateTimeField(format=None, read_only=True)
    still_active_at = serializers.DateTimeField(format=None, read_only=True)
    normalized_at = serializers.DateTimeField(format=None, read_only=True)
    evaluated_at = serializers.DateTimeField(format=None, read_only=True)
    last_fetched = serializers.DateTimeField(format=None, read_only=True)
    last_updated = serializers.DateTimeField(format=None, read_only=True)

    class Meta:
        model = ProgeoAlarm
        fields = "__all__"


    @staticmethod
    def _measurement_cached(alarm):
        """True when alarm.measurement is already loaded (select_related or prefetch)."""
        if alarm._state.fields_cache.get("measurement"):
            return True
        prefetched = getattr(alarm, "_prefetched_objects_cache", None)
        return bool(prefetched and prefetched.get("measurement"))

    def to_representation(self, instance):
        # Safety net against N+1 queries: get_device()/get_location() walk
        # alarm -> measurement -> device -> location. When the queryset did
        # not select_related that chain, batch-load it for ALL sibling alarms
        # of this queryset (auto_prefetch attaches `_peers`) in a few IN (...)
        # queries instead of one lookup per alarm. Callers that already
        # select_related the chain pay nothing (cache check below).
        peers = getattr(instance, "_peers", None)
        if peers and len(peers) >= 2 and not self._measurement_cached(instance):
            prefetch_related_objects(
                list(peers.values()),
                Prefetch("measurement__device__location"),
            )
        return super().to_representation(instance)

    @staticmethod
    def get_clazz_name(_):
        return "ProgeoAlarm"

    @staticmethod
    def get_device(obj):
        device = obj.measurement.device
        return {
            "id": device.id,
            "mac": device.mac,
            "raw_hash": device.raw_hash,
            "display_name": device.display_name,
        }

    @staticmethod
    def get_location(obj):
        location = obj.measurement.device.location
        if location is None:
            return None
        return {
            "id": location.id,
            "project_id": location.project_id,
            "name": location.name,
        }

    @staticmethod
    def get_is_active(obj):
        return obj.normalized_at is None

    @staticmethod
    def get_duration_seconds(obj):
        """Seconds the alarm stayed/stays active (triggered -> normalized/now)."""
        if not obj.triggered_at:
            return None
        end = obj.normalized_at or timezone.now()
        duration = end - obj.triggered_at
        return max(0, int(duration.total_seconds()))

    @staticmethod
    def get_evaluated_by(obj):
        user = obj.evaluated_by
        if user is None:
            return None
        return {
            "id": user.pk,
            "username": getattr(user, "username", None),
        }

    @staticmethod
    def get_severity(obj):
        return obj.severity


def user_label(user):
    """Name of a user as the escalations show it: full name, else username."""
    if user is None:
        return None
    return user.get_full_name().strip() or user.username


class ProgeoEscalationEntrySerializer(serializers.ModelSerializer):
    """One line of an escalation's protocol."""

    author_name = serializers.SerializerMethodField()

    class Meta:
        model = ProgeoEscalationEntry
        fields = ["id", "kind", "author", "author_name", "text", "data", "created"]

    @staticmethod
    def get_author_name(obj):
        return user_label(obj.author)


class ProgeoEscalationSerializer(serializers.ModelSerializer):
    """An escalation; with context={"entries": True} also its protocol."""

    location_name = serializers.CharField(source="location.name", read_only=True)
    assigned_to_name = serializers.SerializerMethodField()
    created_by_name = serializers.SerializerMethodField()
    closed_by_name = serializers.SerializerMethodField()
    entry_count = serializers.SerializerMethodField()

    class Meta:
        model = ProgeoEscalation
        fields = [
            "id",
            "location",
            "location_name",
            "project_id",
            "title",
            "status",
            "assigned_to",
            "assigned_to_name",
            "created_by",
            "created_by_name",
            "created",
            "updated",
            "closed_at",
            "closed_by",
            "closed_by_name",
            "entry_count",
            "view_state",
        ]

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        if self.context.get("entries"):
            self.fields["entries"] = ProgeoEscalationEntrySerializer(many=True, read_only=True)
            # A customer's escalation (help_requests): replies can go to the
            # customer, closing needs a text for them.
            self.fields["customer"] = serializers.SerializerMethodField()

    @staticmethod
    def get_customer(obj):
        from progeo.helper.help_requests import is_customer_escalation

        return is_customer_escalation(obj, list(obj.entries.all()))

    @staticmethod
    def get_assigned_to_name(obj):
        return user_label(obj.assigned_to)

    @staticmethod
    def get_created_by_name(obj):
        return user_label(obj.created_by)

    @staticmethod
    def get_closed_by_name(obj):
        return user_label(obj.closed_by)

    @staticmethod
    def get_entry_count(obj):
        # Annotated by the list (entry_count), else counted.
        count = getattr(obj, "entry_count", None)
        return count if count is not None else obj.entries.count()
