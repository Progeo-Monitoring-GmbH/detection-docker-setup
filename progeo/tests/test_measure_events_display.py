"""The staff chart's full-resolution series (helper/measure_events/display.py)."""
import numpy as np

from progeo.helper.measure_events import display


def minutes(*values):
    return np.datetime64("2026-01-08T00:00") + np.array(values, dtype="timedelta64[m]")


def test_at_times_takes_a_sample_at_the_very_time_and_interpolates_between_close_ones():
    source, values = minutes(0, 60, 240), [4.0, 6.0, 8.0]
    out = display.at_times(source, values, minutes(0, 30, 60, 150, 300), max_gap_min=90)
    # 30: between 0 and 60; 150: the samples around it lie 180 min apart; 300: after the last.
    np.testing.assert_allclose(out, [4.0, 5.0, 6.0, np.nan, np.nan])


def test_at_times_with_no_gap_only_matches_the_very_times():
    out = display.at_times(minutes(0, 10), [1.0, np.nan], minutes(0, 5, 10), max_gap_min=0)
    np.testing.assert_allclose(out, [1.0, np.nan, np.nan])


def test_gap_times_leaves_evenly_spaced_readings_alone():
    ts = minutes(0, 10, 20, 40)  # one reading missed: no outage
    times, positions = display.gap_times(ts)
    assert np.array_equal(times, ts.astype("datetime64[us]")) and positions.tolist() == [0, 1, 2, 3]


def test_gap_times_frames_an_outage_with_two_empty_rows():
    # Hourly: 3 intervals silent is no outage yet, 181 min is - rows one hour after and before it.
    assert len(display.gap_times(minutes(0, 60, 120, 300))[0]) == 4
    times, positions = display.gap_times(minutes(0, 60, 120, 180, 361))
    assert times[4] == np.datetime64("2026-01-08T04:00") and times[5] == np.datetime64("2026-01-08T05:01")
    assert positions.tolist() == [0, 1, 2, 3, 6]
    values = display.spread([1.0, 2.0, 3.0, 4.0, 5.0], positions, len(times))
    np.testing.assert_allclose(values, [1, 2, 3, 4, np.nan, np.nan, 5])


def test_gap_times_needs_at_least_two_hours_of_silence():
    # 10-min data: 3 intervals would be 30 min - an outage only from 2 h on.
    assert len(display.gap_times(minutes(0, 10, 20, 140))[0]) == 4
    assert len(display.gap_times(minutes(0, 10, 20, 141))[0]) == 6
