"""Features of one event (group of sensors), computed per sensor and summarised by the median."""

import warnings

import numpy as np

from .candidates import Group
from .climate import CLIMATE_KEYS, climate_features
from .grid import Grid, rolling_baseline

FEATURE_KEYS = (
    "n_sensors", "sensor_fraction", "onset_spread_h", "shape_corr",
    "rise_height", "rise_height_sum", "rise_snr", "rise_time_h", "max_step_frac",
    "retain_1d", "retain_3d", "retain_5d", "decay_r2", "decay_tau_h", "roughness",
    "fall_sharpness", "returned", "duration_h", "duration_cells", "peak_cell", "end_cell",
    "ep_share", "rain_48h", "gap_before", "saturated", "spatial_spread",
    "post_days", "complete", *CLIMATE_KEYS,
)

DECAY_DAYS = 5  # fall/decay are evaluated up to end_cell or peak + 5 days
RETAIN_DAYS = (1, 3, 5)
RETAIN_HALF_WINDOW_MIN = 180  # +-3 h around peak + x days

_MEDIAN_KEYS = (
    "rise_height", "rise_snr", "rise_time_h", "max_step_frac",
    "retain_1d", "retain_3d", "retain_5d", "decay_r2", "decay_tau_h", "roughness", "fall_sharpness",
)


def _nanmedian(values):
    values = np.asarray(values, dtype=np.float64)
    values = values[~np.isnan(values)]
    return float(np.median(values)) if len(values) else float("nan")


def _first(mask):
    hits = np.flatnonzero(mask)
    return int(hits[0]) if len(hits) else None


def _decay(rel, peak, stop, height, step_h):
    """Exponential fit log(rel) ~ t on the positive cells after the peak -> (r2, tau_h, roughness)."""
    nan = float("nan")
    cells = np.arange(peak + 1, stop + 1)
    values = rel[peak + 1:stop + 1]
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
    roughness = 1.4826 * np.median(np.abs(residuals - np.median(residuals))) / height
    return float(r2), float(tau), float(roughness)


def _sensor_features(rel, onset, peak_cells, cells_per_day, step_h, noise, params):
    """Features of one sensor; `rel` is the signed deviation from the baseline (event goes up).

    The peak is searched in [onset, onset + peak_cells].
    """
    nan = float("nan")
    n = len(rel)
    out = dict.fromkeys(_MEDIAN_KEYS, nan)
    out.update(peak=None, end=None, height=nan)
    window = rel[onset:min(onset + peak_cells, n - 1) + 1]
    if not len(window) or np.isnan(window).all():
        return out
    peak = onset + int(np.nanargmax(window))
    height = float(rel[peak])
    out["peak"] = peak
    if not height > 0:
        return out
    out.update(height=height, rise_height=height, rise_snr=height / noise)

    rise = rel[onset:peak + 1]
    t10, t90 = _first(rise >= 0.1 * height), _first(rise >= 0.9 * height)
    if t10 is not None and t90 is not None:
        out["rise_time_h"] = (t90 - t10) * step_h
    steps = np.diff(rel[max(onset - 1, 0):peak + 1])
    if len(steps) and not np.isnan(steps).all():
        out["max_step_frac"] = float(np.nanmax(steps)) / height

    half = round(RETAIN_HALF_WINDOW_MIN / (step_h * 60))
    for days in RETAIN_DAYS:
        center = peak + days * cells_per_day
        if center < n:
            out[f"retain_{days}d"] = _nanmedian(rel[max(center - half, 0):center + half + 1]) / height

    # return: first cell after the peak from which two (valid) cells are below the return level
    after = rel[peak + 1:]
    valid = np.flatnonzero(~np.isnan(after))
    below = after[valid] < params["return_frac"] * height
    j = _first(below[:-1] & below[1:])
    if j is not None:
        out["end"] = peak + 1 + int(valid[j])
    stop = out["end"] if out["end"] is not None else min(peak + DECAY_DAYS * cells_per_day, n - 1)

    drops = -np.diff(rel[peak:stop + 1])
    if len(drops) and not np.isnan(drops).all():
        out["fall_sharpness"] = float(np.nanmax(drops)) / height
    out["decay_r2"], out["decay_tau_h"], out["roughness"] = _decay(rel, peak, stop, height, step_h)
    return out


