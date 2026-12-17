"""smartex® mx-PEEL computed suspicion points: the aggregation itself
(helper/suspicion_clusters.py, weighted_heatmap.find_peaks without scipy)
and /v1/alarm/computed-clusters/ (window, scoping, permissions)."""
from datetime import timedelta

import numpy as np
import pytest
from django.utils import timezone

from progeo.helper import suspicion_clusters as sc
from progeo.helper.weighted_heatmap import find_peaks
from progeo.tests import factories as f

MEASURE = ("module_measurements_enabled",)


# -- find_peaks (numpy) ------------------------------------------------------

def test_find_peaks_finds_two_separate_maxima_without_scipy():
    grid = np.zeros((20, 20))
    grid[5, 5] = 1.0
    grid[15, 14] = 0.5

    peaks = find_peaks(grid, min_distance=2, threshold_rel=0.2)

    assert [(peak["row"], peak["col"]) for peak in peaks] == [(5, 5), (15, 14)]


def test_find_peaks_counts_a_flat_top_once_and_drops_weak_ones():
    grid = np.zeros((10, 10))
    grid[4, 4] = grid[4, 5] = 1.0
    grid[8, 8] = 0.1

    peaks = find_peaks(grid, min_distance=2, threshold_rel=0.2)

    assert len(peaks) == 1
    assert peaks[0]["value"] == 1.0


# -- compute_points ------------------------------------------------------------

def _sensor(sensor_id, x, y, weight=2.0, state="neu", active=True, **fields):
    return {
        "sensor_id": sensor_id, "x": x, "y": y, "weight": weight, "state": state, "active": active,
        "severity": "alarm", "max_value": 200, "exceedance": 2.0, "first_seen": None, "last_seen": None,
        "readings": 3, "alarm_ids": [sensor_id * 10], "pending_ack_alarm_ids": [sensor_id * 10] if state == "neu" else [],
        **fields,
    }


# A 10 x 10 roof of sensors 0.1 apart.
GRID = [(x / 10, y / 10) for x in range(10) for y in range(10)]


def test_two_separated_clusters_give_two_points():
    sensors = [
        _sensor(1, 0.1, 0.1), _sensor(2, 0.2, 0.1), _sensor(3, 0.1, 0.2),
        _sensor(4, 0.8, 0.8), _sensor(5, 0.9, 0.8),
    ]

    points = sc.compute_points(sensors, GRID)

    assert len(points) == 2
    assert sorted(point["sensor_ids"] for point in points) == [[1, 2, 3], [4, 5]]
    first = next(point for point in points if point["sensor_ids"] == [1, 2, 3])
    assert first["x"] == pytest.approx(0.133, abs=0.05)
    assert first["y"] == pytest.approx(0.133, abs=0.05)
    assert first["pending_ack_alarm_ids"] == [10, 20, 30]
    # The larger group is the stronger one.
    assert points[0]["sensor_ids"] == [1, 2, 3]
    assert points[0]["strength"] == 1.0


def test_a_single_weak_resolved_sensor_is_dropped():
    sensors = [
        _sensor(1, 0.1, 0.1, weight=5), _sensor(2, 0.2, 0.1, weight=5), _sensor(3, 0.1, 0.2, weight=5),
        _sensor(9, 0.9, 0.9, weight=0.5, state="geloest", active=False),
    ]

    points = sc.compute_points(sensors, GRID)

    assert [point["sensor_ids"] for point in points] == [[1, 2, 3]]


def test_an_mx_system_keeps_a_weak_resolved_sensor():
    """mx: a hole in the sealing only shows while it rains - a dry spell
    resolves the alarm, not the leak."""
    sensors = [
        _sensor(1, 0.1, 0.1, weight=5), _sensor(2, 0.2, 0.1, weight=5), _sensor(3, 0.1, 0.2, weight=5),
        _sensor(9, 0.9, 0.9, weight=0.5, state="geloest", active=False),
    ]

    points = sc.compute_points(sensors, GRID, keep_resolved=True)

    assert sorted(point["sensor_ids"] for point in points) == [[1, 2, 3], [9]]
    resolved = next(point for point in points if point["sensor_ids"] == [9])
    assert (resolved["state"], resolved["active"]) == ("geloest", False)


@pytest.mark.parametrize("project_type, kept", [(7, True), (8, True), (9, True), (1, False), (3, False), (11, False)])
def test_only_the_mx_systems_keep_resolved_points(project_type, kept):
    assert sc.keeps_resolved(project_type) is kept


