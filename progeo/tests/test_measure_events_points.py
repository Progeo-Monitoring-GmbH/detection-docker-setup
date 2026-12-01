"""The scoreboard's flat points for measure events (helper/readiness_qa.py):
rating an event (once per sensor of the event and reviewer; a whole-event
review from before the rating per sensor: once per event) and marking a
region (a manual event) - recorded in "default" when it happens, kept when the event is
deleted, backfilled for the work from before (command
backfill_measure_event_points), shown on the scoreboard with names."""

import threading
from io import StringIO

import pytest
from django.core.management import call_command
from rest_framework.test import APIClient

from progeo.helper import readiness_qa as qa
from progeo.helper.measure_events import store
from progeo.helper.measure_events.store import backfill_qa_points, delete_events, save_review
from progeo.tests import test_measure_events_manual as manual_tests
from progeo.tests import test_measure_events_store as store_tests
from progeo.tests.factories import make_account, make_device, make_user
from progeo.v1.models import ProgeoMeasureEventIndex, ProgeoMeasureEventReview, ProgeoQA

DB = store_tests.DB
PROJECT = store_tests.PROJECT
# The fixtures of the store tests (pytest finds them in this module).
location = store_tests.location
leak_device = store_tests.leak_device
staff_a = store_tests.staff_a
staff_b = store_tests.staff_b


@pytest.fixture(autouse=True)
def quiet_broadcasts():
    """A fresh throttle of the measure event broadcasts - its timer cancelled afterwards."""
    def reset():
        with qa._measure_lock:
            if qa._measure_state["timer"] is not None:
                qa._measure_state["timer"].cancel()
            qa._measure_state.update(last=float("-inf"), pending=set(), timer=None)
    reset()
    yield
    reset()


@pytest.fixture
def device(location):
    return make_device(location)


@pytest.fixture
def event(device):
    return store_tests.plain_event(device, PROJECT)


def rows(category):
    return list(ProgeoQA.objects.filter(check_key__startswith=f"{category}:").order_by("pk"))


def board_of(user):
    client = APIClient()
    client.force_authenticate(user=user)
    return client.get("/v1/qa/scoreboard/")


def test_rating_an_event_gains_one_point_once_per_reviewer(event, location, staff_a, staff_b):
    save_review(DB, event, staff_a, {"leak": 75}, sensor_orders=event.sensor_orders)
    save_review(DB, event, staff_a, {"leak": 100}, "changed my mind", sensor_orders=event.sensor_orders)  # rated again: nothing extra
    save_review(DB, event, staff_b, {"leak": 50}, sensor_orders=event.sensor_orders)

    rated = rows(qa.EVENT_RATED_KEY)
    assert [(row.user_id, row.points) for row in rated] == [(staff_a.pk, 1.0), (staff_b.pk, 1.0)]
    first = rated[0]
    assert first.check_key == f"event_rated:{PROJECT}:{event.pk}:3:{staff_a.pk}"
    assert (first.project_id, first.location_id, first.location_name) == (PROJECT, location.pk, location.name)
    assert first.notified_at is None  # the usual toast


def test_marking_a_region_gains_one_point_and_rating_it_one_more(leak_device, staff_a):
    event = manual_tests.mark(leak_device, staff_a)
    assert [(row.user_id, row.points, row.check_key) for row in rows(qa.REGION_MARKED_KEY)] == [
        (staff_a.pk, 1.0, f"region_marked:{PROJECT}:{event.pk}"),
    ]
    save_review(DB, event, staff_a, {"leak": 75}, sensor_orders=event.sensor_orders[:1])
    assert ProgeoQA.objects.filter(user=staff_a).count() == 2


def test_only_staff_gain_points(event):
    customer = make_user(accounts=[make_account()])
    assert qa.event_rated(customer, PROJECT, event.pk, None) is None
    superuser = make_user(is_superuser=True)
    assert qa.event_rated(superuser, PROJECT, event.pk, None)["check_key"] == "event_rated"
    assert list(ProgeoQA.objects.values_list("user_id", flat=True)) == [superuser.pk]


