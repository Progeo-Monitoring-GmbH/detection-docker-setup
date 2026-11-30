"""Fixed export window around an event onset: 3 days before to 7 days after, on a 30-min grid."""

import warnings

import numpy as np

from .climate import dew_point, plausible
from .grid import anchored_medians, noise_scale, window_start
from .params import DEFAULT_PARAMS


def event_window(ts, ep, wp, onset_at, pair_indices, params=None):
    """Return (x, mask, mean) for one event.

    x: float32 (pairs, 3, cells) channels EP, WP, D, each (value - own baseline) / noise of D;
    NaN where a cell holds no data. mask: bool (pairs, cells), True where the cell holds data
    in all three channels (authoritative). mean: float32 (cells,) mean of D over all sensors.
    The cells are anchored at the onset (grid.window_start, like the staff detail view): cell
    `window_before_cells` is the cell containing `onset_at` floored to the step, wherever the
    series begins.
    """
    p = dict(DEFAULT_PARAMS, **(params or {}))
    step_min = p["step_min"]
    before, after = p["window_before_cells"], p["window_after_cells"]
    cells = before + after
    base_cells = p["baseline_days"] * 24 * 60 // step_min
    lead = max(base_cells - before, 0)  # cells of the baseline before the window
    pairs = list(pair_indices)

    ep = np.asarray(ep, dtype=np.float64)
    wp = np.asarray(wp, dtype=np.float64)
    start = window_start(onset_at, step_min, before + lead)
    channels = [anchored_medians(ts, values, start, lead + cells, step_min) for values in (ep, wp, np.abs(wp - ep))]
    onset_row = lead + before

    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)  # all-NaN baselines, cells without any sensor
        noise = noise_scale(channels[2][lead:])
        out = np.stack([
            ((med - np.nanmedian(med[onset_row - base_cells:onset_row], axis=0)) / noise)[lead:]
            for med in channels
        ])
        mean = np.nanmean(out[2], axis=1).astype(np.float32)
    x = np.ascontiguousarray(out[:, :, pairs].transpose(2, 0, 1)).astype(np.float32)
    mask = ~np.isnan(x).any(axis=1)
    return x, mask, mean


def climate_window(ts, temp, rh, onset_at, params=None):
    """The device's climate in the cells of event_window: float32 (3, cells),
    channels temperature (°C), relative humidity (%), dew point (°C) as cell
    medians (the dew point per row first), NaN where a cell holds no
    plausible value (climate.plausible)."""
    p = dict(DEFAULT_PARAMS, **(params or {}))
    step_min, before = p["step_min"], p["window_before_cells"]
    cells = before + p["window_after_cells"]
    start = window_start(onset_at, step_min, before)
    temp, rh = plausible(temp, rh)
    channels = [anchored_medians(ts, values, start, cells, step_min)[:, 0] for values in (temp, rh, dew_point(temp, rh))]
    return np.stack(channels).astype(np.float32)
