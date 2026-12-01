"""Regular time grid with per-cell median/min/max, noise scale and rolling baseline."""

import functools
import warnings
from dataclasses import dataclass

import numpy as np


@dataclass
class Grid:
    times: np.ndarray  # datetime64[m], N
    med: np.ndarray  # float32, N x S
    lo: np.ndarray
    hi: np.ndarray
    valid: np.ndarray  # bool, N
    gap_before: np.ndarray  # bool, N
    # N x S local daily amplitude left in the profile (diurnal.deseasonalise), None: not looked at
    daily_amp: np.ndarray | None = None


def floor_to_step(at, step_min):
    """`at` (datetime64) floored to the step, counted from the epoch (datetime64[m])."""
    at = np.datetime64(at, "m")
    return at - (at - np.datetime64(0, "m")) % np.timedelta64(step_min, "m")


# Values (cells x rows x sensors) per block of _cell_stats - bounds the memory of the copies.
_BLOCK_VALUES = 1 << 22
# Lanes up to this many are sorted by a sorting network (lane_median), more by np.sort.
NETWORK_MAX = 16


@functools.cache
def _network(n: int) -> tuple:
    """Comparators (i, j), i < j, that sort n lanes ascending: Batcher's odd-even merge sort on
    the next power of two without the comparators touching the lanes beyond n - padding lanes
    holding +inf would never move."""
    size = 1
    while size < n:
        size *= 2
    pairs = []

    def merge(first, length, distance):
        step = distance * 2
        if step < length:
            merge(first, length, step)
            merge(first + distance, length, step)
            pairs.extend((i, i + distance) for i in range(first + distance, first + length - distance, step))
        else:
            pairs.append((first, first + distance))

    def sort(first, length):
        if length > 1:
            sort(first, length // 2)
            sort(first + length // 2, length // 2)
            merge(first, length, 1)

    sort(0, size)
    return tuple((i, j) for i, j in pairs if j < n)


def lane_median(lanes: list, count: np.ndarray) -> np.ndarray:
    """Element-wise median of the arrays `lanes` (all of one shape and dtype, NaN replaced by
    +inf; at most NETWORK_MAX of them) - count: the lanes holding a value there. The lanes are
    sorted in place by a sorting network (np.minimum / np.maximum over whole arrays, no branch
    per element: about twice as fast as np.sort on short rows), the median is
    (low + high) / 2 in their dtype as np.nanmedian computes it, NaN where count is 0. The same
    numbers as sorting with NaN last: the values sort below the +inf standing for NaN (a real
    +inf ties with it - the same number)."""
    width = len(lanes)
    spare = np.empty_like(lanes[0])
    for i, j in _network(width):
        np.minimum(lanes[i], lanes[j], out=spare)
        np.maximum(lanes[i], lanes[j], out=lanes[j])
        lanes[i], spare = spare, lanes[i]
    ordered = np.stack(lanes)
    low = np.maximum((count - 1) // 2, 0)[None]
    high = np.minimum(count // 2, width - 1)[None]
    middle = (np.take_along_axis(ordered, low, 0)[0] + np.take_along_axis(ordered, high, 0)[0]) / 2
    middle[count == 0] = np.nan
    return middle


def _cell_stats(values, starts, sizes):
    """(median, min, max) of the rows values[start:start + size] of every cell, NaN ignored
    (NaN where a sensor has no value in the cell), in the dtype of `values`.

    The same numbers as np.nanmedian / nanmin / nanmax per cell - the median of an even count
    is (low + high) / 2 in the dtype, as numpy computes it - but vectorised: the cells of the
    same row count (5-min data: mostly 6) are taken at once, their k-th rows as lane k
    (lane_median; np.sort for more rows). A loop calling np.nanmedian per cell took ~1 ms each
    (its masked-array path for short axes) - about 2/3 of a scan."""
    sensors = values.shape[1]
    med = np.empty((len(starts), sensors), dtype=values.dtype)
    lo, hi = np.empty_like(med), np.empty_like(med)
    infinity = values.dtype.type(np.inf)
    for size in np.unique(sizes):
        size = int(size)
        which = np.flatnonzero(sizes == size)
        per_block = max(_BLOCK_VALUES // max(size * sensors, 1), 1)
        for first in range(0, len(which), per_block):
            pick = which[first:first + per_block]
            block = values[starts[pick, None] + np.arange(size)]  # cells x size x S
            missing = np.isnan(block)
            count = size - missing.sum(axis=1)
            if size <= NETWORK_MAX:
                med[pick] = lane_median([np.where(missing[:, k], infinity, block[:, k]) for k in range(size)], count)
            else:
                ordered = np.sort(block, axis=1)  # NaN sorts last
                low = np.maximum((count - 1) // 2, 0)[:, None, :]
                high = np.minimum(count // 2, size - 1)[:, None, :]
                middle = (np.take_along_axis(ordered, low, 1) + np.take_along_axis(ordered, high, 1))[:, 0, :] / 2
                middle[count == 0] = np.nan
                med[pick] = middle
            with warnings.catch_warnings():
                warnings.simplefilter("ignore", RuntimeWarning)  # sensors without a value in the cell
                lo[pick] = np.nanmin(block, axis=1)
                hi[pick] = np.nanmax(block, axis=1)
    return med, lo, hi


def _cells_of(ts, values, step_min, origin=None):
    """(ts, values, origin, cell, starts, sizes) of resample: the rows sorted by time (values
    float32 kept, else float64, N x S), the first cell's time, the cell of every row, the first
    row and the row count of every cell holding rows."""
    ts = np.asarray(ts).astype("datetime64[m]")
    values = np.asarray(values)
    if values.dtype != np.float32:
        values = values.astype(np.float64)
    if values.ndim == 1:
        values = values[:, None]
    if len(ts) > 1 and (ts[1:] < ts[:-1]).any():  # loaded series come sorted: no copy then
        order = np.argsort(ts, kind="stable")
        ts, values = ts[order], values[order]
    if len(ts) == 0:
        return ts, values, None, np.zeros(0, np.int64), np.zeros(0, np.int64), np.zeros(0, np.int64)
    origin = floor_to_step(ts[0], step_min) if origin is None else np.datetime64(origin, "m")
    cell = ((ts - origin) // np.timedelta64(step_min, "m")).astype(np.int64)
    starts = np.concatenate(([0], np.flatnonzero(np.diff(cell)) + 1))
    sizes = np.diff(np.concatenate((starts, [len(ts)])))
    return ts, values, origin, cell, starts, sizes


def _fill(med, lo, hi, values, cells, starts, sizes):
    """med/lo/hi of the `cells` (rows values[start:start + size]) written into the arrays."""
    single = sizes == 1  # one row in the cell (30-min data): it is its own median, min and max
    med[cells[single]] = values[starts[single]]
    lo[cells[single]] = values[starts[single]]
    hi[cells[single]] = values[starts[single]]
    several = ~single
    if several.any():
        med[cells[several]], lo[cells[several]], hi[cells[several]] = _cell_stats(
            values, starts[several], sizes[several])


def _valid_and_gaps(ts, cell, starts, n, gap_hours):
    valid = np.zeros(n, dtype=bool)
    valid[cell[starts]] = True
    gap_before = np.zeros(n, dtype=bool)
    if len(starts) > 1:
        # last measurement of the previous cell vs. first measurement of this one
        bounds = starts[1:]
        gap_before[cell[bounds]] = (ts[bounds] - ts[bounds - 1]) > np.timedelta64(int(gap_hours * 60), "m")
    return valid, gap_before


def resample(ts, values, step_min, gap_hours, origin=None):
    """Per-cell median/min/max of `values` (N x S, float32 kept, else float64) on the grid of
    `step_min` cells starting at `origin` (<= the first timestamp). rules-4: by default the
    cells are anchored at the step (floor_to_step of the first timestamp), like the export
    window's - so a part of the series has the same cells as the whole (pipeline.scan_windows)."""
    ts, values, origin, cell, starts, sizes = _cells_of(ts, values, step_min, origin)
    sensors = values.shape[1]
    if len(ts) == 0:
        empty = np.empty((0, sensors), dtype=np.float32)
        return Grid(ts, empty, empty.copy(), empty.copy(), np.zeros(0, bool), np.zeros(0, bool))
    n = int(cell[-1]) + 1
    med = np.full((n, sensors), np.nan, dtype=np.float32)
    lo = med.copy()
    hi = med.copy()
    _fill(med, lo, hi, values, cell[starts], starts, sizes)
    valid, gap_before = _valid_and_gaps(ts, cell, starts, n, gap_hours)
    times = origin + np.arange(n) * np.timedelta64(step_min, "m")
    return Grid(times, med, lo, hi, valid, gap_before)


class _LazyCells:
    """med, lo or hi of a LazyGrid - an array computed for the cells indexed only (by a slice
    or a cell number as the first index; anything else computes all of them)."""

    def __init__(self, grid, name):
        self._grid, self._name = grid, name

    @property
    def shape(self):
        return self._grid.shape

    def __len__(self):
        return self._grid.shape[0]

    def __getitem__(self, key):
        rows = key[0] if isinstance(key, tuple) else key
        n = self._grid.shape[0]
        if isinstance(rows, slice) and rows.step in (None, 1):
            first, stop, _ = rows.indices(n)
        elif isinstance(rows, (int, np.integer)) and -n <= rows < n:
            first = int(rows) % n
            stop = first + 1
        elif (isinstance(rows, np.ndarray) and rows.dtype.kind in "iu" and rows.size
              and rows.min() >= 0 and rows.max() < n):  # cells gathered (the peaks of an event)
            first, stop = int(rows.min()), int(rows.max()) + 1
        else:
            first, stop = 0, n
        return self._grid.computed(first, stop, self._name)[key]

    def __array__(self, dtype=None, copy=None):
        out = self._grid.computed(0, self._grid.shape[0], self._name)
        return out if dtype is None else out.astype(dtype)


class LazyGrid:
    """resample() computing its cells' median/min/max only when asked for (med, lo, hi index
    like arrays) - the same numbers. detect() needs the EP and WP grids at a few cells of its
    events only (the baseline before the onset, the peak); computing them whole was a third of
    a window's time. times/valid/gap_before are computed at once."""

    daily_amp = None

    def __init__(self, ts, values, step_min, gap_hours, origin=None):
        ts, values, origin, cell, starts, sizes = _cells_of(ts, values, step_min, origin)
        if len(ts) == 0:
            grid = resample(ts, values, step_min, gap_hours, origin)
            self.times, self.valid, self.gap_before = grid.times, grid.valid, grid.gap_before
            self.med, self.lo, self.hi = grid.med, grid.lo, grid.hi
            self.shape = grid.med.shape
            return
        n = int(cell[-1]) + 1
        self.shape = (n, values.shape[1])
        self._values, self._starts, self._sizes, self._cells = values, starts, sizes, cell[starts]
        self._arrays = None
        self._done = np.zeros(n, dtype=bool)
        self.valid, self.gap_before = _valid_and_gaps(ts, cell, starts, n, gap_hours)
        self.times = origin + np.arange(n) * np.timedelta64(step_min, "m")
        self.med, self.lo, self.hi = (_LazyCells(self, name) for name in ("med", "lo", "hi"))

    def computed(self, first, stop, name):
        """The array `name` with the cells first .. stop - 1 computed."""
        if self._arrays is None:
            self._arrays = {key: np.full(self.shape, np.nan, dtype=np.float32) for key in ("med", "lo", "hi")}
        missing = np.flatnonzero(~self._done[first:stop])
        if len(missing):
            a, b = first + int(missing[0]), first + int(missing[-1]) + 1
            pick = slice(int(np.searchsorted(self._cells, a)), int(np.searchsorted(self._cells, b)))
            _fill(self._arrays["med"], self._arrays["lo"], self._arrays["hi"], self._values,
                  self._cells[pick], self._starts[pick], self._sizes[pick])
            self._done[a:b] = True
        return self._arrays[name]


def window_start(onset_at, step_min, before_cells):
    """First cell of a fixed window (datetime64[m]): `onset_at` floored to the
    step, minus `before_cells` steps - so cell `before_cells` is the cell
    containing the onset."""
    return floor_to_step(onset_at, step_min) - before_cells * np.timedelta64(step_min, "m")


def anchored_medians(ts, values, start, cells, step_min):
    """values (N x S) as per-cell medians on the grid anchored at `start`:
    cell i = [start + i * step, start + (i + 1) * step) at minute resolution,
    `cells` x S float64, NaN where a cell holds no data. The cells do not
    depend on where the series begins - export (window.py) and the staff
    detail view both cut their windows here."""
    values = np.asarray(values, dtype=np.float64)
    if values.ndim == 1:
        values = values[:, None]
    out = np.full((cells, values.shape[1]), np.nan)
    ts = np.asarray(ts).astype("datetime64[m]")
    start = np.datetime64(start, "m")
    keep = (ts >= start) & (ts < start + cells * np.timedelta64(step_min, "m"))
    if not keep.any():
        return out
    med = resample(ts[keep], values[keep], step_min, gap_hours=0, origin=start).med
    out[:len(med)] = med
    return out


def noise_scale(med):
    med = np.asarray(med, dtype=np.float64)
    if med.ndim == 1:
        med = med[:, None]
    diffs = np.diff(med, axis=0)
    out = np.ones(med.shape[1])
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)
        center = np.nanmedian(diffs, axis=0)
        mad = np.nanmedian(np.abs(diffs - center), axis=0)
    scale = 1.4826 * mad
    scale = np.where(np.isnan(scale), 0.0, scale)
    return np.maximum(scale, out)


def column_nanmedian(values: np.ndarray) -> np.ndarray:
    """np.nanmedian(values, axis=0) of a 2-D float array - the same numbers ((low + high) / 2 in
    its dtype, NaN for a column without value), from one sort: for fewer than 600 rows numpy
    takes a masked-array path costing milliseconds per call, called per event (baseline,
    funnel, climate) that was a fifth of an event-rich scan."""
    values = np.asarray(values)
    rows = len(values)
    if values.ndim != 2 or not rows or not np.issubdtype(values.dtype, np.floating):
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", RuntimeWarning)
            return np.nanmedian(values, axis=0)
    ordered = np.sort(values, axis=0)  # NaN sorts last
    count = rows - np.isnan(values).sum(axis=0)
    low = np.maximum((count - 1) // 2, 0)[None]
    high = np.minimum(count // 2, rows - 1)[None]
    middle = (np.take_along_axis(ordered, low, 0)[0] + np.take_along_axis(ordered, high, 0)[0]) / 2
    middle[count == 0] = np.nan
    return middle


def rolling_baseline(med, idx, cells):
    window = np.asarray(med[max(idx - cells, 0):idx])  # sliced first: a LazyGrid computes those cells only
    return column_nanmedian(window)
