"""
smartex mx-va: its sensors on the Lageplan, each in its measuring field - and
the mx-va Auto-Repair that keeps them there.

An mx-va plan PDF draws every sensor ("Anschlussset") as a blue crossed box
labelled "mx NN" inside its measuring field: a green outline, mostly a
rectangle - neighbouring fields share their sides, a field may hold two
sensors. progeo-cad_factory reads them on the PDF upload
(cad_reader.read_pdf_mx_fields): the boxes' middles by NN and the green
outlines as plain segments, as fractions of the rendered Lageplan image.

- field_polygons: the field around each sensor - the green lines drawn on a
  canvas, the open area at the sensor filled and outlined; a sensor whose
  area runs off the plan (an outline not closed) has no field.
- import_fields (the PDF job, cad_import.import_mx_sensors): the sensors as
  measure points by number (sensor_order NN) - a point moved onto its box,
  a missing one created on the device measuring it, named "mx NN" while it
  has no name - and the fields stored with the plan, in its heat limitations
  (ProgeoLageplan.heat_limitations - a JSON list, so no migration): one area
  per field, named after its sensors ("mx 07", "mx 07, mx 08"), with
  "sensors": [{"pos", "at": [x, y]}] (where its box is). The heatmap's heat
  stays in each field, the Status tab draws the fields themselves
  (LageplanZoneOverlay, mode segments). Fields stored before and automatic
  areas (auto_heat_limits) are replaced, areas drawn by hand stay.
- repair (the mx-va Auto-Repair, step 5 of the Lageplan wizard): every
  field's sensors back on it - a point off its field (another plan, a moved
  alignment, a hand drag) goes to its box ("at"), else to a free spot in
  the field; a missing point is created. A field and its sensors are linked
  by the area's name: an area edited by hand loses "sensors", not its name.

Positions of the points are stored under the plan's alignment
(plan_cables.point_coordinates), like the dm import's; the fields are image
fractions (0..1, y down) like every heat limitation.
"""
import re
import uuid

import cv2
import numpy as np
from django.conf import settings
from django.db import transaction
from django.utils import timezone

from progeo.helper.basics import ilog

# The fields are found on a canvas this many pixels along the image's longer side.
FIELD_CANVAS = 4000
# Width of the green lines on it (pixels) - closes the gaps of a CAD export.
FIELD_LINE = 3
# A sensor on a line looks this far (pixels) for the field next to it.
FIELD_SEARCH = 6
# A field area's name: its sensors ("mx 07", "mx 07, mx 08").
FIELD_NAME_RE = re.compile(r"^mx \d+(, mx \d+)*$")
_FIELD_NUMBER_RE = re.compile(r"mx (\d+)")
# repair: candidate spots per side of a field's bounding box.
FREE_SPOT_GRID = 24


def wants_mx_import(location) -> bool:
    """A smartex mx-va location: a plan PDF's sensors and fields become its
    measure points and field areas (settings.AUTO_IMPORT_MX_VA_PDF, default on)."""
    from progeo.v1.models import ProgeoLocation

    return (getattr(settings, "AUTO_IMPORT_MX_VA_PDF", True)
            and getattr(location, "project_type", None) == ProgeoLocation.PROJECT_TYPE_CHOICES.SMARTEX_MX_VA)


def sensor_name(number: int) -> str:
    """The plan's label of a sensor: "mx 07"."""
    return f"mx {int(number):02d}"


def field_name(numbers) -> str:
    """The name of a field area: its sensors, "mx 07, mx 08"."""
    from progeo.v1.models import HEAT_LIMITATION_NAME_MAX

    name = ", ".join(sensor_name(number) for number in sorted(numbers))
    # Too many for the name: cut at a whole sensor ("sensors" keeps them all).
    while len(name) > HEAT_LIMITATION_NAME_MAX:
        name = name.rsplit(", ", 1)[0]
    return name


def is_field_area(area) -> bool:
    """An mx-va field (an area named after its sensors)."""
    return (isinstance(area, dict) and area.get("kind", "area") == "area"
            and bool(FIELD_NAME_RE.match(str(area.get("name") or ""))))


