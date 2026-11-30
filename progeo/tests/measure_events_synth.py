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
    """Flat series: ep = 0 (+ jitter), wp = level (+ jitter). Returns (ts, ep, wp)."""
    rng = np.random.default_rng(seed)
    n = int(days * 24 * 60 // step_min)
    ts = START + np.arange(n) * np.timedelta64(step_min, "m")
    ep = rng.integers(-jitter, jitter + 1, size=(n, sensors)) if jitter else np.zeros((n, sensors), int)
    wp = level + (rng.integers(-jitter, jitter + 1, size=(n, sensors)) if jitter else 0)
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
