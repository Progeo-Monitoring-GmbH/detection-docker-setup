"""rules-6: the class "corrupt" (Daten beschädigt) - the raw indicators (quality.py), the corrupt
score and the corrupt events of detect(), on synthetic series (numpy only, no database)."""

import math

import numpy as np
import pytest

from progeo.helper.measure_events import DEFAULT_PARAMS, detect
from progeo.helper.measure_events.features import FEATURE_KEYS
from progeo.helper.measure_events.grid import resample
from progeo.helper.measure_events.quality import QUALITY_KEYS, corrupt_groups, quality_features, raw_quality
from progeo.helper.measure_events.scoring import corrupt_score, score
from progeo.tests import measure_events_synth as synth

DAYS = 20
SENSORS = 8
LEVEL = 80  # |WP - EP| of the flat sensors: above the noise floor, WP well above glitch_min_level


def day(n):
    return synth.START + np.timedelta64(int(n * 24 * 60), "m")


def series(jitter=2, sensors=SENSORS, step_min=30, seed=3):
    """A lively flat series: every sensor's reading changes from row to row."""
    return synth.flat(DAYS, sensors, step_min=step_min, level=LEVEL, jitter=jitter, seed=seed)


def rows_between(ts, start_day, hours):
    elapsed = (ts - day(start_day)) / np.timedelta64(1, "h")
    return (elapsed >= 0) & (elapsed < hours)


def quality_of(ts, ep, wp, params=DEFAULT_PARAMS):
    grid = resample(ts, np.abs(wp.astype(float) - ep.astype(float)), params["step_min"], params["gap_hours"])
    return raw_quality(ts, ep.astype(np.float32), wp.astype(np.float32), grid.times[0], len(grid.times), params,
                       params["noise_floor"])


def corrupt_events(events):
    return [event for event in events if event.predicted == "corrupt"]


def only_corrupt(events, sensors, near_day, tolerance_h=3):
    """The one corrupt event: on exactly `sensors`, onset within tolerance_h of day `near_day`."""
    found = corrupt_events(events)
    assert len(found) == 1, [(e.predicted, e.pair_indices, e.onset_at) for e in events]
    event = found[0]
    assert sorted(event.pair_indices) == sorted(sensors)
    assert abs((np.datetime64(event.onset_at, "m") - day(near_day)) / np.timedelta64(1, "h")) <= tolerance_h
    assert max(event.scores, key=event.scores.get) == "corrupt" and event.scores["corrupt"] > 0.9
    assert set(event.features) == set(FEATURE_KEYS)
    return event


# ---------------------------------------------------------------------------- clean data


def test_clean_lively_data_has_no_corrupt_flags_and_no_event():
    ts, ep, wp = series()
    quality = quality_of(ts, ep, wp)
    assert quality.counts() == dict.fromkeys(("frozen", "glitch", "range", "identical", "length"), 0)
    assert corrupt_groups(quality, DEFAULT_PARAMS) == []
    assert corrupt_events(detect(ts, ep, wp)) == []


def test_quiet_quantised_sensors_are_not_frozen():
    """Dry sensors at a low pulldown sit on one value for weeks (5838): no fault - neither below the
    floor nor a wet one above it with only an occasional flicker."""
    ts, ep, wp = series()
    ep[:, :3], wp[:, :3] = 1, 4  # dry: |WP - EP| 3, below the floor
    wp[:, 3], ep[:, 3] = 274, 4  # wet, still: one flicker a day
    ep[::48, 3] = 5
    assert quality_of(ts, ep, wp).counts()["frozen"] == 0
    assert corrupt_events(detect(ts, ep, wp)) == []


@pytest.mark.parametrize("build", ["leak", "step", "box"])
def test_leak_step_and_box_stay_what_they_are(build):
    ts, ep, wp = series()
    if build == "leak":
        synth.add_leak(wp, ts, [0, 1, 2], day(8))
    elif build == "step":
        synth.add_step(wp, ts, [0, 1, 2], day(8), height=60)
    else:
        synth.add_box(wp, ts, [0, 1, 2], day(8), hours=20)
    events = detect(ts, ep, wp)
    assert [event.predicted for event in events] == [build]
    event = events[0]
    assert event.scores["corrupt"] == 0 and event.features["corrupt_share"] == 0


