"""Models of the measure-event detection: where they live (project database or
"default") and how they are copied between databases. Loading the series of
a device, saving detected events with the re-run matching, the reviews and
the index in "default" (helper/measure_events/store.py)."""

from datetime import datetime

import numpy as np
import pytest
from django.core.management import call_command
from django.test import override_settings

from progeo.helper.measure_events import DETECTOR_VERSION, detect, store
from progeo.helper.measure_events.store import (
    drop_index,
    events_db,
    is_pair_device,
    load_device_series,
    rebuild_index,
    save_events,
    save_review,
    sync_index,
)
from progeo.helper.project_db_copy import project_filters
from progeo.helper.project_dbs import is_project_model, project_alias
from progeo.tests.factories import make_account, make_device, make_location, make_user
from progeo.tests.measure_events_synth import START, add_leak, flat
from progeo.v1.models import (
    ProgeoDevice,
    ProgeoMeasureEvent,
    ProgeoMeasureEventIndex,
    ProgeoMeasureEventReview,
    ProgeoMeasureEventScan,
    ProgeoMeasurement,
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


def write_series(device, ts, ep, wp, archived=False):
    """Replace the measurements of `device` by the series."""
    ProgeoMeasurement.objects.using(DB).filter(device=device).delete()
    ProgeoMeasurement.objects.using(DB).bulk_create([
        ProgeoMeasurement(device=device, raw_data={}, last_fetched=naive(t), archived=archived,
                          eigenpotenzial=[int(v) for v in e], wirkpotenzial=[int(v) for v in w])
        for t, e, w in zip(ts, ep, wp, strict=True)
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
    assert stats == {"created": 1, "updated": 0, "deleted": 0, "kept_reviewed": 0}
    event = events_of(leak_device)[0]
    assert event.predicted == "leak" and event.pair_indices == LEAK_SENSORS
    assert event.sensor_orders == [3, 4, 5]  # first_sensor_order + pair index
    assert event.complete and event.detector_version == DETECTOR_VERSION and event.review_count == 0
    assert event.features["rain_48h"] is None  # NaN is stored as null
    assert set(event.scores) >= {"leak", "none"} and event.magnitude > 0


def test_rerun_updates_instead_of_duplicating(leak_device):
    run_save(leak_device)
    stats = run_save(leak_device)
    assert stats == {"created": 0, "updated": 1, "deleted": 0, "kept_reviewed": 0}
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
    save_review(DB, event, staff_a, {"leak": 75})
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
    save_review(DB, event, staff_a, {"box": 100})
    write_series(leak_device, *series(sensors=None))
    stats = run_save(leak_device)
    assert stats["kept_reviewed"] == 1 and stats["deleted"] == 0
    assert ProgeoMeasureEvent.objects.using(DB).filter(pk=event.pk).exists()
    assert ProgeoMeasureEventIndex.objects.using(DB).filter(event_id=event.pk).exists()


def test_unreviewed_event_is_deleted_when_no_longer_detected(leak_device):
    event = saved_event(leak_device)
    write_series(leak_device, *series(sensors=None))
    stats = run_save(leak_device)
    assert stats == {"created": 0, "updated": 0, "deleted": 1, "kept_reviewed": 0}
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
    assert stats == {"created": 0, "updated": 0, "deleted": 0, "kept_reviewed": 0}
    assert ProgeoMeasureEvent.objects.using(DB).filter(pk=event.pk).exists()


def test_new_event_matches_old_one_only_with_enough_common_sensors(leak_device):
    event = saved_event(leak_device)
    write_series(leak_device, *series(sensors=[6, 7, 8]))  # same time, other sensors
    stats = run_save(leak_device)
    assert stats == {"created": 1, "updated": 0, "deleted": 1, "kept_reviewed": 0}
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
    ProgeoMeasureEventIndex.objects.using(DB).create(
        project_id=PROJECT, event_id=999999, device_id=leak_device.pk, onset_at=datetime(2026, 1, 1), predicted="box"
    )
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


def test_second_review_by_same_user_replaces_first_and_means_are_per_class(leak_device, staff_a, staff_b):
    event = saved_event(leak_device)
    save_review(DB, event, staff_a, {"leak": 50})
    save_review(DB, event, staff_a, {"leak": 100}, comment="clearly a leak")
    review = save_review(DB, event, staff_b, {"leak": 50, "overlay": 25})
    assert review.ratings == {"leak": 50, "overlay": 25}
    assert ProgeoMeasureEventReview.objects.using(DB).get(user_id=staff_a.id).comment == "clearly a leak"
    event.refresh_from_db()
    assert event.review_count == 2
    row = ProgeoMeasureEventIndex.objects.using(DB).get()
    assert row.review_count == 2 and sorted(row.reviewer_ids) == sorted([staff_a.id, staff_b.id])
    assert row.mean_ratings == {"leak": 75.0, "overlay": 25.0}


@pytest.mark.parametrize("bad", [{}, {"leak": 30}, {"rain": 50}])
def test_save_review_rejects_invalid_ratings(leak_device, staff_a, bad):
    event = saved_event(leak_device)
    with pytest.raises(ValueError):
        save_review(DB, event, staff_a, bad)
    assert not ProgeoMeasureEventReview.objects.using(DB).exists()


def test_reviewed_event_is_indexed_even_after_index_loss(leak_device, staff_a):
    event = saved_event(leak_device)
    ProgeoMeasureEventIndex.objects.using(DB).all().delete()
    save_review(DB, event, staff_a, {"step": 25})
    assert ProgeoMeasureEventIndex.objects.using(DB).get().mean_ratings == {"step": 25.0}
