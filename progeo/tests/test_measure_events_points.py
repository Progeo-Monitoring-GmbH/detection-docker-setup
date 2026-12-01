"""The scoreboard's flat points for measure events (helper/readiness_qa.py):
rating an event (once per event and reviewer) and marking a region (a manual
event) - recorded in "default" when it happens, kept when the event is
deleted, backfilled for the work from before (command
backfill_measure_event_points), shown on the scoreboard with names."""

from io import StringIO

import pytest
from django.core.management import call_command
from rest_framework.test import APIClient

from progeo.helper import readiness_qa as qa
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
    save_review(DB, event, staff_a, {"leak": 75})
    save_review(DB, event, staff_a, {"leak": 100}, "changed my mind")  # rated again: nothing extra
    save_review(DB, event, staff_b, {"leak": 50})

    rated = rows(qa.EVENT_RATED_KEY)
    assert [(row.user_id, row.points) for row in rated] == [(staff_a.pk, 1.0), (staff_b.pk, 1.0)]
    first = rated[0]
    assert first.check_key == f"event_rated:{PROJECT}:{event.pk}:{staff_a.pk}"
    assert (first.project_id, first.location_id, first.location_name) == (PROJECT, location.pk, location.name)
    assert first.notified_at is None  # the usual toast


def test_marking_a_region_gains_one_point_and_rating_it_one_more(leak_device, staff_a):
    event = manual_tests.mark(leak_device, staff_a)
    assert [(row.user_id, row.points, row.check_key) for row in rows(qa.REGION_MARKED_KEY)] == [
        (staff_a.pk, 1.0, f"region_marked:{PROJECT}:{event.pk}"),
    ]
    save_review(DB, event, staff_a, {"leak": 75})
    assert ProgeoQA.objects.filter(user=staff_a).count() == 2


def test_only_staff_gain_points(event):
    customer = make_user(accounts=[make_account()])
    assert qa.event_rated(customer, PROJECT, event.pk, None) is None
    superuser = make_user(is_superuser=True)
    assert qa.event_rated(superuser, PROJECT, event.pk, None)["check_key"] == "event_rated"
    assert list(ProgeoQA.objects.values_list("user_id", flat=True)) == [superuser.pk]


def test_the_points_stay_when_the_event_is_deleted(event, staff_a):
    save_review(DB, event, staff_a, {"leak": 75})
    delete_events(ProgeoMeasureEventIndex.objects.filter(project_id=PROJECT))
    assert not ProgeoMeasureEventReview.objects.using(DB).exists()
    assert [row.user_id for row in rows(qa.EVENT_RATED_KEY)] == [staff_a.pk]
    assert {user["id"]: user["total"] for user in qa.scoreboard()["users"]}[staff_a.pk] == 1.0


def test_backfill_adds_the_points_of_earlier_work_once(leak_device, device, staff_a, staff_b):
    marked = manual_tests.mark(leak_device, staff_a)
    plain = store_tests.plain_event(device, PROJECT, hour=5)
    for user in (staff_a, staff_b):
        save_review(DB, plain, user, {"leak": 50})
    save_review(DB, marked, staff_b, {"leak": 75})
    expected = sorted(ProgeoQA.objects.values_list("check_key", "user_id", "points"))
    ProgeoQA.objects.all().delete()  # saved before the points were recorded

    assert backfill_qa_points() == {"rated": 3, "marked": 1}
    assert sorted(ProgeoQA.objects.values_list("check_key", "user_id", "points")) == expected
    # Old work: no toasts; at the time of the review.
    assert not ProgeoQA.objects.filter(notified_at__isnull=True).exists()
    review = ProgeoMeasureEventReview.objects.using(DB).get(event=plain, user=staff_a)
    assert ProgeoQA.objects.get(check_key=qa.event_rated_key(PROJECT, plain.pk, staff_a.pk)).created \
        == review.created_at

    # Again: nothing new (also via the command, for one project).
    assert backfill_qa_points() == {"rated": 0, "marked": 0}
    out = StringIO()
    call_command("backfill_measure_event_points", "--project", str(PROJECT), stdout=out)
    assert "events rated: 0 new, regions marked: 0 new" in out.getvalue()
    assert ProgeoQA.objects.count() == 4


def test_backfill_for_one_project_leaves_the_others(event, staff_a):
    save_review(DB, event, staff_a, {"leak": 50})
    ProgeoQA.objects.all().delete()
    assert backfill_qa_points([PROJECT + 1]) == {"rated": 0, "marked": 0}
    assert backfill_qa_points([PROJECT]) == {"rated": 1, "marked": 0}


def test_every_staff_member_sees_the_categories_with_names(leak_device, staff_a, staff_b):
    marked = manual_tests.mark(leak_device, staff_a)
    save_review(DB, marked, staff_b, {"leak": 75})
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
    save_review(DB, event, staff_a, {"leak": 75})
    client = APIClient()
    client.force_authenticate(user=staff_a)
    awards = client.post("/v1/qa/notifications/").json()["awards"]
    assert [(award["check_key"], award["points"]) for award in awards] == [("event_rated", 1.0)]
    assert client.post("/v1/qa/notifications/").json()["awards"] == []
