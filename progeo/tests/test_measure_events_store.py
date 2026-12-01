"""Models of the measure-event detection: where they live (project database or
"default") and how they are copied between databases. Loading the series of
a device, saving detected events with the re-run matching, the reviews and
the index in "default" (helper/measure_events/store.py)."""

from datetime import datetime, timedelta

import numpy as np
import pytest
from django.core.management import call_command
from django.core.management.base import CommandError
from django.test import override_settings

from progeo.helper.measure_events import DETECTOR_VERSION, detect, scan, store
from progeo.helper.measure_events.climate import dew_point
from progeo.helper.measure_events.pipeline import DetectedEvent
from progeo.helper.measure_events.store import (
    drop_index,
    events_db,
    is_pair_device,
    load_climate,
    load_device_climate,
    load_device_series,
    rebuild_index,
    save_events,
    save_review,
    shift_event_sensors,
    sync_index,
)
from progeo.helper.project_db_copy import project_filters
from progeo.helper.project_dbs import is_project_model, project_alias
from progeo.tests.factories import make_account, make_device, make_location, make_measure_point, make_user
from progeo.tests.measure_events_synth import START, add_leak, flat
from progeo.v1.models import (
    ProgeoDevice,
    ProgeoMeasureEvent,
    ProgeoMeasureEventIndex,
    ProgeoMeasureEventReview,
    ProgeoMeasureEventScan,
    ProgeoMeasurement,
    ProgeoOutdoorClimate,
    ProgeoRainEvent,
    ProgeoSensorMapping,
)

DB = "default"
PROJECT = 990611
LEAK_SENSORS = [2, 3, 4]


def test_event_models_live_in_project_db_and_index_in_default():
    assert is_project_model(ProgeoMeasureEvent) and is_project_model(ProgeoMeasureEventReview)
    assert is_project_model(ProgeoMeasureEventScan)
    assert not is_project_model(ProgeoMeasureEventIndex)
    assert ProgeoMeasureEvent in project_filters(1) and ProgeoMeasureEventScan in project_filters(1)
    assert ProgeoMeasureEventReview in project_filters(1)


# ---------------------------------------------------------------------------- helpers

def day(n):
    return START + np.timedelta64(int(n * 24 * 60), "m")


def naive(value):
    return value.astype("datetime64[us]").item()


def series(days=20, sensors=LEAK_SENSORS, at=8.0, shift_hours=0):
    """30-min data of 10 sensors with a leak (None: without one)."""
    ts, ep, wp = flat(days=days, sensors=10)
    if sensors is not None:
        add_leak(wp, ts, sensors, at=day(at) + np.timedelta64(int(shift_hours * 60), "m"))
    return ts, ep, wp


def write_series(device, ts, ep, wp, archived=False, temp=None, rh=None):
    """Replace the measurements of `device` by the series (temp/rh: per row, None: no climate)."""
    ProgeoMeasurement.objects.using(DB).filter(device=device).delete()
    temp = [None] * len(ts) if temp is None else [float(v) for v in temp]
    rh = [None] * len(ts) if rh is None else [float(v) for v in rh]
    ProgeoMeasurement.objects.using(DB).bulk_create([
        ProgeoMeasurement(device=device, raw_data={}, last_fetched=naive(t), archived=archived,
                          eigenpotenzial=[int(v) for v in e], wirkpotenzial=[int(v) for v in w],
                          temperature=c, humidity=h)
        for t, e, w, c, h in zip(ts, ep, wp, temp, rh, strict=True)
    ], batch_size=2000)


def run_save(device, start=None, end=None):
    """One search run over the device: load, detect, save. Returns the stats."""
    ts, ep, wp = load_device_series(DB, device, start, end)
    scan = ProgeoMeasureEventScan.objects.using(DB).create(
        project_id=PROJECT, device=device, detector_version=DETECTOR_VERSION, params={}
    )
    return save_events(DB, scan, device, detect(ts, ep, wp), start, end)


def events_of(device):
    return list(ProgeoMeasureEvent.objects.using(DB).filter(device=device).order_by("onset_at"))


def saved_event(device):
    run_save(device)
    events = events_of(device)
    assert len(events) == 1, [(e.predicted, e.pair_indices, e.onset_at) for e in events]
    return events[0]


def plain_event(device, project_id, predicted="leak", hour=0):
    """An event written directly (no detection run) and indexed as one of `project_id`."""
    onset = datetime(2026, 1, 8) + timedelta(hours=hour)
    event = ProgeoMeasureEvent.objects.using(DB).create(
        device=device, onset_at=onset, peak_at=onset + timedelta(hours=2), complete=True,
        sensor_orders=[3], pair_indices=[2], predicted=predicted, detector_version=DETECTOR_VERSION,
    )
    sync_index(DB, project_id, [event])
    return event


def index_of(project_id, event):
    return ProgeoMeasureEventIndex.objects.using(DB).get(project_id=project_id, event_id=event.pk)


@pytest.fixture
def location():
    return make_location(make_account(), project_id=PROJECT)


@pytest.fixture
def leak_device(location):
    device = make_device(location, type=ProgeoDevice.DeviceType.NODE, hardware="smartex mx")
    write_series(device, *series())
    return device


@pytest.fixture
def leak_device_near_end(location):
    device = make_device(location, type=ProgeoDevice.DeviceType.NODE, hardware="smartex mx")
    write_series(device, *series(at=19))  # one day of data after the onset
    return device


@pytest.fixture
def staff_a():
    return make_user(username="ida-reviewer", staff=True)


@pytest.fixture
def staff_b():
    return make_user(username="ole-reviewer", staff=True)


# ---------------------------------------------------------------------------- loading

