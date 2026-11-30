"""Edge and spike candidates per sensor, grouped into events.

All searches run on the valid cells of the grid only (cells with data), so a
short hole in the series does not hide an edge; gaps longer than `gap_hours`
are marked in `grid.gap_before` and block edges around them.
"""

import warnings
from dataclasses import dataclass, field

import numpy as np
from numpy.lib.stride_tricks import sliding_window_view

from .grid import Grid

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
    """nanmedian of values[i:i + width] along axis 0 for every i -> (K - width + 1, S)."""
    rows, sensors = values.shape
    if rows < width:
        return np.empty((0, sensors), dtype=np.float32)
    out = np.empty((rows - width + 1, sensors), dtype=np.float32)
    for start in range(0, sensors, _SENSOR_CHUNK):
        windows = sliding_window_view(values[:, start:start + _SENSOR_CHUNK], width, axis=0)
        ordered = np.sort(windows, axis=-1)  # NaN sorts last
        count = width - np.isnan(windows).sum(axis=-1)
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
    score[score <= _threshold(noise, params)] = 0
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
    rising = np.where(steps.blocked[:, None] | np.isnan(steps.diff), -np.inf, steps.diff)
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