def test_a_weak_but_active_sensor_is_never_hidden():
    sensors = [
        _sensor(1, 0.1, 0.1, weight=5), _sensor(2, 0.2, 0.1, weight=5), _sensor(3, 0.1, 0.2, weight=5),
        _sensor(9, 0.9, 0.9, weight=0.5, state="neu", active=True),
    ]

    points = sc.compute_points(sensors, GRID)

    assert sorted(point["sensor_ids"] for point in points) == [[1, 2, 3], [9]]


def test_a_band_between_two_peaks_goes_to_its_ends_not_single_points():
    # The roof's edge alarming from end to end - strong at both ends, weak between.
    sensors = [_sensor(10 + k, 0.0, k / 10, weight=8.0 if k in (0, 1, 8, 9) else 1.0) for k in range(10)]

    points = sc.compute_points(sensors, GRID)

    assert sorted(point["sensor_ids"] for point in points) == [[10, 11, 12, 13, 14], [15, 16, 17, 18, 19]]


def test_weak_active_neighbours_far_from_every_peak_are_one_point():
    sensors = [
        _sensor(1, 0.1, 0.1, weight=5), _sensor(2, 0.2, 0.1, weight=5), _sensor(3, 0.1, 0.2, weight=5),
        # Weak, open, side by side (one diagonal) - far from the strong group.
        _sensor(7, 0.8, 0.8, weight=0.3), _sensor(8, 0.9, 0.8, weight=0.3), _sensor(9, 0.8, 0.9, weight=0.6),
        # One sensor further, after a gap: a point of its own.
        _sensor(6, 0.5, 0.9, weight=0.3),
    ]

    points = sc.compute_points(sensors, GRID)

    assert sorted(point["sensor_ids"] for point in points) == [[1, 2, 3], [6], [7, 8, 9]]
    bundle = next(point for point in points if point["sensor_ids"] == [7, 8, 9])
    # At the group's weighted centre.
    assert (bundle["x"], bundle["y"]) == (pytest.approx(0.825), pytest.approx(0.85))


def test_a_resolved_neighbour_of_a_point_joins_it():
    sensors = [
        _sensor(1, 0.1, 0.1, weight=5), _sensor(2, 0.2, 0.1, weight=5), _sensor(3, 0.1, 0.2, weight=5),
        # Weak and resolved: 4 lies within reach of the point, 5 only next to 4
        # (dropped before - a weak resolved sensor left over).
        _sensor(4, 0.3, 0.1, weight=0.2, state="geloest", active=False),
        _sensor(5, 0.4, 0.1, weight=0.2, state="geloest", active=False),
    ]

    points = sc.compute_points(sensors, GRID)

    assert [point["sensor_ids"] for point in points] == [[1, 2, 3, 4, 5]]


def test_points_carry_the_worst_state():
    sensors = [_sensor(1, 0.5, 0.5, state="geloest", active=False), _sensor(2, 0.6, 0.5, state="quittiert")]

    (point,) = sc.compute_points(sensors, GRID)

    assert point["state"] == "quittiert"
    assert point["active"] is True
    assert point["id"] == "computed-1"


def test_sigma_follows_the_sensor_spacing():
    assert sc.sigma_for(GRID) == pytest.approx(0.1)
    assert sc.sigma_for([(0, 0), (0.001, 0)]) == sc.SIGMA_MIN
    assert sc.sigma_for([(0.5, 0.5)]) == sc.SIGMA_DEFAULT


def test_sensor_weight_grows_with_exceedance_and_readings():
    assert sc.sensor_weight(200, 100, 0) == pytest.approx(2.0)
    assert sc.sensor_weight(200, 100, 10) > sc.sensor_weight(200, 100, 1)
    assert sc.sensor_weight(10_000, 100, 0) == sc.MAX_EXCEEDANCE


def test_no_sensors_no_points():
    assert sc.compute_points([], GRID) == []


# -- API -------------------------------------------------------------------------

@pytest.fixture
def peel_world():
    account = f.make_account()
    location = f.make_location(account, project_type=7)
    device = f.make_device(location, mac="AA:CC")
    for index, (x, y) in enumerate(GRID, start=1):
        f.make_measure_point(location, index, nx=x, ny=y, x=x, y=y)
    member = f.make_user(perms=MEASURE, accounts=[account])
    return account, location, device, member


def _sensor_at(x, y):
    """The sensor_order (fixture numbering) at grid position (x, y)."""
    return GRID.index((x, y)) + 1


