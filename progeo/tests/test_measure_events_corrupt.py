"""rules-6: the class "corrupt" (Daten beschädigt) - the raw indicators (quality.py), the corrupt
score and the corrupt events of detect(), on synthetic series (numpy only, no database)."""

import math

import numpy as np
import pytest

from progeo.helper.measure_events import DEFAULT_PARAMS, detect
from progeo.helper.measure_events.features import FEATURE_KEYS
from progeo.helper.measure_events.grid import resample
from progeo.helper.measure_events.pipeline import detect_windowed
from progeo.helper.measure_events.quality import (
    KINDS,
    QUALITY_KEYS,
    _ceiling,
    corrupt_groups,
    quality_features,
    raw_quality,
)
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


def quality_of(ts, ep, wp, params=DEFAULT_PARAMS, pairs=None):
    grid = resample(ts, np.abs(wp.astype(float) - ep.astype(float)), params["step_min"], params["gap_hours"])
    return raw_quality(ts, ep.astype(np.float32), wp.astype(np.float32), grid.times[0], len(grid.times), params,
                       params["noise_floor"], pairs)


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
    assert quality.counts() == dict.fromkeys(KINDS, 0)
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


def test_a_sensor_stuck_at_the_ceiling_after_moving_is_corrupt():
    ts, ep, wp = series()
    stuck = rows_between(ts, 8, 48)
    ep[stuck, 5] = wp[stuck, 5] = 1048
    event = only_corrupt(detect(ts, ep, wp), [5], 8, tolerance_h=1)
    assert event.features["corrupt_frozen"] == 1


def test_a_sensor_never_seen_moving_is_not_frozen_but_stuck_at_the_ceiling():
    """Constant all along the window: unknown whether it moves - not frozen; but EP and WP both at
    the ceiling (project 5959, sensor 324) is stuck_ceiling - one corrupt event."""
    ts, ep, wp = series()
    ep[:, 5] = wp[:, 5] = 1048
    quality = quality_of(ts, ep, wp)
    assert quality.counts()["frozen"] == 0 and quality.flags["stuck_ceiling"][:, 5].all()
    assert quality.flags["stuck_ceiling"][:, :5].sum() == 0
    event = only_corrupt(detect(ts, ep, wp), [5], 0, tolerance_h=1)
    assert event.features["corrupt_stuck_ceiling"] == 1


def test_a_sensor_stuck_at_the_ceiling_all_history_is_one_event_over_many_windows():
    """1048/1048 over three months, detected month by month: each window reports its part, joined
    into exactly one corrupt event from the first to the last day."""
    ts, ep, wp = synth.flat(95, SENSORS, level=LEVEL, jitter=2, seed=5)  # 2026-01-01 .. 04-05
    ep[:, 5] = wp[:, 5] = 1048
    events = detect_windowed(ts, ep, wp)
    stuck = [event for event in events if 5 in event.pair_indices]
    assert [(event.predicted, event.pair_indices) for event in stuck] == [("corrupt", [5])]
    assert stuck[0].onset_at.date().isoformat() == "2026-01-01"
    assert stuck[0].end_at.date().isoformat() == "2026-04-05"


def test_wp_alone_at_the_ceiling_is_not_stuck():
    ts, ep, wp = series()
    wp[:, 5] = 1048  # EP keeps moving below: a reading pinned by WP alone
    assert quality_of(ts, ep, wp).counts()["stuck_ceiling"] == 0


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
    assert event.features["corrupt_glitch"] > 0


def test_one_outlier_does_not_move_the_ceiling():
    """The ceiling is a high percentile, not the maximum: one plausible 1900 mV reading leaves it at
    the M5's 1000 mV, and a jump to 1048 and back is still a glitch."""
    ts, ep, wp = series()
    wp[100, 0] = 1900
    assert _ceiling(ep.astype(np.float32), wp.astype(np.float32), DEFAULT_PARAMS) == 1000
    row = int(np.flatnonzero(rows_between(ts, 9, 1))[0])
    wp[row, [1, 4, 6]] = 1048
    assert quality_of(ts, ep, wp).flags["glitch"][:, [1, 4, 6]].sum() == 3


def test_the_ceiling_follows_a_device_reading_higher_than_the_m5():
    ts, ep, wp = series()
    wp[:, :4] += 2000  # an older smartbox: half its sensors near 2100 mV
    assert _ceiling(ep.astype(np.float32), wp.astype(np.float32), DEFAULT_PARAMS) > 2000
    assert quality_of(ts, ep, wp).counts()["glitch"] == 0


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


