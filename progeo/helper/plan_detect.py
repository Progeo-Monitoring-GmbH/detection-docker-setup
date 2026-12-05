"""
Reading a Lageplan image with OpenCV for the Lageplan wizard.

- auto_align: the plan's point alignment (offset/scale/flip, see
  plan_meters.plan_pixel) that lays the measure points onto the orange lines
  of the plan - the dm bands / sensors as the CAD drawing marks them.
- detect_dm: whether the plan is a smartex dm plan - its sensors are long
  thin orange lines (the dm bands), not orange dots;
- detect_tables: the tables of the plan (legends listing the measure
  points) - never an area; their rows are read by plan_ocr;
- detect_heat_limitations: areas for the heat limitations - every region
  enclosed by green lines drawn on the plan (each field of a green grid,
  nested outlines each their own); without
  green the outlines of the buildings (several clusters each get their own),
  every one holding at least one sensor, its corners sharp. Sensors outside
  every outline get an area around their cluster, so no sensor's heat is
  cut off.

The masks (ink, orange) are made at full resolution - a thin line would fade
away when the image is scaled down first - and then reduced to a working
size with "any pixel set" (cv2.INTER_AREA, > 0). Everything else works in
fractions of the image, so the results don't depend on its resolution.
"""
import itertools
import math
from dataclasses import dataclass
from types import SimpleNamespace

import cv2
import numpy as np
from PIL import Image, ImageOps, UnidentifiedImageError

from progeo.helper.plan_meters import alignment_base_scale, plan_pixel

# Longest side of the working copies - alignment runs its search on the
# smaller one (many distance transforms), the outlines need more detail.
ALIGN_SIZE = 900
LIMIT_SIZE = 1200
# Larger images are reduced to this many pixels before the masks are made.
MAX_PIXELS = 40_000_000

# Orange (OpenCV HSV: hue 0..179) - the dm bands / sensors of the CAD drawing,
# brand orange #eb633b (hue ~7) up to a yellowish orange (hue ~25).
ORANGE_HUE = (4, 25)
ORANGE_MIN_SATURATION = 100
ORANGE_MIN_VALUE = 120
# Orange specks smaller than this (working pixels) are noise, not lines.
ORANGE_MIN_AREA = 4
# Fewer orange pixels than this: nothing to align to.
ORANGE_MIN_PIXELS = 30

# Darker than this (grayscale) is a line of the drawing (walls, text, ...).
INK_GRAY = 200

# Green (OpenCV HSV) - areas marked on the plan by hand: every region green
# lines enclose is a heat limitation of its own - each field of a green grid
# (rooms side by side, sharing a line or each with its own outline) and an
# outline inside another.
GREEN_HUE = (35, 85)
GREEN_MIN_SATURATION = 70
# Paler green (saturation ~50) counts where it is thin: a thin antialiased
# line on a small plan - thinner than GREEN_PALE_LINE of the longest side
# (at least 5 px). A pale green fill (a lawn, a coloured room) is no line,
# nor a bluish one (GREEN_PALE_HUE): the coloured fringe of a grey line.
GREEN_PALE_SATURATION = 20
GREEN_PALE_HUE = (40, 65)
GREEN_PALE_LINE = 0.006
GREEN_MIN_VALUE = 60
# Gaps in a green line up to this share of the longest side are sealed
# (antialiasing, a dashed pen, two outlines side by side) - with a square, so
# the corners stay sharp.
GREEN_CLOSE = 0.004
# A marked region must be at least this share of the image (trees, symbols
# and text are smaller) and this share of the longest side away from its
# lines somewhere (not the thin strip between two outlines side by side).
# Narrower than GREEN_NARROW and longer than GREEN_STRIP times its width
# (area / half width squared): the gap of a double outline, no area - a
# narrow field of a dm grid is short (up to ~60).
GREEN_MIN_SHARE = 0.002
GREEN_MIN_INSIDE = 0.005
GREEN_NARROW = 0.01
GREEN_STRIP = 100
# A marking line is at most this share of the longest side thick: a region
# owns the green up to there (neighbours meet in the middle of their line).
# More than GREEN_FILLED green all around beyond twice that: a hole in a
# filled green area (a building in a lawn) - no marking.
GREEN_LINE_MAX = 0.01
GREEN_FILLED = 0.5

# Gaps in the outline (doors, gates) up to this width are sealed before the
# inside is filled - fractions of the longest side, tried from small to large
# until every sensor lies inside an outline.
CLOSE_FRACTIONS = (0.006, 0.012, 0.02, 0.035)
# An outline spanning this share of both sides may be the drawing's frame:
# its largest inner region is paper, not a room, when it encloses other
# outlines with rooms (free space) of at least ENCLOSED_ROOMS of the frame's
# box - a hall of a tightly cropped building only encloses columns.
FRAME_SPAN = 0.9
ENCLOSED_ROOMS = 0.05
# An outline smaller than this share of the image is no building or room but
# a symbol - e.g. the filled arrowhead a legacy plan draws for every point
# sensor (project 5968: 125 such "areas", one per sensor).
MIN_OUTLINE_SHARE = 0.0005
# Sensors outside every outline: clustered when closer than this (share of
# the longest side), each cluster gets its hull padded by CLUSTER_PAD.
CLUSTER_DISTANCE = 0.08
CLUSTER_PAD = 0.025

# Distances beyond this (working pixels) count no more - stray orange or a
# sensor without its line must not dominate the fit.
ALIGN_DISTANCE_CAP = 25.0
# The orange the sensors don't explain weighs less than sensors off orange
# (the plan may show leads or labels in orange too).
ALIGN_BACKWARD_WEIGHT = 0.5
# A sensor point this close to orange (share of the longest side) lies on it.
ALIGN_HIT_DISTANCE = 0.004
# At least this share of sensor points on orange: the alignment is a match.
ALIGN_MATCH_SCORE = 0.5
ALIGN_MAX_EVALS = 260
# Points sampled along a dm band.
LINE_SAMPLES = 12
BACKWARD_SAMPLES = 3000


class PlanDetectError(Exception):
    """Why the plan can't be read - the message is for the user."""


