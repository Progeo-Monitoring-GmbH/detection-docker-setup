"""smartex mx-va / mx-al: the segments of the computed suspicion points.

These products compute no leak position - a sensor measures its segment
(its measuring field) as a whole, so the segment over the threshold is the
leak segment. The Status tab marks those segments instead of a ring at the
computed position (frontend computedSuspicion.ts / SuspicionMarkers):
computed_suspicion_points gives every point of such a location its
"segments" - the segments of its member sensors, strongest first.

A sensor's segment, on the Lageplan it lies on:
1. mx-va: its measuring field - a heat limitation named after its sensors
   ("mx 07", "mx 07, mx 08"; mx_va_plan.field_sensors), linked by number;
2. otherwise (mx-al, an mx-va plan without fields): the smallest area
   (heat limitation of kind "area") around the sensor - if it holds at most
   MAX_SEGMENT_SENSORS of the plan's sensors. A larger one (the building's
   outline, auto_heat_limits) is no segment.
A sensor without a segment keeps the ring (no "segments" for its point
unless another member has one).
"""
from progeo.helper.mx_va_plan import field_sensors, is_field_area

# An area around more sensors is an outline, not a segment.
MAX_SEGMENT_SENSORS = 2


def segment_products() -> set[int]:
    from progeo.v1.models import ProgeoLocation

    types = ProgeoLocation.PROJECT_TYPE_CHOICES
    return {types.SMARTEX_MX_VA, types.SMARTEX_MX_AL}


def inside(polygon, x: float, y: float) -> bool:
    """Whether (x, y) lies inside the polygon (even-odd ray casting)."""
    result = False
    previous = polygon[-1]
    for current in polygon:
        (xi, yi), (xj, yj) = current, previous
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi) + xi:
            result = not result
        previous = current
    return result


def polygon_area(polygon) -> float:
    """The polygon's area (shoelace)."""
    total = 0.0
    previous = polygon[-1]
    for current in polygon:
        total += previous[0] * current[1] - current[0] * previous[1]
        previous = current
    return abs(total) / 2


def _points(area):
    raw = area.get("points") if isinstance(area, dict) else None
    try:
        points = [(float(x), float(y)) for x, y in raw or []]
    except (TypeError, ValueError):
        return None
    return points if len(points) >= 3 else None


def _segment(area, plan_id, points):
    return {"id": str(area.get("id") or ""), "name": area.get("name") or None, "lageplan": plan_id,
            "points": [[round(x, 5), round(y, 5)] for x, y in points]}


def plan_segments(areas, plan_id, placed: dict) -> dict:
    """{sensor number: segment} of one Lageplan: its heat limitations
    (`areas`) and its sensors `placed` ({number: (x, y)} as fractions of the
    plan image, None for an unknown position) - see the module doc."""
    segments = {}
    shapes = []
    for area in areas or []:
        if not isinstance(area, dict) or area.get("kind", "area") != "area":
            continue
        points = _points(area)
        if points is None:
            continue
        if is_field_area(area):
            for number in field_sensors(area):
                segments.setdefault(number, _segment(area, plan_id, points))
        else:
            shapes.append((polygon_area(points), area, points))
    shapes.sort(key=lambda shape: shape[0])
    positions = {number: at for number, at in placed.items() if at is not None}
    for number, (x, y) in positions.items():
        if number in segments:
            continue
        around = next(((area, points) for _size, area, points in shapes if inside(points, x, y)), None)
        if around is None:
            continue
        area, points = around
        held = sum(1 for other in positions.values() if inside(points, *other))
        if held <= MAX_SEGMENT_SENSORS:
            segments[number] = _segment(area, plan_id, points)
    return segments


def _peak(value):
    return value if value is not None else float("-inf")


def attach_segments(points, segment_of, exceedance_of) -> None:
    """Every point gets "segments": the segments of its sensors
    (segment_of(number) -> segment or None), each with the point's sensors
    in it ("sensor_ids") - the one with the highest exceedance
    (exceedance_of: {number: peak / threshold}) first."""
    for point in points:
        found = {}
        for number in point.get("sensor_ids") or []:
            segment = segment_of(number)
            if segment is None:
                continue
            key = (segment["lageplan"], segment["id"] or segment["name"])
            entry = found.setdefault(key, {**segment, "sensor_ids": [], "peak": None})
            entry["sensor_ids"].append(number)
            peak = exceedance_of.get(number)
            if peak is not None and (entry["peak"] is None or peak > entry["peak"]):
                entry["peak"] = peak
        ordered = sorted(found.values(), key=lambda entry: (-_peak(entry["peak"]), str(entry["name"] or "")))
        point["segments"] = [
            {**{key: value for key, value in entry.items() if key != "peak"},
             "exceedance": round(entry["peak"], 2) if entry["peak"] is not None else None}
            for entry in ordered
        ]


def location_segments(plans: dict, positions: dict) -> callable:
    """segment_of(number) of a location: `plans` {plan id: ProgeoLageplan},
    `positions` {number: (plan id, nx, ny, ...)} (the measure points, as
    computed_suspicion_points reads them). The plan image is read (its size,
    for the alignment) only for plans with areas that aren't mx-va fields."""
    from progeo.helper.plan_meters import image_size, plan_pixel

    by_plan = {}
    for plan_id, plan in plans.items():
        areas = plan.heat_limitations or []
        placed = {}
        needs_geometry = any(
            isinstance(area, dict) and area.get("kind", "area") == "area" and not is_field_area(area)
            for area in areas
        )
        size = image_size(plan) if needs_geometry else None
        for number, (point_plan, nx, ny, *_rest) in positions.items():
            if point_plan != plan_id:
                continue
            if size and nx is not None and ny is not None:
                px, py = plan_pixel(nx, ny, plan, *size)
                placed[number] = (px / size[0], py / size[1])
            else:
                placed[number] = None
        by_plan[plan_id] = plan_segments(areas, plan_id, placed)

    def segment_of(number):
        position = positions.get(number)
        own = by_plan.get(position[0]) if position else None
        if own and number in own:
            return own[number]
        # Not placed on a plan with its segment: an mx-va field naming it elsewhere.
        return next((segments[number] for segments in by_plan.values() if number in segments), None)

    return segment_of
