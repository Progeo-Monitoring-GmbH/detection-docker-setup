import numpy as np
import pytest

from progeo.helper.measure_events import CLASSES, DETECTOR_VERSION, RATING_LEVELS, clean_ratings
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
