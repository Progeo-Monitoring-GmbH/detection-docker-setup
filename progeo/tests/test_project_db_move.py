"""Moving devices out of the "unknown" project database (helper/project_db_move.py,
patch_live --patch unknown_db_devices) - on the real project test databases
like test_project_dbs.py, every test inside a rolled-back transaction."""
import datetime
from zoneinfo import ZoneInfo

import pytest
from django.db import DEFAULT_DB_ALIAS, connections, transaction
from django.test import override_settings

from conftest import TEST_DATABASES
from progeo.helper import project_db_move
from progeo.helper.measure_events.store import save_review, sync_index
from progeo.helper.project_db_copy import ID_MAP_TABLE, _raw, mirror_shared
from progeo.helper.project_db_move import (
    _move_children,
    _move_device_row,
    move_device,
    move_device_to,
    orphaned_measurements,
    unknown_devices,
)
from progeo.helper.project_dbs import ensure_project_db, project_alias
from progeo.management.commands.patch_live import unknown_db_devices
from progeo.tests import factories as f
from progeo.v1.legacy.executor import _mirror_location_now
from progeo.v1.models import (
    ProgeoAlarm,
    ProgeoDevice,
    ProgeoDeviceCommand,
    ProgeoMeasureEvent,
    ProgeoMeasureEventIndex,
    ProgeoMeasureEventReview,
    ProgeoMeasureEventScan,
    ProgeoMeasurement,
    ProgeoMeasurePoint,
)

PROJECT = 990001
TARGET = project_alias(PROJECT)
UNKNOWN = project_alias(None)
WITH_PROJECT_DBS = pytest.mark.django_db(databases=[*TEST_DATABASES, TARGET, UNKNOWN])
LOCMEM_CACHE = override_settings(CACHES={"default": {"BACKEND": "django.core.cache.backends.locmem.LocMemCache"}})
BERLIN = ZoneInfo("Europe/Berlin")


@pytest.fixture(scope="session")
def project_dbs(django_db_setup, django_db_blocker):
    with django_db_blocker.unblock():
        for project in (PROJECT, None):
            ensure_project_db(project, migrate=True, mirror=False, years=(2025, 2026))


def _at(day, hour=12):
    return datetime.datetime(2026, 3, day, hour, tzinfo=BERLIN)


def _measurement(db, device, received, measured=None, value=10):
    measurement = ProgeoMeasurement.objects.using(db).create(device_id=device.pk, raw_data={}, wirkpotenzial=[value],
                                                             eigenpotenzial=[0])
    ProgeoMeasurement.objects.using(db).filter(pk=measurement.pk).update(
        last_fetched=received, last_updated=measured or received)
    return ProgeoMeasurement.objects.using(db).get(pk=measurement.pk)


def _alarm(db, measurement, sensor_id=1, value=150):
    return ProgeoAlarm.objects.using(db).create(
        measurement_id=measurement.pk, sensor_id=sensor_id, threshold=100, max_value=value,
        sensor_max_values=[{"sensor_id": sensor_id, "max_value": value}], status=ProgeoAlarm.Status.NEU,
    )


def _world():
    """A project location (mirrored into both databases) and one without project."""
    account = f.make_account()
    location = f.make_location(account, project_id=PROJECT)
    no_project = f.make_location(account, project_id=None)
    mirror_shared(UNKNOWN, None)
    mirror_shared(TARGET, PROJECT)
    _mirror_location_now(location, UNKNOWN)
    return location, no_project


def _free_pk():
    """A device id neither database uses (ids are only unique per database)."""
    highest = [ProgeoDevice.objects.using(db).order_by("-pk").values_list("pk", flat=True).first() or 0
               for db in (TARGET, UNKNOWN)]
    return max(highest) + 1000


def _target_rows():
    return list(ProgeoMeasurement.objects.using(TARGET).order_by("pk").values_list("pk", "device_id", "last_fetched"))


