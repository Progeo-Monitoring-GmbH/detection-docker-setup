"""LocationViewSet: a location's measurements - the list and its archive,
the heatmap and its video, the climate data, the measured range and
measurements on request."""
import math
import posixpath
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

from celery.result import AsyncResult
from django.conf import settings
from django.db.models import (
    Avg,
    Count,
    DurationField,
    ExpressionWrapper,
    F,
    Max,
    Min,
    OuterRef,
    Q,
    Subquery,
    Window,
)
from django.db.models.functions import Lag, TruncDay
from django.utils import timezone
from rest_framework.decorators import action

from progeo.decorator import require_module_permissions
from progeo.helper import (
    cad_import,
    device_overview,
    heatmap_cache,
    heatmap_video,
    plan_meters,
)
from progeo.helper.basics import RequestFailed, RequestSuccess, ilog
from progeo.helper.climate_heatmap import CLIMATE_METRICS, climate_frames
from progeo.helper.climate_heatmap import frame_step as climate_frame_step
from progeo.helper.demo import demo_export_throttle
from progeo.helper.device_kinds import LEAK, kind_q, parse_kind
from progeo.helper.heatmap_frames import HEAT_PROFILES, aligned_series, device_starts, sensor_values
from progeo.helper.project_db_partitions import PARTITION_TIME_ZONE
from progeo.helper.project_dbs import location_db
from progeo.helper.request_params import datetime_param, int_param
from progeo.helper.setting_changes import changes_of
from progeo.tasks import render_heatmap_video
from progeo.v1.models import (
    ProgeoDevice,
    ProgeoLageplan,
    ProgeoMeasurement,
    ProgeoMeasurePoint,
    ProgeoRainEvent,
)
from progeo.v1.serializers import ProgeoMeasurementSerializer, ProgeoRainEventSerializer
from progeo.v1.viewsets.alarm_viewset import MAX_HISTORY_DAYS
from progeo.v1.viewsets.location_common import (
    days_window,
    db_datetime,
    lean,
    location_data,
    window_days,
)
from progeo.v1.viewsets.noise_profiles_mixin import noise_view_of

# Upper bound for the browser-captured frames ZIP of the heatmap video export
# (matches nginx's client_max_body_size).
HEATMAP_VIDEO_MAX_UPLOAD_BYTES = 100 * 1024 * 1024

# When a measurement was taken: its receive time - a plain column, so the
# yearly partitions are pruned and the index is used.
MEASURED_TIME = F("last_fetched")
# ?kind= (helper/device_kinds.py) that is neither leak nor climate.
KIND_REASON = "kind must be leak or climate"
# Climate ranges up to this many days return every measurement, longer ones daily averages.
CLIMATE_RAW_DAYS = 31


def _rounded(value, digits=2):
    return round(value, digits) if value is not None else None


# The installation counts as offline once this many expected measurements are
# missing (the status page's "Anlage online/offline").
MISSED_FOR_OFFLINE = 3


def _device_spans(location, account, user, kind=None):
    """[(first, last measurement time, send interval in s)] of the location's
    devices - first and last None for a device without a measurement.
    `kind`: only the devices of that kind (device_kinds.py).
    One query: per device its oldest and its newest measurement by time - in a
    project database two lookups in the (device_id, last_fetched) index
    instead of reading every measurement of the location."""
    db_name = location_db(location, account)
    times = (
        ProgeoMeasurement.for_account(account, using=db_name, user=user)
        .filter(device=OuterRef("pk"))
        .values("last_fetched")
    )
    devices = (
        ProgeoDevice.objects.using(db_name)
        .filter(kind_q(kind), location=location)
        .annotate(
            first=Subquery(times.order_by("last_fetched")[:1]),
            last=Subquery(times.order_by("-last_fetched")[:1]),
        )
        .values_list("first", "last", "data_interval")
        .order_by("pk")
    )
    return list(devices)


def next_measurement_of(schedules):
    """When the location's next measurement is expected: per device its
    newest measurement plus its send interval (data_interval), the earliest
    of them. None without a measured device with an interval. May lie in the
    past (overdue). `schedules`: [(newest measurement, send interval in s)]."""
    return min((newest + timedelta(seconds=interval) for newest, interval in schedules), default=None)


def offline_after_of(schedules):
    """When the installation counts as offline: per device its newest
    measurement plus MISSED_FOR_OFFLINE send intervals, the latest of them -
    it reports while one of its devices still does. None without a measured
    device with an interval."""
    return max(
        (newest + timedelta(seconds=MISSED_FOR_OFFLINE * interval) for newest, interval in schedules),
        default=None,
    )


def latest_measurement_id_of(location, account, user, kind=None):
    """The id of the location's newest measurement (None without one) - the
    status page's cheap "is there new data?" check: one index lookup per
    device, pk is chronological. `kind`: only the devices of that kind."""
    db_name = location_db(location, account)
    newest = (
        ProgeoMeasurement.for_account(account, using=db_name, user=user)
        .filter(device=OuterRef("pk"))
        .order_by("-pk")
        .values("pk")[:1]
    )
    ids = (
        ProgeoDevice.objects.using(db_name)
        .filter(kind_q(kind), location=location)
        .annotate(newest=Subquery(newest))
        .values_list("newest", flat=True)
    )
    return max((newest_id for newest_id in ids if newest_id is not None), default=None)


def _iso(moment):
    return moment.isoformat() if moment else None


