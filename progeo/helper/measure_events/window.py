"""Fixed export window around an event onset: 3 days before to 7 days after, on a 30-min grid."""

import warnings

import numpy as np

from .grid import noise_scale, resample
from .params import DEFAULT_PARAMS


def event_window(ts, ep, wp, onset_at, pair_indices, params=None):
    """Return (x, mask, mean) for one event.

    x: float32 (pairs, 3, cells) channels EP, WP, D, each (value - own baseline) / noise of D.
    mask: bool (pairs, cells), True where the cell holds data. mean: float32 (cells,) mean of D over all sensors.
    The cell `window_before_cells` is the cell containing `onset_at`.
    """
    p = dict(DEFAULT_PARAMS, **(params or {}))
    step_min = p["step_min"]
    before, after = p["window_before_cells"], p["window_after_cells"]
    cells = before + after
    step = np.timedelta64(step_min, "m")
    pairs = list(pair_indices)

    ep = np.asarray(ep, dtype=np.float64)
    wp = np.asarray(wp, dtype=np.float64)
    channels = [resample(ts, ep, step_min, p["gap_hours"]), resample(ts, wp, step_min, p["gap_hours"]),
                resample(ts, np.abs(wp - ep), step_min, p["gap_hours"])]
    grid = channels[2]
    sensors = ep.shape[1] if ep.ndim == 2 else 1

    onset = np.datetime64(onset_at, "m")
    onset_floor = onset - (onset - np.datetime64(0, "m")) % step
    win_times = onset_floor - before * step + np.arange(cells) * step

    out = np.full((3, cells, sensors), np.nan, dtype=np.float32)
    in_series = np.zeros(cells, dtype=bool)
    if len(grid.times):
        idx = (win_times - grid.times[0]) // step
        in_series = (idx >= 0) & (idx < len(grid.times))
        src = np.where(in_series, idx, 0).astype(np.int64)
        base_mask = (grid.times >= onset_floor - p["baseline_days"] * 24 * 60 // step_min * step) & (grid.times < onset_floor)
        around = (grid.times >= win_times[0]) & (grid.times <= win_times[-1])
        noise = noise_scale(grid.med[around] if around.any() else grid.med)
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", RuntimeWarning)  # all-NaN baselines
            for c, g in enumerate(channels):
                base = np.nanmedian(g.med[base_mask], axis=0) if base_mask.any() else np.full(sensors, np.nan)
                norm = (g.med.astype(np.float64) - base) / noise
                out[c] = np.where(in_series[:, None], norm[src], np.nan)

    d = out[2]
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)  # cells without any sensor
        mean = np.nanmean(d, axis=1).astype(np.float32)
    x = np.ascontiguousarray(out[:, :, pairs].transpose(2, 0, 1)).astype(np.float32)
    mask = ~np.isnan(x).any(axis=1)
    return x, mask, mean
