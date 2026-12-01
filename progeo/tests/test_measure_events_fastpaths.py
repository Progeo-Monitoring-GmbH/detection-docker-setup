"""The fast paths of the measure_events scan give the very numbers of the plain ones: the
vectorised cell statistics and sliding medians (sorting networks), the lazily computed EP/WP
grids, the pre-checks of the corrupt-data flags, the binary COPY reading the windows of a
scan, and the pipeline the scan runs its windows through."""

import itertools
import math
import threading
import warnings
from datetime import datetime, timedelta

import numpy as np
import pytest
from numpy.lib.stride_tricks import sliding_window_view

from progeo.helper.measure_events import features as features_module
from progeo.helper.measure_events import quality, scan, store
from progeo.helper.measure_events.candidates import (
    Edge,
    EdgeTable,
    Group,
    _refine_onsets,
    daily_recurrence,
    window_nanmedian,
)
from progeo.helper.measure_events.features import _median, event_features
from progeo.helper.measure_events.grid import NETWORK_MAX, LazyGrid, _network, column_nanmedian, resample
from progeo.helper.measure_events.params import DEFAULT_PARAMS
from progeo.helper.measure_events.pipeline import scan_windows
from progeo.tests.factories import make_account, make_device, make_location
from progeo.v1.models import ProgeoMeasurement

DB = "default"
PROJECT = 990612


def noisy(rows, sensors, dtype, seed, nan_share=0.1):
    rng = np.random.default_rng(seed)
    values = rng.normal(50, 20, (rows, sensors)).astype(dtype)
    values[rng.random(values.shape) < nan_share] = np.nan
    values[rows // 3:rows // 3 + 30, 0] = np.nan  # a sensor without data for a while
    return values


# ---------------------------------------------------------------------------- medians

@pytest.mark.parametrize("lanes", range(1, NETWORK_MAX + 1))
def test_sorting_networks_sort_every_input(lanes):
    # 0-1 principle: a comparator network sorting every 0/1 input sorts every input
    values = np.array(list(itertools.product((0, 1), repeat=lanes)), dtype=np.int8).T.copy()
    for i, j in _network(lanes):
        low = np.minimum(values[i], values[j])
        values[j] = np.maximum(values[i], values[j])
        values[i] = low
    assert (np.diff(values, axis=0) >= 0).all()


@pytest.mark.parametrize("dtype", [np.float32, np.float64])
def test_resample_gives_nanmedian_min_max_of_every_cell(dtype):
    rng = np.random.default_rng(3)
    sizes = rng.integers(1, 2 * NETWORK_MAX, 400)  # also cells with more rows than a network sorts
    minutes = np.concatenate([cell * 30 + np.sort(rng.choice(30, size, replace=size > 30))
                              for cell, size in enumerate(sizes)])
    ts = np.datetime64("2026-03-01T00:00", "m") + minutes.astype("timedelta64[m]")
    values = noisy(len(ts), 7, dtype, seed=4)
    values[:sizes[0], 1] = np.nan  # a cell without any value of a sensor
    grid = resample(ts, values, 30, 24)
    cell = (minutes // 30)
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)
        for c in range(len(sizes)):
            rows = values[cell == c]
            expected = [np.nanmedian(rows, axis=0), np.nanmin(rows, axis=0), np.nanmax(rows, axis=0)]
            for got, want in zip((grid.med[c], grid.lo[c], grid.hi[c]), expected, strict=True):
                assert np.array_equal(got, want.astype(np.float32), equal_nan=True)


@pytest.mark.parametrize("width", [1, 2, 6, 13, 15, NETWORK_MAX + 1])
@pytest.mark.parametrize("dtype", [np.float32, np.float64])
def test_window_nanmedian_is_the_nanmedian_of_every_window(width, dtype):
    values = noisy(300, 5, dtype, seed=width)
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)
        expected = np.nanmedian(sliding_window_view(values, width, axis=0), axis=-1).astype(np.float32)
    assert np.array_equal(window_nanmedian(values, width), expected, equal_nan=True)


