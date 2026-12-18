"""Heatmap v2 in the backend: the field of a frame's measure points under the
plan's heat limitations, its raster and its maxima - a port of the
frontend's heatField.ts and potentialInterpolation.ts (fit, maxima), so the
stored maxima (heatmap_peaks.py) are the ones the page draws. Both sides are
checked against one golden file, progeo/tests/fixtures/heatmap_v2_golden.json
(written by frontend/src/components/heatmapV2/heatmapGolden.spec.ts).

Ported are the methods "cubic" and "smooth" (the global cubic RBF; the
reference configuration uses cubic), inverse distance weighting where an
area can't (fewer than three or collinear points), areas, cut-outs and hard
borders. numpy runs over the raster cells at once; a single value follows
the TypeScript's arithmetic, so both agree to rounding.

New here: which measure point a place may be traced back to (Field.sees) -
only one the straight line to which stays inside the heat limitations.

Coordinates are metres, y upwards; a raster runs over the logical plan (the
image's pixels) like the frontend's.
"""
import math
from dataclasses import dataclass, field

import numpy as np

METHODS = ("cubic", "smooth")
DEFAULT_LAMBDA = 0.001
#: Share of the plan's larger side a point may lie beside an area (heatField AREA_TOLERANCE).
AREA_TOLERANCE = 0.01
#: At most this many models for the views past hard borders (heatField MAX_SHADOW_MODELS).
MAX_SHADOW_MODELS = 256
#: The maxima's fixed raster: the whole plan at 602 cells across (interpolationJobs).
PEAK_RASTER_WIDTH = 602
MAX_PEAKS = 5
_CHUNK = 16384  # raster cells per numpy block (memory: cells x sites)


class FieldError(ValueError):
    """The points can't make a field (fewer than three, collinear, singular)."""


def js_round(value):
    """Math.round: halves upwards (Python's round() rounds them to even)."""
    return math.floor(value + 0.5)


# -- limits ---------------------------------------------------------------------------


@dataclass
class Limits:
    """The plan's heat limitations in metres: areas and cut-outs (closed
    polygons), hard borders (open lines); `tolerance` - how far beside an
    area's outline a point still belongs to it."""

    areas: list = field(default_factory=list)
    cutouts: list = field(default_factory=list)
    barriers: list = field(default_factory=list)
    tolerance: float = 0.0

    @property
    def any(self):
        return bool(self.areas or self.cutouts or self.barriers)


NO_LIMITS = Limits()


def limits_of(geometry):
    """The heat limitations of plan_geometry() in metres (heatField limitsOf)."""
    width, height = geometry["width"], geometry["height"]
    mpp, rx, ry = geometry["meters_per_pixel"], geometry["reference_x"], geometry["reference_y"]

    def of(kind):
        return [
            np.array([[(nx * width - rx) * mpp, (ry - ny * height) * mpp] for nx, ny in limit["points"]], dtype=float)
            for limit in geometry.get("heat_limitations") or []
            if limit["kind"] == kind
        ]

    return Limits(areas=of("area"), cutouts=of("cutout"), barriers=of("barrier"),
                  tolerance=AREA_TOLERANCE * max(width, height) * mpp)


# -- geometry --------------------------------------------------------------------------


def _cross(a, b, c):
    return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])


def hull(points):
    """Convex hull (monotone chain), counter-clockwise - potentialInterpolation hull()."""
    p = sorted(points, key=lambda v: (v[0], v[1]))
    lo, hi = [], []
    for v in p:
        while len(lo) > 1 and _cross(lo[-2], lo[-1], v) <= 0:
            lo.pop()
        lo.append(v)
    for v in reversed(p):
        while len(hi) > 1 and _cross(hi[-2], hi[-1], v) <= 0:
            hi.pop()
        hi.append(v)
    return lo[:-1] + hi[:-1]