@WITH_PROJECT_DBS
def test_the_report_files_each_device_under_its_project_or_leaves_it(project_dbs):
    location, no_project = _world()
    filed = ProgeoDevice.objects.using(UNKNOWN).create(raw_hash=f.unique("dev"), location_id=location.pk)
    legacy = ProgeoDevice.objects.using(UNKNOWN).create(raw_hash=str(PROJECT))
    imei = ProgeoDevice.objects.using(UNKNOWN).create(raw_hash="860631079044187", location_id=no_project.pk)
    lost = ProgeoDevice.objects.using(UNKNOWN).create(raw_hash=f.unique("lora"))
    _measurement(UNKNOWN, filed, _at(2))

    report = {device.pk: device for device in unknown_devices()}

    assert (report[filed.pk].project_id, report[filed.pk].target_location_id) == (PROJECT, location.pk)
    assert report[filed.pk].measurements == 1 and report[filed.pk].target_exists
    # No location: the legacy identity (raw_hash = project id) names the project.
    assert (report[legacy.pk].project_id, report[legacy.pk].target_location_id) == (PROJECT, location.pk)
    assert not report[imei.pk].movable and "no project_id" in report[imei.pk].reason
    assert not report[lost.pk].movable


@WITH_PROJECT_DBS
@LOCMEM_CACHE
def test_a_moved_device_keeps_its_ids_and_the_target_stays_chronological(project_dbs):
    location, _ = _world()
    neighbour = ProgeoDevice.objects.using(TARGET).create(raw_hash=f.unique("dev"), location_id=location.pk)
    old = _measurement(TARGET, neighbour, _at(1))
    newer = _measurement(TARGET, neighbour, _at(3))
    neighbour_alarm = _alarm(TARGET, newer)

    device = ProgeoDevice.objects.using(UNKNOWN).create(pk=_free_pk(), raw_hash=f.unique("dev"),
                                                        location_id=location.pk, sensor_count=12)
    first = _measurement(UNKNOWN, device, _at(2), value=20)
    last = _measurement(UNKNOWN, device, _at(4), value=40)
    alarm = _alarm(UNKNOWN, last, sensor_id=3)
    ProgeoDeviceCommand.objects.using(UNKNOWN).create(device=device, command="restart")
    point = ProgeoMeasurePoint.objects.using(TARGET).create(location_id=location.pk, sensor_order=1,
                                                            device_id=device.pk, x=0, y=0, nx=0, ny=0, grid_x=0,
                                                            grid_y=0)

    summary = move_device(next(d for d in unknown_devices() if d.pk == device.pk))

    assert summary["device"] == device.pk and summary["measurements"] == 2 and summary["alarms"] == 1
    moved = ProgeoDevice.objects.using(TARGET).get(pk=device.pk)
    assert (moved.location_id, moved.sensor_count) == (location.pk, 12)
    assert ProgeoDeviceCommand.objects.using(TARGET).filter(device_id=device.pk, command="restart").exists()
    assert ProgeoMeasurePoint.objects.using(TARGET).get(pk=point.pk).device_id == device.pk

    # The target's ids follow the receive time, the rows before the first moved one keep theirs.
    rows = _target_rows()
    assert [fetched for _, _, fetched in rows] == sorted(fetched for _, _, fetched in rows)
    assert rows[0][0] == old.pk
    assert [device_id for _, device_id, _ in rows] == [neighbour.pk, device.pk, neighbour.pk, device.pk]
    # Alarms point at their (renumbered) measurements; the moved one keeps its id where free.
    assert ProgeoAlarm.objects.using(TARGET).get(pk=neighbour_alarm.pk).measurement_id == rows[2][0]
    moved_alarm = ProgeoAlarm.objects.using(TARGET).get(sensor_id=3, measurement_id=rows[3][0])
    assert moved_alarm.max_value == alarm.max_value
    assert ProgeoMeasurement.objects.using(TARGET).get(pk=rows[1][0]).wirkpotenzial == first.wirkpotenzial

    # Nothing of it is left in "unknown"; new rows continue after the moved ones.
    assert not ProgeoDevice.objects.using(UNKNOWN).filter(pk=device.pk).exists()
    assert not ProgeoMeasurement.objects.using(UNKNOWN).filter(device_id=device.pk).exists()
    assert not ProgeoAlarm.objects.using(UNKNOWN).filter(pk=alarm.pk, measurement_id=last.pk).exists()
    assert _measurement(TARGET, moved, _at(5)).pk == rows[-1][0] + 1


