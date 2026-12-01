"""The potential funnel ("Potentialtrichter") of an event (helper/measure_events/funnel.py):
a leak lets the potential rise most at its place and less with the distance - its neighbours
take part, the values fall ring by ring and far away nothing changes. A single sensor rising
alone (a point) or the whole area rising (rain, an overlay) is no funnel."""
import math

import numpy as np
import pytest

from progeo.helper.measure_events import DEFAULT_PARAMS, detect
from progeo.helper.measure_events.features import FEATURE_KEYS
from progeo.helper.measure_events.funnel import FUNNEL_KEYS, funnel_features, funnel_score
from progeo.tests import measure_events_synth as synth

SIDE = 7  # a 7 x 7 grid of sensors, 3 m apart
SPACING = 3.0
POSITIONS = np.array([[(i % SIDE) * SPACING, (i // SIDE) * SPACING] for i in range(SIDE * SIDE)], dtype=float)
CENTRE = 3 * SIDE + 3  # the middle sensor


def distances(centre=CENTRE):
    return np.hypot(*(POSITIONS - POSITIONS[centre]).T) / SPACING


def funnel_delta(height=300.0, width=1.2, centre=CENTRE):
    """A funnel: the change falls exponentially with the distance (in spacings)."""
    return height * np.exp(-distances(centre) / width)


def test_a_funnel_falls_ring_by_ring_and_scores_high():
    features = funnel_features(funnel_delta(), POSITIONS, [CENTRE])

    assert features["funnel_score"] > 0.8
    # The first ring: the four direct neighbours (1 spacing) and the four diagonal ones (1.41).
    assert math.exp(-math.sqrt(2) / 1.2) <= features["funnel_ring1"] <= math.exp(-1 / 1.2)
    assert features["funnel_ring2"] < features["funnel_ring1"]
    assert features["funnel_outer"] < 0.1
    assert features["funnel_rho"] < -0.8
    # The decay width it was built with (in sensor spacings).
    assert features["funnel_lambda"] == pytest.approx(1.2, rel=0.25)
    assert features["funnel_n"] >= 20


def test_a_single_sensor_rising_alone_is_a_point_not_a_funnel():
    delta = np.zeros(SIDE * SIDE)
    delta[CENTRE] = 300

    features = funnel_features(delta, POSITIONS, [CENTRE])

    assert features["funnel_ring1"] == 0
    assert features["funnel_score"] < 0.1


def test_the_whole_area_rising_is_no_funnel():
    # Rain or an overlay: everything rises, the middle a little more.
    delta = 200 + funnel_delta(height=60)

    features = funnel_features(delta, POSITIONS, [CENTRE])

    assert features["funnel_outer"] > 0.5
    assert features["funnel_score"] < 0.1


def test_the_centre_is_the_strongest_member_and_refined_between_the_sensors():
    # The leak lies half a spacing right of the middle sensor: its right neighbour reads almost as much.
    leak = POSITIONS[CENTRE] + [SPACING / 2, 0]
    delta = 300 * np.exp(-np.hypot(*(POSITIONS - leak).T) / SPACING / 1.0)

    features = funnel_features(delta, POSITIONS, [CENTRE - 1, CENTRE, CENTRE + 1])

    assert features["funnel_dx"] == pytest.approx(0.5, abs=0.2)
    assert features["funnel_dy"] == pytest.approx(0.0, abs=0.1)
    assert features["funnel_score"] > 0.5


def test_without_positions_or_change_there_is_no_funnel_to_judge():
    unknown = np.full((SIDE * SIDE, 2), np.nan)
    assert all(math.isnan(value) for value in funnel_features(funnel_delta(), unknown, [CENTRE]).values())
    falling = -funnel_delta()
    assert math.isnan(funnel_features(falling, POSITIONS, [CENTRE])["funnel_score"])
    assert math.isnan(funnel_features(funnel_delta(), None, [CENTRE])["funnel_score"])


def test_a_neighbour_rising_more_than_the_centre_is_no_funnel_around_it():
    # The event's strongest member is the middle sensor, but its right neighbour (not a member)
    # rose more - the funnel's middle lies elsewhere.
    delta = funnel_delta(centre=CENTRE + 1)
    delta[CENTRE] = delta[CENTRE + 1] * 0.6

    features = funnel_features(delta, POSITIONS, [CENTRE])

    assert features["funnel_near_max"] > 1.5
    assert features["funnel_score"] < 0.1
    # Around the right sensor it is one.
    assert funnel_features(delta, POSITIONS, [CENTRE + 1])["funnel_score"] > 0.8


def test_the_far_sensors_falling_against_the_centre_is_no_local_event():
    # A seesaw: the middle rises, the far ring falls as much - a disturbance of the device.
    delta = funnel_delta()
    far = distances() >= 3.5
    delta[far] = -150

    features = funnel_features(delta, POSITIONS, [CENTRE])

    assert features["funnel_outer"] < -0.3
    # No funnel (from 0.5) - without the falling ring it would be one (about 0.9).
    assert features["funnel_score"] < 0.2


def test_every_event_carries_the_funnel_features():
    assert set(FUNNEL_KEYS) <= set(FEATURE_KEYS)


@pytest.mark.parametrize(
    ("heights", "funnel"),
    [
        (funnel_delta(height=150, width=1.2), True),
        (np.where(np.arange(SIDE * SIDE) == CENTRE, 150.0, 0.0), False),
    ],
)
def test_detect_finds_the_funnel_of_a_leak_on_a_grid(heights, funnel):
    ts, ep, wp = synth.flat(30, SIDE * SIDE, jitter=1, seed=4)
    for sensor, height in enumerate(heights):
        if height >= 5:
            synth.add_leak(wp, ts, sensor, "2026-01-15T06:00", height=float(height), decay_h=72)

    events = [event for event in detect(ts, ep, wp, DEFAULT_PARAMS, positions=POSITIONS)
              if CENTRE in event.pair_indices]

    assert events, "the leak is found"
    score = events[0].features["funnel_score"]
    assert (score > 0.5) is funnel, score


def test_funnel_score_of_a_ring_far_above_its_tiny_centre_is_0_not_an_overflow():
    # projects 5838, 5959: ring 2 ~ 1e3 times the centre's change made exp(-x) overflow - the scan stopped
    assert funnel_score(0.2, 60.0, 0.1, -0.9) == 0.0
    assert funnel_score(0.2, 0.1, 0.1, -0.9) > 0.5  # unchanged where nothing overflows
