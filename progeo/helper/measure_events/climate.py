"""Climate around a device: dew point from temperature and relative
humidity, climate series on the detector's 30-min grid, and the features
telling whether an event's surroundings follow the day/night cycle.

Two sources (store.py loads them): the outdoor climate at the location
(Open-Meteo, hourly - the main source) and the device's own temperature /
humidity columns where they hold plausible values (the second source)."""

import warnings

import numpy as np
from numpy.lib.stride_tricks import sliding_window_view

from .grid import anchored_medians, column_nanmedian

# Magnus formula over water (Sonntag 1990): valid about -45 .. 60 °C.
MAGNUS_A = 17.62
MAGNUS_B = 243.12  # °C

# Features of the outdoor dew point (main source) and of the device-mean D.
OUTDOOR_KEYS = ("dew_point_mean", "dew_point_range_24h", "dew_corr")
# Features of the device's own dew point (second source) - NaN without plausible values.
DEVICE_KEYS = ("device_dew_point_mean", "device_dew_corr")
CLIMATE_KEYS = (*OUTDOOR_KEYS, "diurnal_strength", *DEVICE_KEYS)

# Climate samples further apart than this are not interpolated between
# (on_grid): an hourly series fills its half-hour cells, a missing hour stays a gap.
MAX_GAP_MIN = 90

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
        # plausible(): temp within TEMP_RANGE (far above -MAGNUS_B), rh within 0..100.
        ok = np.isfinite(temp) & np.isfinite(rh) & (rh > 0)
    gamma = np.log(rh[ok] / 100) + MAGNUS_A * temp[ok] / (MAGNUS_B + temp[ok])
    out[ok] = MAGNUS_B * gamma / (MAGNUS_A - gamma)
    return out


def on_grid(ts, values, start, cells: int, step_min: int, max_gap_min: int = MAX_GAP_MIN) -> np.ndarray:
    """A climate series (N values at N timestamps `ts`) on the grid anchored at
    `start` (grid.anchored_medians): the median of the samples in a cell;
    a cell without sample takes the linear interpolation at its start
    between the neighbouring samples if those lie at most `max_gap_min`
    apart - hourly outdoor values fill the half-hour cells between them.
    `cells` float64, NaN where nothing is known."""
    values = np.asarray(values, dtype=np.float64)
    out = anchored_medians(ts, values, start, cells, step_min)[:, 0]
    ok = np.isfinite(values)
    if ok.sum() < 2:
        return out
    minutes = np.asarray(ts).astype("datetime64[m]")[ok].astype(np.int64).astype(np.float64)
    order = np.argsort(minutes, kind="stable")
    minutes, known = minutes[order], values[ok][order]
    first = float(np.datetime64(start, "m").astype(np.int64))
    at = first + np.arange(cells) * step_min
    right = np.searchsorted(minutes, at, side="left")
    inside = (right > 0) & (right < len(minutes))
    left, right = np.clip(right - 1, 0, None), np.clip(right, None, len(minutes) - 1)
    fill = np.isnan(out) & inside & (minutes[right] - minutes[left] <= max_gap_min)
    out[fill] = np.interp(at[fill], minutes, known)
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
        trend = column_nanmedian(windows.T)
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


def _masked_event(mean_d, lo, onset, span_end, cells_per_day):
    """mean_d (cells from `lo` on) with the event's own cells NaN - from two
    cells before the onset to half a day after its end: its rise/ramp would
    otherwise leak into the day/night features (a 24 h median removes a
    step only partly)."""
    masked = mean_d.copy()
    first = max(onset - 2 - lo, 0)
    last = span_end + cells_per_day // 2 - lo
    masked[first:max(last + 1, first)] = np.nan
    return masked