def test_lazy_grid_computes_the_cells_asked_for_as_resample_does():
    rng = np.random.default_rng(5)
    minutes = np.sort(rng.choice(30 * 500, 3000, replace=False))
    ts = np.datetime64("2026-03-01T00:00", "m") + minutes.astype("timedelta64[m]")
    values = noisy(len(ts), 6, np.float32, seed=6)
    plain, lazy = resample(ts, values, 30, 24), LazyGrid(ts, values, 30, 24)
    assert np.array_equal(lazy.times, plain.times) and np.array_equal(lazy.valid, plain.valid)
    assert np.array_equal(lazy.gap_before, plain.gap_before)
    assert np.array_equal(lazy.med[100:250], plain.med[100:250], equal_nan=True)
    assert lazy.hi[7, 3] == plain.hi[7, 3] and lazy.lo[-1, 2] == plain.lo[-1, 2]
    assert not lazy._done[300:400].any()  # not asked for: not computed
    for name in ("med", "lo", "hi"):
        assert np.array_equal(np.asarray(getattr(lazy, name)), getattr(plain, name), equal_nan=True)


# ---------------------------------------------------------------------------- corrupt-data flags

def stuck_series(gap=False):
    """5-min rows of 6 sensors moving every row; sensor 2 stuck high for 30 h, sensor 4 for 10 h."""
    rng = np.random.default_rng(8)
    rows = 12 * 24 * 6
    minutes = np.arange(rows) * 5
    if gap:  # 14 h without any row
        minutes[rows // 2:] += 14 * 60
    ts = np.datetime64("2026-03-01T00:00", "m") + minutes.astype("timedelta64[m]")
    ep = rng.integers(0, 40, (rows, 6)).astype(np.float32)
    wp = ep + rng.integers(30, 90, (rows, 6)).astype(np.float32)
    ep[600:600 + 12 * 30, 2], wp[600:600 + 12 * 30, 2] = 20, 300
    ep[1200:1200 + 12 * 10, 4], wp[1200:1200 + 12 * 10, 4] = 20, 300
    return ts, ep, wp


@pytest.mark.parametrize("gap", [False, True])
def test_frozen_flags_unchanged_by_the_pre_check(monkeypatch, gap):
    ts, ep, wp = stuck_series(gap)
    hours = (ts - ts[0]) / np.timedelta64(1, "h")
    candidates = quality._may_freeze(hours, ep, wp, DEFAULT_PARAMS["frozen_hours"])
    assert 2 in candidates and (sorted(candidates) == list(range(6)) if gap else 4 not in candidates)
    args = (ts, ep, wp, ts[0], len(ts), DEFAULT_PARAMS, np.full(6, 25.0), 6)
    flags = quality.raw_quality(*args).flags["frozen"]
    monkeypatch.setattr(quality, "_may_freeze", lambda hours, ep, wp, min_hours: list(range(ep.shape[1])))
    assert flags[:, 2].any() and np.array_equal(flags, quality.raw_quality(*args).flags["frozen"])


def test_identical_flags_the_same_in_float32_and_float64():
    rng = np.random.default_rng(9)
    ep = rng.integers(0, 400, (3000, 12)).astype(np.float32)
    wp = (ep + rng.integers(0, 300, ep.shape)).astype(np.float32)
    ep[rng.random(ep.shape) < 0.02] = np.nan
    for row in (500, 1700, 2900):  # one pair copied onto most sensors
        ep[row, 1:10], wp[row, 1:10] = 500, 900
    floor = rng.uniform(10, 30, 12)
    assert quality._small_integers(ep) and not quality._small_integers(ep.astype(np.float64))
    fast = quality._identical(ep, wp, floor, DEFAULT_PARAMS)
    assert fast[[500, 1700, 2900]].any(axis=1).all()
    assert np.array_equal(fast, quality._identical(ep.astype(np.float64), wp.astype(np.float64), floor,
                                                   DEFAULT_PARAMS))


# ---------------------------------------------------------------------------- reading the windows

@pytest.fixture
def location():
    return make_location(make_account(), project_id=PROJECT)


def write_rows(device, rows):
    ProgeoMeasurement.objects.using(DB).bulk_create([
        ProgeoMeasurement(device=device, raw_data={}, last_fetched=at, eigenpotenzial=ep, wirkpotenzial=wp)
        for at, ep, wp in rows
    ], batch_size=2000)


def three_months(irregular):
    """Hourly rows from August to October (across the end of summer time); irregular: also
    shorter and longer rows, NULL elements and rows without values."""
    rng = np.random.default_rng(10)
    rows, at = [], datetime(2026, 8, 1)
    while at < datetime(2026, 10, 31):
        ep = [int(v) for v in rng.integers(0, 200, 4)]
        wp = [int(v) + 50 for v in ep]
        rows.append((at, ep, wp))
        at += timedelta(hours=1)
    if irregular:
        rows[100] = (rows[100][0], rows[100][1][:2], rows[100][2][:3])
        rows[900] = (rows[900][0], rows[900][1] + [7], rows[900][2] + [70])
        rows[1500] = (rows[1500][0], [1, None, 3, 4], [None, 60, 61, 62])
        rows[1600] = (rows[1600][0], [], [])
        rows[1700] = (rows[1700][0], None, [5, 5, 5, 5])
    return rows


@pytest.mark.parametrize("irregular", [False, True])
def test_series_windows_read_what_load_device_series_reads(location, irregular, monkeypatch):
    device = make_device(location, sensor_count=4)
    write_rows(device, three_months(irregular))
    copied = []
    original = store._copy_rows
    monkeypatch.setattr(store, "_copy_rows", lambda *args: copied.append(1) or original(*args))
    series = store.SeriesWindows(DB, device)
    first, last = store.data_span(DB, device, None, None)
    windows = scan_windows(first, last)
    assert len(windows) == 3
    for window in windows:
        got = series.load(window.load_from, window.load_to)
        want = store.load_device_series(DB, device, window.load_from, window.load_to, lead_days=0)
        for a, b in zip(got, want, strict=True):
            assert a.dtype == b.dtype and a.shape == b.shape and np.array_equal(a, b, equal_nan=True)
    assert len(copied) == 3  # one COPY per window: the first whole, then the rows after the window before


def test_series_windows_read_the_orm_way_without_copy(location, monkeypatch):
    device = make_device(location, sensor_count=4)
    write_rows(device, three_months(True))
    monkeypatch.setattr(store, "_copy_rows", lambda rows, width: None)  # e.g. another driver
    window = scan_windows(datetime(2026, 9, 1), datetime(2026, 9, 2))[0]
    got = store.SeriesWindows(DB, device).load(window.load_from, window.load_to)
    want = store.load_device_series(DB, device, window.load_from, window.load_to, lead_days=0)
    assert all(np.array_equal(a, b, equal_nan=True) for a, b in zip(got, want, strict=True))


# ---------------------------------------------------------------------------- the pipeline

class _Connection:
    in_atomic_block = False


class _Connections:
    """Stand-in for django.db.connections outside a transaction: records the threads closing."""

    def __init__(self):
        self.closed = set()

    def __getitem__(self, alias):
        return _Connection()

    def close_all(self):
        self.closed.add(threading.get_ident())


def test_pipelined_runs_the_stages_in_worker_threads_in_order(monkeypatch):
    connections = _Connections()
    monkeypatch.setattr(scan, "connections", connections)
    seen = []

    def read(window):
        seen.append(("read", window, threading.get_ident()))
        return window * 10

    def prepare(value):
        seen.append(("prepare", value, threading.get_ident()))
        return value + 1

    results = list(scan._pipelined("db", range(6), (read, prepare)))
    assert results == [(n, n * 10 + 1) for n in range(6)]
    main = threading.get_ident()
    assert [w for step, w, _ in seen if step == "read"] == list(range(6))
    assert all(thread != main for _, _, thread in seen)
    assert len({thread for step, _, thread in seen if step == "read"}) == 1  # one thread per stage
    assert len(connections.closed) == 2  # each worker closed its connections


def test_pipelined_passes_a_stage_error_on(monkeypatch):
    connections = _Connections()
    monkeypatch.setattr(scan, "connections", connections)

    def read(window):
        if window == 2:
            raise RuntimeError("database gone")
        return window

    out = []
    with pytest.raises(RuntimeError, match="database gone"):
        for _window, value in scan._pipelined("db", range(5), (read, lambda value: value)):
            out.append(value)
    assert out == [0, 1] and len(connections.closed) == 2


# ---------------------------------------------------------------------------- the event loop

@pytest.mark.parametrize("rows", [1, 2, 7, 144, 700])  # numpy's masked path below 600 rows, per column above
@pytest.mark.parametrize("dtype", [np.float32, np.float64])
def test_column_nanmedian_is_numpys_nanmedian(rows, dtype):
    values = noisy(rows, 9, dtype, seed=rows, nan_share=0.3)
    values[:, 4] = np.nan  # a column without any value
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)
        expected = np.nanmedian(values, axis=0)
    got = column_nanmedian(values)
    assert got.dtype == expected.dtype and np.array_equal(got, expected, equal_nan=True)


