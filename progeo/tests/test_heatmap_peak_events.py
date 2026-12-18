"""Heatmap maxima that stand out become measure events (helper/heatmap_peak_events.py,
measure_events/store.save_heatmap_event): when, on which sensors, followed and
completed with the maximum, kept by search runs and rebuilt without doubles."""
from datetime import datetime

import numpy as np
import pytest

from progeo.helper import plan_meters
from progeo.helper.heatmap_field import Field, Limits
from progeo.helper.heatmap_peak_events import STREAK_MIN, Z_MIN, conspicuous, event_sensors, mark_streaks
from progeo.helper.heatmap_peak_history import update_plan
from progeo.helper.heatmap_peaks import ALGO_VERSION, level_of
from progeo.helper.heatmap_slices import ms
from progeo.tests import test_measure_events_store as store_tests
from progeo.tests.factories import (
    make_access,
    make_account,
    make_device,
    make_location,
    make_measure_point,
    make_user,
)
from progeo.tests.measure_events_synth import add_leak, flat
from progeo.v1.models import (
    EventOrigin,
    ProgeoDevice,
    ProgeoHeatmapPeaks,
    ProgeoLageplan,
    ProgeoMeasureEvent,
    ProgeoMeasureEventIndex,
    ProgeoMeasurement,
)

DB = store_tests.DB
PROJECT = 990612


def test_reference_and_thresholds():
    assert (Z_MIN, STREAK_MIN, ALGO_VERSION) == (4.0, 4, 2)


def test_level_is_median_and_robust_spread():
    median, spread = level_of([1.0, 2.0, 3.0, 4.0, 100.0])
    assert median == 3.0 and spread == pytest.approx(1.4826)
    assert level_of([5.0, 5.0, 5.0]) == (5.0, None)


def _peak(track, z, edge=False):
    return {"track": track, "z": z, "edge": edge}


def test_streaks_count_conspicuous_snapshots_in_a_row():
    assert conspicuous(_peak(1, 4.0)) and not conspicuous(_peak(1, 3.9)) and not conspicuous(_peak(1, 9, edge=True))
    assert not conspicuous(_peak(1, None))
    first = [_peak(1, 5), _peak(2, 1)]
    mark_streaks(first, [], frame_from=1000)
    assert [p["streak"] for p in first] == [1, 0] and first[0]["episode_from"] == 1000
    second = [_peak(1, 6), _peak(2, 5)]
    mark_streaks(second, [{**first[0], "event": 77}, first[1]], frame_from=2000)
    assert [p["streak"] for p in second] == [2, 1]
    # The episode keeps its start and its event; a new one starts at its own frame.
    assert (second[0]["episode_from"], second[0]["event"]) == (1000, 77)
    assert second[1]["episode_from"] == 2000 and "event" not in second[1]
    third = [_peak(1, 3)]
    mark_streaks(third, second, frame_from=3000)
    assert third[0]["streak"] == 0 and "event" not in third[0]


def test_event_sensors_only_those_the_maximum_sees_of_its_device():
    # An L: the column x 0..12 up to y 20 and the band y 0..9.
    outline = np.array([[0, 0], [30, 0], [30, 9], [12, 9], [12, 20], [0, 20]], dtype=float)
    sites = [(x, y, 1.0) for x in (2, 6, 10) for y in (2, 7, 12, 17)] + [(x, y, 1.0) for x in (16, 22, 28) for y in (2, 7)]
    field = Field(sites, "cubic", 0.001, Limits(areas=[outline], tolerance=0.3))
    points = [
        {"nr": 1, "x_m": 10, "y_m": 12}, {"nr": 2, "x_m": 10, "y_m": 15}, {"nr": 3, "x_m": 14, "y_m": 8.5},
        {"nr": 4, "x_m": 7, "y_m": 12}, {"nr": 5, "x_m": 30, "y_m": 2},
    ]
    devices = {1: 10, 2: 10, 3: 10, 4: 11, 5: 10}
    peak = {"x_m": 11, "y_m": 12, "sensor": 1}
    # 2: same device, seen; 3: across the notch; 4: another device; 5: too far.
    assert event_sensors(peak, field, points, devices) == [1, 2]


# -- a leak on the plan ------------------------------------------------------------------

# Sensor 4 in the middle of a 3 x 3 grid (20 m apart) plus one more; image 1000 x 500 px at 10 cm.
POSITIONS = [(0.1, 0.1), (0.3, 0.1), (0.5, 0.1), (0.3, 0.5), (0.1, 0.5), (0.5, 0.5), (0.1, 0.9), (0.3, 0.9),
             (0.5, 0.9), (0.7, 0.5)]
NOW = datetime(2026, 1, 13, 0, 0)  # the series ends 2026-01-13 00:00