def inside_hull(xs, ys, h):
    """Per point whether it lies in the convex hull `h` (inside(), 1e-9 slack)."""
    ok = np.full(xs.shape, len(h) >= 3)
    if len(h) < 3:
        return ok
    for i, a in enumerate(h):
        b = h[(i + 1) % len(h)]
        ok &= (b[0] - a[0]) * (ys - a[1]) - (b[1] - a[1]) * (xs - a[0]) >= -1e-9
    return ok


def _box(points):
    return points[:, 0].min(), points[:, 0].max(), points[:, 1].min(), points[:, 1].max()


def _in_box(box, xs, ys, margin=0.0):
    xmin, xmax, ymin, ymax = box
    return (xs >= xmin - margin) & (xs <= xmax + margin) & (ys >= ymin - margin) & (ys <= ymax + margin)


def inside_polygon(polygon, xs, ys):
    """Per point whether it lies inside the polygon (even-odd; any shape)."""
    result = np.zeros(xs.shape, dtype=bool)
    j = len(polygon) - 1
    for i in range(len(polygon)):
        (ax, ay), (bx, by) = polygon[i], polygon[j]
        crosses = (ay > ys) != (by > ys)
        if crosses.any():
            with np.errstate(divide="ignore", invalid="ignore"):
                result ^= crosses & (xs < ((bx - ax) * (ys - ay)) / (by - ay) + ax)
        j = i
    return result


def _segment_point(a, b, p):
    """The point of segment a-b nearest to p."""
    dx, dy = b[0] - a[0], b[1] - a[1]
    length = dx * dx + dy * dy
    t = max(0.0, min(1.0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / length)) if length > 0 else 0.0
    return a[0] + t * dx, a[1] + t * dy


def _outline_point(polygon, p):
    """(distance, point) of the polygon's outline nearest to p."""
    best = (math.inf, None)
    for i in range(len(polygon)):
        q = _segment_point(polygon[i], polygon[(i + 1) % len(polygon)], p)
        d = math.hypot(p[0] - q[0], p[1] - q[1])
        if d < best[0]:
            best = (d, q)
    return best


def _orient(ax, ay, bx, by, cx, cy):
    return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)


def segments_cross(px, py, q, a, b):
    """Per p whether the segments p-q and a-b cross (touching counts) - heatField segmentsCross."""
    d1 = _orient(a[0], a[1], b[0], b[1], px, py)
    d2 = _orient(a[0], a[1], b[0], b[1], q[0], q[1])
    d3 = _orient(px, py, q[0], q[1], a[0], a[1])
    d4 = _orient(px, py, q[0], q[1], b[0], b[1])
    return (((d1 <= 0) & (d2 >= 0)) | ((d1 >= 0) & (d2 <= 0))) & (((d3 <= 0) & (d4 >= 0)) | ((d3 >= 0) & (d4 <= 0)))


def _crosses_properly(p, q, a, b):
    """Whether p-q and a-b cross in a single inner point (touching doesn't count)."""
    d1 = _orient(a[0], a[1], b[0], b[1], p[0], p[1])
    d2 = _orient(a[0], a[1], b[0], b[1], q[0], q[1])
    d3 = _orient(p[0], p[1], q[0], q[1], a[0], a[1])
    d4 = _orient(p[0], p[1], q[0], q[1], b[0], b[1])
    return d1 * d2 < 0 and d3 * d4 < 0


def spacing_of(xs, ys):
    """Mean distance to the nearest other point - the spec's s (fade, maxima spacing)."""
    if len(xs) < 2:
        return 1.0
    d = np.hypot(xs[:, None] - xs[None, :], ys[:, None] - ys[None, :])
    np.fill_diagonal(d, np.inf)
    return float(d.min(axis=1).sum() / len(xs)) or 1.0