def test_load_device_series_pads_short_lists_and_skips_rows_without_values(location):
    device = make_device(location)
    rows = [
        (datetime(2026, 1, 2, 0, 0), [0, 0, 0], [10, 11, 12]),
        (datetime(2026, 1, 2, 1, 0), [0, 0], [20, 21]),  # older firmware: fewer sensors
        (datetime(2026, 1, 2, 2, 0), None, [30, 31, 32]),  # no EP: skipped
        (datetime(2026, 1, 2, 3, 0), [], []),  # empty: skipped
    ]
    ProgeoMeasurement.objects.using(DB).bulk_create([
        ProgeoMeasurement(device=device, raw_data={}, last_fetched=at, eigenpotenzial=ep, wirkpotenzial=wp)
        for at, ep, wp in rows
    ])

    ts, ep, wp = load_device_series(DB, device, None, None)
    assert [naive(t) for t in ts] == [datetime(2026, 1, 2, 0, 0), datetime(2026, 1, 2, 1, 0)]
    assert wp.shape == (2, 3) and ep.shape == (2, 3)
    assert wp[0].tolist() == [10, 11, 12] and wp[1, :2].tolist() == [20, 21] and np.isnan(wp[1, 2])
    assert np.isnan(ep[1, 2])


def test_load_device_series_reads_baseline_days_before_start(leak_device):
    start, end = datetime(2026, 1, 10), datetime(2026, 1, 12)
    ts, ep, wp = load_device_series(DB, leak_device, start, end)
    assert naive(ts[0]) == datetime(2026, 1, 7) and naive(ts[-1]) == end  # baseline_days = 3
    assert ep.shape == wp.shape == (len(ts), 10)


def test_load_device_series_of_device_without_data_is_empty(location):
    ts, ep, wp = load_device_series(DB, make_device(location), None, None)
    assert len(ts) == 0 and ep.shape == wp.shape == (0, 0)


def test_load_device_climate_reads_plausible_temperature_and_humidity(location):
    device = make_device(location)
    rows = [
        (datetime(2026, 1, 2, 0, 0), [0, 0], [10, 11], 18.5, 61.0),
        (datetime(2026, 1, 2, 1, 0), None, None, 19.0, 60.0),  # climate without EP/WP still counts
        (datetime(2026, 1, 2, 2, 0), [0, 0], [30, 31], None, None),  # no climate: not loaded
        (datetime(2026, 1, 2, 3, 0), [0, 0], [40, 41], 150.3, 1387.5),  # leak controller: no sensor
        (datetime(2026, 1, 2, 4, 0), [0, 0], [40, 41], 17.25, 1387.5),  # only the temperature plausible
    ]
    ProgeoMeasurement.objects.using(DB).bulk_create([
        ProgeoMeasurement(device=device, raw_data={}, last_fetched=at, eigenpotenzial=ep, wirkpotenzial=wp,
                          temperature=temp, humidity=rh)
        for at, ep, wp, temp, rh in rows
    ])
    ts, temp, rh, dew = load_device_climate(DB, device, None, None)
    assert [naive(t).hour for t in ts] == [0, 1, 4]
    assert temp.dtype == rh.dtype == dew.dtype == np.float64
    np.testing.assert_array_equal(temp, [18.5, 19.0, 17.25])
    np.testing.assert_array_equal(rh, [61.0, 60.0, np.nan])
    np.testing.assert_allclose(dew, [*dew_point([18.5, 19.0], [61.0, 60.0]), np.nan])
    assert [len(part) for part in load_device_climate(DB, make_device(location), None, None)] == [0, 0, 0, 0]
    # The main source is the outdoor climate of the location - none stored here.
    assert [len(part) for part in load_climate(DB, device, None, None)] == [0, 0, 0, 0]


def test_load_device_climate_of_a_leak_controller_is_empty(leak_device):
    """The controllers' columns hold the scaling of empty header fields (150.3 °C, 1387.5 %)."""
    ProgeoMeasurement.objects.using(DB).filter(device=leak_device).update(temperature=150.3, humidity=1387.5)
    assert [len(part) for part in load_device_climate(DB, leak_device, None, None)] == [0, 0, 0, 0]


def test_archived_rows_skipped_unless_requested(location):
    device = make_device(location)
    ts, ep, wp = flat(days=2, sensors=2)
    write_series(device, ts[:48], ep[:48], wp[:48])
    ProgeoMeasurement.objects.using(DB).bulk_create([
        ProgeoMeasurement(device=device, raw_data={}, last_fetched=naive(t), archived=True,
                          eigenpotenzial=[0, 0], wirkpotenzial=[99, 99])
        for t in ts[48:]
    ])
    assert len(load_device_series(DB, device, None, None)[0]) == 48
    loaded = load_device_series(DB, device, None, None, include_archived=True)
    assert len(loaded[0]) == 96 and loaded[2][-1].tolist() == [99, 99]


def test_climate_and_imei_devices_are_not_pair_devices(location):
    assert not is_pair_device(make_device(location, type=ProgeoDevice.DeviceType.SMARTEX_IO))
    assert not is_pair_device(make_device(location, type=ProgeoDevice.DeviceType.IMEI))
    assert is_pair_device(make_device(location, type=ProgeoDevice.DeviceType.NODE))
    assert is_pair_device(make_device(location))  # untyped devices measure pairs


# ---------------------------------------------------------------------------- saving and matching

def test_save_events_stores_the_detected_event(leak_device):
    stats = run_save(leak_device)
    assert stats == {"created": 1, "updated": 0, "deleted": 0, "kept_reviewed": 0, "matched_manual": 0}
    event = events_of(leak_device)[0]
    assert event.predicted == "leak" and event.pair_indices == LEAK_SENSORS
    assert event.sensor_orders == [3, 4, 5]  # first_sensor_order + pair index
    assert event.complete and event.detector_version == DETECTOR_VERSION and event.review_count == 0
    assert event.features["rain_48h"] is None  # NaN is stored as null
    assert set(event.scores) >= {"leak", "none"} and event.magnitude > 0


def corrupt_part(onset, end, pairs=(6,)):
    """A corrupt detection (rules-6) of `pairs` from `onset` to `end` - a part of one fault."""
    return DetectedEvent(onset_at=onset, peak_at=onset, end_at=end, pair_indices=list(pairs),
                         features={"corrupt_share": 1.0}, scores={"corrupt": 0.99, "none": 0.01},
                         predicted="corrupt", magnitude=0.0, complete=False, founder_pairs=list(pairs))