@pytest.fixture
def leak_on_plan(monkeypatch):
    monkeypatch.setattr(plan_meters, "image_size", lambda plan: (1000, 500))
    location = make_location(make_account(), project_id=PROJECT, project_type=7)
    plan = ProgeoLageplan.objects.using(DB).create(
        location=location, lageplan="lageplan/leak.png", is_active=True,
        reference_x=0, reference_y=500, meters_per_pixel=0.1,
    )
    for nr, (nx, ny) in enumerate(POSITIONS, start=1):
        make_measure_point(location, nr, name=f"L-{nr}", nx=nx, ny=ny)
    device = make_device(location, type=ProgeoDevice.DeviceType.NODE, hardware="smartex mx")
    ts, ep, wp = flat(days=12, sensors=10)
    add_leak(wp, ts, [3], at=np.datetime64("2026-01-05T00:00", "m"))  # pair 3 = sensor 4
    store_tests.write_series(device, ts, ep, wp)
    queryset = ProgeoMeasurement.objects.using(DB).filter(device__location=location)
    return location, plan, device, queryset


def _events(device):
    return list(ProgeoMeasureEvent.objects.using(DB).filter(device=device, origin=EventOrigin.HEATMAP))


def test_a_standing_out_maximum_becomes_one_event(leak_on_plan):
    location, plan, device, queryset = leak_on_plan
    answer = update_plan(location, DB, plan, queryset, now=NOW, days=12)
    assert answer["events"]["created"] == 1 and answer["events"]["completed"] == 1
    assert answer["events"]["failed"] == 0
    (event,) = _events(device)
    assert event.sensor_orders[0] == 4 and event.complete
    # It begins with the leak (the frame of its first conspicuous snapshot reaches back up to 15 h).
    assert datetime(2026, 1, 4, 6) <= event.onset_at <= datetime(2026, 1, 5, 12)
    assert event.end_at > datetime(2026, 1, 6)
    row = ProgeoMeasureEventIndex.objects.get(project_id=PROJECT, event_id=event.pk)
    assert row.origin == EventOrigin.HEATMAP
    # The snapshots carry it from the STREAK_MIN-th conspicuous one on.
    marked = [p for snap in ProgeoHeatmapPeaks.objects.using(DB).filter(lageplan=plan).order_by("at")
              for p in snap.peaks if p.get("event")]
    assert marked and all(p["event"] == event.pk and p["streak"] >= STREAK_MIN for p in marked)
    assert all(p["sensor"] == 4 for p in marked)


def test_nothing_twice_and_a_rebuild_makes_it_again(leak_on_plan):
    location, plan, device, queryset = leak_on_plan
    update_plan(location, DB, plan, queryset, now=NOW, days=12)
    assert update_plan(location, DB, plan, queryset, now=NOW, days=12)["events"]["created"] == 0
    (first,) = _events(device)
    answer = update_plan(location, DB, plan, queryset, now=NOW, days=12, rebuild=True)
    assert answer["events"]["created"] == 1
    (again,) = _events(device)
    assert again.pk != first.pk
    assert not ProgeoMeasureEventIndex.objects.filter(project_id=PROJECT, event_id=first.pk).exists()


def test_a_search_run_keeps_the_heatmap_event(leak_on_plan):
    location, plan, device, queryset = leak_on_plan
    update_plan(location, DB, plan, queryset, now=NOW, days=12)
    (event,) = _events(device)
    before = (event.onset_at, event.end_at, event.sensor_orders, event.predicted, event.complete)
    store_tests.run_save(device)
    (after,) = _events(device)
    assert after.pk == event.pk and (after.onset_at, after.end_at, after.sensor_orders, after.predicted,
                                     after.complete) == before


def test_the_page_gets_the_track_and_its_event(api_client, leak_on_plan):
    location, plan, device, queryset = leak_on_plan
    update_plan(location, DB, plan, queryset, now=NOW, days=12)
    (event,) = _events(device)
    url = f"/v1/location/{location.pk}/heatmap_peaks/"
    period = {"lageplan": plan.pk, "from": ms(datetime(2026, 1, 1)), "to": ms(NOW)}
    perms = ("module_locations_enabled", "module_measurements_enabled")
    customer = make_user(perms=perms)
    make_access(location, customer)
    api_client.force_authenticate(user=customer)
    assert api_client.get(url, period).status_code == 403

    staff = make_user(staff=True, perms=perms)
    make_access(location, staff)
    api_client.force_authenticate(user=staff)
    body = api_client.get(url, period).json()
    stored = ProgeoHeatmapPeaks.objects.using(DB).filter(lageplan=plan)
    assert len(body["snapshots"]) == stored.count() > 0 and body["other_config"] == 0
    assert body["config_hash"] == stored.first().config_hash and body["unit"] == "mV"
    times = [snapshot["at"] for snapshot in body["snapshots"]]
    assert times == sorted(times)
    # The leak's track first: conspicuous, on sensor 4, with its event.
    track = body["tracks"][0]
    assert track["conspicuous"] and track["sensor"] == 4 and track["events"] == [event.pk]
    assert track["streak"] >= body["streak_min"] and track["max_z"] >= body["z_min"]
    assert not any(other["events"] for other in body["tracks"][1:])
    # A shorter period: fewer snapshots; a period that is too long or reversed: refused.
    assert len(api_client.get(url, {**period, "from": ms(datetime(2026, 1, 10))}).json()["snapshots"]) < len(times)
    assert api_client.get(url, {**period, "from": ms(datetime(2024, 1, 1))}).status_code == 400
    assert api_client.get(url, {**period, "from": period["to"], "to": period["from"]}).status_code == 400
