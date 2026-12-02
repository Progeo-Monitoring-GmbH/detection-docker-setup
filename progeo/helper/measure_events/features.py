"""Features of one event (group of sensors), computed per sensor - all sensors of an event at once
(_sensors_features) - and summarised by the median."""

import warnings
from dataclasses import dataclass

import numpy as np

from .candidates import Group
from .climate import CLIMATE_KEYS, climate_features, device_mean
from .funnel import FUNNEL_KEYS, funnel_features
from .grid import Grid, column_nanmedian, rolling_baseline
from .quality import QUALITY_KEYS, Quality, quality_features

FEATURE_KEYS = (
    "n_sensors", "sensor_fraction", "onset_spread_h", "shape_corr",
    "rise_height", "rise_height_sum", "rise_snr", "rise_time_h", "max_step_frac",
    "retain_1d", "retain_3d", "retain_5d", "decay_r2", "decay_tau_h", "roughness",
    "fall_sharpness", "returned", "duration_h", "duration_cells", "peak_cell", "end_cell",
    "ep_share", "rain_48h", "gap_before", "saturated", "spatial_spread",
    "post_days", "complete", "return_h", "daily_amplitude", "daily_recurrence", *CLIMATE_KEYS,
    *QUALITY_KEYS, *FUNNEL_KEYS,
    # rules-7: the measuring lines (MPLE) the event's sensors lie on - set by pipeline.detect (link.py).
    "lines_n",
)

DECAY_DAYS = 5  # fall/decay are evaluated up to end_cell or peak + 5 days
RETAIN_DAYS = (1, 3, 5)
RETAIN_HALF_WINDOW_MIN = 180  # +-3 h around peak + x days

_MEDIAN_KEYS = (
    "rise_height", "rise_snr", "rise_time_h", "max_step_frac",
    "retain_1d", "retain_3d", "retain_5d", "decay_r2", "decay_tau_h", "roughness", "fall_sharpness", "return_h",
)