def _device_state(newest, interval):
    """{"last", "next", "offline_after"} of one device (ISO or None) - the
    status page counts its devices online from them ("4/5 online")."""
    # Devices without a send interval (data_interval 0) have no schedule.
    schedule = [(newest, interval)] if newest is not None and interval and interval > 0 else []
    return {
        "last": _iso(newest),
        "next": _iso(next_measurement_of(schedule)),
        "offline_after": _iso(offline_after_of(schedule)),
    }


def measurement_range_of(location, account, user, kind=None):
    """{"first", "last", "next", "offline_after", "devices"} of a location's
    measurements (measurement time); "next" is the expected next one
    (next_measurement_of), "offline_after" when the installation counts as
    offline (offline_after_of), "devices" per device of the location (also
    one without a measurement) its own (_device_state) - the status page
    shows how many of them report. `kind`: only the measurements of that kind
    of device (device_kinds.py). No count: it read every measurement of the
    location on each call, and no page shows it."""
    spans = _device_spans(location, account, user, kind)
    measured = [span for span in spans if span[1] is not None]
    first = min((first for first, _last, _interval in measured), default=None)
    last = max((last for _first, last, _interval in measured), default=None)
    # Devices without a send interval (data_interval 0) have no schedule.
    schedules = [(newest, interval) for _first, newest, interval in measured if interval and interval > 0]
    return {
        "first": _iso(first),
        "last": _iso(last),
        "next": _iso(next_measurement_of(schedules)),
        "offline_after": _iso(offline_after_of(schedules)),
        "devices": [_device_state(newest, interval) for _first, newest, interval in spans],
    }


# Heatmap in steps (?step=<seconds>): at most this many frames per request.
# The Status tab loads a location's whole history once in its finest step
# that stays below (30 min for 1 year), then groups it in the browser; frames
# without measurements aren't sent, so the payload follows the measurements.
HEATMAP_MAX_FRAMES = 20000
HEATMAP_MIN_STEP_SECONDS = 60
# ?latest=1 (the status page's "Letzte Messung"): the location's newest N
# measurements, one frame each.
LATEST_MEASUREMENTS = 10


def _spread_over_window(queryset, limit):
    """(at most `limit` measurements of `queryset`, oldest first, total count
    in it). A time window can hold far more measurements than a chart shows:
    instead of only the newest `limit`, they are spread evenly over the whole
    window - the oldest and the newest always included."""
    ids = list(queryset.order_by("last_fetched", "pk").values_list("pk", flat=True))
    total = len(ids)
    if total > limit:
        ids = [ids[-1]] if limit == 1 else [ids[round(i * (total - 1) / (limit - 1))] for i in range(limit)]
    return lean(queryset.filter(pk__in=ids).order_by("last_fetched", "pk")), total


# A device without a measurement for longer than this is offline - the
# Analyse tab shades such spans (frame slider, sum plot).
OFFLINE_GAP = timedelta(hours=24)


def _offline_spans(queryset, window_from, window_to):
    """The spans of the window [window_from, window_to (None: now)] in which
    the measurements of `queryset` (one device) are more than OFFLINE_GAP
    apart - from all of them, not the spread shown (a year's spread is far
    sparser than a day). The measurement before the window counts (a gap
    reaching into it), and the end: a device silent since is offline until
    then. A device without any measurement before the window's end has none.
    The gaps inside the window are found in the database (each measurement
    against the one before it) - only they are read, not every timestamp of
    the window (150,000 for three years of a 10-minute device)."""
    end = window_to or timezone.now()
    inside = queryset.filter(last_fetched__gte=window_from, last_fetched__lte=end)
    before = (queryset.filter(last_fetched__lt=window_from)
              .order_by("-last_fetched").values_list("last_fetched", flat=True).first())
    edges = inside.aggregate(first=Min("last_fetched"), last=Max("last_fetched"))
    if edges["first"] is None:
        silences = [(before, end)] if before is not None else []
    else:
        gaps = (
            inside.order_by()
            .annotate(previous=Window(Lag("last_fetched"), order_by=F("last_fetched").asc()))
            .annotate(silence=ExpressionWrapper(F("last_fetched") - F("previous"), output_field=DurationField()))
            .filter(silence__gt=OFFLINE_GAP)
            .order_by("last_fetched")
            .values_list("previous", "last_fetched")
        )
        silences = [(before, edges["first"])] if before is not None else []
        silences += [*gaps, (edges["last"], end)]
    return [
        {"from": max(start, window_from).isoformat(), "to": stop.isoformat()}
        for start, stop in silences
        if stop - start > OFFLINE_GAP
    ]


#: The Lageplan fields _sensor_points_data's meter positions read
#: (helper/plan_meters.py) - not the heat limitations and the rest of the row.
_METER_PLAN_FIELDS = (
    "id", "lageplan", "reference_x", "reference_y", "meters_per_pixel",
    "offset_x", "offset_y", "scale_x", "scale_y", "flip_y",
)