def save_parts(device, parts, start):
    scan = ProgeoMeasureEventScan.objects.using(DB).create(
        project_id=PROJECT, device=device, detector_version=DETECTOR_VERSION, params={}
    )
    return save_events(DB, scan, device, parts, start, None)


def test_a_corrupt_event_going_on_is_extended_by_the_next_scan(leak_device):
    """An incremental scan starting inside a fault reports it from its start on: that part
    extends the stored event (its onset kept, the later end, the sensors of both)."""
    save_parts(leak_device, [corrupt_part(datetime(2026, 1, 5), datetime(2026, 1, 20))], None)
    stats = save_parts(leak_device, [corrupt_part(datetime(2026, 1, 18), datetime(2026, 1, 28), (6, 7))],
                       datetime(2026, 1, 18))
    assert stats["created"] == 0 and stats["updated"] == 1 and stats["deleted"] == 0
    [event] = events_of(leak_device)
    assert (event.onset_at, event.end_at) == (datetime(2026, 1, 5), datetime(2026, 1, 28))
    assert event.pair_indices == [6, 7] and event.sensor_orders == [7, 8]
    assert event.features["duration_h"] == 23 * 24


def test_a_corrupt_event_reviewed_is_not_extended(leak_device, staff_a):
    save_parts(leak_device, [corrupt_part(datetime(2026, 1, 5), datetime(2026, 1, 20))], None)
    [event] = events_of(leak_device)
    save_review(DB, event, staff_a, {"corrupt": 100}, sensor_orders=[7])
    save_parts(leak_device, [corrupt_part(datetime(2026, 1, 18), datetime(2026, 1, 28))], datetime(2026, 1, 18))
    [event] = events_of(leak_device)
    assert event.end_at == datetime(2026, 1, 20)


def test_a_later_separate_fault_is_a_new_corrupt_event(leak_device):
    save_parts(leak_device, [corrupt_part(datetime(2026, 1, 5), datetime(2026, 1, 10))], None)
    save_parts(leak_device, [corrupt_part(datetime(2026, 1, 18), datetime(2026, 1, 28))], datetime(2026, 1, 18))
    assert [(event.onset_at, event.end_at) for event in events_of(leak_device)
            if event.predicted == "corrupt"] == [(datetime(2026, 1, 5), datetime(2026, 1, 10)),
                                                 (datetime(2026, 1, 18), datetime(2026, 1, 28))]


def test_rerun_updates_instead_of_duplicating(leak_device):
    run_save(leak_device)
    stats = run_save(leak_device)
    assert stats == {"created": 0, "updated": 1, "deleted": 0, "kept_reviewed": 0, "matched_manual": 0}
    assert ProgeoMeasureEvent.objects.using(DB).filter(device=leak_device).count() == 1
    assert ProgeoMeasureEventIndex.objects.using(DB).count() == 1


def test_unreviewed_event_takes_all_new_values_on_rerun(leak_device):
    event = saved_event(leak_device)
    write_series(leak_device, *series(sensors=[3, 4, 5], shift_hours=3))
    run_save(leak_device)
    moved = ProgeoMeasureEvent.objects.using(DB).get()
    assert moved.pk == event.pk
    assert moved.onset_at > event.onset_at and moved.pair_indices == [3, 4, 5] and moved.sensor_orders == [4, 5, 6]


def test_reviewed_event_is_frozen_on_rerun(leak_device, staff_a):
    event = saved_event(leak_device)
    save_review(DB, event, staff_a, {"leak": 75}, sensor_orders=event.sensor_orders)
    write_series(leak_device, *series(sensors=[3, 4, 5], shift_hours=3))
    second_scan_stats = run_save(leak_device)
    assert second_scan_stats["updated"] == 1 and second_scan_stats["created"] == 0
    frozen = ProgeoMeasureEvent.objects.using(DB).get()
    assert frozen.pk == event.pk
    assert (frozen.onset_at, frozen.peak_at, frozen.end_at) == (event.onset_at, event.peak_at, event.end_at)
    assert frozen.sensor_orders == event.sensor_orders and frozen.pair_indices == event.pair_indices
    assert frozen.scan_id != event.scan_id and frozen.review_count == 1


def test_reviewed_event_survives_when_no_longer_detected(leak_device, staff_a):
    event = saved_event(leak_device)
    save_review(DB, event, staff_a, {"box": 100}, sensor_orders=event.sensor_orders)
    write_series(leak_device, *series(sensors=None))
    stats = run_save(leak_device)
    assert stats["kept_reviewed"] == 1 and stats["deleted"] == 0
    assert ProgeoMeasureEvent.objects.using(DB).filter(pk=event.pk).exists()
    assert ProgeoMeasureEventIndex.objects.using(DB).filter(event_id=event.pk).exists()


def test_unreviewed_event_is_deleted_when_no_longer_detected(leak_device):
    event = saved_event(leak_device)
    write_series(leak_device, *series(sensors=None))
    stats = run_save(leak_device)
    assert stats == {"created": 0, "updated": 0, "deleted": 1, "kept_reviewed": 0, "matched_manual": 0}
    assert not ProgeoMeasureEvent.objects.using(DB).filter(pk=event.pk).exists()
    assert not ProgeoMeasureEventIndex.objects.using(DB).exists()


def test_incomplete_event_becomes_complete_with_more_data(leak_device_near_end):
    event = saved_event(leak_device_near_end)
    assert not event.complete and event.end_at is None
    write_series(leak_device_near_end, *series(days=26, at=19))
    run_save(leak_device_near_end)
    again = ProgeoMeasureEvent.objects.using(DB).get()
    assert again.pk == event.pk and again.complete and again.end_at is not None
    assert ProgeoMeasureEventIndex.objects.using(DB).get().complete