# ---------------------------------------------------------------------------- the five patterns


def test_a_sensor_frozen_for_two_days_is_corrupt():
    ts, ep, wp = series()
    frozen = rows_between(ts, 8, 48)
    ep[frozen, 2], wp[frozen, 2] = 3, 85
    quality = quality_of(ts, ep, wp)
    assert quality.flags["frozen"][:, 2].sum() >= 96 and quality.flags["frozen"][:, [0, 1, 3]].sum() == 0
    event = only_corrupt(detect(ts, ep, wp), [2], 8)
    assert event.features["corrupt_frozen"] == 1 and event.features["corrupt_glitch"] == 0
    assert event.end_at is not None and (event.end_at - event.onset_at).total_seconds() / 3600 >= 46


def test_a_freeze_shorter_than_a_day_is_no_fault():
    ts, ep, wp = series()
    frozen = rows_between(ts, 8, 20)
    ep[frozen, 2], wp[frozen, 2] = 3, 85
    assert quality_of(ts, ep, wp).counts()["frozen"] == 0


def test_a_gap_in_the_rows_is_no_freeze():
    """The same pair before and after 30 h without any row: the time without rows does not count."""
    ts, ep, wp = series()
    still = rows_between(ts, 8, 40)
    ep[still, 2], wp[still, 2] = 3, 85
    ts, ep, wp = synth.add_gap(ts, ep, wp, day(8) + np.timedelta64(5, "h"), hours=30)
    assert quality_of(ts, ep, wp).counts()["frozen"] == 0


def test_a_sensor_stuck_at_the_upper_limit_all_along_is_corrupt():
    ts, ep, wp = series()
    ep[:, 5] = wp[:, 5] = 1048
    event = only_corrupt(detect(ts, ep, wp), [5], 0)
    assert event.features["corrupt_frozen"] == 1


def test_a_whole_device_repeating_its_values_is_no_frozen_sensor():
    """Frozen needs the other sensors to change meanwhile (else the device is quiet, not a sensor)."""
    ts, ep, wp = series()
    frozen = rows_between(ts, 8, 48)
    ep[frozen] = ep[np.flatnonzero(frozen)[0]]
    wp[frozen] = wp[np.flatnonzero(frozen)[0]]
    assert quality_of(ts, ep, wp).counts()["frozen"] == 0


@pytest.mark.parametrize("value", [0, 1048])
def test_jumps_to_zero_or_the_maximum_and_back_are_corrupt(value):
    ts, ep, wp = series()
    row = int(np.flatnonzero(rows_between(ts, 9, 1))[0])
    wp[row, [1, 4, 6]] = value
    quality = quality_of(ts, ep, wp)
    assert quality.flags["glitch"][:, [1, 4, 6]].sum() == 3 and quality.flags["glitch"].sum() == 3
    event = only_corrupt(detect(ts, ep, wp), [1, 4, 6], 9, tolerance_h=1)
    assert event.features["corrupt_glitch"] == 1


def test_a_single_glitch_on_one_sensor_founds_no_event():
    ts, ep, wp = series()
    wp[int(np.flatnonzero(rows_between(ts, 9, 1))[0]), 1] = 0
    quality = quality_of(ts, ep, wp)
    assert quality.counts()["glitch"] == 1 and corrupt_groups(quality, DEFAULT_PARAMS) == []


def test_a_level_staying_at_zero_is_no_glitch():
    """EP of a device without EP is 0 all along (project 2149): no jump to 0, no fault."""
    ts, ep, wp = series()
    ep[:] = 0
    assert quality_of(ts, ep, wp).counts()["glitch"] == 0


@pytest.mark.parametrize("value", [-7, 5000])
def test_physically_impossible_values_are_corrupt(value):
    ts, ep, wp = series()
    bad = rows_between(ts, 10, 2)
    for s in (0, 3, 7):
        (ep if value < 0 else wp)[bad, s] = value
    quality = quality_of(ts, ep, wp)
    assert quality.flags["range"][:, [0, 3, 7]].any(axis=0).all() and quality.flags["range"].sum() == 12
    event = only_corrupt(detect(ts, ep, wp), [0, 3, 7], 10, tolerance_h=1)
    assert event.features["corrupt_range"] == 1


