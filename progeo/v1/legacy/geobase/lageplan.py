"""The Lageplan of a geologger station, drawn from its database - instead of
the SVGs the geologger PC uploaded for the old customer pages.

What those SVGs showed, reconstructed from the database: the electrodes at
their RD coordinates (Koordges) and the extra drawing of table KoordZusatz -
per row BEZ (group), NAME, X, Y (RD) and DRAW: "m" starts a polyline, "l"
continues it, "p" is a single point. Seen so far: SW = the outlines of the
landfill parts (closed: last point = first), NPF = the north arrow, GE /
GB / PB / ME = single points (GE: the counter electrodes of the runs). The
old SVG stretched its window (Projekt.X4min/max etc.) onto the screen with
different scales for x and y; this plan is true to scale.

The plan's window (PlanWindow, RD metres) also normalizes the measure
points: nx/ny are fractions of the plan image, so the plan needs no
alignment (offset 0, scale 1, not flipped) and is calibrated exactly
(meters_per_pixel, reference point = the window's south-west corner). The
closed outlines become the plan's heat limitation areas, unless staff have
changed them since (areas we set carry "auto": "geobase").

The plan is recognised by its file name lageplan/geobase_<station>_<hash>.png
- the hash covers everything drawn, so it is only rewritten when the
drawing changed; plans of the location uploaded by hand stay untouched.
"""

import hashlib
import json
import os
import uuid
from dataclasses import dataclass, field
from io import BytesIO

from django.conf import settings
from django.core.files.base import ContentFile
from django.core.files.storage import FileSystemStorage

from progeo.v1.legacy.geobase import mdb

# The renderer's version: part of the hash, raise it when the drawing changes.
RENDER_VERSION = 1
LONG_SIDE = 2400  # pixels of the plan's longer side
MARGIN = 0.04  # around the drawing, of its longer span
FILE_PREFIX = "lageplan/geobase_"
AUTO_MARK = "geobase"
OUTLINE_GROUPS = ("SW",)
SCALE_BAR_LENGTHS = (5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000)


@dataclass(frozen=True)
class PlanWindow:
    """The plan image's extent in RD metres (y up) and its size in pixels."""
    x0: float
    y0: float
    x1: float
    y1: float
    width: int
    height: int

    @property
    def meters_per_pixel(self) -> float:
        return (self.x1 - self.x0) / self.width

    def nx(self, x: float) -> float:
        return (x - self.x0) / (self.x1 - self.x0)

    def ny(self, y: float) -> float:
        # Image y runs down: north is at the top.
        return (self.y1 - y) / (self.y1 - self.y0)

    def pixel(self, x: float, y: float) -> tuple[float, float]:
        return self.nx(x) * self.width, self.ny(y) * self.height


@dataclass
class Drawing:
    """KoordZusatz, grouped: polylines and single points, in RD metres."""
    polylines: list[tuple[str, str, list[tuple[float, float]]]] = field(default_factory=list)
    points: list[tuple[str, str, float, float]] = field(default_factory=list)

    def coordinates(self) -> list[tuple[float, float]]:
        return [xy for _bez, _name, line in self.polylines for xy in line] + [(x, y) for *_, x, y in self.points]

    def outlines(self) -> list[tuple[str, list[tuple[float, float]]]]:
        """The closed outlines (landfill parts): name and points without the repeated last one."""
        found = []
        for bez, name, line in self.polylines:
            if bez in OUTLINE_GROUPS and len(line) >= 4 and line[0] == line[-1]:
                found.append((name, line[:-1]))
        return found


def parse_drawing(rows: list[dict]) -> Drawing:
    drawing = Drawing()
    current = None
    for row in rows:
        x, y = mdb.to_float(row.get("X")), mdb.to_float(row.get("Y"))
        if x is None or y is None:
            continue
        bez, name, draw = (str(row.get(key) or "").strip() for key in ("BEZ", "NAME", "DRAW"))
        if draw == "p":
            drawing.points.append((bez, name, x, y))
            current = None
        elif draw == "l" and current is not None and current[:2] == (bez, name):
            current[2].append((x, y))
        else:  # "m", or a line without its start
            current = (bez, name, [(x, y)])
            drawing.polylines.append(current)
    drawing.polylines = [line for line in drawing.polylines if len(line[2]) >= 2]
    return drawing