def field_sensors(area) -> dict:
    """{NN: [x, y] of its box or None} of a field area - from "sensors", else
    from its name (an area edited by hand keeps only that)."""
    sensors = {}
    for entry in area.get("sensors") or []:
        try:
            number = int(entry["pos"])
        except (KeyError, TypeError, ValueError):
            continue
        at = entry.get("at")
        valid = isinstance(at, (list, tuple)) and len(at) == 2 and all(isinstance(v, (int, float)) for v in at)
        sensors[number] = [float(at[0]), float(at[1])] if valid else None
    for number in _FIELD_NUMBER_RE.findall(str(area.get("name") or "")):
        sensors.setdefault(int(number), None)
    return sensors


# ------------------------------------------------------------------ fields

def _canvas_size(size: tuple[int, int]) -> tuple[int, int]:
    width, height = size
    scale = FIELD_CANVAS / max(width, height, 1)
    return max(1, round(width * scale)), max(1, round(height * scale))


def _free_label(labels: np.ndarray, x: int, y: int) -> int:
    """The area label at (x, y) - on a line, the closest area around it (0: none)."""
    height, width = labels.shape
    if 0 <= x < width and 0 <= y < height and labels[y, x]:
        return int(labels[y, x])
    best = None
    for dy in range(-FIELD_SEARCH, FIELD_SEARCH + 1):
        for dx in range(-FIELD_SEARCH, FIELD_SEARCH + 1):
            px, py = x + dx, y + dy
            if 0 <= px < width and 0 <= py < height and labels[py, px]:
                distance = dx * dx + dy * dy
                if best is None or distance < best[0]:
                    best = (distance, int(labels[py, px]))
    return best[1] if best else 0


def field_polygons(segments: list, markers: list, size: tuple[int, int]) -> tuple[list, list]:
    """The fields of the sensors `markers` ([{pos, x, y}], image fractions)
    within the green `segments` ([[x1, y1, x2, y2]], image fractions) of a
    plan image of `size`: ([{"points": [[x, y], ...] (image fractions),
    "sensors": [NN, ...]}], [NN without a closed field])."""
    from progeo.helper.plan_detect import _polygon
    from progeo.v1.models import HEAT_LIMITATION_MAX_POINTS

    width, height = _canvas_size(size)
    lines = np.zeros((height, width), np.uint8)
    for x1, y1, x2, y2 in segments:
        cv2.line(lines, (round(x1 * width), round(y1 * height)), (round(x2 * width), round(y2 * height)),
                 255, FIELD_LINE)
    _count, labels, stats, _centroids = cv2.connectedComponentsWithStats((lines == 0).astype(np.uint8),
                                                                        connectivity=4)
    by_label: dict[int, list[int]] = {}
    without = []
    for marker in markers:
        label = _free_label(labels, round(marker["x"] * width), round(marker["y"] * height))
        x, y, w, h, _area = stats[label] if label else (0, 0, width, height, 0)
        # The area runs off the canvas: the outline around the sensor isn't closed.
        if not label or x == 0 or y == 0 or x + w >= width or y + h >= height:
            without.append(int(marker["pos"]))
            continue
        by_label.setdefault(label, []).append(int(marker["pos"]))
    fields = []
    kernel = np.ones((FIELD_LINE, FIELD_LINE), np.uint8)
    for label, numbers in by_label.items():
        # Grown by the line width: the outline runs along the middle of the green lines.
        mask = cv2.dilate((labels == label).astype(np.uint8) * 255, kernel)
        polygon = _polygon(mask, HEAT_LIMITATION_MAX_POINTS)
        if polygon is None:
            without += numbers
            continue
        points = [[round(min(max(float(px) / width, 0.0), 1.0), 6), round(min(max(float(py) / height, 0.0), 1.0), 6)]
                  for px, py in polygon]
        fields.append({"points": points, "sensors": sorted(numbers)})
    fields.sort(key=lambda field: field["sensors"][0])
    return fields, sorted(without)


def _field_area(field: dict, anchors: dict) -> dict:
    return {
        "id": uuid.uuid4().hex[:12],
        "name": field_name(field["sensors"]),
        "points": field["points"],
        "sensors": [{"pos": number, "at": anchors.get(number)} for number in field["sensors"]],
    }


def merged_areas(current, fields: list, anchors: dict) -> list:
    """The plan's heat limitations with `fields` in place of the fields stored
    before and of the automatic areas - areas drawn by hand stay."""
    from progeo.helper.auto_heat_limits import is_auto_area

    kept = [area for area in (current or []) if isinstance(area, dict)
            and not is_auto_area(area) and not is_field_area(area)]
    return kept + [_field_area(field, anchors) for field in fields]


# ------------------------------------------------------------------ points