def test_events_outside_the_period_are_left_alone(leak_device):
    event = saved_event(leak_device)
    write_series(leak_device, *series(sensors=None))
    stats = run_save(leak_device, start=datetime(2026, 1, 15), end=datetime(2026, 1, 20))
    assert stats == {"created": 0, "updated": 0, "deleted": 0, "kept_reviewed": 0, "matched_manual": 0}
    assert ProgeoMeasureEvent.objects.using(DB).filter(pk=event.pk).exists()


def test_reviewed_event_just_before_the_period_is_not_detected_twice(leak_device, staff_a):
    """A rescan from just after a reviewed event's onset re-detects it a little
    later, inside the period: it matches the reviewed one (frozen update), no
    near-duplicate."""
    event = saved_event(leak_device)
    save_review(DB, event, staff_a, {"leak": 100}, sensor_orders=event.sensor_orders)
    write_series(leak_device, *series(sensors=[2, 3, 4], shift_hours=3))
    stats = run_save(leak_device, start=event.onset_at + timedelta(hours=1))
    assert stats == {"created": 0, "updated": 1, "deleted": 0, "kept_reviewed": 0, "matched_manual": 0}
    (again,) = events_of(leak_device)
    assert again.pk == event.pk and again.onset_at == event.onset_at and again.pair_indices == event.pair_indices


def test_unreviewed_event_just_before_the_period_is_neither_moved_nor_deleted(leak_device):
    event = saved_event(leak_device)
    write_series(leak_device, *series(sensors=[2, 3, 4], shift_hours=3))
    start = event.onset_at + timedelta(hours=1)
    assert run_save(leak_device, start=start)["created"] == 0
    (again,) = events_of(leak_device)
    assert again.pk == event.pk and again.onset_at == event.onset_at  # outside the period: only scores updated
    write_series(leak_device, *series(sensors=None))
    assert run_save(leak_device, start=start) == {"created": 0, "updated": 0, "deleted": 0, "kept_reviewed": 0, "matched_manual": 0}
    assert events_of(leak_device) == [event]


def test_save_events_locks_the_old_events_in_pk_order(leak_device):
    """Two scans of one device lock its events in the same order (no deadlock)."""
    from django.db import connections
    from django.test.utils import CaptureQueriesContext

    saved_event(leak_device)
    with CaptureQueriesContext(connections[DB]) as queries:
        run_save(leak_device)
    (locking,) = [q["sql"] for q in queries.captured_queries if "FOR UPDATE" in q["sql"] and "measureevent" in q["sql"]]
    assert "ORDER BY" in locking and locking.index("ORDER BY") < locking.index("FOR UPDATE")
    assert '"id" ASC' in locking[locking.index("ORDER BY"):]


def test_new_event_matches_old_one_only_with_enough_common_sensors(leak_device):
    event = saved_event(leak_device)
    write_series(leak_device, *series(sensors=[6, 7, 8]))  # same time, other sensors
    stats = run_save(leak_device)
    assert stats == {"created": 1, "updated": 0, "deleted": 1, "kept_reviewed": 0, "matched_manual": 0}
    assert events_of(leak_device)[0].pk != event.pk


def test_pairs_without_sensor_are_left_out(leak_device):
    # Input 4 (pair index 3) has no sensor wired to it.
    ProgeoSensorMapping.objects.using(DB).create(
        device=leak_device, valid_from=datetime(2025, 12, 1), positions={"3": 103, "5": 105}, origin="manual"
    )
    event = saved_event(ProgeoDevice.objects.using(DB).get(pk=leak_device.pk))
    assert event.pair_indices == [2, 4] and event.sensor_orders == [103, 105]
    assert ProgeoMeasureEventIndex.objects.using(DB).get().sensor_count == 2


# ---------------------------------------------------------------------------- reviews and index

def test_index_mirrors_events_and_rebuild_restores_it(leak_device, capsys):
    run_save(leak_device)
    event = ProgeoMeasureEvent.objects.using(DB).get()
    row = ProgeoMeasureEventIndex.objects.using(DB).get()
    assert (row.project_id, row.event_id, row.device_id) == (PROJECT, event.pk, leak_device.pk)
    assert row.location_id == leak_device.location_id and row.device_label == "smartex mx"
    assert row.onset_at == event.onset_at and row.predicted_score == event.scores["leak"]

    ProgeoMeasureEventIndex.objects.using(DB).all().delete()
    call_command("rebuild_measure_event_index")
    row = ProgeoMeasureEventIndex.objects.using(DB).get()
    assert row.predicted == "leak" and row.review_count == 0 and row.sensor_count == 3
    assert row.reviewer_ids == [] and row.mean_ratings == {}
    assert f"project {PROJECT}: 1" in capsys.readouterr().out


def test_rebuild_of_one_project_removes_stale_rows(leak_device):
    run_save(leak_device)
    ProgeoMeasureEventIndex.objects.using(DB).create(project_id=PROJECT, event_id=999999, device_id=leak_device.pk,
                                                     onset_at=datetime(2026, 1, 1), predicted="box")
    ProgeoMeasureEventIndex.objects.using(DB).filter(event_id__lt=999999).delete()
    assert rebuild_index([PROJECT]) == {PROJECT: 1}
    assert list(ProgeoMeasureEventIndex.objects.using(DB).values_list("event_id", flat=True)) == \
        [ProgeoMeasureEvent.objects.using(DB).get().pk]


def test_command_rebuilds_only_the_given_projects(leak_device, capsys):
    run_save(leak_device)
    ProgeoMeasureEventIndex.objects.using(DB).all().delete()
    call_command("rebuild_measure_event_index", "--project", str(PROJECT + 1), str(PROJECT))
    assert capsys.readouterr().out.splitlines() == [f"project {PROJECT}: 1", f"project {PROJECT + 1}: 0"]
    assert ProgeoMeasureEventIndex.objects.using(DB).get().project_id == PROJECT


@pytest.fixture
def project_db_exists(monkeypatch):
    """A project database exists for PROJECT (simulated: the alias is listed
    and resolved, but not configured - any query on it would fail)."""
    alias = project_alias(PROJECT)
    monkeypatch.setattr(store, "existing_project_aliases", lambda refresh=False: [alias])
    monkeypatch.setattr(store, "project_db_for", lambda project: alias)
    monkeypatch.setattr(store, "register_project_db", lambda name: name)
    return alias