def test_the_points_stay_when_the_event_is_deleted(event, staff_a):
    save_review(DB, event, staff_a, {"leak": 75}, sensor_orders=event.sensor_orders)
    delete_events(ProgeoMeasureEventIndex.objects.filter(project_id=PROJECT))
    assert not ProgeoMeasureEventReview.objects.using(DB).exists()
    assert [row.user_id for row in rows(qa.EVENT_RATED_KEY)] == [staff_a.pk]
    assert {user["id"]: user["total"] for user in qa.scoreboard()["users"]}[staff_a.pk] == 1.0


def test_backfill_adds_the_points_of_earlier_work_once(leak_device, device, staff_a, staff_b):
    marked = manual_tests.mark(leak_device, staff_a)
    plain = store_tests.plain_event(device, PROJECT, hour=5)
    for user in (staff_a, staff_b):
        save_review(DB, plain, user, {"leak": 50}, sensor_orders=plain.sensor_orders)
    save_review(DB, marked, staff_b, {"leak": 75}, sensor_orders=marked.sensor_orders[:1])
    expected = sorted(ProgeoQA.objects.values_list("check_key", "user_id", "points"))
    ProgeoQA.objects.all().delete()  # saved before the points were recorded

    assert backfill_qa_points() == {"rated": 3, "marked": 1}
    assert sorted(ProgeoQA.objects.values_list("check_key", "user_id", "points")) == expected
    # Old work: no toasts; at the time of the review.
    assert not ProgeoQA.objects.filter(notified_at__isnull=True).exists()
    review = ProgeoMeasureEventReview.objects.using(DB).get(event=plain, user=staff_a)
    assert ProgeoQA.objects.get(check_key=qa.event_rated_key(PROJECT, plain.pk, staff_a.pk, 3)).created \
        == review.created_at

    # Again: nothing new (also via the command, for one project).
    assert backfill_qa_points() == {"rated": 0, "marked": 0}
    out = StringIO()
    call_command("backfill_measure_event_points", "--project", str(PROJECT), stdout=out)
    assert "events rated: 0 new, regions marked: 0 new" in out.getvalue()
    assert ProgeoQA.objects.count() == 4


def test_backfill_for_one_project_leaves_the_others(event, staff_a):
    save_review(DB, event, staff_a, {"leak": 50}, sensor_orders=event.sensor_orders)
    ProgeoQA.objects.all().delete()
    assert backfill_qa_points([PROJECT + 1]) == {"rated": 0, "marked": 0}
    assert backfill_qa_points([PROJECT]) == {"rated": 1, "marked": 0}


def test_every_staff_member_sees_the_categories_with_names(leak_device, staff_a, staff_b):
    marked = manual_tests.mark(leak_device, staff_a)
    save_review(DB, marked, staff_b, {"leak": 75}, sensor_orders=marked.sensor_orders[:1])
    viewer = make_user(username="kai-viewer", staff=True)

    response = board_of(viewer)

    assert response.status_code == 200
    users = {row["username"]: row for row in response.json()["users"]}
    assert [award["check_key"] for award in users[staff_a.username]["awards"]] == ["region_marked"]
    assert [award["check_key"] for award in users[staff_b.username]["awards"]] == ["event_rated"]
    assert users[staff_a.username]["total"] == users[staff_b.username]["total"] == 1.0
    assert users["kai-viewer"]["total"] == 0
    assert board_of(make_user(accounts=[make_account()])).status_code == 403


def test_the_rating_comes_as_the_usual_toast(event, staff_a):
    save_review(DB, event, staff_a, {"leak": 75}, sensor_orders=event.sensor_orders)
    client = APIClient()
    client.force_authenticate(user=staff_a)
    awards = client.post("/v1/qa/notifications/").json()["awards"]
    assert [(award["check_key"], award["points"]) for award in awards] == [("event_rated", 1.0)]
    assert client.post("/v1/qa/notifications/").json()["awards"] == []


