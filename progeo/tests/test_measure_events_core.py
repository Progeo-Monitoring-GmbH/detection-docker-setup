import time
from datetime import datetime

import numpy as np
import pytest

from progeo.helper.measure_events import CLASSES, DETECTOR_VERSION, RATING_LEVELS, clean_ratings, detect
from progeo.helper.measure_events.candidates import Edge, find_edges, find_spikes, group_edges
from progeo.helper.measure_events.climate import (
    CLIMATE_KEYS,
    DEVICE_KEYS,
    OUTDOOR_KEYS,
    climate_features,
    detrend,
    dew_point,
    on_grid,
    plausible,
)
from progeo.helper.measure_events.features import FEATURE_KEYS, event_features
from progeo.helper.measure_events.grid import anchored_medians, noise_scale, resample, rolling_baseline, window_start
from progeo.helper.measure_events.params import DEFAULT_PARAMS
from progeo.helper.measure_events.window import climate_window, event_window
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
    ts, _ep, wp = flat(days=6, sensors=3)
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
    assert DETECTOR_VERSION == "rules-3"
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
    first = next((f for g, f in zip(groups, feats, strict=True) if g.kind == "edge"), feats[0] if feats else None)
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


def detect_one(ts, ep, wp, **kwargs):
    events = detect(ts, ep, wp, **kwargs)
    assert len(events) == 1, [(e.predicted, e.pair_indices, e.onset_at) for e in events]
    return events[0]


@pytest.mark.parametrize("build, expected", [
    (lambda w, t: add_leak(w, t, [2, 3, 4], day(8)), "leak"),
    (lambda w, t: add_step(w, t, [1, 2], day(8)), "step"),
    (lambda w, t: add_box(w, t, [5, 6, 7], day(8)), "box"),
    (lambda w, t: add_spike(w, t, 3, day(8)), "spike"),
])
def test_detect_ranks_expected_class_first(build, expected):
    ts, ep, wp = flat(days=20, sensors=10)
    build(wp, ts)
    event = detect_one(ts, ep, wp)
    assert event.predicted == expected
    assert set(event.scores) == set(CLASSES)
    assert all(0 <= value <= 1 for value in event.scores.values())
    assert max(event.scores, key=event.scores.get) == expected


def test_detected_event_fields():
    from datetime import datetime

    ts, ep, wp = flat(days=20, sensors=10)
    add_box(wp, ts, [5, 6, 7], at=day(8), hours=20, height=200)
    event = detect_one(ts, ep, wp)
    assert event.pair_indices == [5, 6, 7]
    assert event.onset_at == datetime(2026, 1, 9) and event.onset_at.tzinfo is None
    assert event.peak_at >= event.onset_at and event.end_at is not None
    assert 19 <= (event.end_at - event.onset_at).total_seconds() / 3600 <= 21
    assert 3 * 190 <= event.magnitude <= 3 * 210
    assert event.complete and set(event.features) == set(FEATURE_KEYS)


def test_detect_rain_starts_reach_the_features():
    from datetime import datetime

    ts, ep, wp = flat(days=20, sensors=10)
    add_leak(wp, ts, [2, 3, 4], at=day(8))
    rain = [datetime(2026, 1, 8, 18), datetime(2026, 1, 2)]  # 6 h before the onset, and long before
    assert detect_one(ts, ep, wp, rain_starts=rain).features["rain_48h"] is True
    assert detect_one(ts, ep, wp, rain_starts=[datetime(2026, 1, 2)]).features["rain_48h"] is False
    assert np.isnan(detect_one(ts, ep, wp).features["rain_48h"])  # unknown without rain data


def test_detect_rain_before_data_start_counts():
    from datetime import datetime

    ts, ep, wp = flat(days=10, sensors=4)
    add_step(wp, ts, [1], at=START + hours(20))
    event = detect_one(ts, ep, wp, rain_starts=[datetime(2025, 12, 31, 14)])  # 10 h before the first measurement
    assert event.onset_at == datetime(2026, 1, 1, 20) and event.features["rain_48h"] is True