def _new_point(location, lageplan, number: int, nx: float, ny: float, device_id, now):
    from progeo.v1.models import ProgeoMeasurePoint

    return ProgeoMeasurePoint(
        # bulk_create skips save(), which sets last_fetched.
        last_fetched=now, location=location, lageplan=lageplan, sensor_order=number,
        name=sensor_name(number), device_id=device_id,
        # As points placed by hand: x/y the normalized position, no grid.
        x=nx, y=ny, nx=nx, ny=ny, grid_x=0, grid_y=0,
    )


def _place(location, db_name: str, lageplan, targets: dict) -> tuple[list, list]:
    """The location's points of the numbers in `targets` ({NN: (nx, ny)}) onto
    their targets on `lageplan` - a point without a name gets "mx NN";
    numbers without a point get new ones on the device measuring them
    (device_inputs.device_lookup). Returns (moved NN, created NN). Within
    the caller's transaction."""
    from progeo.helper.device_inputs import device_lookup
    from progeo.v1.models import ProgeoMeasurePoint

    existing = {}
    for point in (ProgeoMeasurePoint.objects.using(db_name).select_for_update()
                  .filter(location=location, sensor_order__in=list(targets)).order_by("pk")):
        # A number on several points: the one on this plan, else the oldest.
        if point.sensor_order not in existing or (point.lageplan_id == lageplan.pk
                                                  and existing[point.sensor_order].lageplan_id != lageplan.pk):
            existing[point.sensor_order] = point
    moved = []
    for number, (nx, ny) in sorted(targets.items()):
        point = existing.get(number)
        if point is None:
            continue
        point.nx, point.ny, point.lageplan = round(float(nx), 6), round(float(ny), 6), lageplan
        if not (point.name or "").strip():
            point.name = sensor_name(number)
        moved.append(point)
    if moved:
        ProgeoMeasurePoint.objects.using(db_name).bulk_update(moved, ["nx", "ny", "lageplan", "name"])
    missing = sorted(number for number in targets if number not in existing)
    if missing:
        device_for = device_lookup(db_name, location)
        now = timezone.now()
        ProgeoMeasurePoint.objects.using(db_name).bulk_create([
            _new_point(location, lageplan, number, round(float(targets[number][0]), 6),
                       round(float(targets[number][1]), 6), device_for(number), now)
            for number in missing
        ])
    return sorted(point.sensor_order for point in moved), missing


def _locked_plan(db_name: str, lageplan):
    """The plan row locked for the transaction - a heat limitation run
    (auto_heat_limits) storing at the same time waits, then sees the fields."""
    from progeo.v1.models import ProgeoLageplan

    return ProgeoLageplan.objects.using(db_name).select_for_update().get(pk=lageplan.pk)


def import_fields(location, db_name: str, lageplan, read: dict, size: tuple[int, int]) -> dict:
    """The sensors and fields of cad_reader.read_pdf_mx_fields (`read`) on
    `lageplan`, its image of `size` (see the module docstring). Returns
    {sensors, moved, created (lists of NN), fields, without_field (NN)}."""
    from progeo.helper.plan_cables import point_coordinates
    from progeo.helper.plan_detect import plan_alignment

    markers = []
    for marker in read.get("mx_markers") or []:
        try:
            markers.append({"pos": int(marker["pos"]), "x": float(marker["x"]), "y": float(marker["y"])})
        except (KeyError, TypeError, ValueError):
            continue
    fields, without_field = field_polygons(read.get("mx_fields") or [], markers, size)
    width, height = size
    alignment = plan_alignment(lageplan)
    targets = {marker["pos"]: point_coordinates((marker["x"] * width, marker["y"] * height), alignment, size)
               for marker in markers}
    anchors = {marker["pos"]: [round(marker["x"], 6), round(marker["y"], 6)] for marker in markers}
    with transaction.atomic(using=db_name):
        plan = _locked_plan(db_name, lageplan)
        moved, created = _place(location, db_name, plan, targets)
        plan.heat_limitations = merged_areas(plan.heat_limitations, fields, anchors)
        # save(): post_save drops the cached location answers.
        plan.save(using=db_name, update_fields=["heat_limitations"])
    lageplan.heat_limitations = plan.heat_limitations
    ilog(f"[MX-VA] Lageplan {lageplan.pk} (location {location.pk}): {len(markers)} sensor(s) read - "
         f"{len(moved)} point(s) moved onto their boxes, {len(created)} created; {len(fields)} field(s)"
         + (f", without a closed field: {without_field}" if without_field else ""))
    return {"sensors": len(markers), "moved": moved, "created": created, "fields": len(fields),
            "without_field": without_field}


