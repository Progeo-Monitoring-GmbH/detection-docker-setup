"""Regular time grid with per-cell median/min/max, noise scale and rolling baseline."""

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


def resample(ts, values, step_min, gap_hours):
    ts = np.asarray(ts).astype("datetime64[m]")
    values = np.asarray(values, dtype=np.float64)
    if values.ndim == 1:
        values = values[:, None]
    order = np.argsort(ts, kind="stable")
    ts, values = ts[order], values[order]
    sensors = values.shape[1]
    if len(ts) == 0:
        empty = np.empty((0, sensors), dtype=np.float32)
        return Grid(ts, empty, empty.copy(), empty.copy(), np.zeros(0, bool), np.zeros(0, bool))

    step = np.timedelta64(step_min, "m")
    cell = ((ts - ts[0]) // step).astype(np.int64)
    n = int(cell[-1]) + 1
    med = np.full((n, sensors), np.nan, dtype=np.float32)
    lo = med.copy()
    hi = med.copy()
    bounds = np.flatnonzero(np.diff(cell)) + 1
    starts = np.concatenate(([0], bounds))
    cells = cell[starts]
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)  # all-NaN cells
        for idx, chunk in zip(cells, np.split(values, bounds), strict=True):
            med[idx] = np.nanmedian(chunk, axis=0)
            lo[idx] = np.nanmin(chunk, axis=0)
            hi[idx] = np.nanmax(chunk, axis=0)

    valid = np.zeros(n, dtype=bool)
    valid[cells] = True
    gap_before = np.zeros(n, dtype=bool)
    if len(starts) > 1:
        # last measurement of the previous cell vs. first measurement of this one
        last_of_prev = ts[bounds - 1]
        first_of_next = ts[bounds]
        gap_before[cell[bounds]] = (first_of_next - last_of_prev) > np.timedelta64(int(gap_hours * 60), "m")
    times = ts[0] + np.arange(n) * step
    return Grid(times, med, lo, hi, valid, gap_before)


def window_start(onset_at, step_min, before_cells):
    """First cell of a fixed window (datetime64[m]): `onset_at` floored to the
    step, minus `before_cells` steps - so cell `before_cells` is the cell
    containing the onset."""
    step = np.timedelta64(step_min, "m")
    onset = np.datetime64(onset_at, "m")
    return onset - (onset - np.datetime64(0, "m")) % step - before_cells * step


def anchored_medians(ts, values, start, cells, step_min):
    """values (N x S) as per-cell medians on the grid anchored at `start`:
    cell i = [start + i * step, start + (i + 1) * step) at minute resolution,
    `cells` x S float64, NaN where a cell holds no data. Unlike resample(),
    which counts its cells from the first timestamp, the cells do not depend
    on where the series begins - export (window.py) and the staff detail
    view both cut their windows here."""
    values = np.asarray(values, dtype=np.float64)
    if values.ndim == 1:
        values = values[:, None]
    out = np.full((cells, values.shape[1]), np.nan)
    ts = np.asarray(ts).astype("datetime64[m]")
    start = np.datetime64(start, "m")
    keep = (ts >= start) & (ts < start + cells * np.timedelta64(step_min, "m"))
    if not keep.any():
        return out
    # A NaN row at `start` makes resample() count its cells from there.
    ts_in = np.concatenate((np.array([start]), ts[keep]))
    values_in = np.vstack([np.full((1, values.shape[1]), np.nan), values[keep]])
    med = resample(ts_in, values_in, step_min, gap_hours=0).med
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


def rolling_baseline(med, idx, cells):
    window = np.asarray(med)[max(idx - cells, 0):idx]
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)
        return np.nanmedian(window, axis=0)