@dataclass
class PlanImage:
    """The masks of a plan image: lines of the drawing (ink), orange and
    green, at full resolution (bool), and the size the wizard shows (EXIF
    rotation applied)."""

    ink: np.ndarray
    orange: np.ndarray
    size: tuple[int, int]
    green: np.ndarray | None = None

    def _reduce(self, mask: np.ndarray, longest: int) -> np.ndarray:
        """`mask` as uint8 0/255, the longest side `longest` pixels - a pixel
        set where any of its part was."""
        width, height = self.size
        factor = min(1.0, longest / max(width, height))
        work = (max(1, round(width * factor)), max(1, round(height * factor)))
        if work == (mask.shape[1], mask.shape[0]):
            return mask.astype(np.uint8) * 255
        return np.where(cv2.resize(mask.astype(np.uint8) * 255, work, interpolation=cv2.INTER_AREA) > 0, 255, 0) \
            .astype(np.uint8)

    def green_mask(self, longest: int) -> np.ndarray:
        """Green as uint8 0/255, the longest side `longest` pixels."""
        if self.green is None:
            return np.zeros_like(self._reduce(self.orange, longest))
        return self._reduce(self.green, longest)

    def masks(self, longest: int) -> tuple[np.ndarray, np.ndarray]:
        """(ink, orange) as uint8 0/255, the longest side `longest` pixels."""
        def reduce(mask):
            return self._reduce(mask, longest)

        orange = reduce(self.orange)
        # Orange specks (antialiasing, text) are no lines.
        count, labels, stats, _ = cv2.connectedComponentsWithStats(orange, connectivity=8)
        small = [label for label in range(1, count) if stats[label, cv2.CC_STAT_AREA] < ORANGE_MIN_AREA]
        if small:
            orange[np.isin(labels, small)] = 0
        return reduce(self.ink), orange


def load_plan_image(path: str) -> PlanImage:
    try:
        with Image.open(path) as source:
            image = ImageOps.exif_transpose(source)
            if image.mode in ("RGBA", "LA", "P") or "transparency" in image.info:
                # Transparent parts are paper, not black.
                background = Image.new("RGBA", image.size, (255, 255, 255, 255))
                background.alpha_composite(image.convert("RGBA"))
                image = background
            image = image.convert("RGB")
    except (UnidentifiedImageError, OSError) as exc:
        raise PlanDetectError("The Lageplan is no image that can be analysed (e.g. a PDF)") from exc
    size = image.size
    if size[0] * size[1] > MAX_PIXELS:
        factor = math.sqrt(MAX_PIXELS / (size[0] * size[1]))
        image = image.resize((max(1, int(size[0] * factor)), max(1, int(size[1] * factor))), Image.Resampling.BOX)
    rgb = np.asarray(image)
    hsv = cv2.cvtColor(rgb, cv2.COLOR_RGB2HSV)
    hue, saturation, value = hsv[..., 0], hsv[..., 1], hsv[..., 2]
    orange = (
        (hue >= ORANGE_HUE[0]) & (hue <= ORANGE_HUE[1])
        & (saturation >= ORANGE_MIN_SATURATION) & (value >= ORANGE_MIN_VALUE)
    )
    greenish = (hue >= GREEN_HUE[0]) & (hue <= GREEN_HUE[1]) & (value >= GREEN_MIN_VALUE)
    green = greenish & (saturation >= GREEN_MIN_SATURATION)
    pale = (
        (hue >= GREEN_PALE_HUE[0]) & (hue <= GREEN_PALE_HUE[1]) & (value >= GREEN_MIN_VALUE)
        & (saturation >= GREEN_PALE_SATURATION) & ~green
    ).astype(np.uint8)
    if pale.any():
        # What a square of a line's width fits into is a fill, not a line.
        width = max(5, round(GREEN_PALE_LINE * max(rgb.shape[:2])) | 1)
        filled = cv2.morphologyEx(pale, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (width, width)))
        green |= (pale > 0) & (filled == 0)
    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    ink = (gray < INK_GRAY) & ~orange
    return PlanImage(ink=ink, orange=orange, size=size, green=green)


# ----------------------------------------------------------------- alignment

@dataclass
class Alignment:
    offset_x: int
    offset_y: int
    scale_x: float
    scale_y: float
    flip_y: bool
    # Share of the sensor points lying on orange.
    score: float

    @property
    def matched(self) -> bool:
        return self.score >= ALIGN_MATCH_SCORE


def _segment_samples(segments) -> tuple[np.ndarray, list[tuple[int, int]]]:
    """Normalized points along the sensors (dm bands: LINE_SAMPLES each) and
    each sensor's range in them."""
    samples, ranges = [], []
    for start, end in segments:
        first = len(samples)
        if end is None:
            samples.append(start)
        else:
            for t in np.linspace(0, 1, LINE_SAMPLES):
                samples.append((start[0] + (end[0] - start[0]) * t, start[1] + (end[1] - start[1]) * t))
        ranges.append((first, len(samples)))
    return np.asarray(samples, dtype=float), ranges


def _pattern_search(cost, start, steps, min_steps, max_evals):
    """Minimizes `cost` by moving one parameter at a time (halving the steps
    when none helps) - few evaluations, no gradients needed."""
    best = np.asarray(start, dtype=float)
    best_cost = cost(best)
    steps = np.asarray(steps, dtype=float)
    min_steps = np.asarray(min_steps, dtype=float)
    evals = 1
    while evals < max_evals and np.any(steps > min_steps):
        improved = False
        for index in range(len(best)):
            if steps[index] <= min_steps[index]:
                continue
            for sign in (1, -1):
                trial = best.copy()
                trial[index] += sign * steps[index]
                trial_cost = cost(trial)
                evals += 1
                if trial_cost < best_cost:
                    best, best_cost, improved = trial, trial_cost, True
                    break
        if not improved:
            steps = steps / 2
    return best, best_cost