def _median(values) -> float:
    """np.median of a 1-D float64 array (not empty, without NaN) - the same number, (low + high)
    / 2 of the sorted values, without np.median's overhead (tens of microseconds; called for
    every sensor of every event)."""
    ordered = np.sort(values)
    n = len(ordered)
    return float((ordered[(n - 1) // 2] + ordered[n // 2]) / 2)


def _nanmedian(values):
    values = np.asarray(values, dtype=np.float64)
    values = values[~np.isnan(values)]
    return _median(values) if len(values) else float("nan")


def _decay(values, cells, height, step_h):
    """Exponential fit log(rel) ~ t on the positive cells after the peak -> (r2, tau_h, roughness).
    values: rel on `cells` (the cells after the peak up to the stop)."""
    nan = float("nan")
    ok = values > 0
    if ok.sum() < 3:
        return nan, nan, nan
    t = cells[ok] * step_h
    y = np.log(values[ok])
    t_mean, y_mean = t.mean(), y.mean()
    var_t = ((t - t_mean) ** 2).sum()
    if var_t == 0:
        return nan, nan, nan
    slope = ((t - t_mean) * (y - y_mean)).sum() / var_t
    intercept = y_mean - slope * t_mean
    total = ((y - y_mean) ** 2).sum()
    r2 = 1 - ((y - intercept - slope * t) ** 2).sum() / total if total > 0 else nan
    tau = -1 / slope if slope < 0 else nan
    residuals = values[ok] - np.exp(intercept + slope * t)
    roughness = 1.4826 * _median(np.abs(residuals - _median(residuals))) / height
    return float(r2), float(tau), float(roughness)


def _first_rows(mask):
    """Per column the first row where `mask` holds, -1 where it never does."""
    return np.where(mask.any(axis=0), np.argmax(mask, axis=0), -1)


def _column_max(values, mask):
    """Per column np.nanmax of values[mask] - NaN where none (all NaN, or nothing - no rows at
    all too: fmax has no identity, projects 4181/4182/7019/7024 stopped on it)."""
    if not values.shape[0]:
        return np.full(values.shape[1:], np.nan)
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)
        return np.fmax.reduce(np.where(mask, values, np.nan), axis=0)


def _sensors_features(rel, lo, n, starts, peak_cells, cells_per_day, step_h, noise, params, horizon):
    """The features of k sensors at once. rel: the signed deviation from the baseline (an event
    goes up) on the cells lo .. lo + len(rel) - 1 of a series of n cells, x k sensors;
    starts: each sensor's first cell (the onset, a spike's own cell); noise: per sensor.
    Per sensor (a column), all of them in a few array operations instead of a few dozen small
    ones each (an event-rich window: 50,000 sensors' features, half its time):

    - peak: the highest value in [start, start + peak_cells] (the first of equal ones; none: all
      NaN); height its value - without a positive height only the peak is known;
    - rise_time_h: from the first cell at 10 % of the height to the first at 90 % (start .. peak);
    - max_step_frac: the largest step from cell to cell from the cell before the start up to the
      peak, over the height;
    - retain_<d>d: the median within +-RETAIN_HALF_WINDOW_MIN of the peak + d days, over the height;
    - end: the first valid cell after the peak (before `horizon`) that, with the next valid cell,
      lies below return_frac of the height; return_h: the same searched from the cell after the
      first one half way up, counted from the start;
    - fall_sharpness: the largest fall from cell to cell from the peak to the end (none: to peak +
      DECAY_DAYS), over the height; decay_r2 / decay_tau_h / roughness: the exponential fit (_decay)
      over the same cells.

    Returns per sensor a dict: peak/end (None: none), height and the _MEDIAN_KEYS (NaN: unknown)."""
    rows, k = rel.shape
    cells = lo + np.arange(rows)[:, None]
    starts = np.asarray(starts, dtype=np.int64)
    noise = np.asarray(noise, dtype=np.float64)
    columns = np.arange(k)
    valid = ~np.isnan(rel)

    # the peak
    window = (cells >= starts) & (cells <= np.minimum(starts + peak_cells, n - 1))
    has_peak = (window & valid).any(axis=0)
    peak_row = np.argmax(np.where(window & valid, rel, -np.inf), axis=0)
    height = rel[peak_row, columns]
    peak = lo + peak_row
    good = has_peak & (height > 0)
    height_good = np.where(good, height, np.nan)

    with np.errstate(invalid="ignore", divide="ignore"):
        rise = (cells >= starts) & (cells <= peak)
        t10 = _first_rows(rise & (rel >= 0.1 * height_good))
        t90 = _first_rows(rise & (rel >= 0.9 * height_good))
        rise_time = np.where((t10 >= 0) & (t90 >= 0), (t90 - t10) * step_h, np.nan)

        step_from = np.maximum(starts - 1, 0)
        moved = rel[1:] - rel[:-1]  # row r: cell lo + r + 1 minus the cell before
        max_step = _column_max(moved, (cells[1:] - 1 >= step_from) & (cells[1:] <= peak)) / height_good

        half = round(RETAIN_HALF_WINDOW_MIN / (step_h * 60))
        retain = {}
        for days in RETAIN_DAYS:
            center = peak + days * cells_per_day
            around = center[None, :] + np.arange(-half, half + 1)[:, None]
            inside = (around >= 0) & (around < n)
            values = rel[np.clip(around - lo, 0, rows - 1), columns]
            median = column_nanmedian(np.where(inside, values, np.nan))
            retain[days] = np.where(center < n, median / height_good, np.nan)

        # the returns: a valid cell below the level whose next valid cell (before the horizon) is too
        level = params["return_frac"] * height_good
        counted = valid & (cells < horizon)
        below = counted & (rel < level)
        position = np.where(counted, np.arange(rows)[:, None], rows)
        following = np.minimum.accumulate(position[::-1], axis=0)[::-1]  # the row itself or a later one
        following = np.concatenate((following[1:], np.full((1, k), rows)))  # strictly later
        back = below & (following < rows) & below[np.minimum(following, rows - 1), columns]
        end_row = _first_rows(back & (cells >= peak + 1))
        halfway = _first_rows(rise & (rel >= 0.5 * height_good))
        return_row = _first_rows(back & (cells >= lo + halfway + 1) & (halfway >= 0))
        return_h = np.where(return_row >= 0, (lo + return_row - starts) * step_h, np.nan)

        end = np.where(end_row >= 0, lo + end_row, -1)
        stop = np.where(end >= 0, end, np.minimum(peak + DECAY_DAYS * cells_per_day, n - 1))
        fall = -moved
        fall_sharpness = _column_max(fall, (cells[1:] > peak) & (cells[1:] <= stop)) / height_good

    out = []
    for c in range(k):
        feats = dict.fromkeys(_MEDIAN_KEYS, float("nan"))
        feats.update(peak=None, end=None, height=float("nan"))
        if has_peak[c]:
            feats["peak"] = int(peak[c])
        if good[c]:
            h = float(height[c])
            first, last = int(peak[c]) + 1, int(stop[c])
            feats.update(
                height=h, rise_height=h, rise_snr=h / float(noise[c]), rise_time_h=float(rise_time[c]),
                max_step_frac=float(max_step[c]), return_h=float(return_h[c]), fall_sharpness=float(fall_sharpness[c]),
                end=int(end[c]) if end[c] >= 0 else None,
                **{f"retain_{days}d": float(retain[days][c]) for days in RETAIN_DAYS},
            )
            feats["decay_r2"], feats["decay_tau_h"], feats["roughness"] = _decay(
                rel[first - lo:last + 1 - lo, c], np.arange(first, last + 1), h, step_h)
        out.append(feats)
    return out


def _mean_distance(points):
    points = points[np.isfinite(points).all(axis=1)]
    if len(points) < 2:
        return float("nan")
    deltas = points[:, None, :] - points[None, :, :]
    distances = np.sqrt((deltas ** 2).sum(axis=-1))
    upper = np.triu_indices(len(points), k=1)
    return float(distances[upper].mean())


def _shape_corr(rel_columns):
    if len(rel_columns) < 2:
        return float("nan")
    matrix = np.stack(rel_columns, axis=1)
    matrix = matrix[~np.isnan(matrix).any(axis=1)]
    if len(matrix) < 3 or (matrix.std(axis=0) == 0).any():
        return float("nan")
    corr = np.corrcoef(matrix, rowvar=False)
    return float(corr[np.triu_indices(len(rel_columns), k=1)].mean())


def _rain_48h(rain_cells, onset, cells_per_day):
    """Whether rain started within the 2 days up to the onset; NaN: rain unknown (None)."""
    if rain_cells is None:
        return float("nan")
    rain_cells = np.asarray(rain_cells)
    if rain_cells.dtype == bool:
        rain_cells = np.flatnonzero(rain_cells)
    return bool(((rain_cells >= onset - 2 * cells_per_day) & (rain_cells <= onset)).any())


def _memo_for(memo, onset):
    """`memo` (a new one for None) kept for `onset` - cleared at another onset but for what
    holds for every onset (the same grids, "window")."""
    memo = {} if memo is None else memo
    if memo.get("onset") != onset:
        window = memo.get("window", {})
        memo.clear()
        memo.update(onset=onset, window=window)
    return memo


@dataclass
class _Frame:
    """What one event_features() call computes its sensors against: the grids, the onset, the
    cell spans from the params and the memo (event_features: memo)."""

    grid: Grid
    raw: Grid  # D as measured
    ep: Grid
    wp: Grid
    noise: np.ndarray
    params: dict
    memo: dict
    onset: int
    spike: bool
    n_cells: int
    n_all: int
    step_min: float
    step_h: float
    cells_per_day: int
    baseline_cells: int
    peak_cells: int
    horizon: int
    base: np.ndarray | None = None  # D's baseline at the onset (baseline())

    @classmethod
    def of(cls, grid, ep, wp, group, noise, params, raw, memo):
        n_cells, n_all = grid.med.shape
        step_min = params["step_min"]
        cells_per_day = round(24 * 60 / step_min)
        onset = int(group.onset)
        spike = group.kind == "spike"
        # a spike's peak is the spike itself, not a later outlier within peak_days
        peak_cells = int(params["spike_max_cells"]) - 1 if spike else int(params["peak_days"] * cells_per_day)
        return cls(
            grid=grid, raw=grid if raw is None else raw, ep=ep, wp=wp, noise=noise, params=params,
            memo=_memo_for(memo, onset), onset=onset, spike=spike, n_cells=n_cells, n_all=n_all,
            step_min=step_min, step_h=step_min / 60, cells_per_day=cells_per_day,
            baseline_cells=int(params["baseline_days"] * cells_per_day), peak_cells=peak_cells,
            horizon=min(onset + int(params["window_after_cells"]), n_cells),
        )

    def baseline(self):
        """D's rolling baseline at the onset, all sensors (kept for the onset)."""
        if ("base", self.onset) not in self.memo:
            self.memo["base", self.onset] = rolling_baseline(self.grid.med, self.onset, self.baseline_cells)
        self.base = self.memo["base", self.onset]
        return self.base

    def side_base(self, values_grid, name, who):
        """The EP or WP baseline at the onset of the sensors `who` - computed for those only
        (the median is per sensor) and kept for the onset."""
        key = ("side", name, self.onset)
        if key not in self.memo:
            self.memo[key] = (np.full(self.n_all, np.nan, dtype=np.float32), np.zeros(self.n_all, dtype=bool))
        known, done = self.memo[key]
        missing = np.unique(who[~done[who]])
        if len(missing):
            window = np.asarray(values_grid.med[max(self.onset - self.baseline_cells, 0):self.onset, missing])
            known[missing] = column_nanmedian(window)
            done[missing] = True
        return known[who]

    def _key(self, pair):
        return ("sensor", self.onset, *pair, self.spike)

    def fill(self, pairs):
        """The memo entries (_compute) of the (sensor, start) `pairs` not kept yet."""
        todo = list(dict.fromkeys(pair for pair in pairs if self._key(pair) not in self.memo))
        if todo:
            for pair, entry in zip(todo, self._compute(todo), strict=True):
                self.memo[self._key(pair)] = entry

    def collect(self, pairs):
        """(per-sensor features, rel columns, values as measured at the peaks, EP change, WP
        change) of the `pairs` (fill() first) - the last three over the sensors with a peak."""
        per_sensor, rel_columns, peak_values = [], [], []
        ep_change = wp_change = 0.0
        for pair in pairs:
            shape, feats, value, ep_delta, wp_delta = self.memo[self._key(pair)]
            rel_columns.append(shape)
            per_sensor.append(feats)
            if feats["peak"] is not None:
                peak_values.append(value)
                ep_change += ep_delta
                wp_change += wp_delta
        return per_sensor, rel_columns, peak_values, ep_change, wp_change

    def _compute(self, todo):
        """The memo entries (rel around the onset, features, the value as measured at the
        peak, EP and WP change at the peak - the last three None without a peak) of the
        (sensor, start) pairs `todo`, all of them at once (_sensors_features)."""
        grid, base, onset, params = self.grid, self.base, self.onset, self.params
        n_cells, cells_per_day = self.n_cells, self.cells_per_day
        ids = np.array([sensor for sensor, _ in todo], dtype=np.int64)
        starts = np.array([start for _, start in todo], dtype=np.int64)
        columns = np.arange(len(ids))
        half = round(RETAIN_HALF_WINDOW_MIN / self.step_min)
        # the cells the features look at: the step before the start (and the shape before the
        # onset) to the retain window of the latest possible peak, the return horizon
        lo = max(min(onset - int(params["edge_cells"]), int(starts.min()) - 1), 0)
        hi = min(n_cells, max(int(starts.max()) + self.peak_cells + DECAY_DAYS * cells_per_day + half + 1,
                              self.horizon, onset + DECAY_DAYS * cells_per_day))
        column = grid.med[lo:hi, ids].astype(np.float64)
        sign = np.ones(len(ids), dtype=np.int64)
        if self.spike:
            # spikes: the cell's min/max carries the event (minute data) - the extreme into the column
            high, low = grid.hi[starts, ids], grid.lo[starts, ids]
            extreme = np.where(np.abs(high - base[ids]) >= np.abs(low - base[ids]), high, low)
            column[starts - lo, columns] = extreme
            sign = np.where(extreme >= base[ids], 1, -1)
        rel = sign * (column - base[ids])
        feats = _sensors_features(rel, lo, n_cells, starts, self.peak_cells, cells_per_day, self.step_h, self.noise[ids],
                                  params, self.horizon)
        shapes = rel[max(onset - params["edge_cells"], 0) - lo:min(onset + DECAY_DAYS * cells_per_day, n_cells) - lo]
        values, ep_deltas, wp_deltas = self._at_peaks(feats, ids, starts)
        return [(shapes[:, c].copy(), feats[c], values.get(c), ep_deltas.get(c), wp_deltas.get(c))
                for c in range(len(ids))]

    def _at_peaks(self, feats, ids, starts):
        """({column: the value as measured at the peak}, {column: EP change}, {column: WP change})
        of the columns of `feats` with a peak."""
        values, ep_deltas, wp_deltas = {}, {}, {}
        peaked = np.array([f["peak"] is not None for f in feats], dtype=bool)
        if not peaked.any():
            return values, ep_deltas, wp_deltas
        raw, base, spike = self.raw, self.base, self.spike
        at, who = np.array([f["peak"] for f in feats if f["peak"] is not None]), ids[peaked]
        # the value as measured at the peak (with the daily swing), for the saturation
        measured = raw.med[at, who].astype(np.float64)
        if spike:
            at_start = at == starts[peaked]
            high, low = raw.hi[at, who], raw.lo[at, who]
            pick = np.abs(high - base[who]) >= np.abs(low - base[who])
            measured = np.where(at_start, np.where(pick, high, low).astype(np.float64), measured)
        changes = []
        for values_grid, baseline in ((self.ep, self.side_base(self.ep, "ep", who)),
                                      (self.wp, self.side_base(self.wp, "wp", who))):
            if spike:
                up = np.abs(values_grid.hi[at, who] - baseline)
                down = np.abs(values_grid.lo[at, who] - baseline)
                change = np.where(down > up, down, up)  # max(up, down) as Python takes it
            else:
                change = np.abs(values_grid.med[at, who] - baseline)
            changes.append(np.nan_to_num(change).tolist())  # _finite, element by element
        for number, column_index in enumerate(np.flatnonzero(peaked)):
            values[column_index] = measured[number]
            ep_deltas[column_index], wp_deltas[column_index] = changes[0][number], changes[1][number]
        return values, ep_deltas, wp_deltas

    def climate(self, dew, device_dew, duration_cells):
        """The climate features over the onset .. onset + duration_cells (kept for the onset)."""
        key = ("climate", self.onset, duration_cells, id(dew), id(device_dew))
        if key not in self.memo:
            window = self.memo["window"]
            if "cell_mean" not in window:
                window["cell_mean"] = device_mean(self.raw.med)
            self.memo[key] = climate_features(self.raw.med, dew, self.onset, self.onset + duration_cells, self.params,
                                              device_dew, cell_mean=window["cell_mean"])
        return self.memo[key]


def event_features(
    grid: Grid,
    ep: Grid,
    wp: Grid,
    group: Group,
    noise: np.ndarray,
    params: dict,
    rain_cells: np.ndarray | None = None,
    positions: np.ndarray | None = None,
    dew: np.ndarray | None = None,
    device_dew: np.ndarray | None = None,
    raw: Grid | None = None,
    quality: Quality | None = None,
    memo: dict | None = None,
) -> dict:
    """Features of one event. `grid` is D = |WP - EP| (rules-4: without the daily cycle,
    diurnal.deseasonalise - the shape features rise, retain, decay, fall describe the event,
    not the day), `ep`/`wp` are grids of the same timestamps; `raw`: D as measured (None:
    `grid`) - for the climate features and the saturation.

    rules-4: an event is followed for window_after_cells (7 days) after its onset at most: the
    return is searched up to there, a later one counts as none, duration and post_days end
    there - so a part of a long series gives the same features as the whole
    (pipeline.scan_windows). daily_amplitude: median over the sensors of the daily swing taken out
    at the onset (Grid.daily_amp, 0 without); daily_recurrence: NaN here, set by detect()
    (candidates.daily_recurrence).

    rain_cells: grid cells where rain events start (or a bool mask per cell); None = unknown.
    positions: x/y per sensor (all sensors of the device, NaN where unknown).
    dew: outdoor dew point per grid cell, device_dew: the device's own one (climate.CLIMATE_KEYS);
    None = no such climate data, those features NaN (diurnal_strength needs none).
    quality: the corrupt-data flags of the device (quality.raw_quality, rules-6) - the corrupt
    features (quality.QUALITY_KEYS) of the sensors, weighted per sensor over the event's span
    (its own onset to the return, else the horizon) and its rise (to the peak); None: NaN.
    Cells (`peak_cell`, `end_cell`, `duration_cells`) are ints; missing values are NaN.

    memo: a dict shared by calls on the same grids (detect: all of them), keeping what depends
    on the onset and the sensor only (the baselines, each sensor's features, the climate
    features) - for the onset of the last call, cleared at another one. Consecutive calls
    share the onset often (a group trimmed, widened by its recruits, split by place): an
    event-rich window computed 40 % of the sensors' features twice. The same numbers. None:
    nothing kept.
    """
    nan = float("nan")
    frame = _Frame.of(grid, ep, wp, group, noise, params, raw, memo)
    onset, spike, n_cells, n_all = frame.onset, frame.spike, frame.n_cells, frame.n_all
    step_h, cells_per_day, horizon = frame.step_h, frame.cells_per_day, frame.horizon
    sensors = [int(s) for s in group.sensors]
    onsets = list(group.cells) or [onset] * len(sensors)

    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)
        base = frame.baseline()
        # spikes of one group may sit up to group_cells apart: use the sensor's own spike cell
        pairs = [(s, int(own_onset) if spike else onset) for s, own_onset in zip(sensors, onsets, strict=True)]
        frame.fill(pairs)
        per_sensor, rel_columns, peak_values, ep_change, wp_change = frame.collect(pairs)

        out = {key: _nanmedian([f[key] for f in per_sensor]) for key in _MEDIAN_KEYS}
        returned_sensors = [f for f in per_sensor if f["end"] is not None]
        returned = len(returned_sensors) * 2 > len(per_sensor)
        peaks = [f["peak"] for f in per_sensor if f["peak"] is not None]
        end_cell = round(_nanmedian([f["end"] for f in returned_sensors])) if returned else nan
        duration_cells = (end_cell if returned else horizon - 1) - onset
        valid_cells = np.flatnonzero(grid.valid[:horizon])
        post_days = (int(valid_cells[-1]) - onset) * step_h / 24 if len(valid_cells) else 0.0
        rain = _rain_48h(rain_cells, onset, cells_per_day)

        heights = np.array([f["height"] for f in per_sensor], dtype=np.float64)
        out.update(
            n_sensors=float(len(sensors)),
            rise_height_sum=float(heights[np.isfinite(heights)].sum()),
            sensor_fraction=len(sensors) / n_all if n_all else nan,
            onset_spread_h=(max(onsets) - min(onsets)) * step_h if onsets else nan,
            shape_corr=_shape_corr(rel_columns),
            returned=bool(returned),
            end_cell=end_cell,
            peak_cell=round(_nanmedian(peaks)) if peaks else nan,
            duration_cells=int(duration_cells),
            duration_h=duration_cells * step_h,
            ep_share=ep_change / (ep_change + wp_change) if ep_change + wp_change > 0 else nan,
            rain_48h=rain,
            gap_before=bool(grid.gap_before[max(onset - cells_per_day, 0):onset + 1].any()),
            saturated=bool(any(value >= params["saturation"] for value in peak_values)),
            spatial_spread=_mean_distance(np.asarray(positions, dtype=np.float64)[sensors])
            if positions is not None else nan,
            post_days=float(post_days),
            daily_amplitude=_nanmedian(grid.daily_amp[onset, sensors]) if grid.daily_amp is not None else 0.0,
            daily_recurrence=nan,
        )
        out["complete"] = bool(returned or post_days >= params["complete_days"])
    out.update(frame.climate(dew, device_dew, int(duration_cells)))
    peak = int(out["peak_cell"]) if peaks else onset
    span_end = int(end_cell) if returned else horizon - 1
    out.update(quality_features(quality, sensors, onsets, peak, span_end))
    # The potential funnel (funnel.py): every sensor's change around the peak (+-1 cell) over
    # its baseline at the onset - the neighbours outside the event included.
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)
        around = grid.med[max(peak - 1, 0):min(peak + 2, n_cells)]
        delta = (column_nanmedian(around) - base) if len(around) else np.full(n_all, np.nan)
    out.update(funnel_features(delta, positions, sensors))
    out["lines_n"] = nan  # the lines are known to detect only (link.py)
    return out