# ------------------------------------------------------------------ repair

def _inside(polygon: np.ndarray, point) -> float:
    """Signed distance of `point` to the polygon's outline (pixels, > 0 inside)."""
    return cv2.pointPolygonTest(polygon, (float(point[0]), float(point[1])), True)


def free_spot(polygon: np.ndarray, avoid: list) -> tuple[float, float]:
    """A spot in `polygon` (pixels, float32 Nx2) as far as possible from its
    outline and from the spots in `avoid` - where a sensor of the field goes
    without its box."""
    x0, y0 = polygon.min(axis=0)
    x1, y1 = polygon.max(axis=0)
    best = None
    for i in range(FREE_SPOT_GRID):
        for j in range(FREE_SPOT_GRID):
            spot = (x0 + (x1 - x0) * (i + 0.5) / FREE_SPOT_GRID, y0 + (y1 - y0) * (j + 0.5) / FREE_SPOT_GRID)
            margin = _inside(polygon, spot)
            if margin <= 0:
                continue
            score = min([margin, *(float(np.hypot(spot[0] - ax, spot[1] - ay)) / 2 for ax, ay in avoid)])
            if best is None or score > best[0]:
                best = (score, spot)
    if best is None:
        middle = polygon.mean(axis=0)
        return float(middle[0]), float(middle[1])
    return best[1]


def repair(location, db_name: str, lageplan, *, apply: bool = True) -> dict:
    """The mx-va Auto-Repair of `lageplan`: every sensor of its fields on its
    field (see the module docstring) - read only unless `apply`. Returns
    {fields, sensors, ok, moved, created (lists of NN), applied}; raises
    ValueError when the plan has no fields or no readable image."""
    from progeo.helper.plan_cables import point_coordinates
    from progeo.helper.plan_detect import plan_alignment
    from progeo.helper.plan_meters import image_size, plan_pixel
    from progeo.v1.models import ProgeoMeasurePoint

    areas = [area for area in (lageplan.heat_limitations or []) if is_field_area(area)]
    if not areas:
        raise ValueError("The Lageplan has no mx-va fields - upload the plan PDF to read them")
    size = image_size(lageplan)
    if not size:
        raise ValueError("The Lageplan image can't be read")
    width, height = size
    alignment = plan_alignment(lageplan)
    numbers = sorted({number for area in areas for number in field_sensors(area)})
    points = {}
    for point in (ProgeoMeasurePoint.objects.using(db_name)
                  .filter(location=location, sensor_order__in=numbers).order_by("pk")):
        if point.sensor_order not in points or (point.lageplan_id == lageplan.pk
                                                and points[point.sensor_order].lageplan_id != lageplan.pk):
            points[point.sensor_order] = point

    ok, targets = [], {}
    for area in areas:
        polygon = np.array([[x * width, y * height] for x, y in area["points"]], dtype=np.float32)
        sensors = field_sensors(area)
        placed = []  # pixel spots of the field's sensors staying or placed
        pending = []
        for number, at in sorted(sensors.items()):
            point = points.get(number)
            if point is not None and point.lageplan_id == lageplan.pk:
                pixel = plan_pixel(point.nx, point.ny, lageplan, width, height)
                if _inside(polygon, pixel) >= 0:
                    ok.append(number)
                    placed.append(pixel)
                    continue
            pending.append((number, at))
        for number, at in pending:
            box = (at[0] * width, at[1] * height) if at else None
            spot = box if box and _inside(polygon, box) >= 0 else free_spot(polygon, placed)
            placed.append(spot)
            targets[number] = point_coordinates(spot, alignment, size)

    moved = sorted(number for number in targets if number in points)
    created = sorted(number for number in targets if number not in points)
    if apply and targets:
        with transaction.atomic(using=db_name):
            _locked_plan(db_name, lageplan)
            moved, created = _place(location, db_name, lageplan, targets)
        ilog(f"[MX-VA] Auto-Repair of Lageplan {lageplan.pk} (location {location.pk}): {len(ok)} sensor(s) on "
             f"their fields, {len(moved)} moved back, {len(created)} created")
    return {"fields": len(areas), "sensors": len(numbers), "ok": sorted(ok), "moved": moved,
            "created": created, "applied": bool(apply and targets)}