def test_detect_drops_events_below_min_height():
    ts, ep, wp = flat(days=20, sensors=10)
    add_leak(wp, ts, [2, 3, 4], at=day(8))
    for k in range(20):
        add_box(wp, ts, [2, 3, 4], at=day(8) + hours(4 + 6 * k), hours=3, height=8)
    for event in detect(ts, ep, wp):
        assert event.features["rise_height"] >= DEFAULT_PARAMS["min_height"]
        assert event.features["rise_snr"] >= DEFAULT_PARAMS["k_noise"]
    assert detect(ts, ep, wp, params={"min_height": 1000.0}) == []


def test_detect_does_not_mutate_default_params():
    from progeo.helper.measure_events import DEFAULT_PARAMS as exported

    before = dict(DEFAULT_PARAMS)
    ts, ep, wp = flat(days=20, sensors=4)
    add_step(wp, ts, [1], at=day(8))
    detect_one(ts, ep, wp, params={"min_height": 4.0})
    assert before == DEFAULT_PARAMS and exported is DEFAULT_PARAMS


def test_overlay_scores_higher_than_clean_leak():
    # leak + periodic box noise (3 h on, 3 h off) on the same sensors
    ts, ep, wp = flat(days=20, sensors=10)
    add_leak(wp, ts, [2, 3, 4], at=day(8))
    clean = detect_one(ts, ep, wp)
    for k in range(20):
        add_box(wp, ts, [2, 3, 4], at=day(8) + hours(4 + 6 * k), hours=3, height=8)
    noisy = detect_one(ts, ep, wp)  # no extra sub-min_height events from the box noise
    assert noisy.pair_indices == [2, 3, 4] and noisy.onset_at == clean.onset_at
    assert noisy.scores["overlay"] > clean.scores["overlay"]


@pytest.mark.parametrize("build", [
    lambda w, t: add_leak(w, t, [2, 3], day(8)),
    lambda w, t: add_step(w, t, [1], day(8)),
])
def test_leak_and_step_same_in_minute_and_half_hour_data(build):
    predicted = []
    for step_min in (1, 30):
        ts, ep, wp = flat(days=20, sensors=6, step_min=step_min)
        build(wp, ts)
        predicted.append(detect_one(ts, ep, wp).predicted)
    assert predicted[0] == predicted[1] and predicted[0] in ("leak", "step")


def test_leak_near_data_end_is_incomplete_and_capped():
    ts, ep, wp = flat(days=10, sensors=6)
    add_leak(wp, ts, [1, 2], at=day(9))
    event = detect_one(ts, ep, wp)
    assert not event.complete and max(event.scores[c] for c in ("leak", "step", "box", "overlay")) <= 0.5


def test_score_handles_nan_features():
    from progeo.helper.measure_events.scoring import score

    nan = float("nan")
    feats = dict.fromkeys(FEATURE_KEYS, nan)
    feats.update(duration_cells=10, returned=False, complete=True)
    scores = score(feats, "edge")
    assert set(scores) == set(CLASSES)
    assert all(0 <= value <= 1 for value in scores.values())
    assert score(feats, "spike")["spike"] == 1.0 and score(feats, "spike")["none"] == 0.0


def test_window_shape_and_onset_alignment():
    ts, ep, wp = flat(days=20, sensors=6)
    add_step(wp, ts, [2], at=day(8), height=30)
    x, mask, mean = event_window(ts, ep, wp, day(8).astype(datetime), [2])
    assert x.shape == (1, 3, 480) and mask.shape == (1, 480) and mean.shape == (480,)
    assert x.dtype == np.float32 and mean.dtype == np.float32
    assert abs(x[0, 2, 140]) < 3 and x[0, 2, 150] > 10
    assert mask.all()


def test_window_masks_missing_data_at_series_end():
    ts, ep, wp = flat(days=20, sensors=6)
    x, mask, _ = event_window(ts, ep, wp, ts[-1].astype(datetime), [0])
    assert mask[0, :145].all() and not mask[0, 150:].any()
    assert np.isnan(x[0, :, 150:]).all()


