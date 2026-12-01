"""Edge and spike candidates per sensor, grouped into events.

All searches run on the valid cells of the grid only (cells with data), so a
short hole in the series does not hide an edge; gaps longer than `gap_hours`
are marked in `grid.gap_before` and block edges around them.
"""

import warnings
from dataclasses import dataclass, field

import numpy as np
from numpy.lib.stride_tricks import sliding_window_view

from .grid import NETWORK_MAX, Grid, lane_median

_SENSOR_CHUNK = 64  # bounds the memory of the sorted sliding windows


@dataclass
class Edge:
    sensor: int  # 0-based pair index
    cell: int  # grid cell of the onset
    direction: int  # +1 rising, -1 falling
    height: float  # absolute level change


@dataclass
class Group:
    onset: int
    sensors: list[int]
    kind: str  # "edge" or "spike"
    cells: list[int] = field(default_factory=list)  # per-sensor onset cell, aligned with `sensors`


def window_nanmedian(values, width):
    """nanmedian of values[i:i + width] along axis 0 for every i -> (K - width + 1, S), float32.
    Up to NETWORK_MAX wide by a sorting network over the shifted rows (grid.lane_median), wider
    by sorting the windows - the same numbers."""
    rows, sensors = values.shape
    if rows < width:
        return np.empty((0, sensors), dtype=np.float32)
    out = np.empty((rows - width + 1, sensors), dtype=np.float32)
    for start in range(0, sensors, _SENSOR_CHUNK):
        part = values[:, start:start + _SENSOR_CHUNK]
        missing = np.isnan(part)
        # values per window: from the cumulated count of missing ones
        gaps = np.concatenate((np.zeros((1, part.shape[1]), np.int64), np.cumsum(missing, axis=0)))
        count = width - (gaps[width:] - gaps[:-width])
        if width <= NETWORK_MAX and np.issubdtype(part.dtype, np.floating):
            filled = np.where(missing, part.dtype.type(np.inf), part)
            out[:, start:start + _SENSOR_CHUNK] = lane_median(
                [filled[k:k + rows - width + 1].copy() for k in range(width)], count)
            continue
        windows = sliding_window_view(part, width, axis=0)
        ordered = np.sort(windows, axis=-1)  # NaN sorts last
        low = np.maximum((count - 1) // 2, 0)[..., None]
        high = np.minimum(count // 2, width - 1)[..., None]
        med = (np.take_along_axis(ordered, low, -1) + np.take_along_axis(ordered, high, -1))[..., 0] / 2
        med[count == 0] = np.nan
        out[:, start:start + _SENSOR_CHUNK] = med
    return out


def _threshold(noise, params):
    return np.maximum(params["k_noise"] * np.asarray(noise, dtype=np.float64), params["min_height"])


def _refine_onset(column, k, before, height, direction, noise, e):
    """First cell of the rise: half-height crossing near k, then back over cells already clearly moved."""
    lo, hi = max(k - e, 0), min(k + e, len(column))
    moved = direction * (column[lo:hi] - before)
    crossed = np.flatnonzero(moved > 0.5 * height)
    if len(crossed) == 0:
        return k
    j = lo + int(crossed[0])
    floor = max(2 * noise, 0.1 * height)
    while j - 1 >= lo and direction * (column[j - 1] - before) > floor:
        j -= 1
    return j


@dataclass
class Steps:
    """Window-median steps on the valid cells: row r <-> centre row c = r + e."""

    idx: np.ndarray  # grid cell of every valid row
    med: np.ndarray  # valid rows x S
    before: np.ndarray  # median(med[c - e:c]) per centre row
    diff: np.ndarray  # median(med[c:c + e]) - before
    blocked: np.ndarray  # a long gap lies within [c - e, c + e]
    _rising: np.ndarray | None = field(default=None, repr=False)

    @property
    def rising(self) -> np.ndarray:
        """diff, -inf where blocked or unknown - what recruit_members compares (once, not per group)."""
        if self._rising is None:
            self._rising = np.where(self.blocked[:, None] | np.isnan(self.diff), -np.inf, self.diff)
        return self._rising


def edge_steps(grid: Grid, params: dict) -> Steps | None:
    """The steps find_edges and recruit_members look at; None with too few valid cells."""
    e = int(params["edge_cells"])
    idx = np.flatnonzero(grid.valid)
    med = grid.med[idx].astype(np.float32)
    rows = len(idx)
    if rows < 2 * e + 1:
        return None
    medians = window_nanmedian(med, e)  # medians[i] = median(med[i:i + e])
    before = medians[: rows - 2 * e + 1]  # row r <-> cell c = r + e
    diff = medians[e:] - before

    # no edge if a long gap lies within [c - e, c + e]
    gaps = np.concatenate(([0], np.cumsum(grid.gap_before[idx])))
    centers = np.arange(e, rows - e + 1)
    blocked = (gaps[np.minimum(centers + e, rows - 1) + 1] - gaps[centers - e]) > 0
    return Steps(idx, med, before, diff, blocked)


def find_edges(grid: Grid, noise: np.ndarray, params: dict, steps: Steps | None = None) -> list[Edge]:
    e = int(params["edge_cells"])
    steps = steps if steps is not None else edge_steps(grid, params)
    if steps is None:
        return []
    idx, med, before, diff = steps.idx, steps.med, steps.before, steps.diff
    score = np.abs(diff)
    score[np.isnan(score)] = 0
    threshold = _threshold(noise, params)
    if grid.daily_amp is not None and params.get("c_daily"):
        # rules-4: a step also has to clear the daily swing taken out at its centre cell (diurnal.py) (row r <-> c = r + e)
        threshold = np.maximum(threshold[None, :], params["c_daily"] * grid.daily_amp[idx[e:e + len(score)]])
    score[score <= threshold] = 0
    score[steps.blocked] = 0

    # keep the local maximum within +-e (first one on a plateau)
    padded = np.pad(score, ((e, e), (0, 0)))
    windows = sliding_window_view(padded, 2 * e + 1, axis=0)
    keep = (score > 0) & (score > windows[..., :e].max(axis=-1)) & (score >= windows[..., e + 1:].max(axis=-1))

    edges = []
    for r, s in zip(*np.nonzero(keep), strict=True):
        k = int(r) + e
        direction = 1 if diff[r, s] > 0 else -1
        onset = _refine_onset(med[:, s], k, before[r, s], score[r, s], direction, noise[s], e)
        edges.append(Edge(int(s), int(idx[onset]), direction, float(score[r, s])))
    return edges


def recruit_members(grid: Grid, noise: np.ndarray, groups: list[Group], params: dict,
                    steps: Steps | None = None) -> list[Group]:
    """Add to each edge group the sensors that rise only moderately at the
    same time: a rising step (window medians, gap rule as find_edges) above
    max(k_member * noise, min_height) at a cell within +-group_cells of the
    group's onset. Only extends groups, never creates one."""
    e, reach = int(params["edge_cells"]), int(params["group_cells"])
    steps = steps if steps is not None else edge_steps(grid, params)
    if steps is None:
        return groups
    threshold = np.maximum(params["k_member"] * np.asarray(noise, dtype=np.float64), params["min_height"])
    rising = steps.rising
    for group in groups:
        if group.kind != "edge":
            continue
        # centre rows c (r = c - e) whose cell lies within +-reach of the onset
        first = max(int(np.searchsorted(steps.idx, group.onset - reach, "left")) - e, 0)
        last = min(int(np.searchsorted(steps.idx, group.onset + reach, "right")) - e, len(rising))
        if first >= last:
            continue
        window = rising[first:last]
        best = window.argmax(axis=0)
        for s in np.flatnonzero(window[best, np.arange(window.shape[1])] > threshold):
            if int(s) in group.sensors:
                continue
            r = first + int(best[s])
            onset = _refine_onset(steps.med[:, s], r + e, steps.before[r, s], float(steps.diff[r, s]), 1,
                                  noise[s], e)
            group.sensors.append(int(s))
            group.cells.append(int(steps.idx[onset]))
        pairs = sorted(zip(group.sensors, group.cells, strict=True))
        group.sensors = [s for s, _ in pairs]
        group.cells = [c for _, c in pairs]
    return groups


def spike_noise(hi, lo, env):
    """Per-sensor scale of the cells' excursions around the neighbourhood
    median: 1.4826 * MAD of hi - env and lo - env pooled (all valid cells,
    floor 1). Busy but stationary minute jitter widens it, so it does not
    count as spikes."""
    with np.errstate(invalid="ignore"):
        pooled = np.concatenate((hi - env, lo - env), axis=0).astype(np.float64)
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)  # sensors without any value
        center = np.nanmedian(pooled, axis=0)
        mad = np.nanmedian(np.abs(pooled - center), axis=0)
    scale = np.nan_to_num(1.4826 * mad, nan=0.0)
    return np.maximum(scale, 1.0)


def find_spikes(grid: Grid, noise: np.ndarray, params: dict) -> list[Edge]:
    e = int(params["edge_cells"])
    idx = np.flatnonzero(grid.valid)
    rows = len(idx)
    width = 2 * e + 1
    if rows < width:
        return []
    med, hi, lo = (a[idx].astype(np.float32) for a in (grid.med, grid.hi, grid.lo))
    env = np.full(med.shape, np.nan, dtype=np.float32)
    env[e:rows - e] = window_nanmedian(med, width)  # centered neighbourhood median
    noise = np.asarray(noise, dtype=np.float32)
    threshold = _threshold(spike_noise(hi, lo, env), params).astype(np.float32)
    tolerance = 2 * noise

    def near(offset):
        """Cell r + offset lies within 2 noise of the neighbourhood median of cell r."""
        out = np.zeros(med.shape, dtype=bool)
        if offset > 0:
            out[:rows - offset] = np.abs(med[offset:] - env[:rows - offset]) <= tolerance
        else:
            out[-offset:] = np.abs(med[:rows + offset] - env[-offset:]) <= tolerance
        return out

    with np.errstate(invalid="ignore"):
        rises = {1: hi - env, -1: env - lo}
        near_before = near(-1)
        near_after = {length: near(length) for length in range(1, int(params["spike_max_cells"]) + 1)}

    best = {}  # (sensor, day) -> Edge with the largest height
    days = grid.times[idx].astype("datetime64[D]")
    for direction, rise in rises.items():
        with np.errstate(invalid="ignore"):
            exceed = rise > threshold
        run = np.ones_like(exceed)
        for length in range(1, int(params["spike_max_cells"]) + 1):
            run[: rows - length + 1] &= exceed[length - 1:]
            run[rows - length + 1:] = False
            for r, s in zip(*np.nonzero(run & near_before & near_after[length]), strict=True):
                height = float(rise[r, s])
                key = (int(s), days[r])
                if key not in best or height > best[key].height:
                    best[key] = Edge(int(s), int(idx[r]), direction, height)
    return sorted(best.values(), key=lambda edge: (edge.cell, edge.sensor))


def group_edges(edges: list[Edge], params: dict, kind: str = "edge") -> list[Group]:
    """Rising edges (all spikes for kind="spike") within `group_cells` of a group's onset form one event."""
    founding = [edge for edge in edges if kind == "spike" or edge.direction > 0]
    founding.sort(key=lambda edge: (edge.cell, edge.sensor))
    groups = []
    for edge in founding:
        if not groups or edge.cell - groups[-1].onset > params["group_cells"]:
            groups.append(Group(edge.cell, [], kind))
        group = groups[-1]
        if edge.sensor not in group.sensors:
            group.sensors.append(edge.sensor)
            group.cells.append(edge.cell)
    for group in groups:
        pairs = sorted(zip(group.sensors, group.cells, strict=True))
        group.sensors = [s for s, _ in pairs]
        group.cells = [c for _, c in pairs]
    return groups


@dataclass
class EdgeTable:
    """Edges as arrays - daily_recurrence compares every edge with a group: built once per list
    (detect), not walked in Python per group (an event-rich window: thousands of edges and
    groups)."""

    sensor: np.ndarray
    cell: np.ndarray
    height: np.ndarray

    @classmethod
    def of(cls, edges: list[Edge]) -> "EdgeTable":
        return cls(np.array([edge.sensor for edge in edges], dtype=np.int64),
                   np.array([edge.cell for edge in edges], dtype=np.int64),
                   np.array([edge.height for edge in edges], dtype=np.float64))


def daily_recurrence(group: Group, edges: list[Edge], params: dict, table: EdgeTable | None = None) -> float:
    """How many more of the days k = -before .. -1, 1 .. after (the event window:
    window_before_cells / window_after_cells in whole days) show a similar onset at the same time
    of day - onset + k * 24 h +- recurrence_tol_h - than at the opposite time of day (onset +
    (k + 1/2) * 24 h, the same number of places): an edge of `edges` (those the group was built
    from) on one of the group's sensors whose height lies within a factor recurrence_ratio of
    that sensor's height in the group. The control cancels a sensor that is merely busy (several
    disturbances a day at any time); a disturbance coming back every day at its hour (the
    day/night cycle the profile did not take out) counts high, a leak 0. Never below 0.
    table: EdgeTable.of(edges), if the caller has it."""
    step = params["step_min"]
    cells_per_day = round(24 * 60 / step)
    tolerance = round(params["recurrence_tol_h"] * 60 / step)
    ratio = float(params["recurrence_ratio"])
    before = int(params["window_before_cells"]) // cells_per_day
    after = int(params["window_after_cells"]) // cells_per_day
    table = EdgeTable.of(edges) if table is None else table
    if not len(table.sensor):
        return 0.0
    # each sensor's own onset cell in the group (-1: not in it; a sensor twice: its first one)
    own_cell = np.full(int(table.sensor.max()) + 1, -1, dtype=np.int64)
    for sensor, cell in reversed(list(zip(group.sensors, group.cells, strict=True))):
        if 0 <= sensor < len(own_cell):
            own_cell[sensor] = cell
    # its height in the group: the highest of its edges at that cell (0: none - not compared)
    mine = own_cell[table.sensor] == table.cell
    own = np.zeros(len(own_cell))
    np.fmax.at(own, table.sensor[mine], table.height[mine])
    height = own[table.sensor]
    similar = (height != 0) & (height / ratio <= table.height) & (table.height <= height * ratio)
    offset = table.cell[similar] - int(group.onset)
    k = np.round(offset / cells_per_day).astype(np.int64)  # round half to even, as round()
    daily = k[(k != 0) & (-before <= k) & (k <= after) & (np.abs(offset - k * cells_per_day) <= tolerance)]
    m = np.floor(offset / cells_per_day).astype(np.int64)  # half a day after day m
    control = m[(-before <= m) & (m < after) & (np.abs(offset - (m + 0.5) * cells_per_day) <= tolerance)]
    return float(max(len(np.unique(daily)) - len(np.unique(control)), 0))
