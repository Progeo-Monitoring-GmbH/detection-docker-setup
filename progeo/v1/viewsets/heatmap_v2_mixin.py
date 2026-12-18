"""LocationViewSet: heatmap v2 - the time slices of a location's measurements
(helper/heatmap_slices.py) and the location's excluded measure points.

GET  /v1/location/<pk>/heatmap_v2/            the frames, the plan and the points
GET  /v1/location/<pk>/heatmap_peaks/         the stored maxima and their tracks (staff)
GET  /v1/location/<pk>/heatmap_exclusions/    {"version", "points"}
POST /v1/location/<pk>/heatmap_exclusions/    {"version", "points"} - refused (409)
                                              when the version is stale
"""
from dataclasses import asdict
from datetime import timedelta

from django.utils import timezone
from rest_framework import status
from rest_framework.decorators import action
from rest_framework.response import Response

from progeo.decorator import has_module_permissions, permission_denied_response, require_module_permissions
from progeo.helper.account_db import account_db
from progeo.helper.basics import RequestFailed, RequestSuccess
from progeo.helper.heatmap_frames import device_starts
from progeo.helper.heatmap_peak_events import STREAK_MIN, Z_MIN
from progeo.helper.heatmap_peak_history import BLOCK_HOURS
from progeo.helper.heatmap_peak_tracks import snapshot_rows, tracks_of
from progeo.helper.heatmap_peaks import ALGO_VERSION, REFERENCE, PeakError, plan_context
from progeo.helper.heatmap_plan import plan_geometry, plan_points
from progeo.helper.heatmap_slices import (
    MAX_RUNS,
    QUANTITIES,
    ExclusionConflict,
    SliceBuilder,
    SliceError,
    build_frames,
    drawing_of,
    exclusions_of,
    from_ms,
    location_devices,
    ms,
    save_exclusions,
)
from progeo.helper.project_dbs import location_db
from progeo.v1.models import ProgeoHeatmapPeaks, ProgeoLageplan, ProgeoMeasurement

MODES = ("average", "animation", "difference")
#: The stored maxima: the period asked for by default, and at most.
PEAK_DAYS = 30
MAX_PEAK_DAYS = 400


def _ms_param(request, name):
    value = request.query_params.get(name)
    if value in (None, ""):
        return None
    try:
        return from_ms(int(value))
    except (TypeError, ValueError, OverflowError, OSError):
        raise ValueError(f"{name} must be epoch milliseconds") from None


def _plan_of(params, location, db_name):
    """(plan, None) of ?lageplan= (default: the location's first plan), or (None, the failed response)."""
    plans = ProgeoLageplan.objects.using(db_name).filter(location=location)
    lageplan_id = params.get("lageplan")
    if lageplan_id not in (None, ""):
        try:
            plan = plans.filter(pk=int(lageplan_id)).first()
        except (TypeError, ValueError):
            return None, RequestFailed({"reason": "lageplan must be an integer"})
    else:
        plan = plans.order_by(*ProgeoLageplan.ORDER).first()
    if plan is None:
        return None, RequestFailed({"reason": "No Lageplan at this location", "code": "no_plan"})
    return plan, None