def coverage(sx, sy, xs, ys, spacing):
    """Sampling density 0..1 from the nearest and third-nearest site (potentialInterpolation coverage)."""
    out = np.empty(xs.shape)
    for start in range(0, len(xs), _CHUNK):
        x, y = xs[start:start + _CHUNK, None], ys[start:start + _CHUNK, None]
        d = (x - sx[None, :]) ** 2 + (y - sy[None, :]) ** 2
        if d.shape[1] < 3:
            d = np.concatenate([d, np.full((d.shape[0], 3 - d.shape[1]), np.inf)], axis=1)
        three = np.sort(np.partition(d, 2, axis=1)[:, :3], axis=1)
        with np.errstate(invalid="ignore"):
            value = 1 - (0.65 * np.sqrt(three[:, 0]) + 0.35 * np.sqrt(three[:, 2]) - 0.5 * spacing) / (1.5 * spacing)
        out[start:start + _CHUNK] = np.clip(np.nan_to_num(value, nan=0.0, neginf=0.0), 0, 1)
    return out


# -- models ----------------------------------------------------------------------------


def _solve(a, b):
    """Gaussian elimination with partial pivoting, as potentialInterpolation solve()."""
    n = len(b)
    for k in range(n):
        pivot = k + int(np.argmax(np.abs(a[k:, k])))
        if abs(a[pivot, k]) < 1e-13:
            raise FieldError("Messpunktgeometrie ist für eine flächige Interpolation ungeeignet.")
        if pivot != k:
            a[[k, pivot]] = a[[pivot, k]]
            b[[k, pivot]] = b[[pivot, k]]
        q = a[k + 1:, k] / a[k, k]
        a[k + 1:, k + 1:] -= np.outer(q, a[k, k + 1:])
        b[k + 1:] -= q * b[k]
    x = np.zeros(n)
    for i in range(n - 1, -1, -1):
        x[i] = (b[i] - np.dot(a[i, i + 1:], x[i + 1:])) / a[i, i]
    return x


class CubicModel:
    """Global cubic RBF r³ with affine tail; `smoothing` = λ on the radial diagonal (fit())."""

    def __init__(self, sx, sy, sv, smoothing=0.0):
        n = len(sx)
        if n < 3:
            raise FieldError("Mindestens drei nicht kollineare Messpunkte erforderlich.")
        if len(hull(list(zip(sx.tolist(), sy.tolist(), strict=True)))) < 3:
            raise FieldError("Die Messpunkte liegen auf einer Linie.")
        self.x0, self.y0 = float(sx.min()), float(sy.min())
        self.scale = float(max((sx - self.x0).max(), (sy - self.y0).max()))
        self.px, self.py = (sx - self.x0) / self.scale, (sy - self.y0) / self.scale
        a = np.zeros((n + 3, n + 3))
        b = np.zeros(n + 3)
        b[:n] = sv
        a[:n, :n] = np.hypot(self.px[:, None] - self.px[None, :], self.py[:, None] - self.py[None, :]) ** 3
        a[np.arange(n), np.arange(n)] += smoothing
        a[:n, n] = a[n, :n] = 1
        a[:n, n + 1] = a[n + 1, :n] = self.px
        a[:n, n + 2] = a[n + 2, :n] = self.py
        self.c = _solve(a, b)

    def evaluate(self, xs, ys):
        n, c = len(self.px), self.c
        out = np.empty(xs.shape)
        for start in range(0, len(xs), _CHUNK):
            x = (xs[start:start + _CHUNK] - self.x0) / self.scale
            y = (ys[start:start + _CHUNK] - self.y0) / self.scale
            r2 = (x[:, None] - self.px[None, :]) ** 2 + (y[:, None] - self.py[None, :]) ** 2
            out[start:start + _CHUNK] = c[n] + c[n + 1] * x + c[n + 2] * y + (r2 * np.sqrt(r2)) @ c[:n]
        return out


