"""Manual measure events: a region a reviewer marked by hand
(store.create_manual_event, POST /v1/measure-events/manual/) - its features,
its protection against search runs, the index, the API and the export."""

import csv
import json
from datetime import datetime, timedelta

import pytest

from progeo.helper.measure_events import CLASSES, store
from progeo.helper.measure_events.export import export_dataset
from progeo.helper.measure_events.store import create_manual_event, rebuild_index, save_review
from progeo.tests import test_measure_events_api as api_tests
from progeo.tests import test_measure_events_store as store_tests
from progeo.tests.factories import make_account, make_device, make_location, make_user
from progeo.v1.models import EventOrigin, ProgeoDevice, ProgeoMeasureEvent, ProgeoMeasureEventIndex

DB = store_tests.DB
PROJECT = store_tests.PROJECT
# The fixtures of the store tests (pytest finds them in this module).
location = store_tests.location
leak_device = store_tests.leak_device
staff_a = store_tests.staff_a

# The synthetic leak (store_tests.series): pairs 2, 3, 4 = sensors 3, 4, 5 from 2026-01-09 00:00.
LEAK_FROM, LEAK_TO = datetime(2026, 1, 8, 22), datetime(2026, 1, 12)
LEAK_ORDERS = [3, 4, 5]
# Flat sensors, far from the leak.
QUIET_FROM, QUIET_TO = datetime(2026, 1, 15), datetime(2026, 1, 16, 12)
QUIET_ORDERS = [8, 9]

# The fields a search run must never change on a manual event.
KEPT = ("onset_at", "peak_at", "end_at", "pair_indices", "sensor_orders", "features", "scores", "predicted",
        "magnitude", "complete", "scan_id", "detector_version", "origin", "created_by_id", "updated")


def mark(device, user, start=LEAK_FROM, end=LEAK_TO, orders=LEAK_ORDERS):
    return create_manual_event(DB, device, start, end, orders, user)


def snapshot(event):
    event.refresh_from_db(using=DB)
    return {field: getattr(event, field) for field in KEPT}


# ---------------------------------------------------------------------------- store: create

def test_manual_event_takes_the_region_and_its_features(leak_device, staff_a):
    event = mark(leak_device, staff_a)
    event.refresh_from_db(using=DB)
    assert event.origin == EventOrigin.MANUAL and event.created_by_id == staff_a.pk and event.scan_id is None
    assert (event.onset_at, event.end_at) == (LEAK_FROM, LEAK_TO) and LEAK_FROM <= event.peak_at <= LEAK_TO
    assert event.sensor_orders == LEAK_ORDERS and event.pair_indices == [2, 3, 4]
    assert set(event.scores) == set(CLASSES) and event.predicted == max(event.scores, key=event.scores.get)
    # The leak's rise of about 40 over its baseline, on all three sensors.
    assert 30 < event.features["rise_height"] < 50 and event.features["n_sensors"] == 3
    assert event.magnitude == pytest.approx(event.features["rise_height_sum"])
    # Not computable for a marked region: stored as null, not NaN.
    assert event.features["daily_recurrence"] is None
    row = ProgeoMeasureEventIndex.objects.get(project_id=PROJECT, event_id=event.pk)
    assert row.origin == EventOrigin.MANUAL and row.sensor_count == 3 and row.onset_at == LEAK_FROM


def test_manual_event_keeps_the_sensor_order_given_without_repeats(leak_device, staff_a):
    event = mark(leak_device, staff_a, orders=[5, 3, 5])
    assert event.sensor_orders == [5, 3] and event.pair_indices == [4, 2]


@pytest.mark.parametrize(("start", "end", "orders", "reason"), [
    (LEAK_TO, LEAK_FROM, LEAK_ORDERS, "before"),
    (LEAK_FROM, LEAK_FROM, LEAK_ORDERS, "before"),
    (LEAK_FROM, LEAK_FROM + timedelta(minutes=59), LEAK_ORDERS, "1 hour"),
    (LEAK_FROM, LEAK_FROM + timedelta(days=14, seconds=1), LEAK_ORDERS, "14 days"),
    (LEAK_FROM, LEAK_TO, [], "1 to 50"),
    (LEAK_FROM, LEAK_TO, list(range(1, 52)), "1 to 50"),
    (LEAK_FROM, LEAK_TO, [3, 0], "positive"),
    (LEAK_FROM, LEAK_TO, [3, True], "positive"),
    (LEAK_FROM, LEAK_TO, [3, 11, 99], "11, 99 not measured"),
    (datetime(1999, 12, 31), datetime(2000, 1, 2), LEAK_ORDERS, "years"),
])
def test_create_validates_the_region(leak_device, staff_a, start, end, orders, reason):
    with pytest.raises(ValueError, match=reason):
        mark(leak_device, staff_a, start, end, orders)
    assert not ProgeoMeasureEvent.objects.using(DB).exists()


