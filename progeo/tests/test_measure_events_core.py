import time
from datetime import datetime, timedelta

import numpy as np
import pytest

from progeo.helper.measure_events import CLASSES, DETECTOR_VERSION, RATING_LEVELS, clean_ratings, detect
from progeo.helper.measure_events.candidates import Edge, daily_recurrence, find_edges, find_spikes, group_edges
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
from progeo.helper.measure_events.diurnal import daily_profile, deseasonalise
from progeo.helper.measure_events.features import FEATURE_KEYS, event_features
from progeo.helper.measure_events.grid import anchored_medians, noise_scale, resample, rolling_baseline, window_start
from progeo.helper.measure_events.params import DEFAULT_PARAMS
from progeo.helper.measure_events.pipeline import add_climate, dedupe, detect_windowed, scan_windows
from progeo.helper.measure_events.scoring import daily_score
from progeo.helper.measure_events.window import climate_window, event_window
from progeo.tests.measure_events_synth import (
    START,
    add_box,
    add_daily_cycle,
    add_gap,
    add_leak,
    add_spike,
    add_step,
    flat,
)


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
    assert CLASSES == ("leak", "step", "box", "spike", "overlay", "none", "corrupt")
    assert DETECTOR_VERSION == "rules-8"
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
    (lambda w, t: [add_spike(w, t, s, day(8)) for s in (3, 4, 5)], "spike"),  # rules-5: 3 sensors at once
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
    moderately (6-8 counts: above k_member, below k_noise times the noise) - all from a level
    of 30, above the noise floor."""
    ts, ep, wp = flat(days=20, sensors=10, level=30)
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
    # The founders are known (the staff detail tells them from the recruits); not a feature.
    assert event.founder_pairs == [2, 3, 4] and without.founder_pairs == [2, 3, 4]
    assert "founder_pairs" not in event.features


def test_sensor_evidence_tells_the_rise_noise_and_thresholds_of_each_sensor():
    """As the detector sees it: a founder clears k_noise * noise, a recruit only k_member * noise."""
    from progeo.helper.measure_events.pipeline import sensor_evidence

    ts, ep, wp = leak_with_moderate_neighbours()
    onset = detect_one(ts, ep, wp).onset_at
    strong, moderate, quiet = sensor_evidence(ts, ep, wp, onset, [2, 8, 9])  # 8: +8 at the onset
    p = DEFAULT_PARAMS
    assert strong["rise"] > strong["founder_threshold"] >= max(p["k_noise"] * strong["noise"], p["min_height"])
    assert moderate["recruit_threshold"] < moderate["rise"] < moderate["founder_threshold"]
    assert moderate["recruit_threshold"] == max(p["k_member"] * moderate["noise"], p["min_height"])
    assert abs(quiet["rise"]) < quiet["recruit_threshold"]
    # Outside the data or the device: NaN.
    (outside,) = sensor_evidence(ts, ep, wp, onset, [42])
    assert all(np.isnan(value) for value in outside.values())


def test_moderately_rising_sensors_below_the_noise_floor_do_not_join_the_leak():
    ts, ep, wp = flat(days=20, sensors=10)  # level 10: the moderate ones end at 16 - 18 < 25
    add_leak(wp, ts, [2, 3, 4], at=day(8))
    for sensor, height, lag_h in ((5, 6, 0.5), (6, 7, 1), (7, 7, 1.5), (8, 8, 0)):
        add_leak(wp, ts, [sensor], at=day(8) + hours(lag_h), height=height)
    assert detect_one(ts, ep, wp).pair_indices == [2, 3, 4]
    assert detect_one(ts, ep, wp, noise_floor=0).pair_indices == [2, 3, 4, 5, 6, 7, 8]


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


# ---------------------------------------------------------------------------- rules-4: daily cycle

LATE = hours(3)  # 03:00, at night: away from the afternoon rise of add_daily_cycle


def summary(events):
    return [(e.onset_at, e.predicted, e.pair_indices) for e in events]


@pytest.mark.parametrize("seed", [None, 3])  # the same swing every day / +-20 % from day to day
def test_a_pure_daily_cycle_is_no_event(seed):
    """Like project 2149: D rises every afternoon by 50 and decays over the night (rules-3: a
    leak or step a day); the daily profile takes it out."""
    ts, ep, wp = flat(days=30, sensors=6)
    add_daily_cycle(wp, ts, [0, 1, 2], amplitude=50, seed=seed)
    assert detect(ts, ep, wp) == []


@pytest.mark.parametrize("seed", [None, 3])
def test_a_leak_on_top_of_a_daily_cycle_is_found_exactly(seed):
    ts, ep, wp = flat(days=30, sensors=6)
    add_daily_cycle(wp, ts, [0, 1, 2], amplitude=30, seed=seed)
    add_leak(wp, ts, [1, 2], at=day(15) + LATE, height=80)
    event = detect_one(ts, ep, wp)
    assert event.predicted == "leak" and event.pair_indices == [1, 2]
    assert abs((event.onset_at - (day(15) + LATE).astype(datetime)).total_seconds()) <= 2 * 3600
    assert event.features["daily_amplitude"] > 10  # the swing was there, the leak clears it


def test_a_step_on_top_of_a_daily_cycle_is_a_step():
    ts, ep, wp = flat(days=30, sensors=6)
    add_daily_cycle(wp, ts, [0, 1, 2], amplitude=30, seed=3)
    add_step(wp, ts, [0, 1], at=day(15) + LATE, height=60)
    event = detect_one(ts, ep, wp)
    assert event.predicted == "step" and event.pair_indices == [0, 1]


def test_daily_profile_leaves_flat_sensors_alone_and_finds_the_swing():
    ts, ep, wp = flat(days=30, sensors=4)
    add_daily_cycle(wp, ts, [0], amplitude=40)
    raw = resample(ts, np.abs(wp - ep), 30, 24)
    correction, amplitude = daily_profile(raw.med, noise_scale(raw.med), DEFAULT_PARAMS)
    assert correction.shape == amplitude.shape == raw.med.shape
    assert np.abs(correction[:, 1:]).max() == 0 and amplitude[:, 1:].max() == 0  # noise only: unchanged
    middle = slice(10 * 48, 20 * 48)
    assert 35 < np.median(amplitude[middle, 0]) < 45
    deseasonalised = deseasonalise(raw, noise_scale(raw.med), DEFAULT_PARAMS)
    assert np.ptp(deseasonalised.med[middle, 0]) < 0.25 * np.ptp(raw.med[middle, 0])
    np.testing.assert_array_equal(deseasonalised.med[:, 1:], raw.med[:, 1:])
    # too short for a profile: nothing taken out
    short = resample(ts[:3 * 48], np.abs(wp - ep)[:3 * 48], 30, 24)
    assert not daily_profile(short.med, noise_scale(short.med), DEFAULT_PARAMS)[0].any()


def test_a_leak_like_swing_coming_back_daily_scores_none():
    """A quick rise and a decay within hours at the same time on four days in a row (too few for
    the 15-day profile): each is found, recurs daily and is back within hours - none, not leak."""
    ts, ep, wp = flat(days=30, sensors=6)
    for n in range(4):
        add_leak(wp, ts, [3], at=day(12 + n) + hours(9), rise_h=2, height=40, decay_h=3)
    events = detect(ts, ep, wp)
    assert len(events) == 4 and {e.predicted for e in events} == {"none"}
    assert all(e.features["daily_recurrence"] >= 2 and e.features["return_h"] < 18 for e in events)
    single = flat(days=30, sensors=6)
    add_leak(single[2], single[0], [3], at=day(12) + hours(9), rise_h=2, height=40, decay_h=3)
    alone = detect_one(*single)
    assert alone.predicted == "leak" and alone.features["daily_recurrence"] == 0


def test_a_box_switched_on_at_the_same_hour_every_day_stays_a_box():
    """Like project 5838, sensor 31: a box profile is sharp - not taken out as a day/night cycle,
    and a daily box is still a box (daily_score damps leak, step and overlay only)."""
    ts, ep, wp = flat(days=30, sensors=6)
    for n in range(30):
        add_box(wp, ts, [3], at=day(n) + hours(9), hours=6, height=40)
    raw = resample(ts, np.abs(wp - ep), 30, 24)
    assert not daily_profile(raw.med, noise_scale(raw.med), DEFAULT_PARAMS)[0].any()
    events = detect(ts, ep, wp)
    assert len(events) >= 25 and {e.predicted for e in events} == {"box"}


def test_daily_score_formula():
    assert daily_score({"daily_recurrence": 3, "return_h": 6}) > 0.9
    assert daily_score({"daily_recurrence": 3, "return_h": 48}) < 0.01  # a leak lasts days
    assert daily_score({"daily_recurrence": 3, "return_h": float("nan")}) == 0.0  # never back: a step
    assert daily_score({"daily_recurrence": 0, "return_h": 6}) == 0.0  # one-off: rules-1 scores untouched
    assert daily_score({"daily_recurrence": float("nan"), "return_h": 6}) == 0.0
    assert daily_score({"daily_recurrence": 3, "return_h": 20}, {"daily_max_h": 30}) > 0.9


def test_daily_recurrence_counts_similar_onsets_a_day_apart():
    group = group_edges([Edge(1, 500, 1, 30.0)], DEFAULT_PARAMS)[0]
    others = [Edge(1, 500 + 48, 1, 25.0), Edge(1, 500 - 2 * 48 + 3, 1, 40.0),  # +1 day, -2 days (1.5 h off)
              Edge(1, 500 + 3 * 48 + 10, 1, 30.0),  # 5 h off: not the same time of day
              Edge(1, 500 + 4 * 48, 1, 300.0),  # ten times higher: not similar
              Edge(2, 500 + 5 * 48, 1, 30.0),  # another sensor
              Edge(1, 500 + 9 * 48, 1, 30.0)]  # beyond the 7 days after
    assert daily_recurrence(group, [Edge(1, 500, 1, 30.0), *others], DEFAULT_PARAMS) == 2
    # a busy sensor: as many similar onsets half a day off - no daily rhythm
    busy = [*others, Edge(1, 500 + 24, 1, 30.0), Edge(1, 500 - 24 - 2, 1, 30.0)]
    assert daily_recurrence(group, [Edge(1, 500, 1, 30.0), *busy], DEFAULT_PARAMS) == 0


def test_the_minimum_rise_grows_with_the_daily_swing():
    """A leak smaller than the daily swing taken out is not founded (c_daily x the removed
    amplitude: the day-to-day variation left grows with the swing)."""
    ts, ep, wp = flat(days=30, sensors=6)
    add_daily_cycle(wp, ts, [0, 1, 2], amplitude=60, seed=3)
    add_leak(wp, ts, [1, 2], at=day(15) + LATE, height=30)
    assert not [e for e in detect(ts, ep, wp) if e.predicted == "leak"]
    assert [e.predicted for e in detect(ts, ep, wp, params={"c_daily": 0.2})] == ["leak"]


# ---------------------------------------------------------------------------- rules-4: grid, windows

def test_resample_anchors_the_cells_at_the_step():
    ts = START + np.timedelta64(17, "m") + np.arange(10) * np.timedelta64(10, "m")
    grid = resample(ts, np.arange(10.0), 30, 24)
    assert grid.times[0] == START  # 00:17 -> the cell 00:00 - 00:30, like the export window's
    assert grid.med[:, 0].tolist() == [0.5, 3.0, 6.0, 8.5]
    float32 = resample(ts, np.arange(10, dtype=np.float32), 30, 24)
    np.testing.assert_array_equal(float32.med, grid.med)


def test_scan_windows_are_calendar_months_with_lead_and_post():
    windows = scan_windows(datetime(2026, 1, 20, 7), datetime(2026, 3, 2), DEFAULT_PARAMS)
    assert [(w.core_from, w.core_to) for w in windows] == [
        (datetime(2026, 1, 1), datetime(2026, 2, 1)), (datetime(2026, 2, 1), datetime(2026, 3, 1)),
        (datetime(2026, 3, 1), datetime(2026, 4, 1))]
    lead, post = DEFAULT_PARAMS["chunk_lead_days"], DEFAULT_PARAMS["chunk_post_days"]
    assert windows[1].load_from == datetime(2026, 2, 1) - timedelta(days=lead)
    assert windows[1].load_to == datetime(2026, 3, 1) + timedelta(days=post)
    assert windows[0].holds(datetime(2026, 1, 31, 23, 30)) and not windows[0].holds(datetime(2026, 2, 1))
    assert len(scan_windows(datetime(2026, 12, 3), datetime(2026, 12, 9), DEFAULT_PARAMS)) == 1
    assert scan_windows(datetime(2026, 12, 3), datetime(2027, 1, 2), DEFAULT_PARAMS)[1].core_to == datetime(2027, 2, 1)


def long_series():
    """75 days from 1 Jan: a leak, a step, a box and a leak late on 31 Jan (its decay runs into February)."""
    ts, ep, wp = flat(days=75, sensors=8)
    add_leak(wp, ts, [1, 2], at=day(10) + LATE)
    add_step(wp, ts, [4], at=day(40) + LATE)
    add_box(wp, ts, [6], at=day(50) + hours(9))
    add_leak(wp, ts, [3, 5], at=day(30) + hours(20))
    return ts, ep, wp


def known_features(event):
    return {key: value for key, value in event.features.items() if not (isinstance(value, float) and np.isnan(value))}


def test_detection_in_monthly_windows_equals_the_whole_series():
    ts, ep, wp = long_series()
    whole = detect(ts, ep, wp)
    windowed = detect_windowed(ts, ep, wp)
    assert len(windowed) == 4 and summary(windowed) == summary(whole)
    for a, b in zip(windowed, whole, strict=True):
        assert a.scores == b.scores and a.end_at == b.end_at and known_features(a) == known_features(b)
    # a later start only drops the events before it - the months are the same
    later = detect_windowed(ts, ep, wp, start=datetime(2026, 2, 5))
    assert summary(later) == [entry for entry in summary(whole) if entry[0] >= datetime(2026, 2, 5)]


def test_dedupe_keeps_an_event_seen_from_both_sides_of_a_boundary_once():
    ts, ep, wp = flat(days=20, sensors=6)
    add_leak(wp, ts, [1, 2, 3], at=day(8))
    event, twin, other = (detect_one(ts, ep, wp) for _ in range(3))
    twin.onset_at += timedelta(minutes=60)
    other.pair_indices = [4, 5]
    assert dedupe([event], [twin, other], DEFAULT_PARAMS) == [other]
    twin.onset_at += timedelta(hours=5)
    assert dedupe([event], [twin], DEFAULT_PARAMS) == [twin]


def test_climate_added_after_detection_equals_detection_with_climate():
    ts, ep, wp = flat(days=20, sensors=10)
    add_leak(wp, ts, [2, 3, 4], at=day(8))
    wp += np.rint(4 * daily_wave(ts)).astype(int)[:, None]
    hourly = hourly_ts()
    climate = {"climate_ts": hourly, "temp": np.full(len(hourly), 12.0), "rh": np.full(len(hourly), 70.0),
               "dew": 6 + 2.5 * daily_wave(hourly), "device_climate": (ts, 14 + 0.5 * daily_wave(ts))}
    inline = detect_one(ts, ep, wp, **climate)
    later = add_climate(detect(ts, ep, wp), ts, ep, wp, None, **climate)
    assert len(later) == 1 and later[0].scores == inline.scores
    for key in CLIMATE_KEYS:
        assert later[0].features[key] == pytest.approx(inline.features[key], nan_ok=True)
    assert inline.features["dew_corr"] > 0.8


@pytest.mark.parametrize("minutes", [-60, 0, 30, 90])
def test_an_event_right_at_a_month_boundary_is_found_once(minutes):
    ts, ep, wp = flat(days=60, sensors=6)
    at = np.datetime64("2026-02-01T00:00") + np.timedelta64(minutes, "m")
    add_leak(wp, ts, [1, 2], at=at)
    add_step(wp, ts, [4], at=day(10) + LATE)
    whole = detect(ts, ep, wp)
    windowed = detect_windowed(ts, ep, wp)
    assert len(windowed) == 2 and summary(windowed) == summary(whole)


@pytest.mark.parametrize("jitter, height", [
    (10, 15),  # only January's window sees it (February's is noisier): kept across the edge
    (20, 22),  # both see it, an hour apart: kept once (dedupe)
])
def test_a_month_boundary_event_seen_by_one_or_both_windows_is_kept_once(jitter, height):
    ts, ep, wp = flat(days=90, sensors=6)
    noisy = ts >= np.datetime64("2026-02-05")
    wp[noisy] += np.random.default_rng(1).integers(-jitter, jitter + 1, size=(noisy.sum(), 6))
    add_leak(wp, ts, [1, 2], at=np.datetime64("2026-02-01T00:00"), height=height)
    near = [e for e in detect_windowed(ts, ep, wp) if datetime(2026, 1, 31) <= e.onset_at < datetime(2026, 2, 3)]
    assert [(e.pair_indices, e.predicted) for e in near] == [([1, 2], "leak")]
    assert near[0].onset_at >= datetime(2026, 2, 1)  # in February's core, found by January's window



# ---------------------------------------------------------------------------- rules-5: noise floor, spikes

def test_a_leak_entirely_below_the_noise_floor_is_no_event():
    ts, ep, wp = flat(days=20, sensors=4, level=2)
    add_leak(wp, ts, [1, 2], at=day(8), height=15)  # up to 17 < 25
    assert detect(ts, ep, wp) == []
    assert [e.predicted for e in detect(ts, ep, wp, noise_floor=0)] == ["leak"]  # rules-4 found it


def test_a_leak_reaching_the_floor_on_two_of_four_sensors_keeps_those_two():
    ts, ep, wp = flat(days=20, sensors=4)  # level 10
    add_leak(wp, ts, [0, 1], at=day(8), height=40)  # up to 50
    add_leak(wp, ts, [2, 3], at=day(8), height=10)  # up to 20: an edge, but below 25
    assert detect_one(ts, ep, wp, noise_floor=0).pair_indices == [0, 1, 2, 3]
    event = detect_one(ts, ep, wp)
    assert event.pair_indices == [0, 1] and event.predicted == "leak" and event.features["n_sensors"] == 2
    # per sensor: with a floor of 60 on sensor 1 three of four founders are below it - more than
    # half: background, the whole group kept but no leak; above every sensor: no event at all
    background = detect_one(ts, ep, wp, noise_floor=np.array([25, 60, 25, 25]))
    assert background.pair_indices == [0, 1, 2, 3] and background.predicted not in ("leak", "step", "overlay")
    assert detect(ts, ep, wp, noise_floor=100) == []


def test_a_box_disturbance_below_the_noise_floor_is_still_a_box():
    ts, ep, wp = flat(days=20, sensors=4, level=2)
    add_box(wp, ts, [1, 2], at=day(8), hours=20, height=15)  # up to 17 < 25, back sharply
    event = detect_one(ts, ep, wp)
    assert event.predicted == "box" and event.pair_indices == [1, 2]


@pytest.mark.parametrize("sensors, kept", [([2], False), ([2, 3], False), ([2, 3, 4], True)])
def test_spikes_need_three_sensors_at_once(sensors, kept):
    ts, ep, wp = flat(days=20, sensors=6)
    for sensor in sensors:
        add_spike(wp, ts, sensor, day(8))
    events = detect(ts, ep, wp)
    if kept:
        assert [(e.predicted, e.pair_indices) for e in events] == [("spike", sensors)]
    else:
        assert events == []
        assert len(detect(ts, ep, wp, params={"spike_min_sensors": 1})) == 1  # found, then dropped


def test_the_noise_floor_at_other_pulldowns():
    from progeo.helper.measure_events.params import floor_for_pulldown

    assert floor_for_pulldown(100_000, 25, 15) == pytest.approx(25)
    assert floor_for_pulldown(10_000, 25, 3) == pytest.approx(7.9, abs=0.01)  # cautious: square root
    assert floor_for_pulldown(10_000, 25, 15) == 15  # clamped at the minimum
    assert floor_for_pulldown(1_000, 25, 15) == 15 and floor_for_pulldown(100, 25, 15) == 15
    assert floor_for_pulldown(None, 25, 15) == 25  # pulldown off / unknown


def test_a_group_mostly_below_the_floor_never_turns_into_a_leak():
    """Project 5959: ten sensors in the background noise (5 -> 17) carry a disturbance, two always
    high ones (40) rise like a leak at the same time. The class is that of the whole group -
    leaving out the low ones first made the two high ones a "leak"."""
    ts, ep, wp = flat(days=20, sensors=12, level=5)
    wp[:, 10:] += 35
    add_step(wp, ts, list(range(5)), at=day(8), height=12)
    add_box(wp, ts, list(range(5, 10)), at=day(8), hours=30, height=12)
    add_leak(wp, ts, [10, 11], at=day(8), height=14)
    event = detect_one(ts, ep, wp)
    assert event.predicted == "none" and event.pair_indices == list(range(12))
    # mostly below the floor and a step on all of them: a background disturbance, no step either
    ts, ep, wp = flat(days=20, sensors=12, level=5)
    wp[:, 10:] += 35
    add_step(wp, ts, list(range(10)), at=day(8), height=12)
    add_leak(wp, ts, [10, 11], at=day(8), height=14)
    assert detect_one(ts, ep, wp, noise_floor=0).predicted == "step"
    background = detect_one(ts, ep, wp)
    assert background.predicted == "none" and len(background.pair_indices) == 12
    assert background.scores["step"] == background.scores["leak"] == background.scores["overlay"] == 0


def test_an_overlay_below_the_floor_founds_nothing():
    """A leak with box noise on top (an overlay-like shape, sharp falls) entirely below the floor:
    no overlay or leak founder - and as a none without any sensor above the floor, no event."""
    ts, ep, wp = flat(days=20, sensors=10, level=2)
    add_leak(wp, ts, [2, 3, 4], at=day(8), height=13)
    for k in range(20):
        add_box(wp, ts, [2, 3, 4], at=day(8) + hours(4 + 6 * k), hours=3, height=5)
    assert detect(ts, ep, wp) == []


def test_a_box_keeps_its_recruits_below_the_floor():
    ts, ep, wp = flat(days=20, sensors=10)  # level 10
    add_box(wp, ts, [2, 3, 4], at=day(8), hours=20, height=200)
    add_box(wp, ts, [5, 6], at=day(8), hours=20, height=7)  # moderate, up to 17 < 25
    event = detect_one(ts, ep, wp)
    assert event.predicted == "box" and event.pair_indices == [2, 3, 4, 5, 6]


def test_a_box_still_running_at_the_data_end_is_kept_whole():
    """Not back yet (no fall to see): a none on all three sensors, one of them above the floor -
    kept whole, not cut down to that one."""
    ts, ep, wp = flat(days=20, sensors=6, level=2)
    wp[:, 1] += 30
    add_box(wp, ts, [1, 2, 3], at=day(19.6), hours=48, height=15)
    event = detect_one(ts, ep, wp)
    assert event.pair_indices == [1, 2, 3] and not event.complete


def test_a_predicted_spike_needs_three_founders_recruits_do_not_count(monkeypatch):
    from progeo.helper.measure_events import pipeline

    ts, ep, wp = flat(days=20, sensors=10, level=30)
    add_leak(wp, ts, [2], at=day(8))
    for sensor, height in ((5, 7), (6, 8)):
        add_leak(wp, ts, [sensor], at=day(8), height=height)  # recruits
    spiky = dict.fromkeys(CLASSES, 0.05) | {"spike": 0.9}
    monkeypatch.setattr(pipeline, "score", lambda features, kind, params=None: dict(spiky))
    assert detect(ts, ep, wp) == []  # one founder, two recruits
    event = detect_one(ts, ep, wp, params={"spike_min_sensors": 1})
    assert event.predicted == "spike" and event.pair_indices == [2, 5, 6]


def test_a_step_entirely_below_the_floor_is_no_event():
    """Like 5968's sensor 97: a single-sensor step below the floor is no disturbance - dropped,
    not kept as a box."""
    ts, ep, wp = flat(days=20, sensors=4, level=2)
    add_step(wp, ts, [1], at=day(8), height=12)  # 2 -> 14 < 25
    assert detect_one(ts, ep, wp, noise_floor=0).predicted == "step"
    assert detect(ts, ep, wp) == []


def test_column_max_of_no_rows_is_nan_not_an_error():
    # A sensor's span without a single cell (projects 4181/4182/7019/7024): fmax has no identity.
    from progeo.helper.measure_events.features import _column_max

    out = _column_max(np.empty((0, 3)), np.empty((0, 3), dtype=bool))
    assert out.shape == (3,) and np.isnan(out).all()
    assert _column_max(np.array([[1.0, np.nan], [4.0, 2.0]]), np.array([[True, True], [False, True]])).tolist() == [1.0, 2.0]