def _sensor_points_data(points, location, db_name, names=None, starts=None, pulldowns=None):
    """The sensor_points of a heatmap response: each ProgeoMeasurePoint with
    its normalized and metric position. `names` ({point pk: name}) stands in
    for points without a name of their own. `starts` and `pulldowns`: those
    of every device of the location (device_starts(..., pulldowns=)), when
    the caller has them already - else read here."""
    # Meter positions are measured on the point's own Lageplan (a location
    # may have several views, e.g. floors), else on the active one (the
    # one every view shows by default); None while it isn't calibrated.
    plans = list(
        ProgeoLageplan.objects.using(db_name).filter(location=location)
        .order_by(*ProgeoLageplan.ORDER).only(*_METER_PLAN_FIELDS)
    )
    plans_by_id = {plan.pk: plan for plan in plans}
    plan_sizes = {}
    if starts is None or pulldowns is None:
        # The devices' pulldown (ProgeoDevice.pull_resistance): staff can
        # show readings as the sensor's resistance, which needs it.
        pulldowns = {}
        starts = device_starts(location, db_name, pulldowns=pulldowns)

    def _meters_of(point):
        plan = plans_by_id.get(point.lageplan_id) or (plans[0] if plans else None)
        if plan is None or not plan_meters.is_calibrated(plan):
            return None
        if plan.pk not in plan_sizes:
            plan_sizes[plan.pk] = plan_meters.image_size(plan)
        return plan_meters.point_meters(point.nx, point.ny, plan, plan_sizes[plan.pk])

    sensor_points = []
    for point in points:
        meters = _meters_of(point)
        sensor_points.append({
            "pos": point.sensor_order,
            # Raw normalized coordinates - the Lageplan's own alignment
            # (offset/scale) maps them onto the plan, see SensorHeatmap2D.
            "x": round(point.nx, 4),
            "y": round(point.ny, 4),
            "x_m": round(meters[0], 2) if meters else None,
            "y_m": round(meters[1], 2) if meters else None,
            "name": point.name or (names or {}).get(point.pk),
            # smartex® dm: the sensor is its band line from x/y to here.
            "x_end": round(point.nx_end, 4) if point.nx_end is not None else None,
            "y_end": round(point.ny_end, 4) if point.ny_end is not None else None,
            "device": point.device_id,
            "pulldown": pulldowns.get(point.device_id),
            # Which pair (1-based) of its device's measurements the sensor is
            # now (first_sensor_order, or the sensor mapping); None without device.
            "pair": starts[point.device_id].pair_of(point.sensor_order) if point.device_id in starts else None,
            # The view (Lageplan) the point sits on, and its grid cell -
            # the smartex® dm lines join the sensors of one grid row.
            "lageplan": point.lageplan_id,
            "grid_x": point.grid_x,
            "grid_y": point.grid_y,
            "last_value": point.last_value,
            "threshold": point.threshold,
            # Switched off: triggers no alarm, every view draws it gray.
            "disabled": point.disabled,
        })
    return sensor_points