class HeatmapV2Mixin:
    """The heatmap v2 actions of LocationViewSet. _location is the viewset's."""

    @require_module_permissions("module_locations_enabled", "module_measurements_enabled")
    @action(detail=True, url_path="heatmap_v2", methods=["GET"])
    def heatmap_v2(self, request, pk=None, *args, **kwargs):
        """?mode=average&time=<ms> | mode=animation&from=&to= | mode=difference&t1=&t2=&direction=d+|d-
        plus ?count=N (1-1000), ?quantity= (QUANTITIES), ?ratio=1, ?lageplan=<id>."""
        params = request.query_params
        mode = params.get("mode") or "average"
        if mode not in MODES:
            return RequestFailed({"reason": f"mode must be one of {', '.join(MODES)}"})
        quantity = params.get("quantity") or "diff"
        if quantity not in QUANTITIES:
            return RequestFailed({"reason": f"quantity must be one of {', '.join(QUANTITIES)}"})
        direction = params.get("direction") or "d+"
        if direction not in ("d+", "d-"):
            return RequestFailed({"reason": "direction must be d+ or d-"})
        try:
            count = int(params.get("count") or 1)
        except (TypeError, ValueError):
            return RequestFailed({"reason": "count must be an integer"})
        if not 1 <= count <= MAX_RUNS:
            return RequestFailed({"reason": f"count must be 1 to {MAX_RUNS}"})
        try:
            names = {"average": ("time",), "animation": ("from", "to"), "difference": ("t1", "t2")}[mode]
            times = [_ms_param(request, name) for name in names]
        except ValueError as error:
            return RequestFailed({"reason": str(error)})
        if any(when is None for when in times):
            # Never fall back to the newest run silently (spec 10.1).
            return RequestFailed({"reason": f"Missing parameter: {', '.join(names)} (epoch ms)"})

        location, account = self._location(request, pk)
        db_name = location_db(location, account)
        drawing = drawing_of(location.project_type)
        if drawing is None:
            return RequestFailed({"reason": "Heatmap v2 is not available for this product", "code": "unsupported"})

        plan, failed = _plan_of(params, location, db_name)
        if failed:
            return failed
        geometry = plan_geometry(plan)
        if not geometry["calibrated"]:
            return RequestFailed({"reason": "The Lageplan has no scale (meters per pixel)", "code": "uncalibrated",
                                  "lageplan": geometry})

        queryset = ProgeoMeasurement.for_account(account, using=db_name, user=request.user).filter(
            device__location=location
        )
        builder = SliceBuilder(queryset, device_starts(location, db_name), location_devices(location, db_name),
                               quantity=quantity, ratio=params.get("ratio") in ("1", "true"), count=count)
        try:
            frames = build_frames(builder, mode, times, direction)
        except SliceError as error:
            return RequestFailed({"reason": str(error), "code": "no_data"})

        point_rows = plan_points(location, db_name, plan, geometry)
        on_plan = {row["nr"] for row in point_rows}
        return RequestSuccess({
            "location_id": location.pk,
            "project_type": location.project_type,
            "drawing": drawing,
            "lageplan": geometry,
            "points": point_rows,
            "exclusions": exclusions_of(account_db(account), location.pk),
            "frames": [
                {"meta": frame["meta"],
                 "values": {str(nr): value for nr, value in frame["values"].items() if nr in on_plan}}
                for frame in frames
            ],
        })

    @require_module_permissions("module_locations_enabled", "module_measurements_enabled")
    @action(detail=True, url_path="heatmap_peaks", methods=["GET"])
    def heatmap_peaks(self, request, pk=None, *args, **kwargs):
        """The stored maxima of a plan (helper/heatmap_peak_history.py, REFERENCE
        configuration) and their tracks: ?lageplan=<id>&from=<ms>&to=<ms> - by
        default the last PEAK_DAYS days, at most MAX_PEAK_DAYS. Only the
        snapshots of the plan's current configuration hash; "other_config":
        how many of an earlier one lie in the period (rebuilt by the next
        run). Staff only: the tracks lead to measure events."""
        user = request.user
        if not (user.is_staff or user.is_superuser):
            return RequestFailed({"reason": "Staff access required"}, status=403)
        try:
            until = _ms_param(request, "to") or from_ms(ms(timezone.now()))
            since = _ms_param(request, "from") or until - timedelta(days=PEAK_DAYS)
        except ValueError as error:
            return RequestFailed({"reason": str(error)})
        if not since < until or until - since > timedelta(days=MAX_PEAK_DAYS):
            return RequestFailed({"reason": f"from must lie before to, at most {MAX_PEAK_DAYS} days"})

        location, account = self._location(request, pk)
        db_name = location_db(location, account)
        if drawing_of(location.project_type) != "surface":
            return RequestFailed({"reason": "No maxima for this product", "code": "unsupported"})
        plan, failed = _plan_of(request.query_params, location, db_name)
        if failed:
            return failed
        queryset = ProgeoMeasurement.for_account(account, using=db_name, user=user).filter(device__location=location)
        try:
            # As the history computes it (helper/heatmap_peak_history.py): the location's own exclusions.
            context = plan_context(location, db_name, plan, queryset)
        except PeakError as error:
            return RequestFailed({"reason": str(error), "code": error.code})

        period = ProgeoHeatmapPeaks.objects.using(db_name).filter(lageplan_id=plan.pk, at__gte=since, at__lte=until)
        rows = list(period.filter(config_hash=context.hash).order_by("at"))
        newest = rows[-1] if rows else None
        return RequestSuccess({
            "location_id": location.pk,
            "lageplan_id": plan.pk,
            "from": ms(since),
            "to": ms(until),
            "config": asdict(REFERENCE),
            "config_hash": context.hash,
            "algo_version": ALGO_VERSION,
            "block_hours": BLOCK_HOURS,
            "z_min": Z_MIN,
            "streak_min": STREAK_MIN,
            "unit": newest.unit if newest else None,
            "spacing": newest.spacing if newest else None,
            "other_config": period.exclude(config_hash=context.hash).count(),
            "snapshots": snapshot_rows(rows),
            "tracks": tracks_of(rows),
        })

    @require_module_permissions("module_locations_enabled", "module_measurements_enabled")
    @action(detail=True, url_path="heatmap_exclusions", methods=["GET", "POST"])
    def heatmap_exclusions(self, request, pk=None, *args, **kwargs):
        location, account = self._location(request, pk)
        if request.method == "GET":
            return RequestSuccess({"location_id": location.pk, **exclusions_of(account_db(account), location.pk)})
        # Changing them changes everyone's heatmap: the advanced heatmap module.
        if not has_module_permissions(request.user, "module_heatmap_advanced"):
            return permission_denied_response(["module_heatmap_advanced"])
        try:
            version = int(request.data.get("version"))
            points = sorted({int(p) for p in request.data.get("points") or []})
        except (TypeError, ValueError):
            return RequestFailed({"reason": "version and points (sensor numbers) are required"})
        try:
            saved = save_exclusions(account_db(account), location.pk, version, points)
        except ExclusionConflict as conflict:
            return Response({"reason": "The exclusions were changed meanwhile - reload them",
                             "code": "conflict", **conflict.current}, status=status.HTTP_409_CONFLICT)
        return RequestSuccess({"location_id": location.pk, **saved})