def test_create_refuses_a_region_without_data_and_climate_devices(leak_device, location, staff_a):
    with pytest.raises(ValueError, match="no measurements"):
        mark(leak_device, staff_a, datetime(2026, 3, 1), datetime(2026, 3, 2))
    climate = make_device(location, type=ProgeoDevice.DeviceType.SMARTEX_IO)
    with pytest.raises(ValueError, match="no EP/WP"):
        mark(climate, staff_a)
    assert not ProgeoMeasureEvent.objects.using(DB).exists()


def test_manual_event_is_rated_and_rebuilt_with_its_origin(leak_device, staff_a):
    event = mark(leak_device, staff_a)
    save_review(DB, event, staff_a, {"leak": 75})
    ProgeoMeasureEventIndex.objects.all().delete()
    rebuild_index([PROJECT])
    row = ProgeoMeasureEventIndex.objects.get(project_id=PROJECT, event_id=event.pk)
    assert row.origin == EventOrigin.MANUAL and row.review_count == 1 and row.reviewer_ids == [staff_a.pk]


# ---------------------------------------------------------------------------- store: search runs

def test_scan_matches_a_manual_event_instead_of_creating_a_duplicate(leak_device, staff_a):
    event = mark(leak_device, staff_a)
    before = snapshot(event)
    stats = store_tests.run_save(leak_device)
    assert stats == {"created": 0, "updated": 0, "deleted": 0, "kept_reviewed": 0, "matched_manual": 1}
    assert list(ProgeoMeasureEvent.objects.using(DB).values_list("pk", flat=True)) == [event.pk]
    assert snapshot(event) == before


def test_scan_follows_its_detected_event_and_leaves_the_manual_one(leak_device, staff_a):
    detected = store_tests.saved_event(leak_device)
    event = mark(leak_device, staff_a)
    before = snapshot(event)
    stats = store_tests.run_save(leak_device)
    assert stats == {"created": 0, "updated": 1, "deleted": 0, "kept_reviewed": 0, "matched_manual": 0}
    assert sorted(ProgeoMeasureEvent.objects.using(DB).values_list("pk", flat=True)) == [detected.pk, event.pk]
    assert snapshot(event) == before


def test_scan_never_deletes_an_unmatched_manual_event(leak_device, staff_a):
    event = mark(leak_device, staff_a, QUIET_FROM, QUIET_TO, QUIET_ORDERS)
    before = snapshot(event)
    stats = store_tests.run_save(leak_device)
    assert stats == {"created": 1, "updated": 0, "deleted": 0, "kept_reviewed": 0, "matched_manual": 0}
    assert snapshot(event) == before
    # A later run in which nothing is detected at all: still there.
    store_tests.write_series(leak_device, *store_tests.series(sensors=None))
    assert store_tests.run_save(leak_device)["deleted"] == 1  # the detected leak, not the manual event
    assert snapshot(event) == before
    assert ProgeoMeasureEventIndex.objects.get(project_id=PROJECT, event_id=event.pk).origin == EventOrigin.MANUAL


def test_superuser_delete_takes_manual_events_too(leak_device, staff_a):
    event = mark(leak_device, staff_a)
    rows = list(ProgeoMeasureEventIndex.objects.filter(project_id=PROJECT, event_id=event.pk))
    assert store.delete_events(rows) == {"deleted": 1, "deleted_reviewed": 0}
    assert not ProgeoMeasureEvent.objects.using(DB).exists()


# ---------------------------------------------------------------------------- export

def test_export_names_origin_and_who_marked_it(tmp_path, leak_device, staff_a):
    detected = store_tests.saved_event(leak_device)
    manual = mark(leak_device, staff_a, QUIET_FROM, QUIET_TO, QUIET_ORDERS)
    export_dataset([PROJECT], tmp_path, include_unreviewed=True)
    with open(tmp_path / "labels.csv", encoding="utf-8", newline="") as handle:
        rows = {int(row["event_id"]): row for row in csv.DictReader(handle)}
    assert (rows[detected.pk]["origin"], rows[detected.pk]["created_by"]) == ("detected", "")
    assert (rows[manual.pk]["origin"], rows[manual.pk]["created_by"]) == ("manual", staff_a.username)
    assert json.loads(rows[manual.pk]["sensor_orders"]) == QUIET_ORDERS
    assert rows[manual.pk]["onset_at"] == QUIET_FROM.isoformat()


# ---------------------------------------------------------------------------- API

def body(**changes):
    return {"project_id": PROJECT, "device_id": changes.pop("device_id"), "from": LEAK_FROM.isoformat(),
            "to": LEAK_TO.isoformat(), "sensor_orders": LEAK_ORDERS, **changes}


def post_manual(user, data):
    return api_tests.post(user, "manual/", data)