def test_window_aligns_to_onset_cell_independent_of_series_start():
    ts, ep, wp = flat(days=20, sensors=3)
    add_step(wp, ts, [1], at=day(8) + hours(0.5), height=30)
    x, _, _ = event_window(ts[7:], ep[7:], wp[7:], day(8) + hours(0.5), [1])  # series starts off-grid start
    assert x[0, 2, 143] < 3 and x[0, 2, 145] > 10


@pytest.mark.parametrize("offset_min", [0, 7])
def test_window_cells_are_anchored_at_the_onset_wherever_the_series_starts(offset_min):
    """10-min data from :00 or :07: cell 144 is the 30-min cell of the onset
    either way (regression: the export counted its cells from the series'
    first timestamp and was one cell off for a start at :07)."""
    ts = START + np.timedelta64(offset_min, "m") + np.arange(20 * 24 * 6) * np.timedelta64(10, "m")
    number = ((ts - START) // np.timedelta64(30, "m")).astype(float)  # 30-min cell of each sample
    ep = np.zeros((len(ts), 2))
    wp = np.stack([number, number + 5], axis=1)  # D = cell number: a distinct value per cell
    onset = day(8) + np.timedelta64(47, "m")  # inside the cell day(8) + 30 min
    onset_number = (onset - START) // np.timedelta64(30, "m")

    start = window_start(onset.astype(datetime), 30, 144)
    assert start == day(8) + np.timedelta64(30, "m") - 144 * np.timedelta64(30, "m")
    raw = anchored_medians(ts, np.abs(wp - ep), start, 480, 30)
    assert np.array_equal(raw[:, 0], onset_number - 144 + np.arange(480))  # cell 144 = the onset's cell

    x, mask, _ = event_window(ts, ep, wp, onset.astype(datetime), [0, 1])
    assert mask.all()
    # D steps by exactly 1 per cell (noise 1), baseline = median of the 144 cells before the onset
    np.testing.assert_allclose(x[:, 2], np.tile(np.arange(480) - 71.5, (2, 1)))


def test_window_masks_cells_before_series_start_and_averages_sensors():
    ts, ep, wp = flat(days=20, sensors=4)
    add_step(wp, ts, [0], at=day(1), height=40)
    x, mask, mean = event_window(ts, ep, wp, day(1), [0, 3])
    assert not mask[0, :96].any() and mask[0, 96:].all()
    assert np.isnan(mean[:96]).all() and mean[200] > 1
    assert x[0, 2, 200] > x[1, 2, 200]


def test_stationary_minute_jitter_is_no_spike_but_a_real_spike_is():
    # heavy jitter: every 30-min cell's min/max lies ~8 counts off its median
    ts, ep, wp = flat(days=4, sensors=2, step_min=1, jitter=8)
    groups, _ = run_until_features(ts, ep, wp)
    assert [g for g in groups if g.kind == "spike"] == []
    add_spike(wp, ts, 1, at=day(2) + hours(5))
    groups, _ = run_until_features(ts, ep, wp)
    assert [(g.kind, g.sensors) for g in groups if g.kind == "spike"] == [("spike", [1])]


def leak_with_moderate_neighbours():
    """A leak: 3 sensors rise strongly (40), 4 more within the next 1.5 h only
    moderately (6-8 counts: above k_member, below k_noise times the noise)."""
    ts, ep, wp = flat(days=20, sensors=10)
    add_leak(wp, ts, [2, 3, 4], at=day(8))
    for sensor, height, lag_h in ((5, 6, 0.5), (6, 7, 1), (7, 7, 1.5), (8, 8, 0)):
        add_leak(wp, ts, [sensor], at=day(8) + hours(lag_h), height=height)
    return ts, ep, wp


def test_moderately_rising_sensors_join_the_leak():
    ts, ep, wp = leak_with_moderate_neighbours()
    without = detect_one(ts, ep, wp, params={"k_member": DEFAULT_PARAMS["k_noise"]})
    assert without.pair_indices == [2, 3, 4]  # the moderate ones are no edges of their own
    event = detect_one(ts, ep, wp)
    assert event.pair_indices == [2, 3, 4, 5, 6, 7, 8]
    assert event.features["n_sensors"] == 7 and event.magnitude > without.magnitude
    # the scope widens, the shape (and so the class) stays that of the founding sensors
    assert event.onset_at == without.onset_at and event.scores == without.scores and event.predicted == "leak"
    assert event.features["shape_corr"] == without.features["shape_corr"]  # a shape feature: founders only


def test_recruitment_never_creates_an_event():
    ts, ep, wp = flat(days=20, sensors=10)
    add_leak(wp, ts, [5, 6], at=day(8), height=7)  # moderate only: no founding edge
    assert detect(ts, ep, wp) == []


# ---------------------------------------------------------------------------- climate / dew point

def daily_wave(ts):
    """sin of the time of day: +1 at 06:00, -1 at 18:00."""
    return np.sin(2 * np.pi * ((ts - START) / np.timedelta64(1, "h")) / 24)


def test_dew_point_known_values():
    np.testing.assert_allclose(dew_point(20, 50), 9.26, atol=0.01)
    np.testing.assert_allclose(dew_point(0, 100), 0.0, atol=1e-9)
    np.testing.assert_allclose(dew_point(30, 80), 26.17, atol=0.01)
    np.testing.assert_allclose(dew_point(-10, 60), -16.31, atol=0.01)  # over water, as the sensors report
    assert dew_point(25, 100) == pytest.approx(25.0)  # saturated air: dew point = temperature


def test_dew_point_is_nan_for_missing_or_invalid_values():
    out = dew_point([20, None, 20, 20, 20, np.nan], [50, 50, None, 0, 100.5, 50])
    assert out.shape == (6,) and not np.isnan(out[0]) and np.isnan(out[1:]).all()
    assert np.isnan(dew_point([20.0], [-5.0])).all()


def test_implausible_climate_is_no_data():
    """The leak controllers report the scaling of empty fields: 150.3 °C, 1387.5 %."""
    assert np.isnan(dew_point(150.3, 1387.5))
    assert np.isnan(dew_point(150.3, 50)) and np.isnan(dew_point(20, 1387.5)) and np.isnan(dew_point(-41, 50))
    temp, rh = plausible([150.3, 20, -40, 85, None], [1387.5, 50, 0, 100, 50])
    np.testing.assert_array_equal(temp, [np.nan, 20, -40, 85, np.nan])
    np.testing.assert_array_equal(rh, [np.nan, 50, 0, 100, 50])


SOURCE_KEYS = (*OUTDOOR_KEYS, *DEVICE_KEYS)  # the features needing climate data (not diurnal_strength)


def hourly_ts(days=20):
    return START + np.arange(days * 24) * np.timedelta64(60, "m")


def test_detect_with_implausible_climate_has_no_climate_features():
    ts, ep, wp = flat(days=20, sensors=10)
    add_leak(wp, ts, [2, 3, 4], at=day(8))
    event = detect_one(ts, ep, wp, temp=np.full(len(ts), 150.3), rh=np.full(len(ts), 1387.5),
                       device_climate=(ts, dew_point(np.full(len(ts), 150.3), 50)))
    assert all(np.isnan(event.features[key]) for key in SOURCE_KEYS)


def test_detect_takes_climate_on_its_own_timestamps():
    ts, ep, wp = flat(days=20, sensors=10)
    add_leak(wp, ts, [2, 3, 4], at=day(8))
    hourly = hourly_ts() + np.timedelta64(7, "m")
    event = detect_one(ts, ep, wp, temp=np.full(len(hourly), 20.0), rh=np.full(len(hourly), 50.0),
                       climate_ts=hourly)
    assert event.features["dew_point_mean"] == pytest.approx(float(dew_point(20, 50)))
    assert event.features["dew_point_range_24h"] == pytest.approx(0, abs=1e-6)


def test_detrend_removes_the_slow_trend_and_keeps_the_daily_swing():
    cells = np.arange(10 * 48)
    wave = np.sin(2 * np.pi * cells / 48)
    swing = detrend(0.005 * cells + wave, 48)  # a slow drift, 0.24 a day
    np.testing.assert_allclose(swing[48:-48], wave[48:-48], atol=0.15)  # a median is no exact mean
    assert np.corrcoef(swing[48:-48], wave[48:-48])[0, 1] > 0.99


def test_on_grid_fills_the_half_hours_between_hourly_values_but_no_gaps():
    hourly = hourly_ts(days=1)
    values = np.arange(24, dtype=float)
    values[10] = np.nan  # a missing hour: 09:00 and 11:00 are 2 h apart
    grid = on_grid(hourly, values, START, 48, 30)
    assert grid[0] == 0 and grid[1] == pytest.approx(0.5) and grid[2] == 1  # 00:00, 00:30 (interpolated), 01:00
    assert np.isnan(grid[19:22]).all()  # 09:30 .. 10:30 stay a gap
    assert grid[22] == 11 and np.isnan(grid[47])  # nothing after 23:00
    # Samples in a cell: their median, like grid.anchored_medians.
    quarter_hourly = START + np.arange(4) * np.timedelta64(15, "m")
    assert on_grid(quarter_hourly, [1.0, 3.0, 10.0, 20.0], START, 2, 30).tolist() == [2.0, 15.0]


def test_climate_features_follow_a_shared_day_night_cycle():
    ts = flat(days=20, sensors=1)[0]
    wave = daily_wave(ts)
    d = (10 + 4 * wave)[:, None] * np.ones((1, 6))
    dew = 8 + 3 * wave
    feats = climate_features(d, dew, onset=8 * 48, span_end=8 * 48 + 47, params=DEFAULT_PARAMS, device_dew=dew + 1)
    assert set(feats) == set(CLIMATE_KEYS)
    assert feats["dew_point_mean"] == pytest.approx(8, abs=0.05)  # one whole day: the swing averages out
    assert feats["dew_point_range_24h"] == pytest.approx(6, abs=0.05)
    # The event's own cells are left out: a little less window, edges of the rolling median.
    assert feats["dew_corr"] > 0.95 and feats["diurnal_strength"] > 0.95
    assert feats["device_dew_point_mean"] == pytest.approx(9, abs=0.05)
    assert feats["device_dew_corr"] == pytest.approx(feats["dew_corr"])
    against = climate_features(d, 8 - 3 * wave, 8 * 48, 8 * 48 + 47, DEFAULT_PARAMS)
    assert against["dew_corr"] < -0.95  # opposite phase
    assert all(np.isnan(against[key]) for key in DEVICE_KEYS)  # no device dew point


def test_climate_features_without_a_cycle_and_without_climate():
    rng = np.random.default_rng(5)
    d = rng.normal(10, 1, size=(20 * 48, 4))
    dew = 8 + 3 * daily_wave(flat(days=20, sensors=1)[0])
    feats = climate_features(d, dew, 8 * 48, 8 * 48 + 10, DEFAULT_PARAMS)
    assert abs(feats["dew_corr"]) < 0.2 and feats["diurnal_strength"] < 0.1
    without = climate_features(d, None, 8 * 48, 8 * 48 + 10, DEFAULT_PARAMS)
    assert all(np.isnan(without[key]) for key in SOURCE_KEYS)
    # diurnal_strength comes from D alone (|WP-EP|): also without climate data.
    assert without["diurnal_strength"] == feats["diurnal_strength"]
    gaps = climate_features(d, np.full(len(dew), np.nan), 8 * 48, 8 * 48 + 10, DEFAULT_PARAMS)
    assert all(np.isnan(gaps[key]) for key in SOURCE_KEYS)  # no dew point at all: no climate data


def test_climate_features_leave_the_event_itself_out():
    """A pure step (no daily cycle) is no day/night swing, also against a sine dew point."""
    rng = np.random.default_rng(8)
    cells = np.arange(20 * 48)
    onset = 8 * 48
    d = (10 + rng.normal(0, 0.3, len(cells)) + np.where(cells >= onset, 30, 0))[:, None] * np.ones((1, 3))
    dew = 8 + 3 * np.sin(2 * np.pi * cells / 48)
    for span_end in (len(cells) - 1, onset + 96):  # stays up / returns after 2 days
        d_event = d.copy()
        if span_end < len(cells) - 1:
            d_event[span_end + 1:] -= 30
        feats = climate_features(d_event, dew, onset, span_end, DEFAULT_PARAMS)
        assert feats["diurnal_strength"] < 0.1 and abs(feats["dew_corr"]) < 0.15, span_end


def test_detect_computes_climate_features_only_with_climate_data():
    ts, ep, wp = flat(days=20, sensors=10)
    add_leak(wp, ts, [2, 3, 4], at=day(8))
    wave = daily_wave(ts)
    wp += np.rint(4 * wave).astype(int)[:, None]  # the measurement follows the day/night cycle
    temp, rh = 15 + 5 * wave, np.full(len(ts), 70.0)
    rh[::7] = np.nan  # gaps in the climate data do no harm

    without = detect_one(ts, ep, wp)
    assert all(np.isnan(without.features[key]) for key in SOURCE_KEYS)
    assert without.features["diurnal_strength"] > 0.8  # from D alone
    event = detect_one(ts, ep, wp, temp=temp, rh=rh)
    assert set(event.features) == set(FEATURE_KEYS)
    assert 8 < event.features["dew_point_mean"] < 11 and 9 < event.features["dew_point_range_24h"] < 10
    assert event.features["dew_corr"] > 0.8 and event.features["diurnal_strength"] > 0.8
    # the climate features change no score (rules-1 formulas)
    assert event.scores == without.scores and event.predicted == without.predicted


def test_detect_with_hourly_outdoor_dew_point_and_the_device_one():
    """The main source hourly (Open-Meteo), the device's own one on its rows."""
    ts, ep, wp = flat(days=20, sensors=10)
    add_leak(wp, ts, [2, 3, 4], at=day(8))
    wp += np.rint(4 * daily_wave(ts)).astype(int)[:, None]  # D with a 24 h component
    hourly = hourly_ts()
    amplitude = 2.5
    event = detect_one(ts, ep, wp, climate_ts=hourly, temp=np.full(len(hourly), 12.0),
                       rh=np.full(len(hourly), 70.0), dew=6 + amplitude * daily_wave(hourly),
                       device_climate=(ts, 14 + 0.5 * daily_wave(ts)))
    feats = event.features
    assert feats["dew_point_range_24h"] == pytest.approx(2 * amplitude, rel=0.03)
    assert 5 < feats["dew_point_mean"] < 7  # the given dew point, not the Magnus one of 12 °C / 70 %
    assert feats["diurnal_strength"] > 0.8 and feats["dew_corr"] > 0.8
    assert 13.5 < feats["device_dew_point_mean"] < 14.5 and feats["device_dew_corr"] > 0.8


def test_climate_window_is_anchored_like_the_event_window():
    ts, _ep, _wp = flat(days=20, sensors=1)
    temp = np.full(len(ts), 20.0)
    rh = np.full(len(ts), 50.0)
    temp[ts >= day(8)] = 10.0
    climate = climate_window(ts, temp, rh, None, ts, np.full(len(ts), 4.0), day(8).astype(datetime))
    assert climate.shape == (4, 480) and climate.dtype == np.float32
    assert climate[0, 143] == 20 and climate[0, 144] == 10 and (climate[1] == 50).all()
    np.testing.assert_allclose(climate[2, 143], dew_point(20, 50), atol=1e-4)
    assert (climate[3, :150] == 4).all()
    late = climate_window(ts, temp, rh, None, None, None, ts[-1].astype(datetime))
    assert np.isnan(late[:, 150:]).all() and np.isnan(late[3]).all()


def test_climate_window_takes_hourly_outdoor_values_and_their_dew_point():
    hourly = hourly_ts()
    climate = climate_window(hourly, np.full(len(hourly), 8.0), np.full(len(hourly), 90.0),
                             np.full(len(hourly), 3.0), None, None, day(8).astype(datetime))
    assert not np.isnan(climate[:3, :200]).any()  # the half hours filled between the hours
    assert (climate[2, :200] == 3).all()  # the given dew point, not the Magnus one
