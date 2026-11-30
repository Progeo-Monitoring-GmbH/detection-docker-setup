"""rules-4: the daily (day/night) cycle of D = |WP - EP|, per sensor - estimated and taken
out before the edge search, so a sensor following the sun is not read as one leak a day.

Some sensors follow the day: D up in the afternoon, slowly back over the night (project 2149
in August: about 45 at 10:00, 110 at 20:00). Every afternoon an edge, every night an
exponential-looking decay - rules-3 called most of those days "leak".

The profile of a sensor (daily_profile), on the grid of the detector (grid.resample: the cells
are anchored at the step, day block b holds the cells b * cells_per_day .. + cells_per_day - 1,
the same times of day in every block):

1. Slow trend: the median of each day block (at least half a day of data), linearly
   interpolated between the blocks' centres.
2. Profile of block b: per slot (time of day) the median of the deviation from the trend over
   the blocks b - diurnal_days .. b + diurnal_days (at least diurnal_min_days of them with a
   value), centred so its median over the slots is 0 - taking it out keeps the level. One event
   (a leak) touches one or two of those 15 days: the median does not follow it.
3. Amplitude: max - min of the block's profile. It only counts where it clearly stands out of
   the noise: weight = clip((amplitude / noise - diurnal_k_lo) / (diurnal_k_hi - diurnal_k_lo), 0, 1)
   - a sensor without cycle (a flat one, noise only) keeps its values unchanged. And only for
   a smooth profile, as the sun makes it: sharpness = the largest step between neighbouring
   slots / amplitude; the weight falls from 1 at diurnal_sharp_lo to 0 at diurnal_sharp_hi. A
   box switched on at the same hour every day (project 5838, sensor 31) is a sharp profile:
   it stays in the series and is found as the box it is. rules-5: a block whose values all
   stay below the noise floor (params noise_floor) has no cycle to take out either.
4. Per cell the block's profile, weight and amplitude are blended linearly with the
   neighbouring block's towards the block's edges: no jump between days.

deseasonalise() returns the grid minus weight * profile (median, min and max alike) and keeps
weight * amplitude per cell (Grid.daily_amp): the daily swing taken out. A founding edge has to
rise above c_daily (1.0) times it (candidates.find_edges, pipeline._high_enough) - what the
profile cannot take out is the day-to-day variation of the swing (a sunny afternoon after a
cloudy one), and it grows with the swing. Coupling the threshold to the spread of what is left
instead (IQR / 1.349 per slot over the same +-diurnal_days days, the median or the maximum over
the slots) was tried: 2149 then had 4 "leaks" on sunny days in August (26 and 27 Aug, 37 high
against a swing of 60 and a spread of 3 - 12); 0.5 / 0.75 x the removed amplitude still 2 / 1.
"""

import warnings

import numpy as np

from .candidates import window_nanmedian
from .grid import Grid


def _cells_per_day(params):
    return round(24 * 60 / params["step_min"])


def _trend(level, cells_per_day, cells):
    """The day levels (days x S, NaN: too little data) linearly interpolated between the
    blocks' centres onto `cells` cells; flat beyond the first/last level, NaN for a sensor
    without any level."""
    days, sensors = level.shape
    centres = np.arange(days) * cells_per_day + (cells_per_day - 1) / 2
    at = np.arange(cells, dtype=np.float64)
    out = np.full((cells, sensors), np.nan, dtype=np.float32)
    for s in range(sensors):
        known = np.flatnonzero(~np.isnan(level[:, s]))
        if len(known):
            out[:, s] = np.interp(at, centres[known], level[known, s])
    return out


def _blend(per_day, cells_per_day):
    """days x cpd x S values of the blocks -> the same with each slot blended linearly with
    the neighbouring block's towards the block's edges (centre: the block's own value)."""
    t = ((np.arange(cells_per_day) + 0.5) / cells_per_day - 0.5)[None, :, None].astype(np.float32)
    before = np.concatenate((per_day[:1], per_day[:-1]))
    after = np.concatenate((per_day[1:], per_day[-1:]))
    return np.where(t < 0, (1 + t) * per_day - t * before, (1 - t) * per_day + t * after)