def test_median_is_numpys_median():
    rng = np.random.default_rng(11)
    for size in range(1, 40):
        values = rng.normal(0, 1e3, size)
        assert _median(values) == float(np.median(values))


def reference_fractions(flags, valid, sensors, cells, stop):
    """quality._fractions before it was cumulated: a slice and a mean per sensor."""
    out = np.zeros(len(sensors))
    for i, (s, cell) in enumerate(zip(sensors, cells, strict=True)):
        first = max(int(cell), 0)
        last = max(int(stop), first)
        held = valid[first:last + 1]
        if held.any():
            out[i] = float(flags[first:last + 1, s][held].mean())
    return out


def test_quality_fractions_are_the_slice_means():
    rng = np.random.default_rng(12)
    flags = {kind: rng.random((300, 8)) < 0.2 for kind in quality.KINDS}
    valid = rng.random(300) < 0.8
    q = quality.Quality(flags, valid)
    for sensors, cells, stop in (([0, 3, 7], [5, 40, 299], 120), ([1, 2], [-3, 310], 400), ([4], [250], 10)):
        for kind in (*quality.KINDS, "bad"):
            want = reference_fractions(q.bad if kind == "bad" else flags[kind], valid, sensors, cells, stop)
            assert np.array_equal(q.fractions(kind, sensors, cells, stop), want)


