"""The staff chart's series at full resolution: every measurement of the window,
not the detector's 30-min cells (grid.anchored_medians) - a device measuring
every 30 min or less regularly left empty cells there, and the chart drew the
event in pieces. Real outages stay visible: gap rows (all values NaN) break
the lines where the device was silent much longer than it usually is."""

import numpy as np

# A pause counts as an outage (gap rows) beyond this many usual intervals...
GAP_FACTOR = 3
# ...and at least this long - a missed reading or two is no outage.
MIN_GAP = np.timedelta64(120, "m")


def window_rows(ts, start, end):
    """Boolean mask of the times `ts` (datetime64) within start..end (inclusive)."""
    ts = np.asarray(ts).astype("datetime64[us]")
    return (ts >= np.datetime64(start, "us")) & (ts <= np.datetime64(end, "us"))


def gap_limit(ts):
    """The pause (timedelta64[us]) beyond which `ts` has an outage: GAP_FACTOR
    usual (median) intervals, at least MIN_GAP."""
    steps = np.diff(np.asarray(ts).astype("datetime64[us]"))
    usual = np.median(steps) if len(steps) else np.timedelta64(0, "us")
    return max(usual * GAP_FACTOR, MIN_GAP.astype("timedelta64[us]"))


def gap_times(ts):
    """(times with gap rows, index of each original row in them): one usual
    interval after the last reading before an outage and one before the first
    after it a row without values (an outage spans more than 3 intervals, so
    the two never cross) - the lines break there, the heat strip shows nothing
    in between instead of stretching the cells next to it."""
    ts = np.asarray(ts).astype("datetime64[us]")
    if len(ts) < 2:
        return ts, np.arange(len(ts))
    steps = np.diff(ts)
    usual = np.median(steps)
    limit = gap_limit(ts)
    times, positions = [ts[0]], [0]
    for i, step in enumerate(steps):
        if step > limit:
            times.extend([ts[i] + usual, ts[i + 1] - usual])
        positions.append(len(times))
        times.append(ts[i + 1])
    return np.array(times, dtype="datetime64[us]"), np.array(positions)


def spread(values, positions, size):
    """`values` (N or N x S) placed at `positions` of `size` rows - NaN in the gap rows."""
    values = np.asarray(values, dtype=np.float64)
    out = np.full((size, *values.shape[1:]), np.nan)
    out[positions] = values
    return out


def at_times(source_ts, values, ts, max_gap_min):
    """A series (`values` at `source_ts`) at the times `ts`: linear between the
    two samples around a time if they lie at most `max_gap_min` apart (a sample
    at the very time: its value), NaN otherwise or outside them - hourly
    outdoor values between the readings, the device's own climate at them."""
    values = np.asarray(values, dtype=np.float64)
    out = np.full(len(ts), np.nan)
    source = np.asarray(source_ts).astype("datetime64[us]")
    ok = np.isfinite(values)
    if not ok.any() or not len(ts):
        return out
    known = source[ok].astype(np.int64).astype(np.float64)
    order = np.argsort(known, kind="stable")
    known, samples = known[order], values[ok][order]
    at = np.asarray(ts).astype("datetime64[us]").astype(np.int64).astype(np.float64)
    right = np.searchsorted(known, at, side="left")
    exact = (right < len(known)) & (known[np.clip(right, None, len(known) - 1)] == at)
    out[exact] = samples[right[exact]]
    inside = ~exact & (right > 0) & (right < len(known))
    left, right = np.clip(right - 1, 0, None), np.clip(right, None, len(known) - 1)
    close = inside & (known[right] - known[left] <= max_gap_min * 60e6)
    out[close] = np.interp(at[close], known, samples)
    return out