@WITH_PROJECT_DBS
@LOCMEM_CACHE
def test_a_device_already_in_the_target_takes_the_rows_without_duplicate_transmissions(project_dbs):
    location, _ = _world()
    raw_hash = f.unique("dev")
    existing = ProgeoDevice.objects.using(TARGET).create(raw_hash=raw_hash, location_id=location.pk)
    known = _measurement(TARGET, existing, _at(1, 13), measured=_at(1))

    # Another id than the target's device: the rows have to follow the raw_hash, not the id.
    device = ProgeoDevice.objects.using(UNKNOWN).create(pk=_free_pk(), raw_hash=raw_hash, location_id=location.pk,
                                                        sensor_count=8)
    same = _measurement(UNKNOWN, device, _at(1, 12), measured=_at(1))  # the same transmission, logged twice
    _alarm(UNKNOWN, same, sensor_id=2)
    later = _measurement(UNKNOWN, device, _at(2))

    summary = move_device(next(d for d in unknown_devices() if d.pk == device.pk))

    assert summary["device"] == existing.pk
    assert (summary["measurements"], summary["duplicates"], summary["alarms"]) == (1, 1, 1)
    assert ProgeoDevice.objects.using(TARGET).get(pk=existing.pk).sensor_count == 8  # its empty field filled
    rows = ProgeoMeasurement.objects.using(TARGET).filter(device_id=existing.pk).order_by("pk")
    assert [row.last_fetched for row in rows] == [known.last_fetched, later.last_fetched]
    # The duplicate's alarm went to the measurement the target already had.
    assert ProgeoAlarm.objects.using(TARGET).filter(measurement_id=rows[0].pk, sensor_id=2).count() == 1
    assert not ProgeoDevice.objects.using(UNKNOWN).filter(raw_hash=raw_hash).exists()


@WITH_PROJECT_DBS
@LOCMEM_CACHE
def test_old_measurement_ids_of_the_split_translate_to_the_target(project_dbs):
    location, _ = _world()
    device = ProgeoDevice.objects.using(UNKNOWN).create(raw_hash=f.unique("dev"), location_id=location.pk)
    measurement = _measurement(UNKNOWN, device, _at(2))

    with connections[UNKNOWN].cursor() as cursor:
        cursor.execute(f"CREATE TABLE IF NOT EXISTS {ID_MAP_TABLE} (old_id integer PRIMARY KEY, new_id integer NOT NULL)")
        cursor.execute(f"INSERT INTO {ID_MAP_TABLE} VALUES (%s, %s)", [987654321, measurement.pk])

    move_device(next(d for d in unknown_devices() if d.pk == device.pk))

    new_id = ProgeoMeasurement.objects.using(TARGET).get(device_id=device.pk).pk
    with connections[TARGET].cursor() as cursor:
        cursor.execute(f"SELECT new_id FROM {ID_MAP_TABLE} WHERE old_id = %s", [987654321])
        assert cursor.fetchone() == (new_id,)
    with connections[UNKNOWN].cursor() as cursor:
        cursor.execute(f"SELECT count(*) FROM {ID_MAP_TABLE} WHERE old_id = %s", [987654321])
        assert cursor.fetchone() == (0,)


@WITH_PROJECT_DBS
@LOCMEM_CACHE
def test_the_patch_only_reports_without_apply(project_dbs):
    location, no_project = _world()
    device = ProgeoDevice.objects.using(UNKNOWN).create(raw_hash=f.unique("dev"), location_id=location.pk)
    stays = ProgeoDevice.objects.using(UNKNOWN).create(raw_hash=f.unique("imei"), location_id=no_project.pk)
    _measurement(UNKNOWN, device, _at(2))

    # Nested in LOCMEM_CACHE: the settings fixture, undone after the decorator, left the test cache behind.
    with override_settings(PROJECT_DB_SPLIT=True):
        dry = unknown_db_devices(apply=False)
        assert ProgeoDevice.objects.using(UNKNOWN).filter(pk=device.pk).exists()
        assert dry["moved"] == [] and dry["movable"] >= 1

        applied = unknown_db_devices(apply=True)
    assert device.pk in [pk for pk, _ in applied["moved"]] and not applied["failed"]
    assert ProgeoDevice.objects.using(TARGET).filter(pk=device.pk).exists()
    assert ProgeoDevice.objects.using(UNKNOWN).filter(pk=stays.pk).exists()
    assert orphaned_measurements() == 0