def reference_recurrence(group, edges, params):
    """candidates.daily_recurrence before it took an EdgeTable: a Python walk over the edges."""
    cells_per_day = round(24 * 60 / params["step_min"])
    tolerance = round(params["recurrence_tol_h"] * 60 / params["step_min"])
    ratio = float(params["recurrence_ratio"])
    before = int(params["window_before_cells"]) // cells_per_day
    after = int(params["window_after_cells"]) // cells_per_day
    own = {}
    for edge in edges:
        if edge.sensor in group.sensors and group.cells[group.sensors.index(edge.sensor)] == edge.cell:
            own[edge.sensor] = max(own.get(edge.sensor, 0.0), edge.height)
    daily, control = set(), set()
    for edge in edges:
        height = own.get(edge.sensor)
        if not height or not height / ratio <= edge.height <= height * ratio:
            continue
        offset = edge.cell - group.onset
        k = round(offset / cells_per_day)
        if k and -before <= k <= after and abs(offset - k * cells_per_day) <= tolerance:
            daily.add(k)
        m = math.floor(offset / cells_per_day)
        if -before <= m < after and abs(offset - (m + 0.5) * cells_per_day) <= tolerance:
            control.add(m)
    return float(max(len(daily) - len(control), 0))


def test_daily_recurrence_is_the_walk_over_the_edges():
    rng = np.random.default_rng(13)
    edges = [Edge(int(s), int(c), 1, float(h)) for s, c, h in zip(
        rng.integers(0, 12, 3000), rng.integers(0, 4000, 3000), rng.uniform(3, 60, 3000), strict=True)]
    edges += [Edge(2, 1000 + 48 * k, 1, 20.0) for k in range(-3, 8)]  # recurring every day at its hour
    table = EdgeTable.of(edges)
    groups = [Group(1000, [2, 5], "edge", [1000, 1003])]
    groups += [Group(int(c), sorted(rng.choice(12, 4, replace=False).tolist()), "edge", [int(c)] * 4)
               for c in rng.integers(0, 4000, 60)]
    results = [daily_recurrence(group, edges, DEFAULT_PARAMS, table) for group in groups]
    assert results == [reference_recurrence(group, edges, DEFAULT_PARAMS) for group in groups]
    assert results[0] >= 2 and daily_recurrence(groups[0], [], DEFAULT_PARAMS) == 0.0