class IdwModel:
    """Inverse distance weighting - for an area with too few (or only collinear) points."""

    def __init__(self, sx, sy, sv):
        self.sx, self.sy, self.sv = sx, sy, sv

    def evaluate(self, xs, ys):
        out = np.empty(xs.shape)
        for start in range(0, len(xs), _CHUNK):
            d2 = (xs[start:start + _CHUNK, None] - self.sx[None, :]) ** 2 + (ys[start:start + _CHUNK, None] - self.sy[None, :]) ** 2
            hit = d2 < 1e-18
            with np.errstate(divide="ignore", invalid="ignore"):
                value = (self.sv / d2).sum(axis=1) / (1 / d2).sum(axis=1)
            on_site = hit.any(axis=1)
            value[on_site] = self.sv[hit[on_site].argmax(axis=1)]
            out[start:start + _CHUNK] = value
        return out


def model(sx, sy, sv, method, lam=DEFAULT_LAMBDA):
    if method not in METHODS:
        raise NotImplementedError(f"heatmap method {method!r} is not ported (only {', '.join(METHODS)})")
    return CubicModel(sx, sy, sv, lam if method == "smooth" else 0.0)


def _fit_sites(sx, sy, sv, method, lam):
    """(model, fallback): the method on these points; IDW when it can't."""
    if not len(sx):
        return None, False
    if len(sx) >= 3:
        try:
            return model(sx, sy, sv, method, lam), False
        except FieldError:
            pass
    return IdwModel(sx, sy, sv), True


# -- the field -------------------------------------------------------------------------


@dataclass
class _Part:
    polygon: np.ndarray | None
    box: tuple | None
    sites: list  # indices into the field's used sites
    model: object = None
    hull: list | None = None
    views: dict = field(default_factory=dict)  # hidden-site bitmask -> model


@dataclass
class Grid:
    values: np.ndarray  # flat, row-major; 0 outside the mask
    mask: np.ndarray  # flat bool
    width: int
    height: int


@dataclass
class Peak:
    x: float
    y: float
    value: float
    edge: bool


