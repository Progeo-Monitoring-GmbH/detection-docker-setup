"""Heatmap v2: a Lageplan's metric frame, its heat limitations and the
measure points on it - what the heatmap_v2 view answers and what the stored
maxima (heatmap_peaks.py) are computed on.

Metres: px = x_m / mpp + reference_x, py = reference_y - y_m / mpp (plan_meters).
"""
from progeo.helper import cad_import, plan_meters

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
    """The plan's image and its metric frame. `calibration` = [X0, X1, Y0,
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


def plan_points(location, db_name, plan, geometry):
    """The enabled measure points on `plan` (calibrated `geometry`): nr (the
    sensor), name, image pixel and metres."""
    size = (geometry["width"], geometry["height"])
    rows = []
    for point in cad_import.points_on_plan(location, db_name, plan):
        if point.disabled:
            continue
        px, py = plan_meters.plan_pixel(point.nx, point.ny, plan, *size)
        x_m, y_m = plan_meters.pixel_to_meters(px, py, plan)
        rows.append({"nr": point.sensor_order, "name": point.name, "px": px, "py": py, "x_m": x_m, "y_m": y_m})
    return rows