def test_events_db_follows_the_split_flag(project_db_exists):
    with override_settings(PROJECT_DB_SPLIT=False):
        assert events_db(PROJECT) == DB
    with override_settings(PROJECT_DB_SPLIT=True):
        assert events_db(PROJECT) == project_db_exists


@pytest.mark.parametrize("projects", [None, [PROJECT]])
def test_rebuild_with_split_off_reads_default_although_a_project_db_exists(leak_device, project_db_exists, projects):
    run_save(leak_device)
    ProgeoMeasureEventIndex.objects.using(DB).filter(event_id__gt=0).update(sensor_count=0)
    with override_settings(PROJECT_DB_SPLIT=False):
        assert rebuild_index(projects) == {PROJECT: 1}
    row = ProgeoMeasureEventIndex.objects.using(DB).get()
    assert row.event_id == ProgeoMeasureEvent.objects.using(DB).get().pk and row.sensor_count == 3


def test_sync_and_drop_index(leak_device):
    run_save(leak_device)
    event = ProgeoMeasureEvent.objects.using(DB).get()
    drop_index(PROJECT, [event.pk])
    assert not ProgeoMeasureEventIndex.objects.using(DB).exists()
    sync_index(DB, PROJECT, [event])
    sync_index(DB, PROJECT, ProgeoMeasureEvent.objects.using(DB).all())
    assert ProgeoMeasureEventIndex.objects.using(DB).get().event_id == event.pk


def test_delete_events_deletes_reviewed_ones_too_with_reviews_and_index_rows(location, staff_a, staff_b):
    device = make_device(location, type=ProgeoDevice.DeviceType.NODE, hardware="smartex mx")
    reviewed, plain, kept = (plain_event(device, PROJECT, hour=hour) for hour in (0, 1, 2))
    save_review(DB, reviewed, staff_a, {"leak": 75}, sensor_orders=reviewed.sensor_orders)
    save_review(DB, reviewed, staff_b, {"box": 25}, sensor_orders=reviewed.sensor_orders)
    scan_row = ProgeoMeasureEventScan.objects.using(DB).create(
        project_id=PROJECT, device=device, detector_version=DETECTOR_VERSION, params={}
    )
    rows = [index_of(PROJECT, reviewed), index_of(PROJECT, plain)]

    assert store.delete_events(rows) == {"deleted": 2, "deleted_reviewed": 1}
    assert list(ProgeoMeasureEvent.objects.using(DB).values_list("pk", flat=True)) == [kept.pk]
    assert not ProgeoMeasureEventReview.objects.using(DB).exists()
    assert list(ProgeoMeasureEventIndex.objects.using(DB).values_list("event_id", flat=True)) == [kept.pk]
    # The scans stay.
    assert ProgeoMeasureEventScan.objects.using(DB).filter(pk=scan_row.pk).exists()


def test_delete_events_matches_event_ids_per_project_and_drops_stale_index_rows(location):
    """Event ids are only unique per database: a row of another project with
    the same event id is not touched; a row whose event is gone is removed."""
    device = make_device(location, type=ProgeoDevice.DeviceType.NODE, hardware="smartex mx")
    event = plain_event(device, PROJECT)
    ProgeoMeasureEventIndex.objects.using(DB).create(
        project_id=PROJECT + 1, event_id=event.pk, device_id=device.pk, onset_at=event.onset_at, predicted="leak",
    )
    stale = ProgeoMeasureEventIndex.objects.using(DB).create(
        project_id=PROJECT, event_id=event.pk + 1000, device_id=device.pk, onset_at=event.onset_at, predicted="box",
    )
    assert store.delete_events([stale]) == {"deleted": 0, "deleted_reviewed": 0}
    assert ProgeoMeasureEvent.objects.using(DB).filter(pk=event.pk).exists()
    assert store.delete_events([index_of(PROJECT, event)]) == {"deleted": 1, "deleted_reviewed": 0}
    assert list(ProgeoMeasureEventIndex.objects.using(DB).values_list("project_id", flat=True)) == [PROJECT + 1]


def test_sync_index_skips_events_deleted_meanwhile(location):
    """A delete between a save's commit and its index sync leaves no ghost row."""
    device = make_device(location, type=ProgeoDevice.DeviceType.NODE, hardware="smartex mx")
    gone, kept = plain_event(device, PROJECT, hour=0), plain_event(device, PROJECT, hour=1)
    store.delete_events([index_of(PROJECT, gone)])
    sync_index(DB, PROJECT, [gone, kept])
    assert list(ProgeoMeasureEventIndex.objects.using(DB).values_list("event_id", flat=True)) == [kept.pk]


def test_delete_events_of_nothing_is_a_no_op():
    assert store.delete_events([]) == {"deleted": 0, "deleted_reviewed": 0}


def test_second_review_by_same_user_replaces_first_and_means_are_per_class(leak_device, staff_a, staff_b):
    event = saved_event(leak_device)
    save_review(DB, event, staff_a, {"leak": 50}, sensor_orders=[3])
    save_review(DB, event, staff_a, {"leak": 100}, comment="clearly a leak", sensor_orders=[3])
    [review] = save_review(DB, event, staff_b, {"leak": 50, "overlay": 25}, sensor_orders=[3])
    assert review.ratings == {"leak": 50, "overlay": 25} and review.sensor_order == 3
    assert ProgeoMeasureEventReview.objects.using(DB).get(user_id=staff_a.id).comment == "clearly a leak"
    event.refresh_from_db()
    assert event.review_count == 2
    row = ProgeoMeasureEventIndex.objects.using(DB).get()
    assert row.review_count == 2 and sorted(row.reviewer_ids) == sorted([staff_a.id, staff_b.id])
    assert row.mean_ratings == {"leak": 75.0, "overlay": 25.0}