@pytest.mark.parametrize("value", [-60, 5000])
def test_physically_impossible_values_are_corrupt(value):
    ts, ep, wp = series()
    bad = rows_between(ts, 10, 2)
    for s in (0, 3, 7):
        (ep if value < 0 else wp)[bad, s] = value
    quality = quality_of(ts, ep, wp)
    assert quality.flags["range"][:, [0, 3, 7]].any(axis=0).all() and quality.flags["range"].sum() == 12
    event = only_corrupt(detect(ts, ep, wp), [0, 3, 7], 10, tolerance_h=1)
    assert event.features["corrupt_range"] > 0


def test_slightly_negative_readings_in_the_noise_are_no_fault():
    """A quiet sensor around 0 mV reads -1 now and then (project 6001): ADC offset, inside the
    noise floor - not physically impossible."""
    ts, ep, wp = series()
    ep[:, :4], wp[:, :4] = 0, 1
    wp[::7, :4] = -1
    ep[::11, :4] = -7
    assert quality_of(ts, ep, wp).counts()["range"] == 0
    assert corrupt_events(detect(ts, ep, wp)) == []


def test_a_device_reading_above_the_adc_scale_all_along_has_its_own_scale():
    """smartex is devices (projects 8094, 8100): EP 0, WP 2000 .. 9000 in every row - another
    scale, not impossible values."""
    ts, ep, wp = series()
    rng = np.random.default_rng(7)
    ep[:] = 0
    wp[:] = rng.integers(2000, 9500, wp.shape)
    assert quality_of(ts, ep, wp).counts()["range"] == 0
    wp[:] = rng.integers(2000, 4096, wp.shape)  # above the ADC's scale in a few rows only (8094)
    wp[::9] = 4200
    assert quality_of(ts, ep, wp).counts()["range"] == 0


def test_short_rows_are_corrupt_for_their_missing_pairs():
    ts, ep, wp = series()
    short = rows_between(ts, 11, 4)
    ep, wp = ep.astype(float), wp.astype(float)
    ep[short, 5:] = wp[short, 5:] = np.nan
    quality = quality_of(ts, ep, wp, pairs=SENSORS)
    assert quality.flags["length"][:, 5:].sum() == 3 * 8 and quality.flags["length"][:, :5].sum() == 0
    event = only_corrupt(detect(ts, ep, wp, pairs=SENSORS), [5, 6, 7], 11, tolerance_h=1)
    assert event.features["corrupt_length"] > 0


def test_a_lasting_change_of_the_number_of_pairs_is_a_reprovisioning():
    """The device sends two more pairs for its last five days: no short deviation, no fault -
    neither against the most frequent count nor against the declared one."""
    ts, ep, wp = series(sensors=SENSORS + 2)
    ep, wp = ep.astype(float), wp.astype(float)
    ep[ts < day(DAYS - 5), SENSORS:] = wp[ts < day(DAYS - 5), SENSORS:] = np.nan
    for pairs in (None, SENSORS, SENSORS + 2):
        assert quality_of(ts, ep, wp, pairs=pairs).counts()["length"] == 0
    assert corrupt_events(detect(ts, ep, wp, pairs=SENSORS + 2)) == []


def test_rows_short_against_the_declared_count_are_flagged_even_where_frequent():
    """Truncated rows in short bursts, 40 % of all rows: the declared count names the missing pairs."""
    ts, ep, wp = series()
    ep, wp = ep.astype(float), wp.astype(float)
    short = (np.arange(len(ts)) % 5) < 2
    ep[short, 6:] = wp[short, 6:] = np.nan
    flagged = quality_of(ts, ep, wp, pairs=SENSORS).flags["length"]
    assert flagged[:, 6:].any() and not flagged[:, :6].any()


def test_identical_values_on_many_sensors_at_once_are_corrupt():
    ts, ep, wp = series()
    row = int(np.flatnonzero(rows_between(ts, 12, 1))[0])
    ep[row, :5], wp[row, :5] = 7, 300
    quality = quality_of(ts, ep, wp)
    assert quality.flags["identical"][:, :5].sum() == 5 and quality.flags["identical"][:, 5:].sum() == 0
    event = only_corrupt(detect(ts, ep, wp), [0, 1, 2, 3, 4], 12, tolerance_h=1)
    assert event.features["corrupt_identical"] > 0


