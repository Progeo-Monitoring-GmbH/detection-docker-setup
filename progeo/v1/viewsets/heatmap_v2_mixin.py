"""LocationViewSet: heatmap v2 - the time slices of a location's measurements
(helper/heatmap_slices.py) and the location's excluded measure points.

GET  /v1/location/<pk>/heatmap_v2/            the frames, the plan and the points
GET  /v1/location/<pk>/heatmap_exclusions/    {"version", "points"}
POST /v1/location/<pk>/heatmap_exclusions/    {"version", "points"} - refused (409)
                                              when the version is stale
"""
from rest_framework import status
from rest_framework.decorators import action
from rest_framework.response import Response

from progeo.decorator import has_module_permissions, permission_denied_response, require_module_permissions
from progeo.helper import cad_import, plan_meters
from progeo.helper.account_db import account_db
from progeo.helper.basics import RequestFailed, RequestSuccess
from progeo.helper.heatmap_frames import device_starts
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
    save_exclusions,
)
from progeo.helper.project_dbs import location_db
from progeo.v1.models import ProgeoLageplan, ProgeoMeasurement

MODES = ("average", "animation", "difference")


def _ms_param(request, name):
    value = request.query_params.get(name)
    if value in (None, ""):
        return None
    try:
        return from_ms(int(value))
    except (TypeError, ValueError, OverflowError, OSError):
        raise ValueError(f"{name} must be epoch milliseconds") from None


HEAT_LIMIT_KINDS = {"area": 3, "cutout": 3, "barrier": 2}  # kind -> fewest points


def heat_limits(plan):
    """The plan's heat limitations (ProgeoLageplan.heat_limitations, edited in
    the Lageplan wizard) the v2 field keeps to: areas (each a field of its own
    sensors), cut-outs (no heat) and hard borders (open lines the heat does
    not cross). Points normalized to the image (0..1, y downwards); incomplete
    or malformed entries are left out."""
    out = []
    for area in plan.heat_limitations or []:
        if not isinstance(area, dict):
            continue
        kind = area.get("kind") or "area"
        points = area.get("points")
        if kind not in HEAT_LIMIT_KINDS or not isinstance(points, list):
            continue
        try:
            points = [[float(x), float(y)] for x, y in points]
        except (TypeError, ValueError):
            continue
        if len(points) >= HEAT_LIMIT_KINDS[kind]:
            out.append({"id": str(area.get("id") or ""), "name": area.get("name") or "", "kind": kind, "points": points})
    return out


def plan_geometry(plan):
    """The plan's image and its metric frame: px = x_m / mpp + reference_x,
    py = reference_y - y_m / mpp (plan_meters). `calibration` = [X0, X1, Y0,
    Y1] - the metres of the image's left, right, bottom and top edge (the
    reference's koordsys.txt). None values while it isn't calibrated. Plus
    the plan's heat limitations (heat_limits)."""
    size = plan_meters.image_size(plan)
    calibrated = plan_meters.is_calibrated(plan) and size is not None
    answer = {
        "id": plan.pk,
        "name": plan.name,
        "url": f"media/uploads/{plan.lageplan.name}" if plan.lageplan and plan.lageplan.name else None,
        "width": size[0] if size else None,
        "height": size[1] if size else None,
        "meters_per_pixel": plan.meters_per_pixel,
        "reference_x": plan.reference_x,
        "reference_y": plan.reference_y,
        "calibrated": calibrated,
        "calibration": None,
        "heat_limitations": heat_limits(plan),
    }
    if calibrated:
        mpp, rx, ry = plan.meters_per_pixel, plan.reference_x, plan.reference_y
        answer["calibration"] = [-rx * mpp, (size[0] - rx) * mpp, (ry - size[1]) * mpp, ry * mpp]
    return answer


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

        plans = ProgeoLageplan.objects.using(db_name).filter(location=location)
        lageplan_id = params.get("lageplan")
        if lageplan_id not in (None, ""):
            try:
                plan = plans.filter(pk=int(lageplan_id)).first()
            except (TypeError, ValueError):
                return RequestFailed({"reason": "lageplan must be an integer"})
        else:
            plan = plans.order_by(*ProgeoLageplan.ORDER).first()
        if plan is None:
            return RequestFailed({"reason": "No Lageplan at this location", "code": "no_plan"})
        geometry = plan_geometry(plan)
        if not geometry["calibrated"]:
            return RequestFailed({"reason": "The Lageplan has no scale (meters per pixel)", "code": "uncalibrated",
                                  "lageplan": geometry})

        points = [p for p in cad_import.points_on_plan(location, db_name, plan) if not p.disabled]
        size = (geometry["width"], geometry["height"])
        queryset = ProgeoMeasurement.for_account(account, using=db_name, user=request.user).filter(
            device__location=location
        )
        builder = SliceBuilder(queryset, device_starts(location, db_name), location_devices(location, db_name),
                               quantity=quantity, ratio=params.get("ratio") in ("1", "true"), count=count)
        try:
            frames = build_frames(builder, mode, times, direction)
        except SliceError as error:
            return RequestFailed({"reason": str(error), "code": "no_data"})

        point_rows = []
        for point in points:
            px, py = plan_meters.plan_pixel(point.nx, point.ny, plan, *size)
            x_m, y_m = plan_meters.pixel_to_meters(px, py, plan)
            point_rows.append({"nr": point.sensor_order, "name": point.name, "px": px, "py": py,
                               "x_m": x_m, "y_m": y_m})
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