# ---------------------------------------------------------------------------- measure events

def _event(db, device, sensor_orders=(3, 4), pair_indices=(2, 3), scan=None, **fields):
    return ProgeoMeasureEvent.objects.using(db).create(
        device_id=device.pk, scan=scan, onset_at=_at(2), peak_at=_at(2, 18), sensor_orders=list(sensor_orders),
        pair_indices=list(pair_indices), predicted="leak", detector_version="test-1", **fields)


def _events_world():
    """A reviewer (mirrored like every user) and the project location."""
    reviewer = f.make_user(username=f.unique("ida-reviewer"), staff=True)
    location, _ = _world()
    return reviewer, location


@WITH_PROJECT_DBS
@LOCMEM_CACHE
def test_move_carries_events_and_reviews_with_shift(project_dbs):
    reviewer, location = _events_world()
    device = ProgeoDevice.objects.using(UNKNOWN).create(pk=_free_pk(), raw_hash=f.unique("dev"),
                                                        location_id=location.pk, sensor_count=4)
    _measurement(UNKNOWN, device, _at(2))
    scan = ProgeoMeasureEventScan.objects.using(UNKNOWN).create(project_id=PROJECT, device_id=device.pk,
                                                                detector_version="test-1")
    # Founded by pair 2 (sensor 3): the roles are kept by pair - pairs never move.
    event = _event(UNKNOWN, device, scan=scan, features={"founder_pairs": [2]})
    # Both sensors rated (a row each), indexed as the location's project.
    save_review(UNKNOWN, event, reviewer, {"leak": 75}, comment="tropft", sensor_orders=[3, 4])
    # A review of the whole event from before the rating per sensor: its sensor stays NULL.
    earlier = f.make_user(username=f.unique("eva-reviewer"), staff=True)
    mirror_shared(UNKNOWN, None)  # mirrored like every user
    mirror_shared(TARGET, PROJECT)
    ProgeoMeasureEventReview.objects.using(UNKNOWN).create(event=event, user_id=earlier.pk, ratings={"box": 25})
    onset_at = ProgeoMeasureEvent.objects.using(UNKNOWN).get(pk=event.pk).onset_at

    summary = move_device_to(device.pk, device.raw_hash, UNKNOWN, location, TARGET, sensor_shift=10)

    moved_event = ProgeoMeasureEvent.objects.using(TARGET).get(device_id=summary["device"])
    assert moved_event.sensor_orders == [13, 14] and moved_event.reviews.count() == 3
    assert moved_event.features["founder_pairs"] == [2] and moved_event.pair_indices == [2, 3]
    # Two reviewers (not three rows).
    assert (moved_event.pair_indices, moved_event.review_count, moved_event.onset_at) == ([2, 3], 2, onset_at)
    reviews = sorted(moved_event.reviews.values_list("sensor_order", "user_id", "ratings", "comment"),
                     key=lambda review: review[0] or 0)
    assert reviews == [(None, earlier.pk, {"box": 25}, ""), (13, reviewer.pk, {"leak": 75}, "tropft"),
                       (14, reviewer.pk, {"leak": 75}, "tropft")]
    # Its scan came along, now the moved device's.
    assert ProgeoMeasureEventScan.objects.using(TARGET).get(pk=moved_event.scan_id).device_id == summary["device"]
    row = ProgeoMeasureEventIndex.objects.get()
    assert row.project_id == PROJECT
    assert (row.event_id, row.device_id, row.review_count, row.reviewer_ids) == (
        moved_event.pk, summary["device"], 2, sorted([reviewer.pk, earlier.pk]))
    assert row.sensor_count == 2
    # Nothing of it is left in the source.
    assert not ProgeoMeasureEvent.objects.using(UNKNOWN).exists()
    assert not ProgeoMeasureEventReview.objects.using(UNKNOWN).exists()
    assert not ProgeoMeasureEventScan.objects.using(UNKNOWN).filter(pk=scan.pk).exists()


