"""rules-7: the sensors of an event are linked by their place (helper/measure_events/link.py) -
the same measuring line (MPLE) or near each other on the plan - and the positions and lines
come from the location's measure points (scan.layout_of)."""
import math

import numpy as np
import pytest

from progeo.helper.measure_events import DEFAULT_PARAMS, detect
from progeo.helper.measure_events.candidates import Group
from progeo.helper.measure_events.link import Linkage
from progeo.helper.measure_events.scan import layout_of
from progeo.helper.measure_events.scoring import score
from progeo.tests import measure_events_synth as synth
from progeo.tests.factories import DB, make_account, make_device, make_location, make_measure_point
from progeo.v1.models import ProgeoLageplan

SIDE = 7  # a 7 x 7 grid of sensors, 3 m apart
SPACING = 3.0
POSITIONS = np.array([[(i % SIDE) * SPACING, (i // SIDE) * SPACING] for i in range(SIDE * SIDE)], dtype=float)
NO_LINES = np.full(SIDE * SIDE, -1)
# Two corners far apart: top left and bottom right.
CORNER_A = [0, 1, SIDE]
CORNER_B = [SIDE * SIDE - 1, SIDE * SIDE - 2, SIDE * SIDE - 1 - SIDE]


def group_of(sensors):
    return Group(10, sorted(sensors), "edge", [10] * len(sensors))


def test_neighbours_are_linked_far_ones_not():
    linkage = Linkage.of(POSITIONS, NO_LINES, DEFAULT_PARAMS, SIDE * SIDE)

    assert linkage.parts(CORNER_A + CORNER_B) == [sorted(CORNER_A), sorted(CORNER_B)]
    # A chain of neighbours is one part, however long.
    assert linkage.parts(list(range(SIDE))) == [list(range(SIDE))]


def test_the_same_measuring_line_links_however_far():
    lines = NO_LINES.copy()
    lines[0] = lines[SIDE * SIDE - 1] = 149

    linkage = Linkage.of(POSITIONS, lines, DEFAULT_PARAMS, SIDE * SIDE)

    assert linkage.parts([0, SIDE * SIDE - 1]) == [[0, SIDE * SIDE - 1]]
    assert linkage.lines_of([0, 1, SIDE * SIDE - 1]) == 1
    assert math.isnan(linkage.lines_of([1, 2]))


def test_a_group_splits_into_its_linked_parts():
    linkage = Linkage.of(POSITIONS, NO_LINES, DEFAULT_PARAMS, SIDE * SIDE)
    group = Group(10, sorted(CORNER_A + CORNER_B), "edge", [12 if s in CORNER_B else 10 for s in sorted(CORNER_A + CORNER_B)])

    parts = linkage.split(group, DEFAULT_PARAMS)

    assert [part.sensors for part in parts] == [sorted(CORNER_A), sorted(CORNER_B)]
    assert [part.onset for part in parts] == [10, 12]  # each its earliest member
    assert parts[1].cells == [12, 12, 12]


def test_the_whole_area_rising_stays_one_group():
    # Only the direct neighbours linked: every second sensor - half the plan - lies apart.
    params = dict(DEFAULT_PARAMS, link_spacings=1.2)
    linkage = Linkage.of(POSITIONS, NO_LINES, params, SIDE * SIDE)
    scattered = list(range(0, SIDE * SIDE, 2))

    assert len(linkage.parts(scattered)) == len(scattered)
    # Covering half of the placed sensors: an area rising, one event.
    assert linkage.split(group_of(scattered), params) == [group_of(scattered)]
    assert len(linkage.split(group_of(scattered[:4]), params)) == 4


def test_sensors_without_place_stay_with_the_largest_part():
    positions = POSITIONS.copy()
    positions[20] = np.nan  # not on the plan
    linkage = Linkage.of(positions, NO_LINES, DEFAULT_PARAMS, SIDE * SIDE)

    parts = linkage.split(group_of([*CORNER_A, *CORNER_B, 20]), DEFAULT_PARAMS)

    assert [part.sensors for part in parts] == [sorted([*CORNER_A, 20]), sorted(CORNER_B)]


def test_recruits_join_only_when_linked():
    positions = POSITIONS.copy()
    positions[30] = np.nan
    linkage = Linkage.of(positions, NO_LINES, DEFAULT_PARAMS, SIDE * SIDE)

    # 2 is next to the event, 3 next to 2 (linked through it), 48 far away, 30 not placed.
    assert linkage.joining([0, 1], [2, 3, 48, 30]) == [2, 3, 30]


def test_without_positions_or_lines_there_is_nothing_to_link():
    assert Linkage.of(None, None, DEFAULT_PARAMS, 5) is None
    assert Linkage.of(np.full((5, 2), np.nan), np.full(5, -1), DEFAULT_PARAMS, 5) is None


def leaks_at(sensors_sets, seed=4):
    ts, ep, wp = synth.flat(30, SIDE * SIDE, jitter=1, seed=seed)
    for sensors in sensors_sets:
        for sensor in sensors:
            synth.add_leak(wp, ts, sensor, "2026-01-15T06:00", height=150.0, decay_h=72)
    return ts, ep, wp


def test_detect_splits_two_leaks_far_apart_at_the_same_hour():
    ts, ep, wp = leaks_at([CORNER_A, CORNER_B])

    linked = detect(ts, ep, wp, DEFAULT_PARAMS, positions=POSITIONS, lines=NO_LINES)
    unplaced = detect(ts, ep, wp, DEFAULT_PARAMS)

    assert sorted(sorted(event.pair_indices) for event in linked) == [sorted(CORNER_A), sorted(CORNER_B)]
    # Without a plan: rising at the same time is all there is - one event (rules-6).
    assert [sorted(event.pair_indices) for event in unplaced] == [sorted(CORNER_A + CORNER_B)]


def test_detect_keeps_two_corners_on_one_measuring_line_together():
    ts, ep, wp = leaks_at([CORNER_A, CORNER_B])
    lines = NO_LINES.copy()
    lines[CORNER_A + CORNER_B] = 7

    events = detect(ts, ep, wp, DEFAULT_PARAMS, positions=POSITIONS, lines=lines)

    assert [sorted(event.pair_indices) for event in events] == [sorted(CORNER_A + CORNER_B)]
    assert events[0].features["lines_n"] == 1


@pytest.mark.parametrize(("funnel", "raised"), [(float("nan"), False), (0.0, False), (0.9, True)])
def test_a_potential_funnel_raises_the_leak_score(funnel, raised):
    features = {"duration_cells": 200, "retain_5d": 0.3, "fall_sharpness": 0.2, "decay_r2": 0.7,
                "roughness": 0.05, "returned": True, "complete": True, "funnel_score": funnel}
    plain = score({**features, "funnel_score": None}, "edge")["leak"]

    leak = score(features, "edge")["leak"]

    assert (leak > plain) is raised and leak <= 1
    if not raised:
        assert leak == pytest.approx(plain)


@pytest.fixture
def location():
    return make_location(make_account(), project_id=4711)


def test_layout_reads_the_locations_points_on_one_plan(location):
    device = make_device(location, sensor_count=5)
    other = make_device(location)
    plan = ProgeoLageplan.objects.using(DB).create(location=location, name="EG")
    side = ProgeoLageplan.objects.using(DB).create(location=location, name="Garage")
    make_measure_point(location, 1, name="149-1", nx=0.1, ny=0.2, lageplan=plan)  # no device: the location's
    make_measure_point(location, 2, name="149-2", nx=0.2, ny=0.2, lageplan=plan, device=device)
    make_measure_point(location, 2, nx=0.9, ny=0.9, lageplan=plan)  # the device's own point wins
    make_measure_point(location, 3, nx=0.3, ny=0.2, lageplan=plan, device=other)  # another device's
    make_measure_point(location, 4, nx=0.5, ny=0.6, nx_end=0.7, ny_end=0.6, lageplan=plan)  # a dm band
    make_measure_point(location, 5, name="150-1", nx=0.5, ny=0.5, lageplan=side)  # on another plan

    positions, lines = layout_of(DB, device, 6)

    # No image: the normalized place as it is; a band counts at its middle.
    assert positions[:2].tolist() == [[0.1, 0.2], [0.2, 0.2]]
    assert np.isnan(positions[2]).all()
    assert positions[3] == pytest.approx([0.6, 0.6])
    assert np.isnan(positions[4:]).all()
    # The line is known from the name whatever the plan.
    assert lines.tolist() == [149, 149, -1, -1, 150, -1]


def test_layout_without_points_or_location_is_unknown(location):
    device = make_device(location)
    positions, lines = layout_of(DB, device, 3)
    assert np.isnan(positions).all() and (lines == -1).all()
    loose = make_device(None)
    assert np.isnan(layout_of(DB, loose, 2)[0]).all()