def test_sensors_sharing_an_idle_value_anyway_are_not_identical():
    ts, ep, wp = series()
    ep[:, :6], wp[:, :6] = 1, 4  # idle, the same quantised value on most sensors all along
    assert quality_of(ts, ep, wp).counts()["identical"] == 0


def test_quiet_sensors_dropping_together_inside_the_noise_are_not_identical():
    """All sensors idle at a few mV, then together at (2, 2) or (0, 0) (projects 4113, 5919): the
    device is quiet - no value outside the noise floor was copied."""
    ts, ep, wp = series()
    rng = np.random.default_rng(5)
    ep[:] = rng.integers(3, 5, ep.shape)
    wp[:] = rng.integers(7, 11, wp.shape)  # each sensor a little different: 3..4 / 7..10 mV
    ep[::2], wp[::2] = 0, 0  # every other row all at (0, 0) - a jump of 10 mV and more
    ep[1::6], wp[1::6] = 2, 2
    assert quality_of(ts, ep, wp).counts()["identical"] == 0
    assert corrupt_events(detect(ts, ep, wp)) == []


def test_quiet_sensors_shifting_together_by_less_than_the_floor_are_not_identical():
    """All sensors at (13..14, 17), then together at (6, 9) (project 5790): the whole device moved
    by a few mV - inside the noise floor, no value copied."""
    ts, ep, wp = series()
    rng = np.random.default_rng(9)
    ep[:] = rng.integers(13, 15, ep.shape)
    wp[:] = 17
    ep[::6], wp[::6] = 6, 9
    ep[3::6], wp[3::6] = 7, 9  # a halving: 7 + 8 mV, as much as the floor - |WP - EP| stays tiny
    low_pulldown = {**DEFAULT_PARAMS, "noise_floor": 15.0}  # 17 mV is above the floor there
    assert quality_of(ts, ep, wp, params=low_pulldown).counts()["identical"] == 0


# ---------------------------------------------------------------------------- leaks keep their class


def two_sensor_leak():
    ts, ep, wp = series()
    synth.add_leak(wp, ts, [0, 1], day(8), height=120)
    return ts, ep, wp


def test_a_two_sensor_leak_with_one_glitch_stays_a_leak():
    ts, ep, wp = two_sensor_leak()
    wp[int(np.flatnonzero(rows_between(ts, 8, 3))[2]), 1] = 0  # one reading of 0 during the rise
    assert quality_of(ts, ep, wp).counts()["glitch"] == 1
    events = detect(ts, ep, wp)
    assert [(event.predicted, event.pair_indices) for event in events] == [("leak", [0, 1])]
    assert events[0].scores["corrupt"] < 0.1


def test_a_two_sensor_leak_with_one_short_row_stays_a_leak():
    ts, ep, wp = two_sensor_leak()
    ep, wp = ep.astype(float), wp.astype(float)
    row = int(np.flatnonzero(rows_between(ts, 8, 3))[2])
    ep[row, 1:] = wp[row, 1:] = np.nan  # a truncated row: all pairs from the second on missing
    assert quality_of(ts, ep, wp, pairs=SENSORS).counts()["length"] > 0
    events = detect(ts, ep, wp, pairs=SENSORS)
    assert [(event.predicted, event.pair_indices) for event in events] == [("leak", [0, 1])]


def test_a_leak_saturating_at_the_ceiling_stays_a_leak():
    """The leak drives WP to the ADC's ceiling, pinned there for over a day, then decays: the
    frozen stretch after the rise is the leak's own, no corrupt event."""
    ts, ep, wp = series()
    synth.add_leak(wp, ts, [0, 1], day(8), height=3000, decay_h=40)
    wp[:, :2] = np.minimum(wp[:, :2], 1048)
    ep[:, :2] = np.where(wp[:, :2] == 1048, 2, ep[:, :2])  # the pinned pair: exactly the same readings
    quality = quality_of(ts, ep, wp)
    assert quality.flags["frozen"][:, :2].any() and not quality.flags["stuck_ceiling"].any()
    events = detect(ts, ep, wp)
    assert [event.predicted for event in events] == ["leak"]
    assert events[0].scores["corrupt"] < 0.1