def test_a_rating_of_several_sensors_saves_a_row_per_sensor(leak_device, staff_a, staff_b):
    event = saved_event(leak_device)
    assert event.sensor_orders == [3, 4, 5]
    saved = save_review(DB, event, staff_a, {"leak": 75}, comment="beide", sensor_orders=[5, 3, 5])
    assert [(review.sensor_order, review.ratings, review.comment) for review in saved] == [
        (5, {"leak": 75}, "beide"), (3, {"leak": 75}, "beide"),
    ]
    # Rating sensor 3 again replaces its row only; sensor 4 is a new one.
    save_review(DB, event, staff_a, {"box": 25}, sensor_orders=[3, 4])
    rows = dict(ProgeoMeasureEventReview.objects.using(DB).filter(user_id=staff_a.id)
                .values_list("sensor_order", "ratings"))
    assert rows == {3: {"box": 25}, 4: {"box": 25}, 5: {"leak": 75}}
    save_review(DB, event, staff_b, {"leak": 25}, sensor_orders=[4])
    event.refresh_from_db()
    assert event.review_count == 2  # distinct reviewers, not rows
    row = ProgeoMeasureEventIndex.objects.using(DB).get()
    assert row.review_count == 2 and row.reviewer_ids == sorted([staff_a.id, staff_b.id])
    # Over all four rows: leak 75 (5) and 25 (4 of b); box 25 (3 and 4 of a).
    assert row.mean_ratings == {"leak": 50.0, "box": 25.0}


def test_a_rating_names_its_sensors(leak_device, staff_a):
    event = saved_event(leak_device)
    with pytest.raises(TypeError):
        save_review(DB, event, staff_a, {"leak": 50})  # no default: the caller says which sensors
    with pytest.raises(ValueError, match="sensor_orders"):
        save_review(DB, event, staff_a, {"leak": 50}, sensor_orders=None)
    saved = save_review(DB, event, staff_a, {"leak": 50}, sensor_orders=event.sensor_orders)
    assert [review.sensor_order for review in saved] == [3, 4, 5]


@pytest.mark.parametrize("sensors", [[], [2], [3, 11], "3", [True], [3.0], list(range(1, 52))])
def test_save_review_rejects_sensors_not_of_the_event(leak_device, staff_a, sensors):
    event = saved_event(leak_device)
    with pytest.raises(ValueError, match="sensor_orders"):
        save_review(DB, event, staff_a, {"leak": 50}, sensor_orders=sensors)
    assert not ProgeoMeasureEventReview.objects.using(DB).exists()
    event.refresh_from_db()
    assert event.review_count == 0


def test_whole_event_reviews_from_before_stay_and_count(leak_device, staff_a, staff_b):
    """A review from before the rating per sensor: sensor_order NULL - one per reviewer and event."""
    from django.db import IntegrityError, transaction

    event = saved_event(leak_device)
    ProgeoMeasureEventReview.objects.using(DB).create(event=event, user=staff_a, ratings={"leak": 100})
    with pytest.raises(IntegrityError), transaction.atomic(using=DB):
        ProgeoMeasureEventReview.objects.using(DB).create(event=event, user=staff_a, ratings={"leak": 50})
    # A rating per sensor beside it: a row of its own, the old one stays.
    save_review(DB, event, staff_a, {"leak": 50}, sensor_orders=[4])
    save_review(DB, event, staff_b, {"box": 75}, sensor_orders=[4])
    assert ProgeoMeasureEventReview.objects.using(DB).filter(user=staff_a, sensor_order__isnull=True).count() == 1
    event.refresh_from_db()
    row = ProgeoMeasureEventIndex.objects.using(DB).get()
    assert event.review_count == row.review_count == 2
    assert row.mean_ratings == {"leak": 75.0, "box": 75.0}


@pytest.mark.parametrize("bad", [{}, {"leak": 30}, {"rain": 50}])
def test_save_review_rejects_invalid_ratings(leak_device, staff_a, bad):
    event = saved_event(leak_device)
    with pytest.raises(ValueError):
        save_review(DB, event, staff_a, bad, sensor_orders=event.sensor_orders)
    assert not ProgeoMeasureEventReview.objects.using(DB).exists()


def test_reviewed_event_is_indexed_even_after_index_loss(leak_device, staff_a):
    event = saved_event(leak_device)
    ProgeoMeasureEventIndex.objects.using(DB).all().delete()
    save_review(DB, event, staff_a, {"step": 25}, sensor_orders=event.sensor_orders)
    assert ProgeoMeasureEventIndex.objects.using(DB).get().mean_ratings == {"step": 25.0}


# ---------------------------------------------------------------------------- search run

def test_command_dry_run_writes_nothing(leak_device, capsys):
    call_command("detect_measure_events", str(PROJECT), "--dry-run")
    out = capsys.readouterr().out
    assert ProgeoMeasureEvent.objects.count() == 0 and "leak" in out
    assert not ProgeoMeasureEventScan.objects.exists() and not ProgeoMeasureEventIndex.objects.exists()
    assert "leak: 1" in out and "dry run" in out


def test_save_review_and_scan_mirror_the_user_into_the_events_database_first(leak_device, staff_a, monkeypatch):
    """A staff user not yet mirrored into the project database must not break
    the foreign key of the review or the scan's created_by."""
    from progeo.helper import project_db_signals

    calls = []
    monkeypatch.setattr(project_db_signals, "ensure_users_in", lambda alias, user_ids: calls.append(
        (alias, list(user_ids), ProgeoMeasureEventReview.objects.using(DB).count(),
         ProgeoMeasureEventScan.objects.using(DB).count())))
    scan.run_scan(PROJECT, user=staff_a)
    assert calls == [(DB, [staff_a.pk], 0, 0)]  # before the scan row
    event = ProgeoMeasureEvent.objects.using(DB).get()
    save_review(DB, event, staff_a, {"leak": 50}, sensor_orders=event.sensor_orders)
    assert calls[1] == (DB, [staff_a.pk], 0, 1)  # before the review row
    scan.run_scan(PROJECT, dry_run=True, user=staff_a)
    assert len(calls) == 2  # a dry run writes nothing