def auto_align(plan_image: PlanImage, segments, current: dict) -> Alignment:
    """The alignment laying the sensors - `segments`: [((nx, ny), (nx_end,
    ny_end) | None)] - onto the plan's orange lines. Starts from the extent of
    the orange and from `current` (offset_x, offset_y, scale_x, scale_y,
    flip_y), with and without the vertical flip, and keeps the best fit
    (symmetric chamfer distance, see ALIGN_*)."""
    if not segments:
        raise PlanDetectError("The plan has no measure points to align")
    _, orange = plan_image.masks(ALIGN_SIZE)
    height, width = orange.shape
    orange_ys, orange_xs = np.nonzero(orange)
    if len(orange_xs) < ORANGE_MIN_PIXELS:
        raise PlanDetectError("No orange lines found on the plan to align the measure points to")

    samples, ranges = _segment_samples(segments)
    # dm bands drawn from their first to their last sample, sensors as points.
    line_first = np.array([first for first, last in ranges if last - first > 1], dtype=int)
    line_last = np.array([last - 1 for first, last in ranges if last - first > 1], dtype=int)
    point_index = np.array([first for first, last in ranges if last - first == 1], dtype=int)
    # Distance of every pixel to the nearest orange one (zeros of the input).
    to_orange = cv2.distanceTransform(np.where(orange > 0, 0, 255).astype(np.uint8), cv2.DIST_L2, 3)
    rng = np.random.default_rng(0)
    pick = rng.choice(len(orange_xs), size=min(BACKWARD_SAMPLES, len(orange_xs)), replace=False)
    orange_points = (orange_xs[pick], orange_ys[pick])
    full_width, full_height = plan_image.size
    base = alignment_base_scale(full_width, full_height)

    def fit(flip):
        nx = samples[:, 0]
        v = 1 - samples[:, 1] if flip else samples[:, 1]
        # Parameters (cx, sx, cy, sy): x = cx + (nx - mid_x) * sx - the
        # middle as origin keeps the shift and the scale apart.
        n0, n1 = np.percentile(nx, [1, 99])
        v0, v1 = np.percentile(v, [1, 99])
        mid_x, mid_y = (n0 + n1) / 2, (v0 + v1) / 2

        def pixels(params):
            cx, sx, cy, sy = params
            return (cx + (nx - mid_x) * sx) * width, (cy + (v - mid_y) * sy) * height

        def cost(params):
            if params[1] <= 0 or params[3] <= 0:
                return math.inf
            xs, ys = pixels(params)
            inside = (xs >= 0) & (xs <= width - 1) & (ys >= 0) & (ys <= height - 1)
            forward = np.full(len(xs), ALIGN_DISTANCE_CAP)
            forward[inside] = np.minimum(
                to_orange[ys[inside].round().astype(int), xs[inside].round().astype(int)], ALIGN_DISTANCE_CAP
            )
            drawn = np.full((height, width), 255, np.uint8)
            if len(line_first):
                ends = np.stack(
                    [np.stack([xs[line_first], ys[line_first]], 1), np.stack([xs[line_last], ys[line_last]], 1)], 1
                )
                cv2.polylines(drawn, list(np.round(ends).astype(np.int32)), False, 0, 1)
            if len(point_index):
                px = np.clip(np.round(xs[point_index]).astype(int), 0, width - 1)
                py = np.clip(np.round(ys[point_index]).astype(int), 0, height - 1)
                drawn[py, px] = 0
            to_sensors = cv2.distanceTransform(drawn, cv2.DIST_L2, 3)
            backward = np.minimum(to_sensors[orange_points[1], orange_points[0]], ALIGN_DISTANCE_CAP)
            return forward.mean() + ALIGN_BACKWARD_WEIGHT * backward.mean()

        o_x0, o_x1 = np.percentile(orange_xs / width, [1, 99])
        o_y0, o_y1 = np.percentile(orange_ys / height, [1, 99])
        sx_extent = (o_x1 - o_x0) / (n1 - n0) if n1 - n0 > 0.02 else None
        sy_extent = (o_y1 - o_y0) / (v1 - v0) if v1 - v0 > 0.02 else None
        # One axis without extent (all sensors in a row): the same pixel scale.
        sx_extent = sx_extent or (sy_extent * height / width if sy_extent else 1.0)
        sy_extent = sy_extent or sx_extent * width / height
        starts = [((o_x0 + o_x1) / 2, sx_extent, (o_y0 + o_y1) / 2, sy_extent)]
        cur_sx, cur_sy = float(current.get("scale_x") or 1), float(current.get("scale_y") or 1)
        cur_ax = float(current.get("offset_x") or 0) / (full_width * base)
        cur_ay = float(current.get("offset_y") or 0) / (full_height * base)
        starts.append((cur_ax + mid_x * cur_sx, cur_sx, cur_ay + mid_y * cur_sy, cur_sy))

        results = []
        for start in starts:
            steps = (0.02, 0.05 * start[1], 0.02, 0.05 * start[3])
            min_steps = (0.25 / width, 2e-4 * start[1], 0.25 / height, 2e-4 * start[3])
            results.append(_pattern_search(cost, start, steps, min_steps, ALIGN_MAX_EVALS))
        params, best_cost = min(results, key=lambda result: result[1])
        xs, ys = pixels(params)
        inside = (xs >= 0) & (xs <= width - 1) & (ys >= 0) & (ys <= height - 1)
        hit = ALIGN_HIT_DISTANCE * max(width, height)
        on_orange = np.zeros(len(xs), bool)
        on_orange[inside] = to_orange[ys[inside].round().astype(int), xs[inside].round().astype(int)] <= hit
        cx, sx, cy, sy = params
        return best_cost, Alignment(
            offset_x=round((cx - mid_x * sx) * full_width * base),
            offset_y=round((cy - mid_y * sy) * full_height * base),
            scale_x=round(float(sx), 6),
            scale_y=round(float(sy), 6),
            flip_y=flip,
            score=round(float(on_orange.mean()), 3),
        )

    current_flip = bool(current.get("flip_y", True))
    return min((fit(flip) for flip in (current_flip, not current_flip)), key=lambda result: result[0])[1]


def plan_segments(points) -> list:
    """[((nx, ny), (nx_end, ny_end) | None)] of measure points (a queryset or
    rows with nx/ny/nx_end/ny_end) - dm bands with their end."""
    return [
        ((point.nx, point.ny), (point.nx_end, point.ny_end) if point.nx_end is not None and point.ny_end is not None
         else None)
        for point in points
        if point.nx is not None and point.ny is not None
    ]


def plan_alignment(plan) -> dict:
    """A Lageplan's stored point alignment as auto_align / alignment_score take it."""
    return {
        "offset_x": plan.offset_x or 0,
        "offset_y": plan.offset_y or 0,
        "scale_x": plan.scale_x or 1,
        "scale_y": plan.scale_y or 1,
        "flip_y": bool(plan.flip_y),
    }


