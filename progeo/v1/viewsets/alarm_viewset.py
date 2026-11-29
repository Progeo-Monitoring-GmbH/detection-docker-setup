from collections import defaultdict
from datetime import datetime, timedelta
from types import SimpleNamespace

from django.db.models import F, Q
from django.utils import timezone
from rest_framework.authentication import SessionAuthentication
from rest_framework.decorators import action
from rest_framework.permissions import IsAuthenticated
from rest_framework_simplejwt.authentication import JWTAuthentication

from progeo.authentication import ExpiringTokenAuthentication
from progeo.decorator import require_held_permissions, require_module_permissions
from progeo.helper.account_db import account_db
from progeo.helper.basics import RequestFailed, RequestSuccess, elog
from progeo.helper.cacher import cache_save_and_return, search_cache
from progeo.helper.location_access import (
    accessible_locations_by_db,
    location_id_db,
    location_q,
    request_location_id,
    resolve_request_account,
    resolve_request_accounts,
    visible_locations_by_db,
)
from progeo.helper.mfs_log import create_MfS_log
from progeo.helper.project_dbs import map_databases, split_enabled
from progeo.helper.suspicion_clusters import computed_suspicion_points
from progeo.v1.models import (
    ProgeoAlarm,
    ProgeoLocation,
    ProgeoMeasurement,
    ProgeoRainEvent,
)
from progeo.v1.serializers import ProgeoAlarmSerializer, ProgeoRainEventSerializer
from progeo.v1.viewsets.progeo_model_viewset import ProgeoModalViewSet
from progeo.v1.viewsets.setup_viewset import _get_controller_account

# Kept as an alias for readability at call sites below.
STATUS_ACKNOWLEDGED = ProgeoAlarm.Status.QUITTIERT

# Default window for the alarm list; keep the payload bounded.
DEFAULT_ALARM_DAYS = 14
# Longest history the location views offer (3 years, see frontend timeRanges.ts).
MAX_HISTORY_DAYS = 1096
# The locations overview's "active alarms" list stays bounded.
ACTIVE_ALARMS_LIMIT = 1000


def visible_alarms(queryset, user):
    """`queryset` without the alarms of archived measurements unless `user`
    sees those (ProgeoMeasurement.shows_archived): archiving test or faulty
    data also clears the suspected leaks, counts and lists it raised."""
    if ProgeoMeasurement.shows_archived(user):
        return queryset
    return queryset.filter(measurement__archived=False)