def test_event_features_with_a_memo_are_those_without():
    ts, ep, wp = (np.asarray(a) for a in stuck_series())
    d = np.abs(wp - ep)
    raw = resample(ts, d, 30, 24)
    ep_grid, wp_grid = resample(ts, ep, 30, 24), resample(ts, wp, 30, 24)
    noise = np.ones(6)
    memo = {}
    groups = [Group(100, [0, 1, 2], "edge", [100, 101, 100]), Group(100, [0, 1, 2, 3, 4], "edge", [100, 101, 100, 102, 103]),
              Group(150, [1, 5], "spike", [150, 152]), Group(150, [5], "spike", [152])]
    for group in groups:
        plain = event_features(raw, ep_grid, wp_grid, group, noise, DEFAULT_PARAMS, raw=raw)
        remembered = event_features(raw, ep_grid, wp_grid, group, noise, DEFAULT_PARAMS, raw=raw, memo=memo)
        assert plain.keys() == remembered.keys()
        assert all(plain[k] == remembered[k] or (plain[k] != plain[k] and remembered[k] != remembered[k])
                   for k in plain)


# ---------------------------------------------------------------------------- features of many sensors at once
# The per-sensor features as they were computed one sensor at a time - the reference of _sensors_features.

def _ref_first(mask):
    hits = np.flatnonzero(mask)
    return int(hits[0]) if len(hits) else None


def _ref_first_return(after, level):
    valid = np.flatnonzero(~np.isnan(after))
    below = after[valid] < level
    j = _ref_first(below[:-1] & below[1:])
    return None if j is None else int(valid[j])


def _ref_sensor_features(rel, onset, peak_cells, cells_per_day, step_h, noise, params, horizon=None):
    nan = float("nan")
    n = len(rel)
    out = dict.fromkeys(features_module._MEDIAN_KEYS, nan)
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
    t10, t90 = _ref_first(rise >= 0.1 * height), _ref_first(rise >= 0.9 * height)
    if t10 is not None and t90 is not None:
        out["rise_time_h"] = (t90 - t10) * step_h
    steps = np.diff(rel[max(onset - 1, 0):peak + 1])
    if len(steps) and not np.isnan(steps).all():
        out["max_step_frac"] = float(np.nanmax(steps)) / height
    half = round(features_module.RETAIN_HALF_WINDOW_MIN / (step_h * 60))
    for days in features_module.RETAIN_DAYS:
        center = peak + days * cells_per_day
        if center < n:
            out[f"retain_{days}d"] = features_module._nanmedian(rel[max(center - half, 0):center + half + 1]) / height
    j = _ref_first_return(rel[peak + 1:horizon], params["return_frac"] * height)
    if j is not None:
        out["end"] = peak + 1 + j
    half = _ref_first(rel[onset:peak + 1] >= 0.5 * height)
    if half is not None:
        back = _ref_first_return(rel[onset + half + 1:horizon], params["return_frac"] * height)
        if back is not None:
            out["return_h"] = (half + 1 + back) * step_h
    stop = out["end"] if out["end"] is not None else min(peak + features_module.DECAY_DAYS * cells_per_day, n - 1)
    drops = -np.diff(rel[peak:stop + 1])
    if len(drops) and not np.isnan(drops).all():
        out["fall_sharpness"] = float(np.nanmax(drops)) / height
    out["decay_r2"], out["decay_tau_h"], out["roughness"] = features_module._decay(
        rel[peak + 1:stop + 1], np.arange(peak + 1, stop + 1), height, step_h)
    return out


def _same(a, b):
    return a == b or (isinstance(a, float) and isinstance(b, float) and math.isnan(a) and math.isnan(b))