def test_backfill_credits_staff_and_superusers_only(event, staff_a):
    customer = make_user(accounts=[make_account()])
    superuser = make_user(is_superuser=True)
    for user in (customer, superuser, staff_a):
        ProgeoMeasureEventReview.objects.using(DB).create(event=event, user=user, ratings={"leak": 50})
    assert backfill_qa_points() == {"rated": 2, "marked": 0}
    assert sorted(ProgeoQA.objects.values_list("user_id", flat=True)) == sorted([superuser.pk, staff_a.pk])


def test_a_failing_index_keeps_the_point_of_the_saved_review(event, staff_a, monkeypatch):
    def broken(*args, **kwargs):
        raise RuntimeError("index down")

    monkeypatch.setattr(store, "sync_index", broken)
    with pytest.raises(RuntimeError):
        save_review(DB, event, staff_a, {"leak": 75}, sensor_orders=event.sensor_orders)
    review = ProgeoMeasureEventReview.objects.using(DB).get(event=event, user=staff_a)
    row = ProgeoQA.objects.get()
    assert (row.user_id, row.created) == (staff_a.pk, review.created_at)
    monkeypatch.undo()
    save_review(DB, event, staff_a, {"leak": 100}, sensor_orders=event.sensor_orders)  # the retry: nothing extra
    assert ProgeoQA.objects.count() == 1


def test_backfill_gives_no_second_point_for_a_moved_event(event, device, staff_a):
    save_review(DB, event, staff_a, {"leak": 75}, sensor_orders=event.sensor_orders)
    review = ProgeoMeasureEventReview.objects.using(DB).get(event=event, user=staff_a)
    # A move copies the event with a new id - and its review with its time.
    copy = store_tests.plain_event(device, PROJECT, hour=3)
    ProgeoMeasureEventReview.objects.using(DB).create(event=copy, user=staff_a, ratings={"leak": 75})
    ProgeoMeasureEventReview.objects.using(DB).filter(event=copy).update(created_at=review.created_at)
    event.delete(using=DB)

    assert backfill_qa_points() == {"rated": 0, "marked": 0}
    assert ProgeoQA.objects.count() == 1


def test_the_scoreboard_bundles_the_measure_event_points_per_day(device, location, staff_a):
    events = [store_tests.plain_event(device, PROJECT, hour=hour) for hour in (1, 2, 3)]
    for event in events:
        save_review(DB, event, staff_a, {"leak": 50}, sensor_orders=event.sensor_orders)

    user = {row["id"]: row for row in qa.scoreboard()["users"]}[staff_a.pk]

    assert (user["total"], user["count"]) == (3.0, 3)
    assert user["categories"] == {"event_rated": {"count": 3, "total": 3.0}}
    assert len(user["awards"]) == 1
    bundle = user["awards"][0]
    assert (bundle["check_key"], bundle["count"], bundle["points"], bundle["location_id"]) == ("event_rated", 3, 3.0, 0)


@pytest.fixture
def three_sensors(device):
    """An event of sensors 3, 4 and 5, indexed."""
    from datetime import datetime, timedelta

    from progeo.helper.measure_events.params import DETECTOR_VERSION
    from progeo.v1.models import ProgeoMeasureEvent

    onset = datetime(2026, 1, 9)
    event = ProgeoMeasureEvent.objects.using(DB).create(
        device=device, onset_at=onset, peak_at=onset + timedelta(hours=2), complete=True,
        sensor_orders=[3, 4, 5], pair_indices=[2, 3, 4], predicted="leak", detector_version=DETECTOR_VERSION,
    )
    store.sync_index(DB, PROJECT, [event])
    return event


def test_the_keys_name_the_sensor_the_old_ones_not():
    assert qa.event_rated_key(PROJECT, 70, 9) == f"event_rated:{PROJECT}:70:9"
    assert qa.event_rated_key(PROJECT, 70, 9, 12) == f"event_rated:{PROJECT}:70:12:9"
    assert qa.qa_category(qa.event_rated_key(PROJECT, 70, 9, 12)) == "event_rated"


