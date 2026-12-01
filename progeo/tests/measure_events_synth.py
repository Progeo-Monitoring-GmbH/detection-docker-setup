"""Deterministic synthetic EP/WP series for the measure_events tests (not a test module)."""

import numpy as np

START = np.datetime64("2026-01-01T00:00", "m")


def _smooth(fraction):
    fraction = np.clip(fraction, 0.0, 1.0)
    return fraction * fraction * (3 - 2 * fraction)


def _cols(sensors):
    return [sensors] if isinstance(sensors, (int, np.integer)) else list(sensors)


def _hours_since(ts, at):
    return (ts - np.datetime64(at, "m")) / np.timedelta64(1, "h")


def flat(days, sensors, step_min=30, level=10, jitter=1, seed=0):
    """Flat series: ep = jitter (+- jitter), wp = level + jitter (+- jitter) - |WP - EP| about
    `level`, EP and WP never negative (rules-6: a negative reading is corrupt data). Returns
    (ts, ep, wp)."""
    rng = np.random.default_rng(seed)
    n = int(days * 24 * 60 // step_min)
    ts = START + np.arange(n) * np.timedelta64(step_min, "m")
    ep = jitter + rng.integers(-jitter, jitter + 1, size=(n, sensors)) if jitter else np.zeros((n, sensors), int)
    wp = level + jitter + (rng.integers(-jitter, jitter + 1, size=(n, sensors)) if jitter else 0)
    return ts, ep.astype(int), np.asarray(wp, dtype=int)


def add_leak(wp, ts, sensors, at, rise_h=3, height=40, decay_h=36):
    """Quick smooth rise to `height`, then exponential decay (like _leak_level, settle=0)."""
    elapsed = _hours_since(ts, at)
    level = np.where(
        elapsed < rise_h,
        height * _smooth(elapsed / rise_h),
        height * np.exp(-(elapsed - rise_h) / decay_h),
    )
    level = np.where(elapsed < 0, 0, level)
    for s in _cols(sensors):
        wp[:, s] += np.rint(level).astype(int)
    return wp


def add_step(wp, ts, sensors, at, height=30):
    mask = ts >= np.datetime64(at, "m")
    for s in _cols(sensors):
        wp[mask, s] += height
    return wp


def add_box(wp, ts, sensors, at, hours=20, height=200):
    elapsed = _hours_since(ts, at)
    mask = (elapsed >= 0) & (elapsed < hours)
    for s in _cols(sensors):
        wp[mask, s] += height
    return wp


def add_spike(wp, ts, sensor, at, height=150):
    wp[ts == np.datetime64(at, "m"), sensor] += height
    return wp


def add_gap(ts, ep, wp, at, hours=30):
    """Remove the rows in [at, at + hours). Returns (ts, ep, wp)."""
    elapsed = _hours_since(ts, at)
    keep = ~((elapsed >= 0) & (elapsed < hours))
    return ts[keep], ep[keep], wp[keep]


def add_daily_cycle(wp, ts, sensors, amplitude=40, start_hour=12, rise_h=8, decay_h=5, seed=None):
    """A day/night cycle like a sensor following the sun: every day from `start_hour` a smooth
    rise by `amplitude` over `rise_h` hours, then an exponential decay (`decay_h`) back over the
    night - each day an edge and a decay that look like a small leak. seed: the amplitude
    varies by +-20 % from day to day (weather)."""
    hours = _hours_since(ts, START)
    since = (hours - start_hour) % 24
    shape = np.where(since < rise_h, _smooth(since / rise_h), np.exp(-(since - rise_h) / decay_h))
    if seed is not None:
        day = np.floor((hours - start_hour) / 24).astype(int)
        factors = np.random.default_rng(seed).uniform(0.8, 1.2, size=day.max() - day.min() + 1)
        shape = shape * factors[day - day.min()]
    for s in _cols(sensors):
        wp[:, s] += np.rint(amplitude * shape).astype(int)
    return wp