def _spike_column(grid, s, cell, base):
    """For spikes the cell's min/max carries the event (minute data): put the extreme into the column."""
    column = grid.med[:, s].astype(np.float64)
    high, low = grid.hi[cell, s], grid.lo[cell, s]
    extreme = high if abs(high - base) >= abs(low - base) else low
    column[cell] = extreme
    return column, (1 if extreme >= base else -1)


def _level_change(grid, s, cell, base, spike):
    if spike:
        return max(abs(grid.hi[cell, s] - base), abs(grid.lo[cell, s] - base))
    return abs(grid.med[cell, s] - base)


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
) -> dict:
    """Features of one event. `grid` is D = |WP - EP|, `ep`/`wp` are grids of the same timestamps.

    rain_cells: grid cells where rain events start (or a bool mask per cell); None = unknown.
    positions: x/y per sensor (all sensors of the device, NaN where unknown).
    dew: outdoor dew point per grid cell, device_dew: the device's own one (climate.CLIMATE_KEYS);
    None = no such climate data, those features NaN (diurnal_strength needs none).
    Cells (`peak_cell`, `end_cell`, `duration_cells`) are ints; missing values are NaN.
    """
    nan = float("nan")
    n_cells, n_all = grid.med.shape
    step_min = params["step_min"]
    step_h = step_min / 60
    cells_per_day = round(24 * 60 / step_min)
    baseline_cells = int(params["baseline_days"] * cells_per_day)
    onset = int(group.onset)
    sensors = [int(s) for s in group.sensors]
    onsets = list(group.cells) or [onset] * len(sensors)
    spike = group.kind == "spike"
    # a spike's peak is the spike itself, not a later outlier within peak_days
    peak_cells = int(params["spike_max_cells"]) - 1 if spike else int(params["peak_days"] * cells_per_day)

    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)
        base = rolling_baseline(grid.med, onset, baseline_cells)
        ep_base = rolling_baseline(ep.med, onset, baseline_cells)
        wp_base = rolling_baseline(wp.med, onset, baseline_cells)

        per_sensor, rel_columns = [], []
        ep_change = wp_change = 0.0
        peak_values = []
        for s, own_onset in zip(sensors, onsets, strict=True):
            if spike:
                # spikes of one group may sit up to group_cells apart: use the sensor's own spike cell
                start = int(own_onset)
                column, sign = _spike_column(grid, s, start, base[s])
            else:
                start = onset
                column, sign = grid.med[:, s].astype(np.float64), 1
            rel = sign * (column - base[s])
            rel_columns.append(rel[max(onset - params["edge_cells"], 0):min(onset + DECAY_DAYS * cells_per_day, n_cells)])
            feats = _sensor_features(rel, start, peak_cells, cells_per_day, step_h, float(noise[s]), params)
            per_sensor.append(feats)
            if feats["peak"] is not None:
                peak = feats["peak"]
                peak_values.append(base[s] + sign * feats["height"])
                ep_change += float(np.nan_to_num(_level_change(ep, s, peak, ep_base[s], spike)))
                wp_change += float(np.nan_to_num(_level_change(wp, s, peak, wp_base[s], spike)))

        out = {key: _nanmedian([f[key] for f in per_sensor]) for key in _MEDIAN_KEYS}
        returned_sensors = [f for f in per_sensor if f["end"] is not None]
        returned = len(returned_sensors) * 2 > len(per_sensor)
        peaks = [f["peak"] for f in per_sensor if f["peak"] is not None]
        end_cell = round(_nanmedian([f["end"] for f in returned_sensors])) if returned else nan
        duration_cells = (end_cell if returned else n_cells - 1) - onset
        valid_cells = np.flatnonzero(grid.valid)
        post_days = (int(valid_cells[-1]) - onset) * step_h / 24 if len(valid_cells) else 0.0

        if rain_cells is None:
            rain = nan
        else:
            rain_cells = np.asarray(rain_cells)
            if rain_cells.dtype == bool:
                rain_cells = np.flatnonzero(rain_cells)
            rain = bool(((rain_cells >= onset - 2 * cells_per_day) & (rain_cells <= onset)).any())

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
        )
        out["complete"] = bool(returned or post_days >= params["complete_days"])
    out.update(climate_features(grid.med, dew, onset, onset + int(duration_cells), params, device_dew))
    return out