def test_command_creates_scan_and_events(leak_device, staff_a):
    call_command("detect_measure_events", str(PROJECT), "--user", staff_a.username)
    scan_row = ProgeoMeasureEventScan.objects.get()
    assert scan_row.status == "done" and scan_row.detector_version == DETECTOR_VERSION and scan_row.params["step_min"] == 30
    assert scan_row.project_id == PROJECT and scan_row.created_by_id == staff_a.id and scan_row.finished_at
    assert scan_row.stats["devices"] == 1 and scan_row.stats["events"]["leak"] == 1
    event = ProgeoMeasureEvent.objects.get()
    assert event.scan_id == scan_row.pk and event.predicted == "leak"


def test_run_scan_returns_counts_and_skips_climate_devices(leak_device, location):
    make_device(location, type=ProgeoDevice.DeviceType.SMARTEX_IO)
    make_device(location, type=ProgeoDevice.DeviceType.NODE)  # no measurements
    result = scan.run_scan(PROJECT)
    assert result["scan_id"] == ProgeoMeasureEventScan.objects.get().pk
    assert result["devices"] == 1 and result["skipped"] == 2
    assert result["events"]["leak"] == 1 and set(result["events"]) == set(scan.CLASSES)
    assert result["seconds"] >= 0


def test_run_scan_of_one_device_and_period(leak_device, location):
    other = make_device(location, type=ProgeoDevice.DeviceType.NODE)
    write_series(other, *series())
    result = scan.run_scan(PROJECT, device_id=leak_device.pk, start=datetime(2026, 1, 12), end=datetime(2026, 1, 20))
    assert result["devices"] == 1 and result["events"]["leak"] == 0  # the leak starts on 9 Jan
    scan_row = ProgeoMeasureEventScan.objects.get()
    assert scan_row.device_id == leak_device.pk
    assert (scan_row.period_from, scan_row.period_to) == (datetime(2026, 1, 12), datetime(2026, 1, 20))


def test_failed_scan_is_marked_failed(monkeypatch, leak_device):
    def broken(*args, **kwargs):
        raise RuntimeError("detector broke")

    monkeypatch.setattr(scan, "detect", broken)
    with pytest.raises(RuntimeError, match="detector broke"):
        scan.run_scan(PROJECT)
    scan_row = ProgeoMeasureEventScan.objects.get()
    assert scan_row.status == "failed" and scan_row.finished_at is not None
    assert not ProgeoMeasureEvent.objects.exists()


def test_run_scan_hands_rain_and_positions_to_the_detector(monkeypatch, leak_device, location):
    # rules-7: the normalized place on the plan (no image here: nx/ny as they are), the
    # measuring line from the name "<MPLE>-<POS>"
    make_measure_point(location, sensor_order=3, nx=0.15, ny=0.25, device=leak_device, name="149-7")  # pair 2
    ProgeoRainEvent.objects.using(DB).create(location=location, start=datetime(2026, 1, 5, 6), end=datetime(2026, 1, 5, 9),
                                             amount=4.0)
    seen = {}

    def spy(ts, ep, wp, params=None, rain_starts=None, positions=None, **climate):
        seen.update(params=params, rain_starts=rain_starts, positions=positions, sensors=ep.shape[1], **climate)
        return []

    monkeypatch.setattr(scan, "detect", spy)
    scan.run_scan(PROJECT, dry_run=True)
    assert seen["rain_starts"] == [datetime(2026, 1, 5, 6)]
    assert seen["params"]["step_min"] == 30
    positions = seen["positions"]
    assert positions.shape == (seen["sensors"], 2) and positions[2].tolist() == [0.15, 0.25]
    assert np.isnan(positions[[0, 1, 3, 4]]).all()
    assert seen["lines"].tolist() == [-1, -1, 149] + [-1] * (seen["sensors"] - 3)
    # rules-4: no climate for the detection - it is added afterwards, around the events (pipeline.add_climate)
    assert not {"temp", "rh", "climate_ts", "dew", "device_climate"} & set(seen)


def test_run_scan_saves_the_climate_features(location):
    """Outdoor dew point (stored, Open-Meteo) as main source, the device's own as second one."""
    device = make_device(location, type=ProgeoDevice.DeviceType.NODE, hardware="smartex mx")
    ts, ep, wp = series()
    hours = (ts - START) / np.timedelta64(1, "h")
    write_series(device, ts, ep, wp, temp=15 + 5 * np.sin(2 * np.pi * hours / 24), rh=np.full(len(ts), 70.0))
    hourly = START + np.arange(20 * 24) * np.timedelta64(60, "m")
    ProgeoOutdoorClimate.objects.using(DB).bulk_create([
        ProgeoOutdoorClimate(location=location, hour=naive(hour), temperature=5.0, humidity=80.0,
                             dew_point=2 + 1.5 * np.sin(2 * np.pi * n / 24))
        for n, hour in enumerate(hourly)
    ])
    scan.run_scan(PROJECT)  # the location has no coordinates: nothing fetched
    features = ProgeoMeasureEvent.objects.using(DB).get(device=device).features
    assert 1.5 < features["dew_point_mean"] < 2.5 and 2.9 < features["dew_point_range_24h"] < 3.05
    assert 8 < features["device_dew_point_mean"] < 11
    assert features["dew_corr"] is not None and features["device_dew_corr"] is not None
    assert features["diurnal_strength"] is not None


def test_events_without_climate_store_null_climate_features(leak_device):
    # like the real leak controllers: no climate sensor, the scaling of empty fields
    ProgeoMeasurement.objects.using(DB).filter(device=leak_device).update(temperature=150.3, humidity=1387.5)
    scan.run_scan(PROJECT)
    features = ProgeoMeasureEvent.objects.using(DB).get(device=leak_device).features
    assert all(features[key] is None for key in ("dew_point_mean", "dew_point_range_24h", "dew_corr",
                                                 "device_dew_point_mean", "device_dew_corr"))
    assert features["diurnal_strength"] is not None  # from |WP-EP| alone