def alignment_score(plan_image: PlanImage, segments, alignment: dict) -> float:
    """Share of the sensor points lying on the plan's orange lines when placed
    by `alignment` (offset_x, offset_y, scale_x, scale_y, flip_y) - the score
    auto_align reports for its result, so the two compare."""
    _, orange = plan_image.masks(ALIGN_SIZE)
    if np.count_nonzero(orange) < ORANGE_MIN_PIXELS:
        raise PlanDetectError("No orange lines found on the plan to align the measure points to")
    samples, _ = _segment_samples(segments)
    if not len(samples):
        return 0.0
    height, width = orange.shape
    to_orange = cv2.distanceTransform(np.where(orange > 0, 0, 255).astype(np.uint8), cv2.DIST_L2, 3)
    full_width, full_height = plan_image.size
    base = alignment_base_scale(full_width, full_height)
    v = 1 - samples[:, 1] if alignment.get("flip_y", True) else samples[:, 1]
    xs = (float(alignment.get("offset_x") or 0) / (full_width * base)
          + samples[:, 0] * float(alignment.get("scale_x") or 1)) * width
    ys = (float(alignment.get("offset_y") or 0) / (full_height * base) + v * float(alignment.get("scale_y") or 1)) * height
    inside = (xs >= 0) & (xs <= width - 1) & (ys >= 0) & (ys <= height - 1)
    on_orange = np.zeros(len(xs), bool)
    on_orange[inside] = (
        to_orange[ys[inside].round().astype(int), xs[inside].round().astype(int)] <= ALIGN_HIT_DISTANCE * max(width, height)
    )
    return round(float(on_orange.mean()), 3)


def sensor_fractions(segments, alignment: dict, size: tuple[int, int]) -> list[list[tuple[float, float]]]:
    """Per sensor its points as fractions of the image, placed by `alignment`
    (plan_meters.plan_pixel) - dm bands with points along them. The input of
    detect_heat_limitations."""
    width, height = size
    plan = SimpleNamespace(
        offset_x=alignment.get("offset_x") or 0,
        offset_y=alignment.get("offset_y") or 0,
        scale_x=alignment.get("scale_x") or 1,
        scale_y=alignment.get("scale_y") or 1,
        flip_y=alignment.get("flip_y", True),
    )
    sensors = []
    for start, end in segments:
        ends = [start] if end is None else [
            (start[0] + (end[0] - start[0]) * t, start[1] + (end[1] - start[1]) * t) for t in (0, 0.25, 0.5, 0.75, 1)
        ]
        sensors.append([
            (px / width, py / height) for px, py in (plan_pixel(nx, ny, plan, width, height) for nx, ny in ends)
        ])
    return sensors


# ------------------------------------------------------------- dm projects

# An orange shape is a dm band when it is thin and long: thickness (2 * area /
# perimeter - also for bent bands) at most DM_MAX_THICKNESS, length
# (perimeter / 2) at least DM_MIN_LENGTH - both shares of the longest side of
# the working image. Orange text and sensor dots stay below the length.
DM_MAX_THICKNESS = 0.006
DM_MIN_LENGTH = 0.05
# A dm plan: at least DM_MIN_LINES bands holding DM_LINE_SHARE of the orange.
DM_MIN_LINES = 3
DM_LINE_SHARE = 0.6
# Measure points stored as bands (nx_end/ny_end, the CAD import of dm plans)
# also tell it: at least DM_MIN_LINES of them and DM_BAND_SHARE of the points.
DM_BAND_SHARE = 0.5


@dataclass
class DmDetection:
    """What the orange of a plan looks like - and the verdict:
    "dm" (bands), "points" (orange, but no bands) or "unclear" (no orange)."""

    lines: int
    blobs: int
    # Share of the orange pixels in bands.
    line_share: float
    # Measure points stored as bands, of all measure points.
    bands: int
    points: int
    # The bands' outlines, as fractions of the image (for the preview).
    outlines: list
    verdict: str

    @property
    def is_dm(self) -> bool:
        return self.verdict == "dm"