def plan_window(electrodes: list[tuple[float, float]], drawing: Drawing) -> PlanWindow | None:
    """The window around everything there is to draw, true to scale, with
    LONG_SIDE pixels on its longer side (None: nothing to draw)."""
    coordinates = list(electrodes) + drawing.coordinates()
    if not coordinates:
        return None
    min_x, max_x = min(x for x, _ in coordinates), max(x for x, _ in coordinates)
    min_y, max_y = min(y for _, y in coordinates), max(y for _, y in coordinates)
    span = max(max_x - min_x, max_y - min_y, 1.0)
    margin = span * MARGIN
    min_x, max_x, min_y, max_y = min_x - margin, max_x + margin, min_y - margin, max_y + margin
    meters_per_pixel = (span + 2 * margin) / LONG_SIDE
    width = max(1, round((max_x - min_x) / meters_per_pixel))
    height = max(1, round((max_y - min_y) / meters_per_pixel))
    # Whole pixels: the window ends where the image does.
    return PlanWindow(
        x0=round(min_x, 3), y1=round(max_y, 3),
        x1=round(min_x, 3) + width * meters_per_pixel, y0=round(max_y, 3) - height * meters_per_pixel,
        width=width, height=height,
    )


# ------------------------------------------------------------------ image

def _font(size: int):
    from PIL import ImageFont

    return ImageFont.load_default(size=size)


def _scale_bar_length(window: PlanWindow) -> int:
    target = (window.x1 - window.x0) / 6
    return min(SCALE_BAR_LENGTHS, key=lambda length: abs(length - target))


def render(window: PlanWindow, drawing: Drawing) -> bytes:
    from PIL import Image, ImageDraw

    image = Image.new("RGB", (window.width, window.height), "white")
    draw = ImageDraw.Draw(image)
    unit = max(1, round(LONG_SIDE / 1200))  # line width of the thinnest lines
    label_font, text_font = _font(11 * unit), _font(16 * unit)

    for bez, _name, line in drawing.polylines:
        outline = bez in OUTLINE_GROUPS
        draw.line([window.pixel(x, y) for x, y in line], fill=(60, 60, 60) if outline else (0, 0, 0),
                  width=(2 if outline else 1) * unit, joint="curve")
    # The north arrow is several polylines (arrow, cross bar): one "N" above its tip.
    arrow = [xy for bez, _name, line in drawing.polylines if bez == "NPF" for xy in line]
    if arrow:
        px, py = window.pixel(*max(arrow, key=lambda xy: xy[1]))
        draw.text((px, py - 4 * unit), "N", fill="black", font=text_font, anchor="mb")

    radius = 3 * unit
    for _bez, name, x, y in drawing.points:
        px, py = window.pixel(x, y)
        draw.ellipse((px - radius, py - radius, px + radius, py + radius), outline=(110, 110, 110), width=unit)
        if name:
            # Left of the point where the label would leave the image.
            right = px + radius + unit + draw.textlength(name, font=label_font) <= window.width
            draw.text((px + radius + unit, py) if right else (px - radius - unit, py), name,
                      fill=(110, 110, 110), font=label_font, anchor="lm" if right else "rm")

    # Scale bar, bottom left.
    length = _scale_bar_length(window)
    bar = length / window.meters_per_pixel
    left, base = 20 * unit, window.height - 20 * unit
    draw.line([(left, base), (left + bar, base)], fill="black", width=2 * unit)
    for tick in (left, left + bar):
        draw.line([(tick, base - 6 * unit), (tick, base)], fill="black", width=2 * unit)
    draw.text((left + bar / 2, base - 8 * unit), f"{length} m", fill="black", font=text_font, anchor="mb")

    buffer = BytesIO()
    image.save(buffer, format="PNG", optimize=True)
    return buffer.getvalue()