def test_command_rejects_unknown_project_and_user(leak_device):
    with pytest.raises(CommandError, match="project"):
        call_command("detect_measure_events", str(PROJECT + 7), "--dry-run")
    with pytest.raises(CommandError, match="user"):
        call_command("detect_measure_events", str(PROJECT), "--user", "nobody-here")
    assert not ProgeoMeasureEventScan.objects.exists()


# ---------------------------------------------------------------------------- all projects, span

def test_command_prints_and_stores_the_scanned_span(leak_device, capsys):
    call_command("detect_measure_events", str(PROJECT))
    out = capsys.readouterr().out
    assert out.count("Zeitraum: 01.01.2026 00:00 – 20.01.2026 23:30") == 2  # device and project
    row = ProgeoMeasureEventScan.objects.get()
    assert (row.period_from, row.period_to) == (datetime(2026, 1, 1), datetime(2026, 1, 20, 23, 30))
    assert row.stats["span"] == {"from": "2026-01-01T00:00:00", "to": "2026-01-20T23:30:00"}


def test_command_keeps_given_period_and_spans_only_the_window(leak_device, capsys):
    call_command("detect_measure_events", str(PROJECT), "--from", "2026-01-12", "--to", "2026-01-15")
    out = capsys.readouterr().out
    assert "Zeitraum: 12.01.2026 00:00 – 15.01.2026 23:30" in out  # without the baseline lead
    row = ProgeoMeasureEventScan.objects.get()
    assert row.period_from == datetime(2026, 1, 12)
    assert row.period_to == datetime(2026, 1, 15, 23, 59, 59, 999999)


def test_command_says_no_data(location, capsys):
    make_device(location, type=ProgeoDevice.DeviceType.NODE)
    call_command("detect_measure_events", str(PROJECT), "--dry-run")
    assert "keine Daten" in capsys.readouterr().out


def test_all_scans_projects_with_pair_devices_only(leak_device, capsys):
    other = make_location(make_account(), project_id=PROJECT + 1)
    write_series(make_device(other, type=ProgeoDevice.DeviceType.NODE), *series(sensors=None))
    climate = make_location(make_account(), project_id=PROJECT + 2)
    make_device(climate, type=ProgeoDevice.DeviceType.SMARTEX_IO)
    make_device(make_location(make_account(), project_id=None), type=ProgeoDevice.DeviceType.NODE)
    make_location(make_account(), project_id=PROJECT + 3)  # no device
    call_command("detect_measure_events", "--all", "--dry-run")
    out = capsys.readouterr().out
    assert f"project {PROJECT}\n" in out and f"project {PROJECT + 1}\n" in out
    assert f"project {PROJECT + 2}\n" not in out and f"project {PROJECT + 3}\n" not in out
    assert "leak: 1" in out and "2 projects scanned, 0 skipped, 0 failed" in out
    assert not ProgeoMeasureEventScan.objects.exists()


def test_all_continues_after_a_failing_project(leak_device, monkeypatch, capsys):
    other = make_location(make_account(), project_id=PROJECT + 1)
    write_series(make_device(other, type=ProgeoDevice.DeviceType.NODE), *series())
    real = scan.run_scan

    def flaky(project_id, **kwargs):
        if project_id == PROJECT:
            raise RuntimeError("detector broke")
        return real(project_id, **kwargs)

    from progeo.management.commands import detect_measure_events as command

    monkeypatch.setattr(command, "run_scan", flaky)
    with pytest.raises(CommandError, match="1 projects failed"):
        call_command("detect_measure_events", "--all")
    out = capsys.readouterr().out
    assert "1 projects scanned, 0 skipped, 1 failed" in out and "leak: 1" in out
    assert ProgeoMeasureEventScan.objects.get().project_id == PROJECT + 1


@pytest.mark.parametrize("args", [[str(PROJECT), "--all"], [], ["--all", "--device", "5"]])
def test_command_rejects_bad_project_selection(leak_device, args):
    with pytest.raises(CommandError):
        call_command("detect_measure_events", *args)
    assert not ProgeoMeasureEventScan.objects.exists()


def test_all_discovers_projects_in_their_own_databases_when_split(leak_device, monkeypatch, capsys):
    """With the split on the devices are looked up in events_db(project), not in "default"."""
    from progeo.management.commands import detect_measure_events as command

    other = make_location(make_account(), project_id=PROJECT + 1)  # location, but no device in its database
    asked = []

    def fake_db(project):
        asked.append(project)
        return DB

    monkeypatch.setattr(command, "split_enabled", lambda: True)
    monkeypatch.setattr(command, "events_db", fake_db)
    assert other and command.pair_projects() == [PROJECT]
    assert asked == [PROJECT, PROJECT + 1]


def test_all_counts_a_scan_error_as_skipped_not_failed(leak_device, monkeypatch, capsys):
    from progeo.management.commands import detect_measure_events as command

    def gone(project_id, **kwargs):
        raise scan.ScanError("unknown project")

    monkeypatch.setattr(command, "run_scan", gone)
    call_command("detect_measure_events", "--all", "--dry-run")  # no CommandError
    assert "1 skipped, 0 failed" in capsys.readouterr().out


def test_shifting_the_sensors_moves_the_reviews_sensor_too(leak_device, staff_a, staff_b):
    """A merge whose device stays in its database: by 1, so 3 -> 4 meets the 4 not yet moved."""
    event = saved_event(leak_device)
    save_review(DB, event, staff_a, {"leak": 50}, sensor_orders=[3, 4, 5])
    ProgeoMeasureEventReview.objects.using(DB).create(event=event, user=staff_b, ratings={"box": 25})
    assert shift_event_sensors(DB, leak_device.pk, 1) == 1
    event.refresh_from_db()
    assert event.sensor_orders == [4, 5, 6]
    orders = ProgeoMeasureEventReview.objects.using(DB).filter(event=event).values_list("sensor_order", flat=True)
    assert sorted(orders, key=lambda order: order or 0) == [None, 4, 5, 6]