def test_api_marks_for_staff_and_superusers_only(leak_device):
    data = body(device_id=leak_device.pk)
    assert post_manual(None, data).status_code == 401
    assert post_manual(make_user(accounts=[make_account()]), data).status_code == 403
    assert not ProgeoMeasureEvent.objects.using(DB).exists()
    staff = make_user(username="lia-reviewer", staff=True)
    superuser = make_user(username="max-admin", is_superuser=True)
    for user in (staff, superuser):
        response = post_manual(user, data)
        assert response.status_code == 201, response.content
    created = ProgeoMeasureEvent.objects.using(DB).order_by("pk")
    assert [event.created_by_id for event in created] == [staff.pk, superuser.pk]


def test_api_answers_with_the_list_row_of_the_new_event(leak_device, staff_a):
    response = post_manual(staff_a, body(device_id=leak_device.pk))
    row = response.json()
    event = ProgeoMeasureEvent.objects.using(DB).get()
    assert row["origin"] == "manual" and row["event_id"] == event.pk and row["sensor_count"] == 3
    assert row["project_id"] == PROJECT and row["device_id"] == leak_device.pk and row["review_count"] == 0
    detail = api_tests.get(staff_a, f"{row['id']}/").json()
    assert detail["event"]["origin"] == "manual" and detail["event"]["created_by"] == staff_a.username
    assert detail["index"]["origin"] == "manual"
    assert detail["event"]["onset_at"] == LEAK_FROM.isoformat() and detail["event"]["end_at"] == LEAK_TO.isoformat()


@pytest.mark.parametrize(("changes", "reason"), [
    ({"project_id": "1"}, "project_id"),
    ({"project_id": 2**40}, "project_id"),
    ({"device_id": True}, "device_id"),
    ({"device_id": None}, "device_id"),
    ({"from": None}, "from"),
    ({"from": 12}, "from"),
    ({"from": "yesterday"}, "from"),
    ({"to": "2026-01-12T00:00:00+01:00"}, "no time zone"),
    ({"to": "2026-01-12T00:00:00Z"}, "no time zone"),
    ({"from": "0001-01-01T00:00:00"}, "years"),
    ({"to": LEAK_FROM.isoformat()}, "before"),
    ({"to": (LEAK_FROM + timedelta(minutes=30)).isoformat()}, "1 hour"),
    ({"to": (LEAK_FROM + timedelta(days=15)).isoformat()}, "14 days"),
    ({"sensor_orders": "3,4"}, "sensor_orders"),
    ({"sensor_orders": [3, "4"]}, "sensor_orders"),
    ({"sensor_orders": [3, 2**40]}, "sensor_orders"),
    ({"sensor_orders": []}, "1 to 50"),
    ({"sensor_orders": [3, 77]}, "77 not measured"),
])
def test_api_rejects_invalid_input_with_400(leak_device, staff_a, changes, reason):
    data = body(device_id=leak_device.pk)
    data.update(changes)
    response = post_manual(staff_a, data)
    assert response.status_code == 400, response.content
    assert reason in response.json()["reason"]
    assert not ProgeoMeasureEvent.objects.using(DB).exists()


def test_api_rejects_a_non_object_body(staff_a):
    assert post_manual(staff_a, [1, 2]).status_code == 400


def test_api_checks_the_device_belongs_to_the_project(leak_device, staff_a):
    elsewhere = make_device(make_location(make_account(), project_id=PROJECT + 7), type=ProgeoDevice.DeviceType.NODE)
    assert post_manual(staff_a, body(device_id=elsewhere.pk)).status_code == 404
    assert post_manual(staff_a, body(device_id=2**31 - 1)).status_code == 404
    assert post_manual(staff_a, body(device_id=leak_device.pk, project_id=PROJECT + 7)).status_code == 404
    assert not ProgeoMeasureEvent.objects.using(DB).exists()


def test_api_list_shows_and_filters_the_origin(leak_device, staff_a):
    store_tests.saved_event(leak_device)
    manual = post_manual(staff_a, body(device_id=leak_device.pk, sensor_orders=QUIET_ORDERS,
                                       **{"from": QUIET_FROM.isoformat(), "to": QUIET_TO.isoformat()})).json()
    rows = api_tests.get(staff_a).json()["elements"]
    assert sorted(row["origin"] for row in rows) == ["detected", "manual"]
    assert api_tests.ids(api_tests.get(staff_a, origin="manual")) == [manual["id"]]
    assert manual["id"] not in api_tests.ids(api_tests.get(staff_a, origin="detected"))
    assert api_tests.get(staff_a, origin="robot").status_code == 400
    summary = api_tests.get(staff_a, "summary/", origin="manual").json()
    assert summary["total"] == 1


def test_api_superuser_deletes_a_manual_event(leak_device, staff_a):
    row = post_manual(staff_a, body(device_id=leak_device.pk)).json()
    assert api_tests.call(staff_a, "delete", f"{row['id']}/").status_code == 403
    superuser = make_user(username="ria-admin", is_superuser=True)
    assert api_tests.call(superuser, "delete", f"{row['id']}/").json()["deleted"] == 1
    assert not ProgeoMeasureEvent.objects.using(DB).exists()
