import time

import numpy as np
import pytest

from progeo.helper.measure_events import CLASSES, DETECTOR_VERSION, RATING_LEVELS, clean_ratings
from progeo.helper.measure_events.candidates import Edge, Group, find_edges, find_spikes, group_edges
from progeo.helper.measure_events.features import FEATURE_KEYS, event_features
from progeo.helper.measure_events.grid import noise_scale, resample, rolling_baseline
from progeo.helper.measure_events.params import DEFAULT_PARAMS
from progeo.tests.measure_events_synth import START, add_box, add_gap, add_leak, add_spike, add_step, flat


def day(n):
    return START + np.timedelta64(int(n * 24 * 60), "m")


def hours(n):
    return np.timedelta64(int(n * 60), "m")


def test_resample_takes_median_and_min_max_per_cell():
    ts = START + np.arange(60) * np.timedelta64(1, "m")
    values = np.full((60, 1), 10.0)
    values[7, 0] = 90
    grid = resample(ts, values, step_min=30, gap_hours=24)
    assert grid.med[0, 0] == 10 and grid.hi[0, 0] == 90 and grid.lo[0, 0] == 10
    assert grid.times[1] - grid.times[0] == np.timedelta64(30, "m")
    assert grid.med.dtype == np.float32


def test_resample_marks_gap_and_empty_cells():
    ts, ep, wp = add_gap(*flat(days=4, sensors=2), at=day(2), hours=30)
    grid = resample(ts, np.abs(wp - ep), 30, 24)
    assert grid.gap_before.sum() == 1
    assert np.isnan(grid.med[~grid.valid]).all()
    assert (~grid.valid).sum() == 60  # 30 h = 60 cells, grid runs through the gap
    assert len(grid.times) == 4 * 48


def test_resample_small_gap_is_no_gap():
    ts, ep, wp = add_gap(*flat(days=4, sensors=1), at=day(2), hours=10)
    grid = resample(ts, wp - ep, 30, 24)
    assert grid.gap_before.sum() == 0 and (~grid.valid).sum() > 0


def test_noise_floor_for_constant_and_integer_flicker():
    med = np.stack([np.full(200, 5.0), 5 + (np.arange(200) % 2)], axis=1)
    assert (noise_scale(med) >= 1.0).all()


def test_noise_scale_ignores_nan_and_tracks_noise():
    rng = np.random.default_rng(1)
    med = rng.normal(0, 10, size=(500, 1))
    med[100:110] = np.nan
    assert 8 < noise_scale(med)[0] < 40


def test_rolling_baseline_is_nanmedian_of_preceding_cells():
    med = np.arange(20, dtype=float)[:, None] * np.ones((1, 2))
    med[8, 0] = np.nan
    base = rolling_baseline(med, 10, 4)  # cells 6..9
    assert base[0] == np.nanmedian([6, 7, 9]) and base[1] == 7.5


def test_synth_helpers_shape_events():
    ts, ep, wp = flat(days=6, sensors=3)
    add_leak(wp, ts, [0, 1], at=day(2))
    add_step(wp, ts, 2, at=day(3), height=30)
    add_box(wp, ts, 0, at=day(4), hours=20, height=200)
    add_spike(wp, ts, 1, at=day(5), height=150)
    again = flat(days=6, sensors=3)
    assert np.array_equal(again[2], flat(days=6, sensors=3)[2])  # deterministic
    assert wp[ts == day(2) + hours(3), 0][0] - 10 >= 38
    assert wp[ts == day(5), 1][0] > 140
    assert wp[-1, 2] >= 38 and wp[ts == day(4) + hours(10), 0][0] > 200


def test_constants_and_defaults():
    assert CLASSES == ("leak", "step", "box", "spike", "overlay", "none")
    assert DETECTOR_VERSION == "rules-1"
    assert RATING_LEVELS == (0, 25, 50, 75, 100)
    assert DEFAULT_PARAMS["step_min"] == 30 and DEFAULT_PARAMS["window_after_cells"] == 336


def test_clean_ratings():
    assert clean_ratings({"leak": 75, "none": 0}) == {"leak": 75, "none": 0}
    for bad in ({}, {"x": 50}, {"leak": 60}):
        with pytest.raises(ValueError):
            clean_ratings(bad)


def run_until_features(ts, ep, wp, params=DEFAULT_PARAMS, **kwargs):
    """resample + edges + spikes + grouping + features; returns (groups, features of the first edge group)."""
    step, gap = params["step_min"], params["gap_hours"]
    diff = np.abs(np.asarray(wp, dtype=np.int32) - np.asarray(ep, dtype=np.int32))
    grid = resample(ts, diff, step, gap)
    ep_grid, wp_grid = resample(ts, ep, step, gap), resample(ts, wp, step, gap)
    noise = noise_scale(grid.med)
    groups = group_edges(find_edges(grid, noise, params), params)
    groups += group_edges(find_spikes(grid, noise, params), params, kind="spike")
    feats = [event_features(grid, ep_grid, wp_grid, g, noise, params, **kwargs) for g in groups]
    first = next((f for g, f in zip(groups, feats) if g.kind == "edge"), feats[0] if feats else None)
    return groups, first


def only(groups, kind):
    (group,) = [g for g in groups if g.kind == kind]
    return group