def detect_dm(plan_image: PlanImage, segments=()) -> DmDetection:
    """Whether the plan shows dm bands: long thin orange lines - or its
    measure points are stored as bands (`segments`, plan_segments)."""
    _, orange = plan_image.masks(LIMIT_SIZE)
    height, width = orange.shape
    longest = max(width, height)
    # Antialiasing and dashes: tiny gaps closed, so a band is one shape.
    joined = cv2.morphologyEx(orange, cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8))
    contours, _ = cv2.findContours(joined, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
    max_thickness = max(5.0, DM_MAX_THICKNESS * longest)
    min_length = DM_MIN_LENGTH * longest
    lines = blobs = 0
    line_pixels = blob_pixels = 0.0
    outlines = []
    for contour in contours:
        area = cv2.contourArea(contour) + cv2.arcLength(contour, True) / 2  # the outline's pixels count too
        perimeter = cv2.arcLength(contour, True)
        if area < ORANGE_MIN_AREA or perimeter <= 0:
            continue
        thickness = 2 * area / perimeter
        length = perimeter / 2
        if thickness <= max_thickness and length >= min_length:
            lines += 1
            line_pixels += area
            simplified = cv2.approxPolyDP(contour, 1.5, True).reshape(-1, 2)
            outlines.append((simplified / [width - 1, height - 1]).round(4).tolist())
        else:
            blobs += 1
            blob_pixels += area
    total = line_pixels + blob_pixels
    line_share = round(line_pixels / total, 3) if total else 0.0
    bands = sum(1 for _, end in segments if end is not None)
    points = len(segments)

    by_image = lines >= DM_MIN_LINES and line_share >= DM_LINE_SHARE
    by_points = bands >= DM_MIN_LINES and bands >= DM_BAND_SHARE * points
    if by_image or by_points:
        verdict = "dm"
    elif total >= ORANGE_MIN_PIXELS:
        verdict = "points"
    else:
        verdict = "unclear"
    return DmDetection(lines=lines, blobs=blobs, line_share=line_share, bands=bands, points=points,
                       outlines=outlines, verdict=verdict)


# ---------------------------------------------------------- heat limitations

@dataclass
class DetectedArea:
    name: str
    # Normalized to the image (0..1, y down) like ProgeoLageplan.heat_limitations.
    points: list[list[float]]
    sensors: int
    # "marked": a field green lines enclose on the plan; "outline": a building
    # drawn on the plan; "cluster": around sensors outside every outline.
    kind: str


@dataclass
class Detection:
    areas: list[DetectedArea]
    sensors: int
    # Sensors inside no outline - covered by the cluster areas.
    clustered: int
    # The plan's tables (never an area) and the sensors placed on them (left out).
    tables: list = None
    in_tables: int = 0


# ------------------------------------------------------------------ tables

# A table: thin ruled lines - at least TABLE_MIN_RULES horizontal ones and
# TABLE_MIN_COLUMNS + 1 vertical ones, each across TABLE_RULE_SPAN of the
# table, at most TABLE_MAX_RULE pixels thick (walls are thicker), rows at
# most TABLE_MAX_ROW (share of the longest side) high - and text in the
# cells (parking bays and hatching have none).
TABLE_MIN_RULES = 3
TABLE_MIN_COLUMNS = 1
TABLE_RULE_SPAN = 0.8
TABLE_MAX_RULE = 4
TABLE_MAX_ROW = 0.06
# Rules are found as runs of ink at least this long (share of the longest side).
TABLE_RULE_LENGTH = 0.02
# A table without rules between its rows: a thin frame with at least
# TABLE_MIN_TEXT_LINES evenly spaced text lines filling TABLE_TEXT_FILL of
# its height - no larger than TABLE_MAX_FRAME of the plan's height / width
# (a thin-walled building with a few room labels is none).
TABLE_MIN_TEXT_LINES = 3
TABLE_TEXT_FILL = 0.35
TABLE_MAX_FRAME = (0.6, 0.5)


@dataclass
class Table:
    """A table of the plan - fractions of the image (0..1, y down)."""

    box: tuple[float, float, float, float]
    # The bands between its horizontal rules, top to bottom: (top, bottom).
    rows: list[tuple[float, float]]
    columns: int


def _runs(flags: np.ndarray) -> list[tuple[int, int]]:
    """(start, end) of the runs of True (end exclusive)."""
    padded = np.concatenate([[False], flags, [False]])
    edges = np.flatnonzero(padded[1:] != padded[:-1])
    return list(zip(edges[::2].tolist(), edges[1::2].tolist(), strict=False))


def detect_tables(plan_image: PlanImage) -> list[Table]:
    """The tables drawn on the plan (legends of the measure points, title
    blocks with rows): grids of thin ruled lines with text in the cells -
    drawn in black: a grid of green lines is fields marked for the heat
    limitations (rooms side by side), no table."""
    ink, _ = plan_image.masks(LIMIT_SIZE)
    green = plan_image.green_mask(LIMIT_SIZE)
    if green.any():
        # With the pale fringe of the green lines (antialiasing).
        ink = cv2.bitwise_and(ink, cv2.bitwise_not(cv2.dilate(green, np.ones((3, 3), np.uint8))))
    height, width = ink.shape
    longest = max(width, height)
    span = max(15, round(TABLE_RULE_LENGTH * longest))
    horizontal = cv2.morphologyEx(ink, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (span, 1)))
    vertical = cv2.morphologyEx(ink, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (1, span)))
    grid = cv2.dilate(cv2.bitwise_or(horizontal, vertical), np.ones((3, 3), np.uint8))
    count, labels, stats, _ = cv2.connectedComponentsWithStats(grid, connectivity=8)

    tables = []
    for label in range(1, count):
        x, y, box_width, box_height = (int(stats[label, key]) for key in (
            cv2.CC_STAT_LEFT, cv2.CC_STAT_TOP, cv2.CC_STAT_WIDTH, cv2.CC_STAT_HEIGHT))
        if box_width < 2 * span or box_height < span:
            continue
        mine = labels[y:y + box_height, x:x + box_width] == label
        rules = _runs(((horizontal[y:y + box_height, x:x + box_width] > 0) & mine).sum(axis=1)
                      >= TABLE_RULE_SPAN * box_width)
        columns = _runs(((vertical[y:y + box_height, x:x + box_width] > 0) & mine).sum(axis=0)
                        >= TABLE_RULE_SPAN * box_height)
        if len(rules) < 2 or len(columns) < TABLE_MIN_COLUMNS + 1:
            continue
        thickness = float(np.median([end - start for start, end in rules + columns]))
        if thickness > TABLE_MAX_RULE:
            continue
        # Text in the cells: ink that is no rule.
        cells = (ink[y:y + box_height, x:x + box_width] > 0) & ~(grid[y:y + box_height, x:x + box_width] > 0)
        if len(rules) >= TABLE_MIN_RULES:
            centers = [(start + end) / 2 for start, end in rules]
            if float(np.median(np.diff(centers))) > TABLE_MAX_ROW * longest:
                continue
            text_marks = cv2.connectedComponents(cells.astype(np.uint8), connectivity=8)[0] - 1
            if text_marks < len(rules) - 1:
                continue
            bands = list(itertools.pairwise(centers))
        else:
            bands = _framed_text_lines(cells, box_width, box_height, (width, height))
            if bands is None:
                continue
        tables.append(Table(
            box=(x / width, y / height, (x + box_width) / width, (y + box_height) / height),
            rows=[((y + top) / height, (y + bottom) / height) for top, bottom in bands],
            columns=len(columns) - 1,
        ))
    return sorted(tables, key=lambda table: (table.box[1], table.box[0]))


def _framed_text_lines(cells, box_width, box_height, size):
    """The text lines of a frame without rules between its rows - (top,
    bottom) in the frame's pixels, None unless it looks like a table: small
    enough, at least TABLE_MIN_TEXT_LINES lines, evenly spaced, filling
    TABLE_TEXT_FILL of its height."""
    width, height = size
    if box_width > TABLE_MAX_FRAME[0] * width or box_height > TABLE_MAX_FRAME[1] * height:
        return None
    lines = [(top, bottom) for top, bottom in _runs(cells.any(axis=1)) if bottom - top >= 3]
    if len(lines) < TABLE_MIN_TEXT_LINES:
        return None
    if sum(bottom - top for top, bottom in lines) < TABLE_TEXT_FILL * box_height:
        return None
    steps = np.diff([(top + bottom) / 2 for top, bottom in lines])
    if steps.std() > 0.35 * steps.mean():
        return None
    # Each line's band reaches halfway to its neighbours.
    half = float(np.median(steps)) / 2
    return [(max(0.0, (top + bottom) / 2 - half), min(box_height, (top + bottom) / 2 + half)) for top, bottom in lines]


# A placeholder Lageplan is no drawing, only the legend table of the measure
# points (a header line above it at most): every table has evenly spaced
# rows (heights within PLACEHOLDER_ROW_SPREAD of the largest - a drawing's
# lines taken for rules are not), the tables cover at most
# PLACEHOLDER_MAX_AREA of the image, and outside them (PLACEHOLDER_PAD
# around each, the PLACEHOLDER_EDGE along the image's border left out - a
# frame line) lies ink on at most PLACEHOLDER_MAX_INK and orange on at most
# PLACEHOLDER_MAX_ORANGE of the image.
PLACEHOLDER_ROW_SPREAD = 0.15
PLACEHOLDER_MAX_AREA = 0.5
PLACEHOLDER_PAD = 0.01
PLACEHOLDER_EDGE = 0.01
PLACEHOLDER_MAX_INK = 0.005
PLACEHOLDER_MAX_ORANGE = 0.0005