@WITH_PROJECT_DBS
@LOCMEM_CACHE
def test_a_moved_event_whose_id_is_taken_keeps_the_other_ones_index_row(project_dbs):
    reviewer, location = _events_world()
    neighbour = ProgeoDevice.objects.using(TARGET).create(raw_hash=f.unique("dev"), location_id=location.pk)
    device = ProgeoDevice.objects.using(UNKNOWN).create(pk=_free_pk(), raw_hash=f.unique("dev"),
                                                        location_id=location.pk)
    # A project-wide scan (no device): copied for the event, left in the source for the others.
    project_scan = ProgeoMeasureEventScan.objects.using(UNKNOWN).create(project_id=PROJECT,
                                                                        detector_version="test-1")
    event = _event(UNKNOWN, device, scan=project_scan)
    taken = _event(TARGET, neighbour, sensor_orders=(1,), pair_indices=(0,), pk=event.pk)
    save_review(UNKNOWN, event, reviewer, {"step": 50}, sensor_orders=[3])
    sync_index(TARGET, PROJECT, [taken])  # the same (project, id) - the neighbour's row wins

    summary = move_device_to(device.pk, device.raw_hash, UNKNOWN, location, TARGET)

    moved_event = ProgeoMeasureEvent.objects.using(TARGET).get(device_id=summary["device"])
    assert moved_event.pk != event.pk and moved_event.reviews.get().user_id == reviewer.pk
    assert ProgeoMeasureEventScan.objects.using(TARGET).get(pk=moved_event.scan_id).device_id is None
    assert ProgeoMeasureEventScan.objects.using(UNKNOWN).filter(pk=project_scan.pk).exists()
    rows = dict(ProgeoMeasureEventIndex.objects.filter(project_id=PROJECT).values_list("event_id", "device_id"))
    assert rows == {taken.pk: neighbour.pk, moved_event.pk: summary["device"]}


@WITH_PROJECT_DBS
@LOCMEM_CACHE
def test_a_review_saved_in_the_source_during_the_move_takes_another_pass(project_dbs, monkeypatch):
    reviewer, location = _events_world()
    second = f.make_user(username=f.unique("ole-reviewer"), staff=True)
    mirror_shared(UNKNOWN, None)
    mirror_shared(TARGET, PROJECT)
    device = ProgeoDevice.objects.using(UNKNOWN).create(pk=_free_pk(), raw_hash=f.unique("dev"),
                                                        location_id=location.pk)
    event = _event(UNKNOWN, device)
    save_review(UNKNOWN, event, reviewer, {"leak": 25}, sensor_orders=event.sensor_orders)
    delete_source, calls = project_db_move._delete_source, []

    def rated_meanwhile(source, device_pk, handled, event_state=None):
        # Between staging and deleting: a re-rating and a new review land in the source.
        if not calls:
            save_review(UNKNOWN, event, reviewer, {"leak": 100}, comment="doch dicht", sensor_orders=event.sensor_orders)
            save_review(UNKNOWN, event, second, {"step": 50}, sensor_orders=event.sensor_orders)
        calls.append(event_state)
        return delete_source(source, device_pk, handled, event_state)

    monkeypatch.setattr(project_db_move, "_delete_source", rated_meanwhile)

    summary = move_device_to(device.pk, device.raw_hash, UNKNOWN, location, TARGET)

    assert summary["passes"] == 2 and len(calls) == 2
    moved_event = ProgeoMeasureEvent.objects.using(TARGET).get(device_id=summary["device"])
    ratings = {review.user_id: (review.ratings, review.comment) for review in moved_event.reviews.all()}
    assert ratings == {reviewer.pk: ({"leak": 100}, "doch dicht"), second.pk: ({"step": 50}, "")}
    assert moved_event.review_count == 2
    row = ProgeoMeasureEventIndex.objects.get()
    assert (row.event_id, row.review_count, row.reviewer_ids) == (
        moved_event.pk, 2, sorted([reviewer.pk, second.pk]))
    assert not ProgeoMeasureEventReview.objects.using(UNKNOWN).exists()