def test_short_rows_are_corrupt_for_their_missing_pairs():
    ts, ep, wp = series()
    short = rows_between(ts, 11, 12)
    ep, wp = ep.astype(float), wp.astype(float)
    ep[short, 6:] = wp[short, 6:] = np.nan
    quality = quality_of(ts, ep, wp)
    assert quality.flags["length"][:, 6:].sum() == 2 * 24 and quality.flags["length"][:, :6].sum() == 0
    event = only_corrupt(detect(ts, ep, wp), [6, 7], 11, tolerance_h=1)
    assert event.features["corrupt_length"] == 1


def test_a_sudden_change_of_the_number_of_pairs_is_corrupt():
    """The device sends two more pairs for the last two days: the surplus pairs are flagged."""
    ts, ep, wp = series(sensors=SENSORS + 2)
    ep, wp = ep.astype(float), wp.astype(float)
    ep[ts < day(DAYS - 2), SENSORS:] = wp[ts < day(DAYS - 2), SENSORS:] = np.nan
    quality = quality_of(ts, ep, wp)
    assert quality.flags["length"][:, SENSORS:].sum() == 2 * 96 and quality.flags["length"][:, :SENSORS].sum() == 0


def test_identical_values_on_many_sensors_at_once_are_corrupt():
    ts, ep, wp = series()
    row = int(np.flatnonzero(rows_between(ts, 12, 1))[0])
    ep[row, :5], wp[row, :5] = 7, 300
    quality = quality_of(ts, ep, wp)
    assert quality.flags["identical"][:, :5].sum() == 5 and quality.flags["identical"][:, 5:].sum() == 0
    event = only_corrupt(detect(ts, ep, wp), [0, 1, 2, 3, 4], 12, tolerance_h=1)
    assert event.features["corrupt_identical"] == 1


def test_sensors_sharing_an_idle_value_anyway_are_not_identical():
    ts, ep, wp = series()
    ep[:, :6], wp[:, :6] = 1, 4  # idle, the same quantised value on most sensors all along
    assert quality_of(ts, ep, wp).counts()["identical"] == 0


# ---------------------------------------------------------------------------- features and score


def test_quality_features_shares_and_gaps():
    ts, ep, wp = series()
    frozen = rows_between(ts, 8, 48)
    ep[frozen, 2], wp[frozen, 2] = 3, 85
    keep = ~rows_between(ts, 9, 12)  # 12 h without any row inside the frozen stretch
    quality = quality_of(ts[keep], ep[keep], wp[keep])
    cells = (day(8) - synth.START) // np.timedelta64(30, "m")
    feats = quality_features(quality, [1, 2], cells, cells + 95)
    assert set(feats) == set(QUALITY_KEYS)
    assert feats["corrupt_share"] == 0.5 and feats["corrupt_frozen"] == 0.5 and feats["corrupt_identical"] == 0
    assert feats["gap_share"] == pytest.approx(24 / 96)
    assert all(math.isnan(value) for value in quality_features(None, [1], 0, 10).values())


def test_corrupt_score_formula():
    assert corrupt_score({}) == 0 and corrupt_score({"corrupt_share": float("nan")}) == 0
    assert corrupt_score({"corrupt_share": 0.0, "gap_share": 0.2}) == 0  # gaps up to the tolerance: nothing
    assert corrupt_score({"corrupt_share": 0.5}) == pytest.approx(0.5)
    assert corrupt_score({"corrupt_share": 1.0}) > 0.99
    assert corrupt_score({"corrupt_share": 0.0, "gap_share": 1.0}) == pytest.approx(1 / (1 + math.exp(1)))


def test_corrupt_score_damps_the_other_classes():
    features = {"duration_cells": 20, "retain_5d": 0.9, "fall_sharpness": 0.1, "decay_r2": 0.2,
                "roughness": 0.0, "returned": False, "complete": True}
    clean = score(features, "edge")
    assert clean["corrupt"] == 0 and max(clean, key=clean.get) == "step"
    corrupt = score({**features, "corrupt_share": 1.0}, "edge")
    assert max(corrupt, key=corrupt.get) == "corrupt"
    assert corrupt["step"] == pytest.approx(clean["step"] * (1 - corrupt["corrupt"]))
    assert corrupt["none"] == pytest.approx(1 - corrupt["corrupt"])