def test_simultaneous_leak_is_one_group_with_decay():
    ts, ep, wp = flat(days=20, sensors=10)
    add_leak(wp, ts, sensors=[2, 3, 4], at=day(8), height=40, decay_h=36)
    groups, feats = run_until_features(ts, ep, wp)
    g = only(groups, kind="edge")
    assert g.sensors == [2, 3, 4]
    assert feats["retain_5d"] < 0.3 and feats["decay_r2"] > 0.8 and feats["fall_sharpness"] < 0.3
    assert abs(g.onset - 8 * 48) <= 2 and feats["returned"] and feats["n_sensors"] == 3


def test_step_keeps_level():
    ts, ep, wp = flat(days=20, sensors=10)
    add_step(wp, ts, [1], at=day(8), height=30)
    groups, feats = run_until_features(ts, ep, wp)
    assert only(groups, kind="edge").sensors == [1]
    assert feats["retain_5d"] > 0.8 and not feats["returned"]
    assert feats["max_step_frac"] > 0.7 and feats["complete"]


def test_box_returns_sharply_and_only_wp_moves():
    ts, ep, wp = flat(days=20, sensors=10)
    add_box(wp, ts, [5], at=day(8), hours=20, height=200)
    groups, feats = run_until_features(ts, ep, wp)
    assert only(groups, kind="edge").sensors == [5]
    assert feats["returned"] and feats["fall_sharpness"] > 0.7 and feats["ep_share"] < 0.1
    assert 38 <= feats["duration_cells"] <= 42


def test_spike_found_once_per_sensor_and_day():
    ts, ep, wp = flat(days=10, sensors=4)
    add_spike(wp, ts, 0, at=day(5))
    add_spike(wp, ts, 0, at=day(5) + hours(3))
    groups, feats = run_until_features(ts, ep, wp)
    assert len([g for g in groups if g.kind == "spike"]) == 1
    assert [g for g in groups if g.kind == "edge"] == []
    assert feats["duration_cells"] <= 2 and feats["returned"]


def test_spike_group_uses_each_sensors_own_spike_cell():
    ts, ep, wp = flat(days=10, sensors=4)
    add_spike(wp, ts, 0, at=day(5))
    add_spike(wp, ts, 1, at=day(5) + hours(1.5))  # 3 cells later, same group
    groups, feats = run_until_features(ts, ep, wp)
    g = only(groups, kind="spike")
    assert g.sensors == [0, 1] and g.cells == [5 * 48, 5 * 48 + 3]
    assert feats["rise_height"] > 140 and feats["max_step_frac"] > 0.9 and feats["fall_sharpness"] > 0.9


def test_spike_in_minute_data_is_found_via_cell_max():
    ts, ep, wp = flat(days=4, sensors=2, step_min=1)
    add_spike(wp, ts, 1, at=day(2) + hours(5))
    groups, _ = run_until_features(ts, ep, wp)
    assert [(g.kind, g.sensors) for g in groups] == [("spike", [1])]


def test_leak_rise_in_minute_data_is_no_spike():
    ts, ep, wp = flat(days=20, sensors=6, step_min=1)
    add_leak(wp, ts, [1, 2], at=day(8))
    groups, feats = run_until_features(ts, ep, wp)
    assert [(g.kind, g.sensors) for g in groups] == [("edge", [1, 2])]
    assert feats["retain_5d"] < 0.3 and feats["decay_r2"] > 0.8


def test_no_edge_across_gap():
    ts, ep, wp = flat(days=12, sensors=3)
    wp[ts >= day(6)] += 25
    ts, ep, wp = add_gap(ts, ep, wp, at=day(6) - hours(10), hours=30)
    groups, _ = run_until_features(ts, ep, wp)
    assert [g for g in groups if g.kind == "edge"] == []


def test_flat_noise_yields_no_events():
    groups, _ = run_until_features(*flat(days=60, sensors=50, jitter=1))
    assert groups == []


def test_group_edges_falling_edges_found_no_group():
    edges = [Edge(1, 102, 1, 9.0), Edge(0, 100, 1, 9.0), Edge(3, 101, -1, 9.0), Edge(2, 110, 1, 9.0),
             Edge(0, 103, 1, 5.0)]
    groups = group_edges(edges, DEFAULT_PARAMS)
    assert [(g.onset, g.sensors, g.kind) for g in groups] == [(100, [0, 1], "edge"), (110, [2], "edge")]


def test_feature_keys_and_surroundings():
    ts, ep, wp = flat(days=20, sensors=6)
    add_leak(wp, ts, sensors=[0, 1], at=day(8))
    positions = np.array([[0, 0], [3, 4], [9, 9], [np.nan, np.nan], [1, 1], [2, 2]], dtype=float)
    rain = np.array([8 * 48 - 10])  # rain 5 h before the onset
    _, feats = run_until_features(ts, ep, wp, rain_cells=rain, positions=positions)
    assert set(feats) == set(FEATURE_KEYS)
    assert feats["spatial_spread"] == 5.0 and feats["rain_48h"] is True
    assert feats["gap_before"] is False and feats["saturated"] is False
    assert feats["sensor_fraction"] == 2 / 6 and feats["onset_spread_h"] <= 1


def test_many_sensors_irregular_six_minute_data_is_fast():
    ts, ep, wp = flat(days=100, sensors=446, step_min=6)  # ~24k rows
    rng = np.random.default_rng(3)
    ts = ts + rng.integers(-2, 3, size=len(ts)).astype("timedelta64[m]")
    ep, wp = ep.astype(np.int16), wp.astype(np.int16)
    t = time.perf_counter()
    run_until_features(ts, ep, wp)
    assert time.perf_counter() - t < 60