def _computed(api_client, location, **params):
    response = api_client.get("/v1/alarm/computed-clusters/", {"location": location.id, **params})
    assert response.status_code == 200, response.content
    return response.json()


def test_api_aggregates_neighbouring_sensors(api_client, peel_world):
    _account, location, device, member = peel_world
    corner = [_sensor_at(0.1, 0.1), _sensor_at(0.2, 0.1), _sensor_at(0.1, 0.2)]
    for sensor in corner:
        f.make_alarm(device, sensor_id=sensor, value=300, triggered_ago=f.minutes(30))
    far = _sensor_at(0.8, 0.8)
    f.make_alarm(device, sensor_id=far, value=300, triggered_ago=f.minutes(30))
    api_client.force_authenticate(user=member)

    data = _computed(api_client, location)

    assert data["sensors"] == 4
    assert sorted(point["sensor_ids"] for point in data["points"]) == sorted([sorted(corner), [far]])
    assert all(point["state"] == "neu" and point["pending_ack_alarm_ids"] for point in data["points"])


def test_api_window_decides_which_alarms_count(api_client, peel_world):
    _account, location, device, member = peel_world
    recent = _sensor_at(0.1, 0.1)
    old = _sensor_at(0.8, 0.8)
    f.make_alarm(device, sensor_id=recent, value=300, triggered_ago=f.minutes(30))
    f.make_alarm(device, sensor_id=old, value=300, triggered_ago=timedelta(days=20),
                 normalized_ago=timedelta(days=19))
    api_client.force_authenticate(user=member)

    short = _computed(api_client, location, days=1)
    long = _computed(api_client, location, days=30)

    assert [point["sensor_ids"] for point in short["points"]] == [[recent]]
    assert sorted(point["sensor_ids"] for point in long["points"]) == [[recent], [old]]


def test_api_an_alarm_triggered_before_the_window_but_active_in_it_counts(api_client, peel_world):
    """Project 4161: an alarm triggered 20 days ago and prolonged until
    yesterday was a suspected leak during the last 7 days - it dropped out
    because only its trigger time was compared with the window."""
    _account, location, device, member = peel_world
    sensor = _sensor_at(0.1, 0.1)
    f.make_alarm(device, sensor_id=sensor, value=300, triggered_ago=timedelta(days=20),
                 normalized_ago=timedelta(days=1))
    api_client.force_authenticate(user=member)

    week = _computed(api_client, location, days=7)

    assert [point["sensor_ids"] for point in week["points"]] == [[sensor]]
    assert week["points"][0]["active"] is False


@pytest.mark.parametrize("project_type, kept", [(7, True), (9, True), (1, False)])
def test_api_a_resolved_suspicion_stays_on_an_mx_system(api_client, project_type, kept):
    account = f.make_account()
    location = f.make_location(account, project_type=project_type)
    device = f.make_device(location, mac="AA:EE")
    for index, (x, y) in enumerate(GRID, start=1):
        f.make_measure_point(location, index, nx=x, ny=y, x=x, y=y)
    corner = [_sensor_at(0.1, 0.1), _sensor_at(0.2, 0.1), _sensor_at(0.1, 0.2)]
    for sensor in corner:
        f.make_alarm(device, sensor_id=sensor, value=500, triggered_ago=f.minutes(30))
    # Weak, far away and dry again: resolved.
    dried = _sensor_at(0.8, 0.8)
    f.make_alarm(device, sensor_id=dried, value=110, triggered_ago=timedelta(days=2), normalized_ago=timedelta(days=1))
    api_client.force_authenticate(user=f.make_user(perms=MEASURE, accounts=[account]))

    points = {tuple(point["sensor_ids"]): point for point in _computed(api_client, location)["points"]}

    assert tuple(sorted(corner)) in points
    assert ((dried,) in points) is kept
    if kept:
        assert points[(dried,)]["state"] == "geloest"


def test_api_skips_disabled_sensors(api_client, peel_world):
    _account, location, device, member = peel_world
    f.make_measure_point(location, 500, nx=0.5, ny=0.5, x=0.5, y=0.5, disabled=True)
    f.make_alarm(device, sensor_id=500, value=300, triggered_ago=f.minutes(30))
    api_client.force_authenticate(user=member)

    assert _computed(api_client, location)["points"] == []