def test_a_corrupt_founder_is_split_off_and_the_rest_stays_a_leak():
    """Sensor 2 jumps with the leak but its readings are impossible (5000 mV) for 6 h: it leaves
    the leak as a corrupt event of its own, the leak keeps sensors 0 and 1."""
    ts, ep, wp = two_sensor_leak()
    wp[rows_between(ts, 8, 6), 2] = 5000
    events = detect(ts, ep, wp)
    leak = [event for event in events if event.predicted == "leak"]
    assert len(leak) == 1 and leak[0].pair_indices == [0, 1]
    corrupt = corrupt_events(events)
    assert len(corrupt) == 1 and corrupt[0].pair_indices == [2]


# ---------------------------------------------------------------------------- windows


def frozen_across_january():
    ts, ep, wp = synth.flat(70, SENSORS, level=LEVEL, jitter=2, seed=5)  # 2026-01-01 .. 03-11
    frozen = (ts >= np.datetime64("2026-01-25")) & (ts < np.datetime64("2026-02-10"))
    ep[frozen, 3], wp[frozen, 3] = 3, 85
    return ts, ep, wp


def test_a_freeze_across_a_month_boundary_is_one_event():
    """Detected month by month (as the scan does): each window reports its part from its core
    start on, the parts are joined - one event from the freeze's start to its end."""
    events = corrupt_events(detect_windowed(*frozen_across_january()))
    assert len(events) == 1 and events[0].pair_indices == [3]
    assert events[0].onset_at.date().isoformat() == "2026-01-25"
    assert events[0].end_at.date().isoformat() == "2026-02-09"


def test_a_scan_starting_inside_a_fault_reports_it_from_its_start():
    start = np.datetime64("2026-02-03T00:00").item()
    events = corrupt_events(detect_windowed(*frozen_across_january(), start=start))
    assert len(events) == 1 and events[0].onset_at == start and events[0].pair_indices == [3]


# ---------------------------------------------------------------------------- features and score


def test_quality_features_are_weighted_per_sensor():
    ts, ep, wp = series()
    frozen = rows_between(ts, 8, 48)
    ep[frozen, 2], wp[frozen, 2] = 3, 85
    keep = ~rows_between(ts, 9, 12)  # 12 h without any row inside the frozen stretch
    quality = quality_of(ts[keep], ep[keep], wp[keep])
    cell = int((day(8) - synth.START) // np.timedelta64(30, "m"))
    # sensors 1 (clean) and 2 (frozen for 2 of the 4 days, the rise all frozen)
    feats = quality_features(quality, [1, 2], [cell, cell], cell + 7, cell + 191)
    assert set(feats) == set(QUALITY_KEYS)
    assert feats["corrupt_share"] == pytest.approx(72 / 168 / 2)
    assert feats["corrupt_frozen"] == feats["corrupt_share"] and feats["corrupt_identical"] == 0
    assert feats["corrupt_rise"] == pytest.approx(0.5)
    assert feats["gap_share"] == pytest.approx(24 / 192)
    assert all(math.isnan(value) for value in quality_features(None, [1], [0], 5, 10).values())


def test_corrupt_score_formula():
    assert corrupt_score({}) == 0 and corrupt_score({"corrupt_rise": float("nan")}) == 0
    assert corrupt_score({"corrupt_rise": 0.0, "gap_share": 0.2}) == 0  # gaps up to the tolerance: nothing
    assert corrupt_score({"corrupt_rise": 0.5}) == pytest.approx(0.5)
    assert corrupt_score({"corrupt_rise": 1.0}) > 0.99
    # flags elsewhere in the event (not on the rise) do not count
    assert corrupt_score({"corrupt_share": 1.0, "corrupt_rise": 0.0}) == 0
    assert corrupt_score({"corrupt_rise": 0.0, "gap_share": 1.0}) == pytest.approx(1 / (1 + math.exp(1)))


def test_corrupt_score_damps_the_other_classes():
    features = {"duration_cells": 20, "retain_5d": 0.9, "fall_sharpness": 0.1, "decay_r2": 0.2,
                "roughness": 0.0, "returned": False, "complete": True}
    clean = score(features, "edge")
    assert clean["corrupt"] == 0 and max(clean, key=clean.get) == "step"
    corrupt = score({**features, "corrupt_rise": 1.0}, "edge")
    assert max(corrupt, key=corrupt.get) == "corrupt"
    assert corrupt["step"] == pytest.approx(clean["step"] * (1 - corrupt["corrupt"]))
    assert corrupt["none"] == pytest.approx(1 - corrupt["corrupt"])