@pytest.mark.parametrize("seed", range(6))
def test_sensors_features_are_the_features_sensor_by_sensor(seed):
    """Leaks, steps and noise of many heights, gaps, sensors without values, flat and falling
    ones, spikes with their own start cells, the series' end within reach."""
    rng = np.random.default_rng(seed)
    n, k, cells_per_day, step_h = 900, 40, 48, 0.5
    t = np.arange(n)[:, None]
    onset = 200 + seed * 3
    rise = rng.integers(0, 6, k)
    height = rng.uniform(-5, 60, k)
    decay = rng.uniform(5, 200, k)
    rel = np.where(t < onset + rise, 0.0, height * np.exp(-np.maximum(t - onset - rise, 0) / decay))
    rel = rel + rng.normal(0, rng.uniform(0.1, 3, k), (n, k))
    rel[rng.random((n, k)) < 0.05] = np.nan
    rel[:, 3] = np.nan  # no value at all
    rel[onset:onset + 100, 4] = np.nan  # nothing in the peak window
    rel[:, 5] = 0.0  # flat: a peak without height
    rel[:, 6] = -np.abs(rel[:, 6])  # falling only
    starts = np.full(k, onset)
    starts[7:12] = onset + rng.integers(0, 4, 5)  # spikes: their own cells
    noise = rng.uniform(0.5, 3, k)
    for peak_cells, horizon in ((96, min(onset + 336, n)), (1, min(onset + 336, n)), (96, n)):
        lo = onset - 6
        hi = n if seed % 2 else min(n, max(int(starts.max()) + peak_cells + 5 * cells_per_day + 7, horizon))
        got = features_module._sensors_features(rel[lo:hi], lo, n, starts, peak_cells, cells_per_day, step_h,
                                                 noise, DEFAULT_PARAMS, horizon)
        for c in range(k):
            want = _ref_sensor_features(rel[:, c], int(starts[c]), peak_cells, cells_per_day, step_h,
                                        float(noise[c]), DEFAULT_PARAMS, horizon)
            assert got[c].keys() == want.keys()
            assert all(_same(got[c][key], want[key]) for key in want), (c, peak_cells, [
                (key, got[c][key], want[key]) for key in want if not _same(got[c][key], want[key])])


def _ref_refine_onset(column, k, before, height, direction, noise, e):
    lo, hi = max(k - e, 0), min(k + e, len(column))
    moved = direction * (column[lo:hi] - before)
    crossed = np.flatnonzero(moved > 0.5 * height)
    if len(crossed) == 0:
        return k
    j = lo + int(crossed[0])
    floor = max(2 * noise, 0.1 * height)
    while j - 1 >= lo and direction * (column[j - 1] - before) > floor:
        j -= 1
    return j


def test_refined_onsets_are_those_step_by_step():
    rng = np.random.default_rng(14)
    med = np.cumsum(rng.normal(0, 2, (400, 30)), axis=0).astype(np.float32)
    med[rng.random(med.shape) < 0.05] = np.nan
    e, count = 6, 3000
    ks = rng.integers(0, 400, count)
    sensors = rng.integers(0, 30, count)
    befores = med[np.clip(ks - e, 0, 399), sensors] + rng.normal(0, 1, count).astype(np.float32)
    heights = np.abs(rng.normal(8, 6, count)).astype(np.float32)
    directions = rng.choice([-1, 1], count)
    noise = rng.uniform(0.2, 4, 30)
    # as find_edges calls it: float32 heights
    lowest, tenth = 2 * noise[sensors], 0.1 * heights
    got = _refine_onsets(med, ks, sensors, befores, directions, (0.5 * heights).astype(np.float64),
                         np.where(tenth > lowest, tenth, lowest), e)
    want = [_ref_refine_onset(med[:, s], int(k), b, h, int(d), noise[s], e)
            for k, s, b, h, d in zip(ks, sensors, befores, heights, directions, strict=True)]
    assert got.tolist() == want
    # as recruit_members calls it: Python-float heights, rising
    floats = heights.astype(np.float64)
    lowest, tenth = 2 * noise[sensors], 0.1 * floats
    got = _refine_onsets(med, ks, sensors, befores, np.ones(count, dtype=np.int64),
                         (0.5 * floats).astype(np.float32).astype(np.float64),
                         np.where(tenth > lowest, tenth.astype(np.float32).astype(np.float64), lowest), e)
    want = [_ref_refine_onset(med[:, s], int(k), b, float(h), 1, noise[s], e)
            for k, s, b, h in zip(ks, sensors, befores, floats, strict=True)]
    assert got.tolist() == want