@WITH_PROJECT_DBS
def test_deleting_the_source_locks_in_the_order_of_save_review(project_dbs, monkeypatch):
    """save_review locks its event (select_for_update), then writes the review:
    the source rows go under locks taken in that order - no deadlock cycle."""
    _, location = _events_world()
    device = ProgeoDevice.objects.using(UNKNOWN).create(raw_hash=f.unique("dev"), location_id=location.pk)
    locks = []

    class Recording:
        def __init__(self, raw):
            self._raw = raw

        def execute(self, query, params=None):
            text = query.as_string(self._raw) if hasattr(query, "as_string") else query
            if text.startswith("LOCK TABLE"):
                locks.append(text)
            return self._raw.execute(query, params)

        def __getattr__(self, name):
            return getattr(self._raw, name)

    monkeypatch.setattr(project_db_move, "_raw", lambda cursor: Recording(_raw(cursor)))

    assert project_db_move._delete_source(UNKNOWN, device.pk, 0, (0, 0, None))

    tables = [model._meta.db_table for model in (ProgeoMeasureEvent, ProgeoMeasureEventReview, ProgeoMeasurement)]
    assert locks == [f'LOCK TABLE "{tables[0]}" IN EXCLUSIVE MODE',
                     f'LOCK TABLE "{tables[1]}" IN SHARE ROW EXCLUSIVE MODE',
                     f'LOCK TABLE "{tables[2]}" IN SHARE ROW EXCLUSIVE MODE']
    assert not ProgeoDevice.objects.using(UNKNOWN).filter(pk=device.pk).exists()


@WITH_PROJECT_DBS
def test_events_of_a_move_run_again_are_not_copied_twice(project_dbs):
    reviewer, location = _events_world()
    device = ProgeoDevice.objects.using(UNKNOWN).create(pk=_free_pk(), raw_hash=f.unique("dev"),
                                                        location_id=location.pk)
    scan = ProgeoMeasureEventScan.objects.using(UNKNOWN).create(project_id=PROJECT, device_id=device.pk,
                                                                detector_version="test-1")
    event = _event(UNKNOWN, device, scan=scan)
    save_review(UNKNOWN, event, reviewer, {"leak": 100}, sensor_orders=[3, 4])
    # A whole-event review from before the rating per sensor (its own unique key).
    earlier = f.make_user(username=f.unique("eva-reviewer"), staff=True)
    mirror_shared(UNKNOWN, None)  # mirrored like every user
    mirror_shared(TARGET, PROJECT)
    ProgeoMeasureEventReview.objects.using(UNKNOWN).create(event=event, user_id=earlier.pk, ratings={"box": 25})

    with transaction.atomic(using=TARGET), connections[TARGET].cursor() as cursor:
        raw = _raw(cursor)
        for _ in range(2):  # the first run's source rows were left in place (still receiving)
            target_pk = _move_device_row(raw, UNKNOWN, TARGET, device.pk, location.pk, PROJECT, sensor_shift=10)
            _move_children(raw, UNKNOWN, device.pk, target_pk, sensor_shift=10)

    moved_event = ProgeoMeasureEvent.objects.using(TARGET).get(device_id=target_pk)
    assert moved_event.sensor_orders == [13, 14]
    reviews = ProgeoMeasureEventReview.objects.using(TARGET).filter(event_id=moved_event.pk)
    assert sorted(reviews.values_list("sensor_order", flat=True), key=lambda order: order or 0) == [None, 13, 14]
    assert moved_event.review_count == 2
    assert ProgeoMeasureEventScan.objects.using(TARGET).filter(device_id=target_pk).count() == 1


@WITH_PROJECT_DBS
@LOCMEM_CACHE
def test_a_device_without_events_moves_without_index_rows(project_dbs):
    location, _ = _world()
    device = ProgeoDevice.objects.using(UNKNOWN).create(raw_hash=f.unique("dev"), location_id=location.pk)
    _measurement(UNKNOWN, device, _at(2))

    summary = move_device(next(d for d in unknown_devices() if d.pk == device.pk))

    assert summary["measurements"] == 1 and summary["ProgeoMeasureEvent"] == 0
    assert not ProgeoMeasureEventIndex.objects.using(DEFAULT_DB_ALIAS).exists()