class Field:
    """The field of `sites` [(x, y, value)] under `limits` (heatField buildField).
    Without areas it needs three non collinear points (raises FieldError);
    with areas every area with points is drawn - by IDW where the method can't."""

    def __init__(self, sites, method="cubic", lam=DEFAULT_LAMBDA, limits=NO_LIMITS):
        if method not in METHODS:
            raise NotImplementedError(f"heatmap method {method!r} is not ported (only {', '.join(METHODS)})")
        self.method, self.lam, self.limits = method, lam, limits
        self._cutouts = [(polygon, _box(polygon)) for polygon in limits.cutouts]
        all_sites = np.array(sites, dtype=float).reshape(-1, 3)
        keep = ~self._cut_out(all_sites[:, 0], all_sites[:, 1])
        used = all_sites[keep]
        self.sx, self.sy, self.sv = used[:, 0].copy(), used[:, 1].copy(), used[:, 2].copy()
        self.spacing = spacing_of(self.sx, self.sy)
        self.notes = {"empty": 0, "fallback": 0, "incomplete": False}
        self._areas = [(polygon, _box(polygon)) for polygon in limits.areas]
        if self._areas:
            members = [[] for _ in self._areas]
            for index in range(len(self.sx)):
                for area in self._holders(self.sx[index], self.sy[index]):
                    members[area].append(index)
            self.parts = []
            for (polygon, box), sites_of in zip(self._areas, members, strict=True):
                fitted, fallback = _fit_sites(self.sx[sites_of], self.sy[sites_of], self.sv[sites_of], method, lam)
                if not sites_of:
                    self.notes["empty"] += 1
                elif fallback:
                    self.notes["fallback"] += 1
                self.parts.append(_Part(polygon, box, sites_of, fitted))
        else:
            whole = model(self.sx, self.sy, self.sv, method, lam)  # its errors reach the caller
            everything = list(range(len(self.sx)))
            self.parts = [_Part(None, None, everything, whole,
                                hull(list(zip(self.sx.tolist(), self.sy.tolist(), strict=True))))]
        self._barriers = [
            (line[i], line[i + 1], _box(line[i:i + 2])) for line in limits.barriers for i in range(len(line) - 1)
        ]
        self._views = 0

    # -- where things are ----------------------------------------------------------

    def _cut_out(self, xs, ys):
        out = np.zeros(xs.shape, dtype=bool)
        for polygon, box in self._cutouts:
            near = _in_box(box, xs, ys)
            if near.any():
                out[near] |= inside_polygon(polygon, xs[near], ys[near])
        return out

    def _holders(self, x, y):
        """The areas a point at (x, y) belongs to: those it lies in, else the
        one whose outline is nearest within the tolerance (none: no area)."""
        px, py = np.array([x]), np.array([y])
        holders = [i for i, (polygon, box) in enumerate(self._areas)
                   if _in_box(box, px, py)[0] and inside_polygon(polygon, px, py)[0]]
        if holders:
            return holders
        nearest, distance = None, self.limits.tolerance
        for i, (polygon, box) in enumerate(self._areas):
            if not _in_box(box, px, py, self.limits.tolerance)[0]:
                continue
            d = _outline_point(polygon, (x, y))[0]
            if d <= distance:
                nearest, distance = i, d
        return [] if nearest is None else [nearest]

    def _in_part(self, part, xs, ys):
        if part.polygon is not None:
            inside = _in_box(part.box, xs, ys)
            if inside.any():
                inside[inside] = inside_polygon(part.polygon, xs[inside], ys[inside])
            return inside
        return inside_hull(xs, ys, part.hull)

    def _hidden(self, part, xs, ys):
        """Per cell and site of `part` whether a hard border lies between them."""
        sites = part.sites
        hidden = np.zeros((len(xs), len(sites)), dtype=bool)
        for column, index in enumerate(sites):
            q = (self.sx[index], self.sy[index])
            bxmin, bxmax = np.minimum(xs, q[0]), np.maximum(xs, q[0])
            bymin, bymax = np.minimum(ys, q[1]), np.maximum(ys, q[1])
            for a, b, (sxmin, sxmax, symin, symax) in self._barriers:
                near = (sxmin <= bxmax) & (sxmax >= bxmin) & (symin <= bymax) & (symax >= bymin)
                if near.any():
                    hidden[near, column] |= segments_cross(xs[near], ys[near], q, a, b)
        return hidden

    # -- values ----------------------------------------------------------------------

    def sample(self, xs, ys):
        """(value, coverage) per point, NaN outside the field. Of overlapping
        areas the one with the denser points wins (the first on a tie)."""
        xs, ys = np.asarray(xs, dtype=float), np.asarray(ys, dtype=float)
        values = np.full(xs.shape, np.nan)
        best = np.full(xs.shape, -np.inf)
        cut = self._cut_out(xs, ys)
        plans = []  # per part: (cells, [(model or key, cells)])
        pending = []  # (first cell, part, key) of views not made yet
        for p_index, part in enumerate(self.parts):
            if part.model is None:
                continue
            cells = np.nonzero(self._in_part(part, xs, ys) & ~cut)[0]
            if not len(cells):
                continue
            if not self._barriers:
                plans.append((part, [(part.model, cells)]))
                continue
            hidden = self._hidden(part, xs[cells], ys[cells])
            keys, first, inverse = np.unique(np.packbits(hidden, axis=1), axis=0, return_index=True, return_inverse=True)
            groups = []
            for k_index, key in enumerate(keys):
                members = cells[inverse.reshape(-1) == k_index]
                if not key.any():
                    groups.append((part.model, members))
                    continue
                key = key.tobytes()
                groups.append((key, members))
                if key not in part.views:
                    pending.append((int(cells[first[k_index]]), p_index, key))
            plans.append((part, groups))
        # The views are made in the order the frontend meets them - cell by
        # cell, part by part - up to MAX_SHADOW_MODELS (the rest stays empty).
        for _cell, p_index, key in sorted(pending, key=lambda item: (item[0], item[1])):
            part = self.parts[p_index]
            if key in part.views:
                continue
            if self._views >= MAX_SHADOW_MODELS:
                self.notes["incomplete"] = True
                continue
            self._views += 1
            hidden = np.unpackbits(np.frombuffer(key, dtype=np.uint8))[:len(part.sites)].astype(bool)
            visible = [index for index, h in zip(part.sites, hidden, strict=True) if not h]
            part.views[key] = _fit_sites(self.sx[visible], self.sy[visible], self.sv[visible], self.method, self.lam)[0]
        for part, groups in plans:
            sx, sy = self.sx[part.sites], self.sy[part.sites]
            for fitted, cells in groups:
                if isinstance(fitted, bytes):
                    fitted = part.views.get(fitted)
                if fitted is None:
                    continue
                value = fitted.evaluate(xs[cells], ys[cells])
                density = coverage(sx, sy, xs[cells], ys[cells], self.spacing)
                better = np.isfinite(value) & (np.isnan(values[cells]) | (density > best[cells]))
                values[cells[better]] = value[better]
                best[cells[better]] = density[better]
        return values, np.where(np.isnan(values), np.nan, best)

    def evaluate(self, x, y):
        """The value at one place - None outside the field."""
        value = self.sample(np.array([x]), np.array([y]))[0][0]
        return None if np.isnan(value) else float(value)

    def raster(self, k, plan_w, plan_h, width, height, view=None):
        """The field at the cell centres of `view` (x, y, w, h of the logical
        plan; default all of it) - heatField rasterField."""
        vx, vy, vw, vh = view or (0, 0, plan_w, plan_h)
        i, j = np.arange(width), np.arange(height)
        x = k[0] + ((vx + ((i + 0.5) * vw) / width) / plan_w) * (k[1] - k[0])
        y = k[3] - ((vy + ((j + 0.5) * vh) / height) / plan_h) * (k[3] - k[2])
        values, _coverage = self.sample(np.tile(x, height), np.repeat(y, width))
        mask = ~np.isnan(values)
        return Grid(np.where(mask, values, 0.0), mask, width, height)

    # -- tracing back ---------------------------------------------------------------

    def sees(self, p, q):
        """Whether the straight line p-q stays inside the heat limitations: no
        hard border across it, no cut-out on it, and - with areas - both in
        one area (q by the field's own rule, also beside the outline within
        the tolerance) with the line inside that area's outline."""
        p, q = (float(p[0]), float(p[1])), (float(q[0]), float(q[1]))
        ends = (np.array([p[0], q[0]]), np.array([p[1], q[1]]))
        if self._cut_out(*ends).any():
            return False
        for polygon, _box in self._cutouts:
            if self._line_leaves(polygon, p, q, inside=False):
                return False
        for a, b, _ in self._barriers:
            if segments_cross(np.array([p[0]]), np.array([p[1]]), q, a, b)[0]:
                return False
        if not self._areas:
            return True
        for area in self._holders(*q):
            polygon = self._areas[area][0]
            if not inside_polygon(polygon, np.array([p[0]]), np.array([p[1]]))[0]:
                continue
            end = q
            if not inside_polygon(polygon, np.array([q[0]]), np.array([q[1]]))[0]:
                end = _outline_point(polygon, q)[1]  # beside the outline: from where it touches it
            if not self._line_leaves(polygon, p, end, inside=True):
                return True
        return False

    @staticmethod
    def _line_leaves(polygon, p, q, inside):
        """inside=True: whether p-q leaves the polygon; False: whether it enters it."""
        n = len(polygon)
        if any(_crosses_properly(p, q, polygon[i], polygon[(i + 1) % n]) for i in range(n)):
            return True
        mid = ((p[0] + q[0]) / 2, (p[1] + q[1]) / 2)
        on_outline = _outline_point(polygon, mid)[0] <= 1e-9
        mid_inside = on_outline or inside_polygon(polygon, np.array([mid[0]]), np.array([mid[1]]))[0]
        return not mid_inside if inside else (mid_inside and not on_outline)

    def nearest_seen(self, x, y, points):
        """(point, distance) of `points` [{"nr", "x_m", "y_m", ...}] nearest to
        (x, y) among those it sees (sees()) - (None, None) when it sees none."""
        for point in sorted(points, key=lambda pt: math.hypot(pt["x_m"] - x, pt["y_m"] - y)):
            if self.sees((x, y), (point["x_m"], point["y_m"])):
                return point, math.hypot(point["x_m"] - x, point["y_m"] - y)
        return None, None