def daily_profile(med: np.ndarray, noise: np.ndarray, params: dict) -> tuple[np.ndarray, np.ndarray]:
    """(correction, amplitude), both N x S float32 for the N x S grid medians `med` and the
    per-sensor `noise` (grid.noise_scale): correction = weight * profile - what is taken out
    of each cell -, amplitude = weight * the profile's max - min (module docstring). Zeros
    for a series shorter than diurnal_min_days days."""
    med = np.asarray(med, dtype=np.float32)
    cells, sensors = med.shape
    zeros = np.zeros((cells, sensors), dtype=np.float32)
    cpd = _cells_per_day(params)
    days = -(-cells // cpd)
    min_days = int(params["diurnal_min_days"])
    if cells == 0 or sensors == 0 or days < min_days:
        return zeros, zeros.copy()

    blocks = np.full((days * cpd, sensors), np.nan, dtype=np.float32)
    blocks[:cells] = med
    blocks = blocks.reshape(days, cpd, sensors)
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)  # blocks / sensors without data
        level = np.nanmedian(blocks, axis=1)
        level[(~np.isnan(blocks)).sum(axis=1) * 2 < cpd] = np.nan
        deviation = (blocks - _trend(level, cpd, days * cpd).reshape(days, cpd, sensors)).reshape(days, cpd * sensors)

        reach = int(params["diurnal_days"])
        pad = np.full((reach, cpd * sensors), np.nan, dtype=np.float32)
        padded = np.concatenate((pad, deviation, pad))
        profile = window_nanmedian(padded, 2 * reach + 1)  # days x (cpd * S)
        known = np.concatenate((np.zeros((1, cpd * sensors), np.int32),
                                np.cumsum(~np.isnan(padded), axis=0, dtype=np.int32)))
        count = known[2 * reach + 1:] - known[:-(2 * reach + 1)]
        profile[count < min_days] = np.nan
        profile = profile.reshape(days, cpd, sensors)
        profile -= np.nanmedian(profile, axis=1, keepdims=True)
        amplitude = np.nanmax(profile, axis=1) - np.nanmin(profile, axis=1)  # days x S

        # the largest step between neighbouring slots (the day wraps around) per block and sensor
        jumps = np.nanmax(np.abs(np.diff(profile, axis=1, append=profile[:, :1])), axis=1)
        sharpness = jumps / np.where(amplitude > 0, amplitude, np.nan)

    noise = np.maximum(np.asarray(noise, dtype=np.float32), 1e-6)
    low, high = float(params["diurnal_k_lo"]), float(params["diurnal_k_hi"])
    weight = np.clip((amplitude / noise - low) / max(high - low, 1e-6), 0, 1)
    smooth_lo, smooth_hi = float(params["diurnal_sharp_lo"]), float(params["diurnal_sharp_hi"])
    weight = weight * np.clip((smooth_hi - sharpness) / max(smooth_hi - smooth_lo, 1e-6), 0, 1)
    # rules-5: a cycle entirely below the noise floor (the block's highest value) is background noise
    floor = np.broadcast_to(np.asarray(params.get("noise_floor", 0.0), dtype=np.float32), (sensors,))
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)  # blocks without data
        weight = np.where(np.nanmax(blocks, axis=1) < floor[None, :], 0.0, weight)
    weight = np.nan_to_num(weight, nan=0.0)
    removed = np.nan_to_num(profile, nan=0.0) * weight[:, None, :]  # days x cpd x S
    correction = _blend(removed, cpd)
    swing = np.broadcast_to((np.nan_to_num(amplitude, nan=0.0) * weight)[:, None, :], (days, cpd, sensors))
    swing = _blend(swing, cpd)
    return (correction.reshape(days * cpd, sensors)[:cells].astype(np.float32),
            swing.reshape(days * cpd, sensors)[:cells].astype(np.float32))


def deseasonalise(grid: Grid, noise: np.ndarray, params: dict) -> Grid:
    """`grid` without the daily cycle of its sensors (daily_profile): median, min and max minus
    the correction; daily_amp = the daily swing taken out per cell (0 where there is no cycle)."""
    correction, amplitude = daily_profile(grid.med, noise, params)
    return Grid(grid.times, grid.med - correction, grid.lo - correction, grid.hi - correction,
                grid.valid, grid.gap_before, daily_amp=amplitude)