class LocationMeasurementsMixin:
    """The measurement actions of LocationViewSet
    (/v1/location/<pk>/measurements/, heatmap/, climate/, measurement-range/,
    request-measurement/ ...). The location lookups (_location,
    _staff_location) are the viewset's."""

    @action(detail=True, url_path="measurements/archive", methods=["GET", "POST"])
    def archive_measurements(self, request, pk=None, *args, **kwargs):
        """Staff (is_staff or is_superuser): archive the measurements of a span
        - only staff see them then (ProgeoMeasurement.archived, like the admin
        action), e.g. test measurements before the installation.
        GET ?from=&to=[&device=] counts them: {total, archived};
        POST {from, to, device?, archived: true|false} sets the flag on all of
        them: {changed, total, archived}. from/to ISO-8601 (last_fetched); without
        `device` every device of the location."""
        location, account = self._staff_location(request, pk)
        db_name = location_db(location, account)
        params = request.query_params if request.method == "GET" else request.data
        try:
            time_from = datetime.fromisoformat(str(params.get("from")))
            time_to = datetime.fromisoformat(str(params.get("to")))
        except (TypeError, ValueError):
            return RequestFailed({"reason": "from and to are required (ISO-8601)"})
        time_from, time_to = db_datetime(time_from), db_datetime(time_to)
        if time_to < time_from:
            return RequestFailed({"reason": "to must not be before from"})

        queryset = ProgeoMeasurement.objects.using(db_name).filter(
            device__location=location, last_fetched__gte=time_from, last_fetched__lte=time_to
        )
        device_id = params.get("device")
        if device_id in (None, ""):
            # The leak analysis archives its devices' measurements - not the
            # climate sensors' of the location (helper/device_kinds.py).
            queryset = queryset.filter(kind_q(LEAK, "device__"))
        else:
            try:
                device = ProgeoDevice.objects.using(db_name).filter(location=location, pk=int(device_id)).first()
            except (TypeError, ValueError):
                device = None
            if device is None:
                return RequestFailed({"reason": "Device not found"})
            queryset = queryset.filter(device=device)

        changed = 0
        if request.method == "POST":
            archived = params.get("archived", True)
            archived = archived if isinstance(archived, bool) else str(archived).lower() in ("1", "true", "yes", "on")
            changed = queryset.exclude(archived=archived).update(archived=archived)
            split = 0
            if changed:
                # An alarm running from the test phase into the real data is
                # split there - archived, the real part would be hidden too.
                from progeo.helper.alarm_archive_split import split_alarms_at_archive

                devices = set(queryset.order_by().values_list("device_id", flat=True).distinct())
                split = split_alarms_at_archive(db_name, devices, since=time_from, until=time_to)
            ilog(
                f"{request.user} {'archived' if archived else 'unarchived'} {changed} measurement(s) of location "
                f"{location.id} ({time_from} - {time_to}, device {device_id or 'all'}), {split} alarm(s) split off"
            )
        counts = queryset.aggregate(total=Count("pk"), archived=Count("pk", filter=Q(archived=True)))
        return RequestSuccess({"changed": changed, "total": counts["total"], "archived": counts["archived"]})

    @require_module_permissions("module_locations_enabled", "module_measurements_enabled")
    @action(detail=True, url_path="measurements", methods=["GET"])
    def measurements(self, request, pk=None, *args, **kwargs):
        params = request.query_params
        limit = int_param(params, "limit", 300, minimum=1, maximum=2000)
        year = int_param(params, "year")
        days = window_days(request)
        # With ?days=: the days up to ?to= (ISO-8601) instead of up to now -
        # the same period in the past (the Analyse tab's comparison).
        until = datetime_param(params, "to")
        device_id = int_param(params, "device")

        location, account = self._location(request, pk)
        db_name = location_db(location, account)
        # Staff: ?raw=1 / ?noise_profile=<id> instead of the active Störungsprofile.
        view, error = noise_view_of(request, location, db_name)
        if error:
            return error

        # The leak devices only: climate sensors (smartex io) have their own
        # tab (/climate/), their measurements carry no samples.
        queryset = ProgeoMeasurement.for_account(account, using=db_name, user=request.user).filter(
            kind_q(LEAK, "device__"), device__location=location
        )
        # One device at a time (?device=) - measurements of several devices don't
        # compare; by default the one that measured last.
        devices = list(ProgeoDevice.objects.using(db_name).filter(kind_q(LEAK), location=location).order_by("id"))
        if device_id is None:
            device_id = queryset.order_by("-pk").values_list("device_id", flat=True).first()
        elif device_id not in {device.pk for device in devices}:
            return RequestFailed({"reason": "Device not found"})
        if device_id is not None:
            queryset = queryset.filter(device_id=device_id)
        total = None
        offline = []
        if year:
            queryset = lean(queryset.select_related("device").filter(last_fetched__year=year).order_by("-id"))
        elif days:
            # The last `days` days (up to ?to=), at most `limit` measurements
            # spread over them - newest first.
            window_from, window_to = days_window(days, until)
            if device_id is not None:
                offline = _offline_spans(queryset, window_from, window_to)
            window = queryset.select_related("device").filter(last_fetched__gte=window_from)
            if window_to:
                window = window.filter(last_fetched__lte=window_to)
            queryset, total = _spread_over_window(window, limit)
            queryset.reverse()
        else:
            queryset = lean(queryset.select_related("device").order_by("-id")[:limit])

        with view:
            serialized = ProgeoMeasurementSerializer(queryset, many=True).data
        return RequestSuccess(
            {
                "location": location_data(location, account, request),
                "devices": [{"id": device.pk, "display_name": device.display_name} for device in devices],
                "device": device_id,
                "measurements": serialized,
                "count": len(serialized),
                # Measurements in the window (?days=), of which `count` are shown.
                "total": total if total is not None else len(serialized),
                # ?days=: the spans the device sent nothing for over 24 h.
                "offline": offline,
            }
        )

    @require_module_permissions("module_locations_enabled", "module_measurements_enabled")
    @action(detail=True, url_path="request-measurement/devices", methods=["GET"])
    def request_measurement_devices(self, request, pk=None, *args, **kwargs):
        """The devices of this location that can be asked for a fresh reading
        ("Messung anfordern") - only those with a chip_id identify a controller.
        kind: leak or climate (helper/device_kinds.py) - the status tab asks the devices of its kind."""
        from progeo.helper.device_kinds import kind_of_type

        location, account = self._location(request, pk)

        devices = ProgeoDevice.objects.using(location_db(location, account)).filter(location=location).order_by("id")
        requestable = [device for device in devices if (device.chip_id or "").strip()]
        return RequestSuccess({
            "devices": [
                {
                    "id": device.pk,
                    "display_name": device.display_name,
                    # The full name for the picker: name · model · hash.
                    "label": device_overview.device_label(device),
                    "kind": kind_of_type(device.type),
                    "chip_id": device.chip_id,
                    "device_ip": device.device_ip,
                }
                for device in requestable
            ],
            "count": len(requestable),
        })

    @require_module_permissions("module_locations_enabled", "module_measurements_enabled")
    @action(detail=True, url_path="request-measurement", methods=["POST"])
    def request_measurement(self, request, pk=None, *args, **kwargs):
        """Ask one device (`device` id) - or, without it, every requestable
        device of `kind` (leak / climate: the Status tab's shown one; none:
        all) - of this location for a fresh, on-demand reading (the Status
        tab's "Messung anfordern" button). Only devices with a chip_id are
        requested, and only reachable ones (a known device_ip).

        Fire-and-forget: a physical measurement can take minutes, so this
        dispatches `request_device_measurement` per device and returns
        immediately instead of blocking the request for the result - the new
        reading shows up on Status once `evaluate_measurements` (celery beat)
        picks it up, same as any regularly scheduled measurement.
        """
        from progeo.tasks import request_device_measurement

        location, account = self._location(request, pk)

        try:
            kind = parse_kind(request.data.get("kind"))
        except ValueError:
            return RequestFailed({"reason": "kind must be leak or climate"})
        devices = ProgeoDevice.objects.using(location_db(location, account)).filter(location=location).order_by("id")
        device_id = request.data.get("device")
        if device_id not in (None, ""):
            try:
                device_id = int(device_id)
            except (TypeError, ValueError):
                return RequestFailed({"reason": "device must be an integer"})
            device = next((candidate for candidate in devices if candidate.pk == device_id), None)
            if device is None:
                return RequestFailed({"reason": "Device not found for this location"})
            if not (device.chip_id or "").strip():
                return RequestFailed({"reason": "Device has no chip_id"})
            candidates = [device]
        else:
            # Every requestable device of the kind (no kind: of the location).
            candidates = [device for device in devices.filter(kind_q(kind)) if (device.chip_id or "").strip()]
        if not candidates:
            return RequestFailed({"reason": "No device with a chip_id for this location"})

        reachable = [device for device in candidates if device.device_ip]
        if not reachable:
            return RequestFailed({"reason": "No device with a known IP address for this location"})

        # The device's database: ids are only unique per database with the split on.
        task_ids = [request_device_measurement.delay(device.pk, device._state.db).id for device in reachable]

        return RequestSuccess({
            "requested_devices": len(reachable),
            "device_ids": [device.pk for device in reachable],
            "task_ids": task_ids,
        })

    @require_module_permissions("module_locations_enabled", "module_measurements_enabled")
    @action(detail=False, url_path="heatmap_video", methods=["POST"], throttle_classes=[demo_export_throttle()])
    def start_heatmap_video(self, request, *args, **kwargs):
        """Heatmap video export: takes the browser-captured frames ("frames",
        a ZIP of frames/frame_NNNN.png) and renders them into an MP4 in a
        celery task. Poll heatmap_video_result with the returned task_id.
        The same frames rendered before come back as `url` right away (no
        task); the same frames still rendering return that task's id.
        Allowed for the demo user too (DEMO_EXPORT_PATHS)."""
        frames = request.FILES.get("frames")
        if not frames:
            return RequestFailed({"reason": "Missing file: frames"})
        if frames.size > HEATMAP_VIDEO_MAX_UPLOAD_BYTES:
            return RequestFailed({"reason": "The frames upload is too large"})
        try:
            framerate = int(request.data.get("framerate", 2))
        except (TypeError, ValueError):
            return RequestFailed({"reason": "framerate must be an integer"})

        job_id = heatmap_video.content_job_id(frames, framerate)
        finished = heatmap_video.finished_result(job_id)
        if finished:
            return RequestSuccess({"task_id": None, "url": posixpath.join("media", finished)})
        task_id = heatmap_video.running_task(job_id)
        if task_id and AsyncResult(task_id).state == "FAILURE":
            task_id = None  # render it again
        if not task_id:
            heatmap_video.create_job(frames, job_id=job_id)
            task_id = render_heatmap_video.delay(job_id, framerate).id
            heatmap_video.remember_task(job_id, task_id)
        return RequestSuccess({"task_id": task_id})

    @require_module_permissions("module_locations_enabled", "module_measurements_enabled")
    @action(detail=False, url_path="heatmap_video_result", methods=["GET"])
    def heatmap_video_result(self, request, *args, **kwargs):
        """State of a heatmap video task; once done, `url` is the media path
        of the ZIP with frames + MP4."""
        task_id = (request.query_params.get("task_id") or "").strip()
        if not task_id:
            return RequestFailed({"reason": "Missing query parameter: task_id"})

        async_result = AsyncResult(task_id)
        payload = {"task_id": task_id, "state": async_result.state, "ready": async_result.ready()}
        if async_result.ready():
            if async_result.successful():
                path = (async_result.result or {}).get("path", "")
                payload["url"] = posixpath.join("media", path)
            else:
                payload["error"] = str(async_result.result)
        return RequestSuccess(payload)

    @require_module_permissions("module_locations_enabled", "module_measurements_enabled")
    @action(detail=True, url_path="heatmap", methods=["GET"])
    def get_heatmap_data(self, request, pk=None, *args, **kwargs):
        try:
            limit = int(request.query_params.get("limit", 300))
        except (TypeError, ValueError):
            return RequestFailed({"reason": "limit must be an integer"})
        limit = max(1, min(limit, 2000))

        # ?profile=: which value of a sensor the heat shows (HEAT_PROFILES).
        profile = request.query_params.get("profile") or "diff"
        if profile not in HEAT_PROFILES:
            return RequestFailed({"reason": f"profile must be one of {', '.join(HEAT_PROFILES)}"})

        # Optional time window (ISO-8601) so the frontend can scope the heatmap
        # to a selected alarm's active range instead of the newest N measurements.
        time_from = request.query_params.get("from")
        time_to = request.query_params.get("to")
        try:
            if time_from:
                time_from = datetime.fromisoformat(time_from)
            if time_to:
                time_to = datetime.fromisoformat(time_to)
        except (TypeError, ValueError):
            return RequestFailed({"reason": "from/to must be ISO-8601 timestamps"})
        # Or ?days=N: the last N days (up to ?to=, else now), spread over
        # them (see _spread_over_window).
        days = window_days(request)
        if days:
            time_from, time_to = days_window(days, time_to)

        # Or ?step=<seconds> (with from/to or days): every measurement of the
        # window, grouped into frames of that length (see step_frames).
        step = request.query_params.get("step")
        if step not in (None, ""):
            try:
                step = int(step)
            except (TypeError, ValueError):
                return RequestFailed({"reason": "step must be an integer (seconds)"})
            if step < HEATMAP_MIN_STEP_SECONDS:
                return RequestFailed({"reason": f"step must be at least {HEATMAP_MIN_STEP_SECONDS} seconds"})
            if not time_from:
                return RequestFailed({"reason": "step needs from (or days)"})
            time_from = db_datetime(time_from)
            time_to = db_datetime(time_to) or db_datetime(timezone.now())
            if time_to <= time_from:
                return RequestFailed({"reason": "to must be after from"})
            frames = math.ceil((time_to - time_from).total_seconds() / step)
            if frames > HEATMAP_MAX_FRAMES:
                return RequestFailed({
                    "reason": f"{frames} frames - at most {HEATMAP_MAX_FRAMES}, choose a larger step",
                    "max_frames": HEATMAP_MAX_FRAMES,
                })
        else:
            step = None

        # Or ?latest=1: the newest LATEST_MEASUREMENTS measurements, one frame
        # each (the status page's "Letzte Messung") - no window, no step.
        latest = request.query_params.get("latest") in ("1", "true")
        if latest:
            time_from = time_to = days = step = None

        # ?kind=leak: only the leak devices (a location with climate sensors
        # too - their measurements are no frames). Without it every device.
        try:
            kind = parse_kind(request.query_params.get("kind"))
        except ValueError:
            return RequestFailed({"reason": KIND_REASON})

        location, account = self._location(request, pk)
        db_name = location_db(location, account)

        # ?lageplan=<id>: only the sensors on that plan (the analyse page's
        # pick) - without it, every sensor of the location.
        lageplan = None
        lageplan_id = request.query_params.get("lageplan")
        if lageplan_id not in (None, ""):
            try:
                lageplan = ProgeoLageplan.objects.using(db_name).filter(location=location, pk=int(lageplan_id)).first()
            except (TypeError, ValueError):
                return RequestFailed({"reason": "lageplan must be an integer"})
            if lageplan is None:
                return RequestFailed({"reason": f"Lageplan {lageplan_id} is not at this location"})

        view, error = noise_view_of(request, location, db_name)
        if error:
            return error
        with view:
            return self._heatmap_response(
                request, location, account, db_name, limit, profile, time_from, time_to, days, step, lageplan,
                latest=latest, kind=kind,
            )

    def _heatmap_response(
        self, request, location, account, db_name, limit, profile, time_from, time_to, days, step, lageplan=None,
        latest=False, kind=None,
    ):
        queryset = ProgeoMeasurement.for_account(account, using=db_name, user=request.user).filter(
            kind_q(kind, "device__"), device__location=location
        )
        if lageplan is None:
            points = ProgeoMeasurePoint.objects.using(db_name).filter(location=location)
            plan_sensors = None
        else:
            # The plan's points (points_on_plan: the main plan also shows those
            # without a plan) - and only their devices' measurements, when
            # every point names its device.
            points = list(cad_import.points_on_plan(location, db_name, lageplan))
            plan_sensors = {point.sensor_order for point in points}
            if all(point.device_id for point in points):
                queryset = queryset.filter(device_id__in={point.device_id for point in points})
        # The mappings of every device once: the sensor points need all of
        # them, the frames those of `kind` (the same SensorMaps).
        pulldowns = {}
        all_starts = device_starts(location, db_name, pulldowns=pulldowns)
        if kind is None:
            starts = all_starts
        else:
            of_kind = set(
                ProgeoDevice.objects.using(db_name).filter(kind_q(kind), location=location).values_list("pk", flat=True)
            )
            starts = {pk: sensor_map for pk, sensor_map in all_starts.items() if pk in of_kind}

        # One of three modes - each gives (timestamps, {sensor: values aligned
        # with them}, number of measurements); sensors are keyed by
        # ProgeoMeasurePoint.sensor_order, so sensor_points[].pos finds its series.
        measured = None
        if latest:
            timestamps, data, total, measured = self._latest_frames(queryset, starts, profile)
        elif step:
            # The unchanged days of the window from the cache (blocks of a
            # day) - the view checked the access to the location before.
            timestamps, data, total = heatmap_cache.step_frames(
                queryset, time_from, time_to, step, starts, profile,
                db_name=db_name, location_id=location.pk, kind=(kind, lageplan.pk if lageplan else None),
            )
        else:
            timestamps, data, total = self._window_frames(queryset, starts, profile, time_from, time_to, days, limit)

        def on_plan(by_sensor):
            if plan_sensors is None:
                return by_sensor
            return {sensor: value for sensor, value in by_sensor.items() if sensor in plan_sensors}

        answer = {
            "location": location_data(location, account, request),
            "limit": limit,
            "from": time_from.isoformat() if time_from else None,
            "to": time_to.isoformat() if time_to else None,
            "days": days,
            # Seconds per frame (?step=); None: one frame per measurement.
            "step": step,
            "profile": profile,
            # Measurements in the window, of which len(timestamps) are frames.
            "total": total,
            "data": on_plan(data),
            "timestamps": timestamps,
            "sensor_points": _sensor_points_data(points, location, db_name, starts=all_starts, pulldowns=pulldowns),
            # The plan ?lageplan= picked (None: all of the location's sensors).
            "lageplan": lageplan.pk if lageplan else None,
        }
        if latest:
            answer["latest"] = True
            # Per sensor: when its newest value was measured (seconds).
            answer["measured"] = on_plan(measured)
        return RequestSuccess(answer)

    @staticmethod
    def _window_frames(queryset, starts, profile, time_from, time_to, days, limit):
        """One frame per measurement: of ?days= at most `limit`, spread over
        the window (_spread_over_window) - else the newest `limit` (of
        ?from=/?to=, if given)."""
        if time_from:
            queryset = queryset.filter(last_fetched__gte=time_from)
        if time_to:
            queryset = queryset.filter(last_fetched__lte=time_to)
        if days:
            rows, total = _spread_over_window(queryset, limit)
        else:
            # Newest `limit` measurements (pk order is chronological), then
            # reversed so the frames (slider and video export) run oldest -> newest.
            rows = lean(queryset.order_by("-pk")[:limit])
            rows.reverse()
            total = len(rows)
        timestamps = [row.last_fetched.timestamp() if row.last_fetched else None for row in rows]
        return timestamps, aligned_series([sensor_values(row, starts, profile) for row in rows]), total

    @staticmethod
    def _latest_frames(queryset, starts, profile):
        """?latest=1: the location's newest LATEST_MEASUREMENTS measurements
        (pk is chronological), one frame each, oldest -> newest - the plan
        shows the newest, the Zeitreihe and the sensor table all of them.
        A location's sensors can be split over devices (dm 1-300 / 301-558),
        each sends its own samples: every frame is the state at its
        measurement - a sensor keeps its device's previous value, from before
        the window too (so the first frames are complete). `starts`
        (device_starts) holds the devices asked for. Returns the three of
        every mode and `measured`: when each sensor's newest value was
        measured (seconds)."""
        newest = lean(queryset.order_by("-pk")[:LATEST_MEASUREMENTS])
        newest.reverse()
        rows = []
        if newest:
            # The value each device had before the window - one index lookup
            # per device, not a scan of the location's history.
            before = [
                measurement
                for device_id in starts
                for measurement in lean(
                    queryset.filter(device_id=device_id, pk__lt=newest[0].pk).order_by("-pk")[:1]
                )
            ]
            rows = sorted(before, key=lambda row: row.pk) + newest
        state, measured, timestamps, frames = {}, {}, [], []
        for index, measurement in enumerate(rows):
            ts = measurement.last_fetched.timestamp() if measurement.last_fetched else None
            for sensor, value in sensor_values(measurement, starts, profile).items():
                state[sensor] = value
                measured[sensor] = ts
            if index >= len(rows) - len(newest):
                timestamps.append(ts)
                frames.append(dict(state))
        return timestamps, aligned_series(frames), len(newest), measured

    @require_module_permissions("module_locations_enabled", "module_measurements_enabled")
    @action(detail=True, url_path="climate", methods=["GET"])
    def get_climate_data(self, request, pk=None, *args, **kwargs):
        """Humidity/temperature/battery series per device - the smartex io
        counterpart of `heatmap`. smartex io measurements carry no samples, only
        ProgeoMeasurement.humidity/temperature/battery, and a location has several
        devices, so every device gets its own series (oldest first). Also the
        battery voltage (battery_v) of IMEI devices, shown below their Zeitreihe,
        and the location's rain events (ProgeoRainEvent) of the range - the
        charts shade them."""
        try:
            days = int(request.query_params.get("days", 7))
        except (TypeError, ValueError):
            return RequestFailed({"reason": "days must be an integer"})
        days = max(1, min(days, MAX_HISTORY_DAYS))

        location, account = self._location(request, pk)
        db_name = location_db(location, account)

        since = timezone.now() - timedelta(days=days)
        queryset = (
            ProgeoMeasurement.for_account(account, using=db_name, user=request.user)
            .annotate(measured=MEASURED_TIME)
            .filter(device__location=location, measured__gte=since)
            .filter(
                Q(humidity__isnull=False) | Q(temperature__isnull=False) | Q(battery__isnull=False)
                | Q(battery_v__isnull=False)
            )
        )
        labels = {
            device.pk: device
            for device in ProgeoDevice.objects.using(db_name).filter(location=location)
        }

        devices = {}

        def entry_of(device_id):
            if device_id not in devices:
                device = labels.get(device_id)
                devices[device_id] = {
                    "id": device_id,
                    "label": device.display_name if device else str(device_id),
                    "type": device.type if device else None,
                    "timestamps": [],
                    "humidity": [],
                    "temperature": [],
                    "battery": [],
                    "battery_v": [],
                }
            return devices[device_id]

        bucket_seconds = None
        if days > CLIMATE_RAW_DAYS:
            # Long ranges: one average per device and day (empty days are left
            # out) - 3 years stay ~1100 points per device instead of ~26000.
            bucket_seconds = 24 * 3600
            rows = (
                # tzinfo only with USE_TZ (Django refuses it otherwise); without,
                # the connection already works in local time (settings.TIME_ZONE).
                queryset.annotate(
                    bucket=TruncDay("measured", tzinfo=ZoneInfo(PARTITION_TIME_ZONE) if settings.USE_TZ else None)
                )
                .values("device_id", "bucket")
                .annotate(
                    humidity_avg=Avg("humidity"), temperature_avg=Avg("temperature"), battery_avg=Avg("battery"),
                    battery_v_avg=Avg("battery_v"),
                )
                .order_by("bucket")
            )
            for row in rows:
                entry = entry_of(row["device_id"])
                entry["timestamps"].append(row["bucket"].timestamp())
                entry["humidity"].append(_rounded(row["humidity_avg"]))
                entry["temperature"].append(_rounded(row["temperature_avg"]))
                entry["battery"].append(_rounded(row["battery_avg"]))
                entry["battery_v"].append(_rounded(row["battery_v_avg"], 3))
        else:
            rows = queryset.order_by("measured", "id").values_list(
                "device_id", "measured", "humidity", "temperature", "battery", "battery_v"
            )
            for device_id, measured, humidity, temperature, battery, battery_v in rows:
                entry = entry_of(device_id)
                entry["timestamps"].append(measured.timestamp())
                entry["humidity"].append(humidity)
                entry["temperature"].append(temperature)
                entry["battery"].append(battery)
                entry["battery_v"].append(battery_v)

        rain = (
            ProgeoRainEvent.objects.using(db_name)
            .filter(location_id=location.pk, end__gte=since)
            .order_by("start")
        )
        return RequestSuccess({
            "location": location_data(location, account, request),
            "days": days,
            "bucket_seconds": bucket_seconds,
            "devices": sorted(devices.values(), key=lambda entry: entry["label"]),
            "rain_events": ProgeoRainEventSerializer(rain, many=True).data,
        })

    @require_module_permissions("module_locations_enabled", "module_measurements_enabled")
    @action(detail=True, url_path="climate-heatmap", methods=["GET"])
    def climate_heatmap(self, request, pk=None, *args, **kwargs):
        """Heatmap of a smartex io location: ?metric=humidity|temperature of the
        devices placed on the plan (ProgeoMeasurePoint.device, Lageplan
        wizard) over the last ?days=, in frames of `step` seconds (see
        helper/climate_heatmap.py). Same shape as `heatmap` - data is keyed by
        the points' sensor_order - plus metric and unit."""
        metric = request.query_params.get("metric") or "humidity"
        if metric not in CLIMATE_METRICS:
            return RequestFailed({"reason": f"metric must be one of {', '.join(CLIMATE_METRICS)}"})
        try:
            days = int(request.query_params.get("days", 7))
        except (TypeError, ValueError):
            return RequestFailed({"reason": "days must be an integer"})
        days = max(1, min(days, MAX_HISTORY_DAYS))

        location, account = self._location(request, pk)
        db_name = location_db(location, account)

        devices = {
            device.pk: device for device in ProgeoDevice.objects.using(db_name).filter(location=location)
        }
        # Only points whose device (still) belongs to the location.
        points = [
            point
            for point in ProgeoMeasurePoint.objects.using(db_name)
            .filter(location=location, device_id__isnull=False)
            .order_by("sensor_order", "id")
            if point.device_id in devices
        ]

        step = climate_frame_step(days)
        end = timezone.now()
        start = end - timedelta(days=days)
        rows = (
            ProgeoMeasurement.for_account(account, using=db_name, user=request.user)
            .annotate(measured=MEASURED_TIME)
            .filter(
                device_id__in={point.device_id for point in points},
                measured__gte=start,
                measured__lt=end,
                **{f"{metric}__isnull": False},
            )
            .order_by("measured", "id")
            .values_list("device_id", "measured", metric)
        )
        timestamps, series = climate_frames(
            ((device_id, measured.timestamp(), value) for device_id, measured, value in rows),
            start.timestamp(),
            end.timestamp(),
            step,
            [point.device_id for point in points],
        )

        sensor_points = _sensor_points_data(
            points, location, db_name,
            names={point.pk: devices[point.device_id].display_name for point in points},
        )
        for entry, point in zip(sensor_points, points, strict=False):
            # The device and its name in the climate charts (`climate`): the
            # plan labels its markers alike and highlights the hovered line's.
            entry["device"] = point.device_id
            entry["label"] = devices[point.device_id].display_name

        return RequestSuccess({
            "location": location_data(location, account, request),
            "days": days,
            "step": step,
            "metric": metric,
            "unit": CLIMATE_METRICS[metric],
            "total": len(timestamps),
            "data": {str(point.sensor_order): series[point.device_id] for point in points},
            "timestamps": timestamps,
            "sensor_points": sensor_points,
        })

    @require_module_permissions("module_locations_enabled", "module_measurements_enabled")
    @action(detail=True, url_path="measurement-range", methods=["GET"])
    def measurement_range(self, request, pk=None, *args, **kwargs):
        """Oldest/newest measurement time and the count of a location - the
        frontend only offers time ranges the data actually covers."""
        try:
            kind = parse_kind(request.query_params.get("kind"))
        except ValueError:
            return RequestFailed({"reason": KIND_REASON})
        location, account = self._location(request, pk)
        return RequestSuccess(measurement_range_of(location, account, request.user, kind))

    @require_module_permissions("module_locations_enabled", "module_measurements_enabled")
    @action(detail=True, url_path="setting-changes", methods=["GET"])
    def setting_changes(self, request, pk=None, *args, **kwargs):
        """{"changes": [...]}: when the location's alarm threshold or a
        device's pull resistance changed (helper/setting_changes.py), oldest
        first - the Zeitreihe and the Analyse page draw a line at each.
        ?device=<id>: only that device's pull resistance changes (and the
        threshold's)."""
        device = request.query_params.get("device")
        try:
            device_ids = None if device in (None, "") else [int(device)]
        except (TypeError, ValueError):
            return RequestFailed({"reason": "device must be an integer"})
        location, account = self._location(request, pk)
        db_name = location_db(location, account)
        return RequestSuccess({"changes": changes_of(location, db_name, device_ids)})

    @require_module_permissions("module_locations_enabled", "module_measurements_enabled")
    @action(detail=True, url_path="latest-measurement", methods=["GET"])
    def latest_measurement(self, request, pk=None, *args, **kwargs):
        """{"id"}: the location's newest measurement (null without one) - the
        status page asks now and then whether there is new data and only
        reloads it then (useLocationLiveRevision.ts)."""
        try:
            kind = parse_kind(request.query_params.get("kind"))
        except ValueError:
            return RequestFailed({"reason": KIND_REASON})
        location, account = self._location(request, pk)
        return RequestSuccess({"id": latest_measurement_id_of(location, account, request.user, kind)})