# -- maxima ----------------------------------------------------------------------------


def _neighbour_flags(grid, tol):
    """Per cell: a valid neighbour above it by more than tol; one within 2·tol."""
    w, h = grid.width, grid.height
    v = grid.values.reshape(h, w)
    m = grid.mask.reshape(h, w)
    vp = np.pad(v, 1)
    mp = np.pad(m, 1)
    higher = np.zeros((h, w), dtype=bool)
    close = np.zeros((h, w), dtype=bool)
    for dy in (-1, 0, 1):
        for dx in (-1, 0, 1):
            if dx == dy == 0:
                continue
            vn = vp[1 + dy:1 + dy + h, 1 + dx:1 + dx + w]
            valid = mp[1 + dy:1 + dy + h, 1 + dx:1 + dx + w]
            higher |= valid & (vn > v + tol)
            close |= valid & (np.abs(vn - v) <= 2 * tol)
    return higher.reshape(-1), close.reshape(-1)


def maxima(grid, k, spacing, site_values):
    """Up to five local raster maxima (plateaus), at least 0.5·spacing apart,
    highest first - potentialInterpolation maxima(). A cell without a
    neighbour within 2·tol is a plateau of its own: only those that can be a
    top, or can join a plateau, are walked (same result, much less work)."""
    w, h = grid.width, grid.height
    tol = 1e-10 * max([1.0, *(abs(float(value)) for value in site_values)])
    higher, close = _neighbour_flags(grid, tol)
    walk = np.nonzero(grid.mask & (~higher | close))[0]
    v = grid.values.tolist()
    mask = grid.mask.tolist()
    seen = bytearray(len(v))
    found = []
    for i in walk.tolist():
        if seen[i]:
            continue
        plateau = [i]
        seen[i] = 1
        top, lower, edge = True, False, False
        vi = v[i]
        n = 0
        while n < len(plateau):
            z = plateau[n]
            n += 1
            x, y = z % w, z // w
            for dy in (-1, 0, 1):
                for dx in (-1, 0, 1):
                    t = z + dy * w + dx
                    if x + dx < 0 or x + dx >= w or y + dy < 0 or y + dy >= h or not mask[t]:
                        edge = True
                        continue
                    if v[t] > vi + tol:
                        top = False
                    elif v[t] < vi - tol:
                        lower = True
                    elif not seen[t]:
                        seen[t] = 1
                        plateau.append(t)
        if not top or not lower:
            continue
        z = plateau[len(plateau) // 2]
        found.append(Peak(
            x=k[0] + (((z % w) + 0.5) / w) * (k[1] - k[0]),
            y=k[3] - (((z // w) + 0.5) / h) * (k[3] - k[2]),
            value=v[z],
            edge=edge,
        ))
    best = []
    for peak in sorted(found, key=lambda p: -p.value):
        if all(math.hypot(peak.x - q.x, peak.y - q.y) >= spacing * 0.5 for q in best):
            best.append(peak)
        if len(best) == MAX_PEAKS:
            break
    return best


def find_peaks(sites, k, plan_w, plan_h, method="cubic", lam=DEFAULT_LAMBDA, limits=NO_LIMITS):
    """(field, maxima) of `sites` on the whole plan's fixed raster - the
    frontend's "peaks" job (interpolationJobs runJob)."""
    fitted = Field(sites, method, lam, limits)
    height = max(1, js_round(PEAK_RASTER_WIDTH * plan_h / plan_w))
    grid = fitted.raster(k, plan_w, plan_h, PEAK_RASTER_WIDTH, height)
    return fitted, maxima(grid, k, fitted.spacing, [value for _x, _y, value in sites])