def placeholder_tables(plan_image: PlanImage) -> list[Table]:
    """The tables of a placeholder Lageplan (only a legend table, no
    drawing) - [] for a plan with a drawing or without tables."""
    tables = detect_tables(plan_image)
    if not tables:
        return []
    for table in tables:
        heights = [bottom - top for top, bottom in table.rows]
        if len(heights) < 2 or (max(heights) - min(heights)) > PLACEHOLDER_ROW_SPREAD * max(heights):
            return []
    if sum((right - left) * (bottom - top) for left, top, right, bottom in (t.box for t in tables)) \
            > PLACEHOLDER_MAX_AREA:
        return []

    ink, orange = plan_image.masks(LIMIT_SIZE)
    height, width = ink.shape
    outside = np.zeros((height, width), bool)
    edge_y, edge_x = max(1, round(PLACEHOLDER_EDGE * height)), max(1, round(PLACEHOLDER_EDGE * width))
    outside[edge_y:height - edge_y, edge_x:width - edge_x] = True
    for left, top, right, bottom in (table.box for table in tables):
        outside[max(0, math.floor((top - PLACEHOLDER_PAD) * height)):math.ceil((bottom + PLACEHOLDER_PAD) * height),
                max(0, math.floor((left - PLACEHOLDER_PAD) * width)):math.ceil((right + PLACEHOLDER_PAD) * width)] = False
    pixels = height * width
    if ((ink > 0) & outside).sum() > PLACEHOLDER_MAX_INK * pixels \
            or ((orange > 0) & outside).sum() > PLACEHOLDER_MAX_ORANGE * pixels:
        return []
    return tables


def _in_table(point, tables, size) -> bool:
    x, y = point[0] / size[0], point[1] / size[1]
    return any(left <= x <= right and top <= y <= bottom for left, top, right, bottom in (t.box for t in tables))


def _encloses_rooms(region: np.ndarray, free: np.ndarray, box: int) -> bool:
    """Whether the holes of `region` (bool) hold free space of at least
    ENCLOSED_ROOMS of `box` pixels - other outlines with rooms."""
    mask = region.astype(np.uint8)
    contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    filled = np.zeros_like(mask)
    cv2.drawContours(filled, contours, -1, 1, thickness=cv2.FILLED)
    rooms = (filled == 1) & ~region & (free == 1)
    return int(rooms.sum()) >= ENCLOSED_ROOMS * box


def _footprints(ink: np.ndarray, kernel: int) -> np.ndarray:
    """Labels (int32, 0 = outside) of the drawing's closed outlines - walls
    and everything they enclose - with gaps up to `kernel` pixels sealed: the
    lines are thickened by half of it (a closing would only fill gaps as
    narrow as the lines), the inside found and shrunk back by as much.
    A frame around the whole drawing: its largest inner region is paper, not
    a room, and is left out (FRAME_SPAN, PAPER_SHARE). Outlines smaller than
    MIN_OUTLINE_SHARE of the image are symbols, not rooms, and left out too -
    a sensor inside one counts as outside every outline, so the gaps are
    sealed wider until its building holds it."""
    height, width = ink.shape
    disk = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (kernel, kernel))
    thick = cv2.dilate(ink, disk)
    free = (thick == 0).astype(np.uint8)
    _, regions = cv2.connectedComponents(free, connectivity=4)
    edge = np.unique(np.concatenate([regions[0, :], regions[-1, :], regions[:, 0], regions[:, -1]]))
    # Everything but the paper reachable from the image's edge (region 0: the lines).
    inside = ~np.isin(regions, edge[edge > 0])

    count, outlines, stats, _ = cv2.connectedComponentsWithStats(inside.astype(np.uint8), connectivity=8)
    for label in range(1, count):
        if stats[label, cv2.CC_STAT_WIDTH] < FRAME_SPAN * width or stats[label, cv2.CC_STAT_HEIGHT] < FRAME_SPAN * height:
            continue
        within = regions[(outlines == label) & (free == 1)]
        if not len(within):
            continue
        sizes = np.bincount(within)
        largest = int(sizes.argmax())
        box = stats[label, cv2.CC_STAT_WIDTH] * stats[label, cv2.CC_STAT_HEIGHT]
        if _encloses_rooms(regions == largest, free, box):
            inside[regions == largest] = False
    inside = cv2.erode(inside.astype(np.uint8), disk, borderValue=0)
    count, outlines, stats, _ = cv2.connectedComponentsWithStats(inside, connectivity=8)
    small = [label for label in range(1, count) if stats[label, cv2.CC_STAT_AREA] < MIN_OUTLINE_SHARE * width * height]
    if small:
        outlines[np.isin(outlines, small)] = 0
    return outlines


# Thin fragments (wall stubs, dimension lines touching the building) are cut
# off an area by an opening - shrink and grow back by CLEAN_RADIUS (share of
# the longest side), at least half the kernel that sealed the gaps (sealing
# rounds the inner corners by that much: a stub keeps fillets otherwise) -
# and its edge smoothed by a closing; the holes are filled.
CLEAN_RADIUS = 0.008


