"""Edge and spike candidates per sensor, grouped into events.

All searches run on the valid cells of the grid only (cells with data), so a
short hole in the series does not hide an edge; gaps longer than `gap_hours`
are marked in `grid.gap_before` and block edges around them.
"""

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


def find_edges(grid: Grid, noise: np.ndarray, params: dict) -> list[Edge]:
    e = int(params["edge_cells"])
    idx = np.flatnonzero(grid.valid)
    med = grid.med[idx].astype(np.float32)
    rows = len(idx)
    if rows < 2 * e + 1:
        return []
    medians = window_nanmedian(med, e)  # medians[i] = median(med[i:i + e])
    before = medians[: rows - 2 * e + 1]  # row r <-> cell c = r + e
    after = medians[e:]
    diff = after - before
    score = np.abs(diff)
    score[np.isnan(score)] = 0
    score[score <= _threshold(noise, params)] = 0

    # no edge if a long gap lies within [c - e, c + e]
    gaps = np.concatenate(([0], np.cumsum(grid.gap_before[idx])))
    centers = np.arange(e, rows - e + 1)
    blocked = (gaps[np.minimum(centers + e, rows - 1) + 1] - gaps[centers - e]) > 0
    score[blocked] = 0

    # keep the local maximum within +-e (first one on a plateau)
    padded = np.pad(score, ((e, e), (0, 0)))
    windows = sliding_window_view(padded, 2 * e + 1, axis=0)
    keep = (score > 0) & (score > windows[..., :e].max(axis=-1)) & (score >= windows[..., e + 1:].max(axis=-1))

    edges = []
    for r, s in zip(*np.nonzero(keep)):
        k = int(r) + e
        direction = 1 if diff[r, s] > 0 else -1
        onset = _refine_onset(med[:, s], k, before[r, s], score[r, s], direction, noise[s], e)
        edges.append(Edge(int(s), int(idx[onset]), direction, float(score[r, s])))
    return edges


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
    threshold = _threshold(noise, params).astype(np.float32)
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
            for r, s in zip(*np.nonzero(run & near_before & near_after[length])):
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
        pairs = sorted(zip(group.sensors, group.cells))
        group.sensors = [s for s, _ in pairs]
        group.cells = [c for _, c in pairs]
    return groups