def test_api_an_unplaced_sensor_is_a_point_of_its_own(api_client, peel_world):
    """No position on a Lageplan: it can't be aggregated, but its alarm must not disappear."""
    _account, location, device, member = peel_world
    f.make_alarm(device, sensor_id=999, value=300, triggered_ago=f.minutes(30))  # no measure point
    api_client.force_authenticate(user=member)

    [point] = _computed(api_client, location)["points"]

    assert point["sensor_ids"] == [999]
    assert (point["x"], point["y"], point["lageplan"]) == (None, None, None)
    assert point["state"] == "neu" and point["pending_ack_alarm_ids"]


def test_api_points_carry_the_alarm_history_of_their_sensors(api_client, peel_world):
    _account, location, device, member = peel_world
    first, second = _sensor_at(0.1, 0.1), _sensor_at(0.2, 0.1)
    f.make_alarm(device, sensor_id=first, value=300, triggered_ago=f.minutes(90))
    f.make_alarm(device, sensor_id=second, value=280, triggered_ago=f.minutes(30))
    api_client.force_authenticate(user=member)

    [point] = _computed(api_client, location)["points"]

    history = point["alarms"]
    assert [entry["sensor_id"] for entry in history] == [second, first]  # newest first
    assert len({entry["id"] for entry in history}) == len(history)
    assert all(entry["state"] == "neu" for entry in history)


def test_api_an_open_alarm_is_seen_until_its_last_check(api_client, peel_world):
    """Project 4161: a sensor of an alarm open for days that never was the
    alarm's peak has no per-measurement history - its point ended at the
    alarm's trigger time, so the plan hid it on every newer frame although
    the alarm still runs. It is seen up to the alarm's last check."""
    _account, location, device, member = peel_world
    peak, other = _sensor_at(0.1, 0.1), _sensor_at(0.8, 0.8)
    now = timezone.now()
    f.make_alarm(
        device, sensor_id=peak, value=400, triggered_ago=timedelta(days=3),
        still_active_at=now - f.minutes(10),
        sensor_max_values=[{"sensor_id": peak, "max_value": 400}, {"sensor_id": other, "max_value": 300}],
        max_values=[{"ts": (now - f.minutes(10)).isoformat(), "value": 400, "sensor_id": peak}],
    )
    api_client.force_authenticate(user=member)

    points = {tuple(point["sensor_ids"]): point for point in _computed(api_client, location, days=1)["points"]}

    for point in points.values():
        assert point["first_seen"].startswith((now - timedelta(days=3)).date().isoformat())
        assert point["last_seen"] == (now - f.minutes(10)).isoformat()
    assert set(points) == {(peak,), (other,)}


def test_api_clusters_every_product(api_client):
    """Not only mx-PEEL: any location with placed sensors gets computed points."""
    account = f.make_account()
    location = f.make_location(account, project_type=1)
    device = f.make_device(location, mac="AA:DD")
    for index, (x, y) in enumerate(GRID, start=1):
        f.make_measure_point(location, index, nx=x, ny=y, x=x, y=y)
    for sensor in (_sensor_at(0.1, 0.1), _sensor_at(0.2, 0.1)):
        f.make_alarm(device, sensor_id=sensor, value=300, triggered_ago=f.minutes(30))
    api_client.force_authenticate(user=f.make_user(perms=MEASURE, accounts=[account]))

    points = _computed(api_client, location)["points"]

    assert [len(point["sensor_ids"]) for point in points] == [2]


def test_api_of_a_foreign_location_is_empty(api_client, peel_world):
    _account, location, device, _member = peel_world
    f.make_alarm(device, sensor_id=1, value=300, triggered_ago=f.minutes(30))
    api_client.force_authenticate(user=f.make_user(perms=MEASURE, accounts=[f.make_account()]))

    assert _computed(api_client, location)["points"] == []


def test_api_single_access_user_sees_only_their_location(api_client, peel_world):
    account, location, device, _member = peel_world
    f.make_alarm(device, sensor_id=1, value=300, triggered_ago=f.minutes(30))
    single = f.make_user(perms=MEASURE)
    f.make_access(f.make_location(account), single)
    api_client.force_authenticate(user=single)

    assert _computed(api_client, location)["points"] == []

    f.make_access(location, single)
    assert len(_computed(api_client, location)["points"]) == 1


def test_api_requires_the_measurement_permission(api_client, peel_world):
    account, location, _device, _member = peel_world
    api_client.force_authenticate(user=f.make_user(accounts=[account]))

    response = api_client.get("/v1/alarm/computed-clusters/", {"location": location.id})

    assert response.status_code == 403


def test_api_needs_a_location(api_client, peel_world):
    api_client.force_authenticate(user=peel_world[3])

    response = api_client.get("/v1/alarm/computed-clusters/")

    assert response.status_code == 400