def _clean_region(mask: np.ndarray, anchors: np.ndarray, radius: int) -> np.ndarray:
    """The region without its thin fragments: opening (erode, dilate) then
    closing (dilate, erode) with a disk, holes filled - only the parts that
    hold a sensor. Back to the region as it was if the opening loses them."""
    disk = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * radius + 1, 2 * radius + 1))
    opened = cv2.morphologyEx(mask, cv2.MORPH_OPEN, disk)
    cleaned = cv2.morphologyEx(opened, cv2.MORPH_CLOSE, disk)
    _, parts = cv2.connectedComponents(cleaned, connectivity=8)
    keep = {int(parts[y, x]) for x, y in anchors} - {0}
    if not keep:
        return mask
    result = np.isin(parts, list(keep)).astype(np.uint8) * 255
    contours, _ = cv2.findContours(result, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    filled = np.zeros_like(result)
    cv2.drawContours(filled, contours, -1, 255, thickness=cv2.FILLED)
    return filled


# The morphology (sealing the gaps, cleaning) rounds every corner of an
# outline by its radius; simplified, the arc became a diagonal across the
# corner - and dragged the walls beside it askew. The walls stay straight,
# so _sharpen puts the corners back: the outline is first traced closely
# (SHARPEN_EPSILON pixels), edges at least SHARPEN_EDGE radii long are
# walls, and the short edges between two walls (the arc) give way to the
# point where the walls meet - when they meet at SHARPEN_MIN_ANGLE degrees
# or more and that point lies within SHARPEN_REACH radii of the arc's ends.
SHARPEN_EPSILON = 1.5
SHARPEN_EDGE = 2.5
SHARPEN_REACH = 4.0
SHARPEN_MIN_ANGLE = 20


def _meeting_point(a0, a1, b0, b1):
    """Where the line through a0, a1 meets the one through b0, b1 - None if
    they meet at less than SHARPEN_MIN_ANGLE."""
    da, db = a1 - a0, b1 - b0
    cross = da[0] * db[1] - da[1] * db[0]
    if abs(cross) < math.sin(math.radians(SHARPEN_MIN_ANGLE)) * np.hypot(*da) * np.hypot(*db):
        return None
    offset = b0 - a0
    return a0 + da * (offset[0] * db[1] - offset[1] * db[0]) / cross


def _sharpen(points: np.ndarray, radius: float) -> np.ndarray:
    """`points` (a closed outline) with the corners the morphology rounded
    by `radius` put back where the walls meet."""
    count = len(points)
    following = np.roll(points, -1, axis=0)
    walls = np.nonzero(np.hypot(*(following - points).T) >= SHARPEN_EDGE * radius)[0]
    if len(walls) < 3:
        return points
    reach = SHARPEN_REACH * radius
    sharp = []
    for number, wall in enumerate(walls):
        after = walls[(number + 1) % len(walls)]
        # The points between the two walls: the end of one ... the start of the next.
        between = [(wall + 1 + step) % count for step in range((after - wall - 1) % count + 1)]
        if len(between) > 1:
            corner = _meeting_point(points[wall], following[wall], points[after], following[after])
            if corner is not None and np.hypot(*(corner - points[between[0]])) <= reach \
                    and np.hypot(*(corner - points[between[-1]])) <= reach:
                sharp.append(corner)
                continue
        sharp.extend(points[between])
    return np.array(sharp, dtype=np.float32)


def _simplify(contour: np.ndarray, max_points: int, radius: float | None = None) -> np.ndarray | None:
    """`contour` as at most max_points corners - with `radius` the corners
    the morphology rounded by that much sharpened again (_sharpen)."""
    epsilon = 0.002 * cv2.arcLength(contour, True)
    if radius:
        traced = cv2.approxPolyDP(contour, SHARPEN_EPSILON, True).reshape(-1, 2).astype(np.float32)
        contour = _sharpen(traced, radius).reshape(-1, 1, 2)
    polygon = cv2.approxPolyDP(contour, epsilon, True)
    while len(polygon) > max_points:
        epsilon *= 1.5
        polygon = cv2.approxPolyDP(contour, epsilon, True)
    return polygon.reshape(-1, 2) if len(polygon) >= 3 else None


def _polygon(mask: np.ndarray, max_points: int, radius: float | None = None) -> np.ndarray | None:
    """The outer outline of `mask` (uint8) as at most max_points corners -
    with `radius` the corners rounded by that much sharpened (_simplify)."""
    contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    if not contours:
        return None
    return _simplify(max(contours, key=cv2.contourArea), max_points, radius)


def _green_outlines(plan_image: PlanImage, tables: list, max_points: int) -> list[np.ndarray]:
    """The regions green lines enclose on the plan (LIMIT_SIZE pixels): each
    field of a green grid and each outline inside another its own - at least
    GREEN_MIN_SHARE of the image and GREEN_MIN_INSIDE wide, not a hole in a
    filled green area (GREEN_FILLED), outside the tables (a legend's colour
    swatch). Each reaches to the middle of its lines: neighbours meet there,
    a single outline keeps its outer edge."""
    green = plan_image.green_mask(LIMIT_SIZE)
    height, width = green.shape
    for left, top, right, bottom in (table.box for table in tables or []):
        green[int(top * height):int(np.ceil(bottom * height)) + 1, int(left * width):int(np.ceil(right * width)) + 1] = 0
    if not green.any():
        return []
    longest = max(width, height)
    seal = max(3, round(GREEN_CLOSE * longest) | 1)
    green = cv2.morphologyEx(green, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_RECT, (seal, seal))) > 0
    # The regions between the lines (4-connected: no leak through a diagonal
    # line); those reaching the image's edge are enclosed by nothing.
    count, labels, stats, _ = cv2.connectedComponentsWithStats((~green).astype(np.uint8), connectivity=4)
    edge = set(np.unique(np.concatenate([labels[0], labels[-1], labels[:, 0], labels[:, -1]])).tolist())
    line = max(2, round(GREEN_LINE_MAX * longest))
    reach = 4 * line + 1
    # The green each region owns: the line pixels nearest to it, up to `line` away.
    nearest = np.full((height, width), np.inf, np.float32)
    owner = np.full((height, width), -1, np.int32)
    regions = []
    for label in range(1, count):
        left, top, box_width, box_height, area = stats[label]
        if label in edge or area < GREEN_MIN_SHARE * width * height:
            continue
        # Its box with room for the band around it - distances there are exact.
        x0, y0 = max(0, left - reach), max(0, top - reach)
        x1, y1 = min(width, left + box_width + reach), min(height, top + box_height + reach)
        hole = (labels[y0:y1, x0:x1] == label).astype(np.uint8)
        inside = cv2.distanceTransform(hole, cv2.DIST_L2, 3).max()
        if inside < GREEN_MIN_INSIDE * longest:
            continue  # a strip between two lines
        if inside < GREEN_NARROW * longest and area > GREEN_STRIP * inside ** 2:
            continue  # the gap of a double outline
        away = cv2.distanceTransform(1 - hole, cv2.DIST_L2, 3)
        band = (away > 2 * line) & (away <= 4 * line)
        if band.any() and green[y0:y1, x0:x1][band].mean() > GREEN_FILLED:
            continue  # a hole in a filled green area
        index = len(regions)
        closer = green[y0:y1, x0:x1] & (away <= line) & (away < nearest[y0:y1, x0:x1])
        nearest[y0:y1, x0:x1][closer] = away[closer]
        owner[y0:y1, x0:x1][closer] = index
        regions.append((label, (x0, y0, x1, y1)))
    outlines = []
    for index, (label, (x0, y0, x1, y1)) in enumerate(regions):
        mask = np.zeros((height, width), np.uint8)
        mask[y0:y1, x0:x1][(labels[y0:y1, x0:x1] == label) | (owner[y0:y1, x0:x1] == index)] = 255
        polygon = _polygon(mask, max_points)
        if polygon is not None:
            outlines.append(polygon)
    # Top to bottom, left to right.
    return sorted(outlines, key=lambda polygon: (int(polygon[:, 1].min()), int(polygon[:, 0].min())))


