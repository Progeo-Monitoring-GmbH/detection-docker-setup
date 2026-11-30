"""Climate of a device: dew point from temperature and relative humidity, and
the features telling whether an event's surroundings follow the day/night
cycle (dew point and device-mean D on the 30-min grid of the detector)."""

import warnings

import numpy as np
from numpy.lib.stride_tricks import sliding_window_view

# Magnus formula over water (Sonntag 1990): valid about -45 .. 60 °C.
MAGNUS_A = 17.62
MAGNUS_B = 243.12  # °C

CLIMATE_KEYS = ("dew_point_mean", "dew_point_range_24h", "dew_corr", "diurnal_strength")

# Plausible climate values. The leak controllers have no climate sensor: their
# temperature/humidity columns hold the scaling of empty header fields
# (150.3 °C, 1387.5 %) - such values are no data.
TEMP_RANGE = (-40.0, 85.0)  # °C
RH_RANGE = (0.0, 100.0)  # %


def plausible(temp_c, rh_pct) -> tuple[np.ndarray, np.ndarray]:
    """(temp, rh) as float arrays, NaN where a value is missing (None/NaN) or
    outside TEMP_RANGE / RH_RANGE. Every climate value entering the detector,
    the API and the export passes here."""
    temp = np.array(temp_c, dtype=np.float64)
    rh = np.array(rh_pct, dtype=np.float64)
    with np.errstate(invalid="ignore"):
        temp[~((temp >= TEMP_RANGE[0]) & (temp <= TEMP_RANGE[1]))] = np.nan
        rh[~((rh >= RH_RANGE[0]) & (rh <= RH_RANGE[1]))] = np.nan
    return temp, rh


def dew_point(temp_c, rh_pct) -> np.ndarray:
    """Dew point (°C) of temperature `temp_c` (°C) and relative humidity
    `rh_pct` (%), element-wise (Magnus formula). NaN where a value is missing
    (None/NaN) or implausible (plausible()), or the humidity is 0."""
    temp, rh = plausible(temp_c, rh_pct)
    temp, rh = np.broadcast_arrays(temp, rh)
    out = np.full(temp.shape, np.nan)
    with np.errstate(invalid="ignore"):
        ok = np.isfinite(temp) & np.isfinite(rh) & (rh > 0) & (rh <= 100) & (temp > -MAGNUS_B)
    gamma = np.log(rh[ok] / 100) + MAGNUS_A * temp[ok] / (MAGNUS_B + temp[ok])
    out[ok] = MAGNUS_B * gamma / (MAGNUS_A - gamma)
    return out


def detrend(values, cells_per_day: int) -> np.ndarray:
    """`values` minus their centred 24 h rolling median; NaN where the median
    window holds less than a quarter day of data."""
    values = np.asarray(values, dtype=np.float64)
    half = cells_per_day // 2
    padded = np.concatenate([np.full(half, np.nan), values, np.full(half, np.nan)])
    windows = sliding_window_view(padded, 2 * half + 1)
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)  # all-NaN windows
        trend = np.nanmedian(windows, axis=1)
    trend[(~np.isnan(windows)).sum(axis=1) < max(cells_per_day // 4, 1)] = np.nan
    return values - trend


def _daily_range(dew, cells_per_day):
    """Median over the 24 h blocks of max - min; blocks with less than half a day of data are left out."""
    ranges = []
    for first in range(0, len(dew), cells_per_day):
        block = dew[first:first + cells_per_day]
        block = block[~np.isnan(block)]
        if len(block) * 2 >= cells_per_day:
            ranges.append(float(block.max() - block.min()))
    return float(np.median(ranges)) if ranges else float("nan")


def _corr(a, b, min_cells):
    ok = np.isfinite(a) & np.isfinite(b)
    if ok.sum() < min_cells:
        return float("nan")
    a, b = a[ok], b[ok]
    if a.std() == 0 or b.std() == 0:
        return float("nan")
    return float(np.corrcoef(a, b)[0, 1])


def _diurnal_share(values, step_h, min_cells):
    """Share (0..1) of the variance of `values` explained by a 24 h sine/cosine fit."""
    cells = np.flatnonzero(np.isfinite(values))
    if len(cells) < min_cells:
        return float("nan")
    y = values[cells]
    total = float(((y - y.mean()) ** 2).sum())
    if total == 0:
        return float("nan")
    phase = 2 * np.pi * cells * step_h / 24
    design = np.column_stack([np.ones(len(cells)), np.sin(phase), np.cos(phase)])
    coef, *_ = np.linalg.lstsq(design, y, rcond=None)
    residual = float(((y - design @ coef) ** 2).sum())
    return float(min(max(1 - residual / total, 0.0), 1.0))


def climate_features(d_med, dew, onset: int, span_end: int, params: dict) -> dict:
    """Climate features of the event starting in cell `onset` and lasting to
    cell `span_end` (inclusive). d_med: N x S grid of D = |WP - EP| (all
    sensors of the device), dew: N dew points on the same grid (None, or no
    dew point in the window: no climate data -> all NaN, diurnal_strength
    too). The window is [onset - window_before_cells, onset +
    window_after_cells) (3 days before to 7 days after):

    - dew_point_mean: mean dew point over the event span (°C)
    - dew_point_range_24h: median over the window's 24 h blocks of the dew point's max - min (°C)
    - dew_corr: Pearson correlation of the device-mean D and the dew point, both
      minus their 24 h rolling median (the day/night swing, not the slow trend)
    - diurnal_strength: share of the variance of that detrended device-mean D
      explained by a 24 h sine/cosine fit (0..1)
    """
    out = dict.fromkeys(CLIMATE_KEYS, float("nan"))
    if dew is None:
        return out
    dew = np.asarray(dew, dtype=np.float64)
    d_med = np.asarray(d_med)
    n = len(dew)
    step_h = params["step_min"] / 60
    cells_per_day = round(24 / step_h)
    half = cells_per_day // 2
    lo = max(onset - int(params["window_before_cells"]), 0)
    hi = min(onset + int(params["window_after_cells"]), n)
    if hi <= lo or not np.isfinite(dew[lo:hi]).any():
        return out
    # Half a day around the window, so the rolling median at its edges sees a full day.
    ctx_lo, ctx_hi = max(lo - half, 0), min(hi + half, n)
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)  # cells without any sensor / climate value
        span = dew[onset:min(span_end, n - 1) + 1]
        out["dew_point_mean"] = float(np.nanmean(span)) if np.isfinite(span).any() else float("nan")
        out["dew_point_range_24h"] = _daily_range(dew[lo:hi], cells_per_day)
        if d_med.ndim == 2 and d_med.shape[1]:
            mean_d = np.nanmean(d_med[ctx_lo:ctx_hi].astype(np.float64), axis=1)
        else:
            mean_d = np.full(ctx_hi - ctx_lo, np.nan)
    inner = slice(lo - ctx_lo, hi - ctx_lo)
    swing_d = detrend(mean_d, cells_per_day)[inner]
    swing_dew = detrend(dew[ctx_lo:ctx_hi], cells_per_day)[inner]
    out["dew_corr"] = _corr(swing_d, swing_dew, cells_per_day)
    out["diurnal_strength"] = _diurnal_share(swing_d, step_h, cells_per_day)
    return out