def _dew_features(dew, swing_d, onset, span_end, lo, hi, ctx_lo, ctx_hi, cells_per_day, with_range):
    """(mean over the event span, median daily range, correlation of the day/night swings) of a dew point."""
    nan = float("nan")
    if dew is None:
        return nan, nan, nan
    dew = np.asarray(dew, dtype=np.float64)
    if not np.isfinite(dew[lo:hi]).any():
        return nan, nan, nan
    span = dew[onset:min(span_end, len(dew) - 1) + 1]
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)  # an all-NaN span
        mean = float(np.nanmean(span)) if np.isfinite(span).any() else nan
    spread = _daily_range(dew[lo:hi], cells_per_day) if with_range else nan
    swing_dew = detrend(dew[ctx_lo:ctx_hi], cells_per_day)[lo - ctx_lo:hi - ctx_lo]
    return mean, spread, _corr(swing_d, swing_dew, cells_per_day)


def device_mean(d_med) -> np.ndarray:
    """Per cell the mean of D over the device's sensors (NaN skipped; NaN without any) - what
    climate_features takes around an event, for all cells at once: a caller with many events
    on the same grid passes it (cell_mean) instead of averaging 600 sensors per event."""
    d_med = np.asarray(d_med)
    if not (d_med.ndim == 2 and d_med.shape[1]):
        return np.full(len(d_med), np.nan)
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)  # cells without any sensor
        return np.nanmean(d_med.astype(np.float64), axis=1)


def climate_features(d_med, dew, onset: int, span_end: int, params: dict, device_dew=None,
                     cell_mean: np.ndarray | None = None) -> dict:
    """Climate features of the event starting in cell `onset` and lasting to
    cell `span_end` (inclusive). d_med: N x S grid of D = |WP - EP| (all
    sensors of the device); dew: N outdoor dew points on the same grid (the
    main source), device_dew: N dew points of the device's own sensor (the
    second source) - None or no value in the window: those features NaN.
    The window is [onset - window_before_cells, onset + window_after_cells)
    (3 days before to 7 days after). The event's own cells (two before the
    onset to half a day after span_end) are left out of the device-mean D,
    so the day/night features describe its surroundings, not its shape:

    - dew_point_mean: mean outdoor dew point over the event span (°C)
    - dew_point_range_24h: median over the window's 24 h blocks of the outdoor dew point's max - min (°C)
    - dew_corr: Pearson correlation of the device-mean D and the outdoor dew
      point, both minus their 24 h rolling median (the day/night swing, not the slow trend)
    - diurnal_strength: share of the variance of that detrended device-mean D
      explained by a 24 h sine/cosine fit (0..1) - from D alone, also without climate data
    - device_dew_point_mean, device_dew_corr: dew_point_mean / dew_corr of the device's own dew point
    """
    out = dict.fromkeys(CLIMATE_KEYS, float("nan"))
    d_med = np.asarray(d_med)
    n = len(d_med)
    step_h = params["step_min"] / 60
    cells_per_day = round(24 / step_h)
    half = cells_per_day // 2
    lo = max(onset - int(params["window_before_cells"]), 0)
    hi = min(onset + int(params["window_after_cells"]), n)
    if hi <= lo:
        return out
    # Half a day around the window, so the rolling median at its edges sees a full day.
    ctx_lo, ctx_hi = max(lo - half, 0), min(hi + half, n)
    if cell_mean is not None:  # device_mean(d_med), row by row the same numbers
        mean_d = cell_mean[ctx_lo:ctx_hi]
    else:
        mean_d = device_mean(d_med[ctx_lo:ctx_hi])
    mean_d = _masked_event(mean_d, ctx_lo, onset, span_end, cells_per_day)
    swing_d = detrend(mean_d, cells_per_day)[lo - ctx_lo:hi - ctx_lo]
    out["diurnal_strength"] = _diurnal_share(swing_d, step_h, cells_per_day)

    window = (onset, span_end, lo, hi, ctx_lo, ctx_hi, cells_per_day)
    out["dew_point_mean"], out["dew_point_range_24h"], out["dew_corr"] = _dew_features(
        dew, swing_d, *window, with_range=True)
    out["device_dew_point_mean"], _, out["device_dew_corr"] = _dew_features(
        device_dew, swing_d, *window, with_range=False)
    return out