def drawing_hash(window: PlanWindow, drawing: Drawing) -> str:
    payload = json.dumps([RENDER_VERSION, _window_key(window), drawing.polylines, drawing.points],
                         default=list, sort_keys=True)
    return hashlib.sha256(payload.encode()).hexdigest()[:12]


def _window_key(window: PlanWindow) -> list:
    return [round(window.x0, 3), round(window.y0, 3), round(window.x1, 3), round(window.y1, 3),
            window.width, window.height]


# ------------------------------------------------------------------ store

def heat_areas(window: PlanWindow, drawing: Drawing) -> list[dict]:
    from progeo.v1.models.base import HEAT_LIMITATION_MAX_POINTS

    areas = []
    for name, outline in drawing.outlines():
        if len(outline) > HEAT_LIMITATION_MAX_POINTS:
            step = -(-len(outline) // HEAT_LIMITATION_MAX_POINTS)
            outline = outline[::step]
        areas.append({
            "id": uuid.uuid4().hex[:12], "name": name or "Deponie", "auto": AUTO_MARK,
            "points": [[round(window.nx(x), 6), round(window.ny(y), 6)] for x, y in outline],
        })
    return areas


def _ours(areas) -> bool:
    """No areas, or only the ones this module set (staff edits drop the mark)."""
    return all(isinstance(area, dict) and area.get("auto") == AUTO_MARK for area in (areas or []))


def station_plans(location_id: int, db_name: str, code: str):
    from progeo.v1.models import ProgeoLageplan

    return ProgeoLageplan.objects.using(db_name).filter(
        location_id=location_id, lageplan__startswith=f"{FILE_PREFIX}{code}_")


def sync_lageplan(location_id: int, db_name: str, code: str, name: str, window: PlanWindow,
                  drawing: Drawing, keep_existing: bool = False) -> str:
    """Create or update the station's generated Lageplan: "created",
    "updated" or "unchanged" - "kept": it differs, but `keep_existing` (a
    live upload does not redraw a station's plan)."""
    from django.db.models import Max

    from progeo.v1.models import ProgeoLageplan

    digest = drawing_hash(window, drawing)
    file_name = f"{FILE_PREFIX}{code}_{digest}.png"
    plan = station_plans(location_id, db_name, code).order_by("id").first()
    if plan is not None and plan.lageplan.name == file_name:
        return "unchanged"
    if plan is not None and keep_existing:
        return "kept"

    storage = FileSystemStorage(location=settings.UPLOAD_DIR)
    os.makedirs(os.path.join(settings.UPLOAD_DIR, os.path.dirname(FILE_PREFIX)), exist_ok=True)
    if storage.exists(file_name):
        storage.delete(file_name)
    stored = storage.save(file_name, ContentFile(render(window, drawing), name=os.path.basename(file_name)))
    fields = {
        "lageplan": stored, "name": f"{name} (Geologger)",
        "offset_x": 0, "offset_y": 0, "scale_x": 1, "scale_y": 1, "flip_x": False, "flip_y": False,
        "reference_x": 0.0, "reference_y": float(window.height), "meters_per_pixel": window.meters_per_pixel,
    }
    if plan is None:
        last = ProgeoLageplan.objects.using(db_name).filter(location_id=location_id).aggregate(
            last=Max("position"))["last"]
        ProgeoLageplan.objects.using(db_name).create(
            location_id=location_id, heat_limitations=heat_areas(window, drawing),
            position=0 if last is None else last + 1, **fields)
        return "created"

    old_file = plan.lageplan.name
    if _ours(plan.heat_limitations):
        fields["heat_limitations"] = heat_areas(window, drawing)
    for key, value in fields.items():
        setattr(plan, key, value)
    plan.save(using=db_name, update_fields=list(fields))
    if old_file and old_file != stored and storage.exists(old_file):
        storage.delete(old_file)
    return "updated"