def test_each_newly_rated_sensor_gains_one_point(three_sensors, staff_a, staff_b):
    event = three_sensors
    save_review(DB, event, staff_a, {"leak": 75}, sensor_orders=[3, 4])
    save_review(DB, event, staff_a, {"leak": 50}, sensor_orders=[4, 5])  # 4 rated again: only 5 is new
    save_review(DB, event, staff_a, {"box": 25}, sensor_orders=[3])  # nothing new
    save_review(DB, event, staff_b, {"leak": 25}, sensor_orders=[4])

    assert sorted((row.user_id, row.check_key) for row in rows(qa.EVENT_RATED_KEY)) == sorted([
        (staff_a.pk, f"event_rated:{PROJECT}:{event.pk}:3:{staff_a.pk}"),
        (staff_a.pk, f"event_rated:{PROJECT}:{event.pk}:4:{staff_a.pk}"),
        (staff_a.pk, f"event_rated:{PROJECT}:{event.pk}:5:{staff_a.pk}"),
        (staff_b.pk, f"event_rated:{PROJECT}:{event.pk}:4:{staff_b.pk}"),
    ])
    # Each at the time of its sensor's review.
    for review in ProgeoMeasureEventReview.objects.using(DB).filter(event=event):
        key = qa.event_rated_key(PROJECT, event.pk, review.user_id, review.sensor_order)
        assert ProgeoQA.objects.get(check_key=key).created == review.created_at


def test_backfill_credits_whole_event_reviews_and_sensor_reviews_once_each(three_sensors, staff_a, staff_b):
    event = three_sensors
    # From before the rating per sensor (the old key), and per sensor since.
    ProgeoMeasureEventReview.objects.using(DB).create(event=event, user=staff_b, ratings={"leak": 50})
    save_review(DB, event, staff_a, {"leak": 75}, sensor_orders=[3, 4, 5])
    # Saved in one go: the rows may share their time - still a point each.
    reviews = ProgeoMeasureEventReview.objects.using(DB).filter(event=event, user=staff_a)
    reviews.update(created_at=reviews.first().created_at)
    ProgeoQA.objects.all().delete()

    assert backfill_qa_points() == {"rated": 4, "marked": 0}
    assert sorted(ProgeoQA.objects.values_list("check_key", flat=True)) == sorted([
        qa.event_rated_key(PROJECT, event.pk, staff_b.pk),
        *(qa.event_rated_key(PROJECT, event.pk, staff_a.pk, order) for order in (3, 4, 5)),
    ])
    assert backfill_qa_points() == {"rated": 0, "marked": 0}


def test_backfill_gives_no_second_point_for_moved_sensor_reviews(three_sensors, device, staff_a):
    event = three_sensors
    save_review(DB, event, staff_a, {"leak": 75}, sensor_orders=[3, 4])
    at = ProgeoMeasureEventReview.objects.using(DB).filter(event=event).first().created_at
    ProgeoMeasureEventReview.objects.using(DB).filter(event=event).update(created_at=at)
    ProgeoQA.objects.update(created=at)
    # A move with a sensor shift: a new event id, the sensors moved by 10, the times kept.
    copy = store_tests.plain_event(device, PROJECT, hour=3)
    for order in (13, 14):
        ProgeoMeasureEventReview.objects.using(DB).create(event=copy, user=staff_a, sensor_order=order,
                                                         ratings={"leak": 75})
    ProgeoMeasureEventReview.objects.using(DB).filter(event=copy).update(created_at=at)
    event.delete(using=DB)

    assert backfill_qa_points() == {"rated": 0, "marked": 0}
    assert ProgeoQA.objects.count() == 2


def test_measure_event_broadcasts_are_coalesced(monkeypatch):
    sent, flushed = [], threading.Event()
    monkeypatch.setattr(qa, "MEASURE_BROADCAST_INTERVAL", 0.05)
    monkeypatch.setattr(qa, "broadcast_update", lambda user_ids, reason, using=None: sent.append(("now", user_ids)))

    def send(user_ids, reason):
        sent.append(("later", user_ids))
        flushed.set()

    monkeypatch.setattr(qa, "_send_update", send)
    for user_id in (11, 12, 13, 12):
        qa.broadcast_measure_award(user_id)

    assert flushed.wait(2)
    assert sent == [("now", [11]), ("later", [12, 13])]