class AlarmViewSet(ProgeoModalViewSet):
    serializer_class = ProgeoAlarmSerializer
    authentication_classes = [JWTAuthentication, ExpiringTokenAuthentication, SessionAuthentication]
    permission_classes = [IsAuthenticated]

    @staticmethod
    def _resolve_request_account(request):
        return resolve_request_account(request, fallback_account=_get_controller_account())

    # ?location= names the database (alarm ids are only unique per database with the split on).
    _location_id = staticmethod(request_location_id)
    _db_for = staticmethod(location_id_db)

    @staticmethod
    def _locations_by_db(request, account, location_ids=None):
        return visible_locations_by_db(request.user, account, location_ids)

    # Project databases per ?chunk= of the overview - each a query (and its
    # rain events); a few hundred at once kept the alarms page waiting.
    CHUNK_DATABASES = 20

    @staticmethod
    def _chunk_index(request):
        """?chunk= as an int, None without it; ValueError for anything else."""
        raw = request.query_params.get("chunk")
        if raw in (None, ""):
            return None
        index = int(raw)
        if index < 0:
            raise ValueError(raw)
        return index

    @require_held_permissions("module_alarms_enabled")
    def list(self, request, *args, **kwargs):
        """The alarms in the window (?days= or ?from=/?to=, ?location=) with
        their locations' rain events. The overview (no ?location=) asks in
        chunks: ?chunk=<k> lists the alarms of the k-th slice of project
        databases (CHUNK_DATABASES) and says how many `chunks` there are -
        chunk 0 first, then the rest, the page fills as they come. Without
        the split there is one chunk. No ?chunk=: everything at once."""
        try:
            chunk = self._chunk_index(request)
        except ValueError:
            return RequestFailed({"reason": "chunk must be a non-negative integer"})
        cache_key, _cache = search_cache(request)
        if not kwargs.get("no_cache", False) and _cache:
            return _cache
        account = self._resolve_request_account(request)
        if split_enabled() and account and self._location_id(request) is None:
            # The overview spans every visible location - their alarms are
            # spread over the project databases: collect them per database.
            groups = self._locations_by_db(request, account)
            chunk_info = {}
            if chunk is not None:
                databases = sorted(groups)
                slices = [databases[start:start + self.CHUNK_DATABASES]
                          for start in range(0, len(databases), self.CHUNK_DATABASES)] or [[]]
                if chunk >= len(slices):
                    return RequestFailed({"reason": f"chunk {chunk} out of range (0..{len(slices) - 1})"})
                groups = {db_name: groups[db_name] for db_name in slices[chunk]}
                chunk_info = {"chunk": chunk, "chunks": len(slices)}

            def alarms_of(db_name):
                # Serialized here: lazy relations use this database's connection before it closes.
                alarms = self.get_serializer(self.get_queryset(db_name=db_name).filter(
                    measurement__device__location_id__in=groups[db_name]
                ), many=True).data
                return alarms, self._rain_events(db_name, alarms)

            chunks = list(map_databases(alarms_of, groups))
            data = [alarm for alarms, _rain in chunks for alarm in alarms]
            rain = [event for _alarms, events in chunks for event in events]
            # Like order_by("-triggered_at", "-id") - Postgres puts NULL first when descending.
            data.sort(key=lambda alarm: (alarm.get("triggered_at") is None, alarm.get("triggered_at") or "",
                                         alarm.get("id") or 0), reverse=True)
            return cache_save_and_return(cache_key, {"alarms": data, "rain_events": rain, **chunk_info})
        if chunk:
            # One database (no split, or one location): everything is chunk 0.
            return RequestFailed({"reason": f"chunk {chunk} out of range (0..0)"})
        data = self.get_serializer(self.get_queryset(), many=True).data
        location_id = self._location_id(request)
        rows_db = self._db_for(account, location_id) if account else None
        # One location's view: its rain even without an alarm in the window -
        # if the user sees the location (like its alarms, location_q).
        shown = (
            {location_id}
            if account and location_id is not None
            and ProgeoLocation.objects.using(account_db(account))
            .filter(location_q(request.user, account), pk=location_id).exists()
            else set()
        )
        rain = self._rain_events(rows_db, data, shown) if rows_db else []
        chunk_info = {"chunk": 0, "chunks": 1} if chunk is not None else {}
        return cache_save_and_return(cache_key, {"alarms": data, "rain_events": rain, **chunk_info})

    def _rain_events(self, db_name, alarms, location_ids=()):
        """The rain events (ProgeoRainEvent) of the serialized `alarms`'
        locations, plus `location_ids`, in the list's time window - the
        timeline draws them on each location's lane. Rain events live in the
        database of the alarms."""
        location_ids = {alarm["location"]["id"] for alarm in alarms if alarm.get("location")} | set(location_ids)
        if not location_ids:
            return []
        window_start, window_end = self._window()
        events = (
            ProgeoRainEvent.objects.using(db_name)
            .filter(location_id__in=location_ids, end__gte=window_start, start__lte=window_end)
            .order_by("location_id", "start")
        )
        return ProgeoRainEventSerializer(events, many=True).data

    @require_module_permissions("module_measurements_enabled")
    @action(detail=False, url_path="location_summary", methods=["GET"])
    def location_summary(self, request, *args, **kwargs):
        """
        Lightweight per-location alarm counts within the default window, so
        the locations overview can color rows without loading every alarm.
        Optional `ids` (comma-separated) scopes the summary to those
        location ids, e.g. the rows currently visible on a paginated table.
        Covers every account of the user, like /v1/location/min/ lists them.

        Counts what the portal calls an alarm case - a Verdachtsstelle, i.e.
        one sensor (`clusters`, sidebar badge), not ProgeoAlarm rows: a
        sensor hovering around its threshold raises a new row on every
        re-trigger, dozens per case. `count`: sensors with alarms in the
        window, `active`: those of them with an unresolved alarm.
        Returns {"locations": {<location_id>: {"count": n, "active": m}}}.
        """
        accounts = resolve_request_accounts(request, fallback_account=_get_controller_account())
        if not accounts:
            return RequestSuccess({"locations": {}})

        ids_param = request.query_params.get("ids", "")
        try:
            location_ids = [int(value) for value in ids_param.split(",") if value.strip()]
        except ValueError:
            return RequestFailed({"reason": "ids must be a comma-separated list of integers"})

        try:
            days = int(request.query_params.get("days", DEFAULT_ALARM_DAYS))
        except (TypeError, ValueError):
            days = DEFAULT_ALARM_DAYS
        days = max(1, min(days, 365))
        cutoff = timezone.now() - timedelta(days=days)

        # {database: visible location ids} - with the split on, the locations'
        # alarms are spread over the project databases. Only their ids per
        # database: location_q there would cost a membership query each.
        groups = accessible_locations_by_db(request.user, accounts, location_ids)
        # Once here - not per database inside the threads.
        show_archived = ProgeoMeasurement.shows_archived(request.user)

        def summary_rows(db_name):
            rows = (
                ProgeoAlarm.objects.using(db_name)
                .filter(measurement__device__location_id__in=groups[db_name])
                .filter(
                    # Still-active alarms count regardless of age - otherwise an
                    # alarm that's never been acknowledged silently drops out of
                    # the summary (and the row's yellow marker) once it's older
                    # than the window, even though it's still unresolved.
                    Q(normalized_at__isnull=True)
                    | Q(triggered_at__gte=cutoff)
                    | Q(triggered_at__isnull=True, last_fetched__gte=cutoff)
                )
            )
            if not show_archived:
                rows = rows.filter(measurement__archived=False)
            # Only what the sensor grouping needs - not whole alarm rows.
            return list(rows.values(
                "measurement__device__location_id", "sensor_id", "sensor_max_values", "normalized_at",
            ))

        rows = [row for chunk in map_databases(summary_rows, groups) for row in chunk]
        return RequestSuccess({"locations": self._summarize_by_sensor(rows)})

    @classmethod
    def _summarize_by_sensor(cls, rows):
        """{location id: {"count", "active"}} of alarm `rows` (dicts with
        measurement__device__location_id, sensor_id, sensor_max_values,
        normalized_at): the Verdachtsstellen per location - the sensors the
        alarms reported over-threshold, grouped like `clusters`
        (_group_alarms_by_sensor) - and how many of them are still open."""
        sensors, open_sensors = defaultdict(set), defaultdict(set)
        for row in rows:
            location_id = row["measurement__device__location_id"]
            if location_id is None:
                continue
            alarm = SimpleNamespace(sensor_max_values=row["sensor_max_values"], sensor_id=row["sensor_id"],
                                    max_value=None)
            for sensor_id, _value in cls._sensor_max_value_pairs(alarm):
                sensors[location_id].add(sensor_id)
                if row["normalized_at"] is None:
                    open_sensors[location_id].add(sensor_id)
        return {
            str(location_id): {"count": len(found), "active": len(open_sensors[location_id])}
            for location_id, found in sensors.items()
        }

    @require_module_permissions("module_measurements_enabled")
    @action(detail=False, url_path="active", methods=["GET"])
    def active(self, request, *args, **kwargs):
        """
        Every still-active alarm (not normalized, regardless of age - the
        "active" of location_summary) of all locations the user sees, for the
        locations overview's "Active alarms" list. Newest first, at most
        ACTIVE_ALARMS_LIMIT. Returns {"alarms": [...], "truncated": bool}.
        """
        accounts = resolve_request_accounts(request, fallback_account=_get_controller_account())
        if not accounts:
            return RequestSuccess({"alarms": [], "truncated": False})
        groups = accessible_locations_by_db(request.user, accounts)
        show_archived = ProgeoMeasurement.shows_archived(request.user)

        def active_rows(db_name):
            alarms = ProgeoAlarm.objects.using(db_name)
            if not show_archived:
                alarms = alarms.filter(measurement__archived=False)
            return list(
                alarms
                .filter(measurement__device__location_id__in=groups[db_name], normalized_at__isnull=True)
                .order_by(F("triggered_at").desc(nulls_last=True), "-id")
                .values(
                    "id", "triggered_at", "last_fetched", "still_active_at", "status",
                    "sensor_id", "max_value", "threshold",
                    "measurement__device_id", "measurement__device__raw_hash",
                    "measurement__device__mac", "measurement__device__hardware",
                    "measurement__device__location_id", "measurement__device__location__name",
                    "measurement__device__location__project_id", "measurement__device__location__city",
                )[:ACTIVE_ALARMS_LIMIT + 1]
            )

        rows = [row for chunk in map_databases(active_rows, groups) for row in chunk]
        # Newest first over all databases; untriggered rows by their fetch time,
        # rows without any time last. No datetime stand-in: naive (USE_TZ off)
        # and aware times don't compare.
        def newest(row):
            at = row["triggered_at"] or row["last_fetched"]
            return at is not None, at, row["id"]

        rows.sort(key=newest, reverse=True)

        def iso(value):
            return value.isoformat() if value else None

        alarms = [
            {
                "id": row["id"],
                "triggered_at": iso(row["triggered_at"] or row["last_fetched"]),
                "still_active_at": iso(row["still_active_at"]),
                "status": ProgeoAlarm.Status(row["status"]).label if row["status"] in ProgeoAlarm.Status.values else None,
                "sensor_id": row["sensor_id"],
                "max_value": row["max_value"],
                "threshold": row["threshold"],
                "device": {
                    "id": row["measurement__device_id"],
                    "raw_hash": row["measurement__device__raw_hash"],
                    # ProgeoDevice.display_name
                    "display_name": row["measurement__device__mac"] or row["measurement__device__hardware"]
                                    or row["measurement__device__raw_hash"],
                },
                "location": {
                    "id": row["measurement__device__location_id"],
                    "name": row["measurement__device__location__name"],
                    "project_id": row["measurement__device__location__project_id"],
                    "city": row["measurement__device__location__city"],
                },
            }
            for row in rows[:ACTIVE_ALARMS_LIMIT]
        ]
        return RequestSuccess({"alarms": alarms, "truncated": len(rows) > ACTIVE_ALARMS_LIMIT})

    @require_module_permissions("module_measurements_enabled")
    @action(detail=False, url_path="clusters", methods=["GET"])
    def clusters(self, request, *args, **kwargs):
        """
        A "Verdachtsstelle" is one sensor: every sensor_id an alarm reported
        as over-threshold (ProgeoAlarm.sensor_max_values - already filtered
        to over-threshold readings when the alarm was evaluated, see
        evaluate_measurements_db) is grouped into its own Verdachtsstelle,
        rolling up the worst state/severity and peak reading across every
        alarm that flagged it. One alarm can touch several sensors, so it
        can contribute to more than one Verdachtsstelle.

        Also returns the `top_sensors` most frequently responsible for an
        alarm in the same window, for the "top 5" chart.

        Uses the same time-window filter as location_summary: still-active
        alarms always count, others only within `days`. Required `location`;
        optional `days` (default DEFAULT_ALARM_DAYS).
        Returns {"clusters": [...], "top_sensors": [...]}, clusters sorted
        most urgent (neu) first, then highest reading first.
        """
        loaded = self._location_alarms(request)
        if not isinstance(loaded, tuple):
            return loaded
        _account, _db, _location_id, alarms = loaded
        if alarms is None:
            return RequestSuccess({"clusters": [], "top_sensors": []})

        groups = self._group_alarms_by_sensor(alarms)
        clusters = self._sorted_clusters(groups)

        return RequestSuccess({
            "clusters": clusters,
            "top_sensors": self._top_sensors(groups),
        })

    def _location_alarms(self, request):
        """The alarms of ?location= in the ?days= window, as clusters reads
        them: (account, db, location_id, alarms) - alarms None without an
        account - or the RequestFailed of an invalid request."""
        account = self._resolve_request_account(request)
        location_id = request.query_params.get("location")
        if not location_id:
            return RequestFailed({"reason": "location is required"})
        try:
            location_id = int(location_id)
        except (TypeError, ValueError):
            return RequestFailed({"reason": "location must be an integer"})

        try:
            days = int(request.query_params.get("days", DEFAULT_ALARM_DAYS))
        except (TypeError, ValueError):
            days = DEFAULT_ALARM_DAYS
        # Up to 3 years: the Zeitreihe's longest range (one location only).
        days = max(1, min(days, MAX_HISTORY_DAYS))
        cutoff = timezone.now() - timedelta(days=days)

        if not account:
            return None, None, location_id, None
        db = self._db_for(account, location_id)
        alarms = list(
            visible_alarms(ProgeoAlarm.objects.using(db), request.user)
            .filter(location_q(request.user, account, "measurement__device__location__"))
            .filter(measurement__device__location_id=location_id)
            .filter(
                Q(normalized_at__isnull=True)
                | Q(triggered_at__gte=cutoff)
                | Q(triggered_at__isnull=True, last_fetched__gte=cutoff)
            )
            .select_related("measurement__device", "evaluated_by")
            .order_by("triggered_at", "id")
        )
        return account, db, location_id, alarms

    @classmethod
    def _sorted_clusters(cls, groups):
        """The Verdachtsstellen (one per sensor) of `groups`, most urgent
        (neu) first, then highest reading first."""
        clusters = [
            cls._build_cluster(sensor_id, group_alarms)
            for sensor_id, group_alarms in groups.items()
        ]
        state_order = {"neu": 2, "quittiert": 1, "geloest": 0}
        clusters.sort(
            key=lambda cluster: (
                -state_order.get(cluster["state"], 2),
                -(cluster["max_value"] or 0),
            )
        )
        return clusters

    @require_module_permissions("module_measurements_enabled")
    @action(detail=False, url_path="computed-clusters", methods=["GET"])
    def computed_clusters(self, request, *args, **kwargs):
        """
        The over-threshold sensors of the ?days= window (every product's
        Status tab) aggregated into computed suspicion points (helper/
        suspicion_clusters.py, docs/mx_peel_suspicion_points.md) - a weighted
        KDE over the sensors' positions on the Lageplan and its peaks. Same
        parameters, scoping and window as clusters.

        Returns {"points": [...], "sigma": {lageplan: sigma}, "sensors": n}:
        each point with its position (x, y: the normalized coordinates of
        the heatmap's sensor_points; x_m, y_m on a calibrated plan), the
        Lageplan it lies on, strength (0..1 of the strongest), the member
        sensor_ids, worst state/severity, peak reading, first/last seen,
        pending_ack_alarm_ids (acknowledged via alarm/<id>/acknowledge) and
        the members' alarm history (alarms). A sensor not placed on a
        Lageplan is a point of its own without x/y.
        """
        loaded = self._location_alarms(request)
        if not isinstance(loaded, tuple):
            return loaded
        account, db, location_id, alarms = loaded
        if alarms is None:
            return RequestSuccess({"points": [], "sigma": {}, "sensors": 0})
        location = (
            ProgeoLocation.objects.using(db)
            .filter(location_q(request.user, account))
            .filter(pk=location_id)
            .first()
        )
        if location is None:
            return RequestSuccess({"points": [], "sigma": {}, "sensors": 0})
        clusters = self._sorted_clusters(self._group_alarms_by_sensor(alarms))
        points, sigmas = computed_suspicion_points(location, db, clusters)
        return RequestSuccess({"points": points, "sigma": sigmas, "sensors": len(clusters)})

    @classmethod
    def _sensor_max_value_pairs(cls, alarm):
        """Every (sensor_id, max_value) this alarm reported as over-threshold,
        falling back to the alarm's own sensor_id/max_value for legacy rows
        with no sensor_max_values (mirrors alarmPeakValue()'s fallback chain
        in frontend/src/main/alarmUtils.ts)."""
        pairs = alarm.sensor_max_values or []
        if pairs:
            return [
                (pair.get("sensor_id"), pair.get("max_value"))
                for pair in pairs
                if pair.get("sensor_id") is not None
            ]
        if alarm.sensor_id is not None:
            return [(alarm.sensor_id, alarm.max_value)]
        return []

    @classmethod
    def _sensor_peak_value(cls, alarm, sensor_id):
        """This alarm's highest recorded value for one specific sensor:
        prefers the per-measurement history (max_values, filtered to
        sensor_id), then falls back to the matching sensor_max_values/legacy
        entry."""
        best = None
        for entry in (alarm.max_values or []):
            if entry.get("sensor_id") != sensor_id:
                continue
            value = entry.get("value")
            if isinstance(value, (int, float)) and (best is None or value > best):
                best = value
        if best is not None:
            return best
        for pair_sensor_id, value in cls._sensor_max_value_pairs(alarm):
            if pair_sensor_id == sensor_id and isinstance(value, (int, float)):
                return value
        return None

    @classmethod
    def _sensor_measurement_history(cls, alarm, sensor_id):
        """Every per-measurement (ts, value) pair max_values recorded for one
        specific sensor during this alarm's life - the real time series
        behind the single _sensor_peak_value() snapshot. Used by
        _build_cluster to plot a proper Zeitreihe (one point per evaluated
        measurement) instead of one point per alarm row, which is too sparse
        for a "last 24h/7 days" view once an alarm has been open a while."""
        entries = []
        for entry in (alarm.max_values or []):
            if entry.get("sensor_id") != sensor_id:
                continue
            value = entry.get("value")
            ts = entry.get("ts")
            if isinstance(value, (int, float)) and ts:
                entries.append((ts, value))
        return entries

    @classmethod
    def _group_alarms_by_sensor(cls, alarms):
        """Group alarms by every sensor_id they reported over-threshold - one
        alarm can land in several sensors' groups. Returns {sensor_id: [alarms]}."""
        groups = defaultdict(list)
        for alarm in alarms:
            for sensor_id, _value in cls._sensor_max_value_pairs(alarm):
                groups[sensor_id].append(alarm)
        return groups

    @classmethod
    def _build_cluster(cls, sensor_id, alarms):
        """Roll up one Verdachtsstelle - a single sensor: its current state,
        the worst severity and its own peak reading across every alarm that
        flagged it (not the alarm's overall peak, which may belong to a
        different sensor of the same alarm), which member alarms are still
        pending acknowledgement, and a small alarm history for the expand
        panel.

        The state describes *now*, not the worst ever: "neu"/"quittiert"
        only while an alarm is still open (not normalized), else "geloest".
        Old unacknowledged alarms of a resolved sensor stay acknowledgeable
        via pending_ack_alarm_ids. `since` is the start of the current
        episode (re-triggers within ProgeoAlarm.EPISODE_GAP merged), and
        `resolved_at` when the sensor is no longer active."""
        status_to_state = {
            ProgeoAlarm.Status.NEU: "neu",
            ProgeoAlarm.Status.QUITTIERT: "quittiert",
            ProgeoAlarm.Status.GELOEST: "geloest",
            # STOERUNG is unused in practice today (no writer sets it) - treat
            # it as still needing attention rather than inventing a 4th state
            # the frontend doesn't model.
            ProgeoAlarm.Status.STOERUNG: "neu",
        }
        severity_order = {
            ProgeoAlarm.Severity.BEOBACHTEN: 0,
            ProgeoAlarm.Severity.ALARM: 1,
            ProgeoAlarm.Severity.KRITISCH: 2,
        }

        worst_severity = ProgeoAlarm.Severity.BEOBACHTEN
        max_value = None
        # The threshold the peak was judged against - the frontend shows
        # readings as their ratio to it.
        max_threshold = None
        ack_by = None
        ack_at = None
        pending_ack_alarm_ids = []
        devices_by_id = {}
        history = []

        for alarm in alarms:
            if alarm.measurement_id and alarm.measurement.device_id:
                devices_by_id[alarm.measurement.device_id] = alarm.measurement.device

            state = status_to_state.get(alarm.status, "neu")

            severity = alarm.severity
            if severity_order[severity] > severity_order[worst_severity]:
                worst_severity = severity

            peak = cls._sensor_peak_value(alarm, sensor_id)
            if peak is not None and (max_value is None or peak > max_value):
                max_value = peak
                max_threshold = alarm.threshold

            start = alarm.triggered_at or alarm.last_fetched

            if (alarm.status == ProgeoAlarm.Status.QUITTIERT and alarm.evaluated_by_id
                    and (ack_at is None or (alarm.evaluated_at and alarm.evaluated_at > ack_at))):
                ack_by = getattr(alarm.evaluated_by, "username", None)
                ack_at = alarm.evaluated_at

            if state == "neu":
                pending_ack_alarm_ids.append(alarm.id)

            measurement_history = cls._sensor_measurement_history(alarm, sensor_id)
            if measurement_history:
                for ts, value in measurement_history:
                    history.append({
                        "id": f"{alarm.id}:{ts}",
                        "triggered_at": ts,
                        "value": value,
                        "threshold": alarm.threshold,
                        "state": state,
                    })
            else:
                # Older alarms with no recorded per-measurement development -
                # fall back to the one-point-per-alarm snapshot.
                history.append({
                    "id": alarm.id,
                    "triggered_at": start.isoformat() if start else None,
                    "value": peak,
                    "threshold": alarm.threshold,
                    "state": state,
                })

        open_alarms = [alarm for alarm in alarms if alarm.normalized_at is None]
        if not open_alarms:
            current_state = "geloest"
        elif any(status_to_state.get(alarm.status, "neu") == "neu" for alarm in open_alarms):
            current_state = "neu"
        else:
            current_state = "quittiert"
        since, resolved_at = cls._current_episode(alarms)

        devices = [devices_by_id[key] for key in sorted(devices_by_id)]
        device_labels = [device.display_name for device in devices]
        history.sort(key=lambda entry: entry["triggered_at"] or "", reverse=True)
        # A long-running alarm's per-measurement history can otherwise grow
        # unbounded - keep the most recent slice (already newest-first).
        history = history[:500]

        return {
            "id": f"sensor-{sensor_id}",
            "sensor_id": sensor_id,
            "device_ids": [device.id for device in devices],
            "device_label": ", ".join(device_labels) if device_labels else None,
            "device_type": devices[0].type if devices else None,
            "alarm_ids": sorted(alarm.id for alarm in alarms),
            "state": current_state,
            "active": bool(open_alarms),
            "severity": worst_severity,
            "max_value": max_value,
            "threshold": max_threshold,
            # The device's pulldown code - staff can show readings in Ω.
            "pulldown": devices[0].pull_resistance if devices else None,
            "since": since,
            "resolved_at": resolved_at,
            "ack_by": ack_by,
            "ack_at": ack_at,
            "pending_ack_alarm_ids": pending_ack_alarm_ids,
            "alarms": history,
        }

    @staticmethod
    def _current_episode(alarms):
        """(since, resolved_at) of a sensor's latest episode: the trigger time
        of its first alarm and, once over, the normalization of its last.
        Walks back from the newest alarm while each re-trigger followed the
        previous normalization within ProgeoAlarm.EPISODE_GAP."""
        timed = sorted(
            (alarm for alarm in alarms if alarm.triggered_at or alarm.last_fetched),
            key=lambda alarm: alarm.triggered_at or alarm.last_fetched,
        )
        if not timed:
            return None, None
        episode_start = len(timed) - 1
        while episode_start > 0:
            previous, current = timed[episode_start - 1], timed[episode_start]
            current_start = current.triggered_at or current.last_fetched
            if previous.normalized_at and current_start - previous.normalized_at > ProgeoAlarm.EPISODE_GAP:
                break
            episode_start -= 1
        episode = timed[episode_start:]
        since = episode[0].triggered_at or episode[0].last_fetched
        if any(alarm.normalized_at is None for alarm in episode):
            return since, None
        return since, max(alarm.normalized_at for alarm in episode)

    @classmethod
    def _top_sensors(cls, groups, limit=5):
        """The `limit` sensors most often responsible for an alarm in this
        window, ranked by alarm count (ties broken by highest peak reading) -
        the data behind the Status tab's "Top 5 Sensoren" chart."""
        rows = []
        for sensor_id, alarms in groups.items():
            peak = None
            for alarm in alarms:
                value = cls._sensor_peak_value(alarm, sensor_id)
                if value is not None and (peak is None or value > peak):
                    peak = value
            rows.append({
                "sensor_id": sensor_id,
                "alarm_count": len(alarms),
                "max_value": peak,
            })
        rows.sort(key=lambda row: (-row["alarm_count"], -(row["max_value"] or 0)))
        return rows[:limit]

    @require_module_permissions("module_measurements_enabled")
    def retrieve(self, request, pk=None, *args, **kwargs):
        return super().retrieve(request, *args, pk=pk, **kwargs)

    @require_module_permissions("module_measurements_enabled")
    @action(detail=True, url_path="acknowledge", methods=["POST"])
    def acknowledge(self, request, pk=None, *args, **kwargs):
        """
        Acknowledge an alarm: stores who evaluated it and when, and flips the
        status to "quittiert" (1). Idempotent - acknowledging an already
        acknowledged alarm keeps the original evaluated_at/evaluated_by.
        """
        account = self._resolve_request_account(request)
        if not account:
            return RequestFailed({"reason": "Alarm not found"})
        # With the split on, ?location= (or "location" in the body) names the
        # database - alarm ids are only unique within one database.
        db_name = self._db_for(account, self._location_id(request))
        # Bypass the list window (last N days) so any alarm owned by the
        # account can be acknowledged, not just recently triggered ones.
        alarm = (
            ProgeoAlarm.objects.using(db_name)
            .select_related("measurement__device__location")
            .filter(location_q(request.user, account, "measurement__device__location__"))
            .filter(pk=pk)
            .first()
        )
        if alarm is None:
            return RequestFailed({"reason": "Alarm not found"})

        if alarm.status != STATUS_ACKNOWLEDGED or alarm.evaluated_at is None:
            user = getattr(request, "user", None)
            alarm.evaluated_at = timezone.now()
            # By id: the database router forbids assigning a User instance
            # (default DB) to a model of an account database.
            alarm.evaluated_by_id = user.pk if user and user.is_authenticated else None
            alarm.status = STATUS_ACKNOWLEDGED
            alarm.save(
                using=db_name,
                update_fields=["evaluated_at", "evaluated_by", "status"],
            )
            # Stops the reminders of the location's alarm case once all its
            # alarms are acknowledged (helper/notification_cases.py).
            try:
                from progeo.helper.notification_cases import sync_alarm_cases

                sync_alarm_cases(db_name, alarm.measurement.device.location_id)
            except Exception as exc:  # noqa: BLE001 - the acknowledge itself stands
                elog(f"[alarm acknowledge] Could not sync the alarm case of alarm {alarm.pk}: {exc}")

        create_MfS_log(request)

        serializer = ProgeoAlarmSerializer(alarm)
        return RequestSuccess(serializer.data)

    def _window_params(self):
        """(from, to, cutoff) of the list: the explicit ?from= / ?to= window
        (ISO-8601, each None if missing or invalid) and the ?days= cutoff."""
        # Default window: last two weeks. Overridable via ?days=.
        try:
            days = int(self.request.query_params.get("days", DEFAULT_ALARM_DAYS))
        except (TypeError, ValueError):
            days = DEFAULT_ALARM_DAYS
        days = max(1, min(days, 365))
        cutoff = timezone.now() - timedelta(days=days)

        # Optional explicit time window (ISO-8601): overrides `days` so the
        # frontend can load older alarms incrementally without re-fetching the
        # whole window (mirrors the heatmap/measurements endpoints). Each side
        # is optional; a missing side falls back to `days`/now.
        time_from = self.request.query_params.get("from")
        time_to = self.request.query_params.get("to")
        try:
            if time_from:
                time_from = datetime.fromisoformat(time_from)
            if time_to:
                time_to = datetime.fromisoformat(time_to)
        except (TypeError, ValueError):
            # Invalid window params: ignore them and fall back to ?days=.
            time_from = time_to = None
        return time_from or None, time_to or None, cutoff

    def _window(self):
        """[start, end] the list covers: ?from=/?to=, else ?days= up to now."""
        time_from, time_to, cutoff = self._window_params()
        return (time_from if time_from is not None else cutoff), (time_to if time_to is not None else timezone.now())

    def get_queryset(self, db_name=None):
        """Alarms in the window - in `db_name`, else in the database of
        ?location= (retrieve: alarm ids are only unique per database with the
        split on), else the account's."""
        account = self._resolve_request_account(self.request)
        if not account:
            return ProgeoAlarm.objects.none()

        time_from, time_to, cutoff = self._window_params()

        # Optional location filter (?location=<pk>) for the per-location view.
        location_raw = self.request.query_params.get("location")
        location_id = None
        if location_raw not in [None, ""]:
            try:
                location_id = int(location_raw)
            except (TypeError, ValueError):
                location_id = None

        if time_from is not None or time_to is not None:
            window_start = time_from if time_from is not None else cutoff
            window_end = time_to if time_to is not None else timezone.now()
            alarm_filter = (
                Q(triggered_at__range=(window_start, window_end))
                | Q(triggered_at__isnull=True, last_fetched__range=(window_start, window_end))
            )
        else:
            alarm_filter = (
                Q(triggered_at__gte=cutoff)
                | Q(triggered_at__isnull=True, last_fetched__gte=cutoff)
            )

        queryset = (
            visible_alarms(ProgeoAlarm.objects.using(db_name or self._db_for(account, location_id)), self.request.user)
            .filter(location_q(self.request.user, account, "measurement__device__location__"))
            .filter(alarm_filter)
            .select_related("measurement__device__location")
            .order_by("-triggered_at", "-id")
        )
        if location_id is not None:
            queryset = queryset.filter(measurement__device__location_id=location_id)
        return queryset