def _holds(polygon: np.ndarray, point) -> bool:
    return cv2.pointPolygonTest(polygon.astype(np.float32), (float(point[0]), float(point[1])), False) >= 0


def _clusters(points: np.ndarray, distance: float) -> list[list[int]]:
    """Indices of `points` grouped by single linkage (closer than `distance`)."""
    parent = list(range(len(points)))

    def root(index):
        while parent[index] != index:
            parent[index] = parent[parent[index]]
            index = parent[index]
        return index

    for a in range(len(points) - 1):
        near = np.nonzero(np.hypot(*(points[a + 1:] - points[a]).T) < distance)[0] + a + 1
        for b in near:
            parent[root(a)] = root(int(b))
    groups: dict[int, list[int]] = {}
    for index in range(len(points)):
        groups.setdefault(root(index), []).append(index)
    return list(groups.values())


def detect_heat_limitations(plan_image: PlanImage, sensors: list[list[tuple[float, float]]],
                            max_points: int = 200, tables: list | None = None) -> Detection:
    """Areas for the heat limitations: the outlines (closed walls) on the plan
    holding sensors - `sensors`: per sensor its points as fractions of the
    image (a dm band: several along it) - each outline at most once, each
    with at least one sensor inside, cleaned of thin fragments. Sensors
    outside every outline are clustered, each cluster gets the padded hull of
    its points. Tables (detect_tables, unless given) are no outlines: they are
    blanked out first, sensors placed on them are left out."""
    ink, _ = plan_image.masks(LIMIT_SIZE)
    height, width = ink.shape
    tables = detect_tables(plan_image) if tables is None else tables
    if tables:
        ink = ink.copy()
        for left, top, right, bottom in (table.box for table in tables):
            ink[int(top * height):int(np.ceil(bottom * height)) + 1, int(left * width):int(np.ceil(right * width)) + 1] = 0
    scale = np.array([width - 1, height - 1], dtype=float)
    on_plan = [
        np.clip(np.round(np.asarray(points, dtype=float) * scale), 0, scale).astype(int)
        for points in sensors
        if len(points) and all(0 <= x <= 1 and 0 <= y <= 1 for x, y in points)
    ]
    if not on_plan:
        raise PlanDetectError("No measure point lies on the plan - align them first (step 5)")
    # A sensor on a table is no sensor of a building: not checked at all.
    in_tables = 0
    if tables:
        kept = [points for points in on_plan if not _in_table(points[len(points) // 2], tables, (width, height))]
        in_tables = len(on_plan) - len(kept)
        on_plan = kept
        if not on_plan:
            return Detection(areas=[], sensors=0, clustered=0, tables=tables, in_tables=in_tables)
    # Where a sensor is: the middle of its points.
    anchors = np.array([points[len(points) // 2] for points in on_plan])

    marked = _green_outlines(plan_image, tables, max_points)
    if marked:
        areas, covered = _marked_areas(marked, anchors, scale)
    else:
        areas, covered = _outline_areas(ink, anchors, scale, max_points)

    rest = np.nonzero(~covered)[0]
    longest = max(width, height)
    for group in _clusters(anchors[rest], CLUSTER_DISTANCE * longest) if len(rest) else []:
        members = rest[group]
        points = np.concatenate([on_plan[index] for index in members]).astype(np.int32)
        mask = np.zeros((height, width), np.uint8)
        cv2.fillPoly(mask, [cv2.convexHull(points)], 255)
        pad = max(2, round(CLUSTER_PAD * longest))
        mask = cv2.dilate(mask, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * pad + 1, 2 * pad + 1)))
        polygon = _polygon(mask, max_points)
        if polygon is not None:
            areas.append(DetectedArea("", (polygon / scale).clip(0, 1).round(5).tolist(), len(members), "cluster"))

    for number, area in enumerate(areas, start=1):
        area.name = f"Auto {number} (sensors)" if area.kind == "cluster" else f"Auto {number}"
    return Detection(areas=areas, sensors=len(anchors), clustered=len(rest), tables=tables, in_tables=in_tables)


def _marked_areas(marked: list[np.ndarray], anchors: np.ndarray, scale: np.ndarray):
    """An area for every field marked green - with or without sensors (they
    were drawn on purpose); a sensor inside nested ones counts for each."""
    areas: list[DetectedArea] = []
    covered = np.zeros(len(anchors), bool)
    for polygon in marked:
        inside = [index for index, anchor in enumerate(anchors) if _holds(polygon, anchor)]
        covered[inside] = True
        areas.append(DetectedArea("", (polygon / scale).clip(0, 1).round(5).tolist(), len(inside), "marked"))
    return areas, covered


def _outline_areas(ink: np.ndarray, anchors: np.ndarray, scale: np.ndarray, max_points: int):
    """An area for every building outline holding sensors, its corners sharp."""
    height, width = ink.shape
    best = None
    for fraction in CLOSE_FRACTIONS:
        kernel = max(3, round(fraction * max(width, height)) | 1)
        outlines = _footprints(ink, kernel)
        labels = outlines[anchors[:, 1], anchors[:, 0]]
        covered = int((labels > 0).sum())
        if best is None or covered > best[1]:
            best = (outlines, covered, kernel)
        if covered == len(anchors):
            break
    outlines, _, kernel = best

    areas: list[DetectedArea] = []
    covered = np.zeros(len(anchors), bool)
    labels = outlines[anchors[:, 1], anchors[:, 0]]
    radius = max(2, round(CLEAN_RADIUS * max(width, height)), kernel // 2)
    for label in sorted(set(labels.tolist()) - {0}):
        region = ((outlines == label) * 255).astype(np.uint8)
        # The cleaning rounds the corners by its radius, the sealing by half
        # its kernel - put back by _sharpen.
        polygon = _polygon(_clean_region(region, anchors[labels == label], radius), max_points, radius)
        if polygon is None:
            continue
        inside = [index for index in np.nonzero(labels == label)[0] if _holds(polygon, anchors[index])]
        # No empty areas: an outline only with a sensor inside its polygon.
        if not inside:
            continue
        covered[inside] = True
        areas.append(DetectedArea("", (polygon / scale).clip(0, 1).round(5).tolist(), len(inside), "outline"))
    return areas, covered
