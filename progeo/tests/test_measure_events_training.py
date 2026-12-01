"""The training data's rules (helper/measure_events/training.py) and the prompt after the login
(GET /v1/measure-events/prompt/: the training queue)."""

import pytest

from progeo.helper.measure_events.training import (
    EVALUATION_REVIEWERS,
    in_evaluation_set,
    rating_target,
    sensor_target,
)
from progeo.helper.measure_events.training_stats import with_evaluation
from progeo.tests import test_measure_events_api as api_tests
from progeo.tests.factories import make_account, make_user
from progeo.v1.models import ProgeoMeasureEventIndex

PROJECT = api_tests.PROJECT + 1  # make_rows' project
staff_a = api_tests.staff_a
staff_b = api_tests.staff_b
make_rows = api_tests.make_rows
get = api_tests.get


# ---------------------------------------------------------------------------- the rules

def test_the_evaluation_set_is_a_fixed_tenth_of_the_events():
    members = [event for event in range(1, 20001) if in_evaluation_set(5961, event)]
    assert 0.09 < len(members) / 20000 < 0.115
    assert members == [event for event in range(1, 20001) if in_evaluation_set(5961, event)]  # stable
    assert members != [event for event in range(1, 20001) if in_evaluation_set(5962, event)]  # per project


def test_the_database_decides_the_evaluation_set_as_python_does(db):
    make_rows(400)
    rows = with_evaluation(ProgeoMeasureEventIndex.objects.filter(project_id=PROJECT))
    flagged = {row.event_id: row.evaluation for row in rows}
    assert len(flagged) == 400 and any(flagged.values())
    assert flagged == {event: in_evaluation_set(PROJECT, event) for event in flagged}


def test_rating_levels_become_targets_with_their_certainty():
    assert rating_target(100) == (1.0, 1.0)  # "Definitiv"
    assert rating_target(0) == (0.0, 1.0)  # "Ausgeschlossen"
    assert rating_target(75) == (0.75, 0.5)
    assert rating_target(50)[1] < rating_target(25)[1]  # "unsure" hardly counts
    with pytest.raises(ValueError):
        rating_target(60)


def test_a_sensors_target_unknown_classes_stay_out_and_disagreement_weighs_less():
    agreed = sensor_target([{"leak": 100}, {"leak": 100, "box": 0}])
    assert agreed == {"leak": (1.0, 1.0), "box": (0.0, 1.0)}  # step etc. not rated: absent, not 0
    split = sensor_target([{"leak": 100}, {"leak": 0}])
    assert split["leak"] == (0.5, 0.0)  # one says "Definitiv", the other "Ausgeschlossen": no label
    leaning = sensor_target([{"leak": 100}, {"leak": 75}])
    assert 0.85 < leaning["leak"][0] < 0.95 and 0.5 < leaning["leak"][1] < 1.0
    assert sensor_target([]) == {}


# ---------------------------------------------------------------------------- the prompt

def prompt_ids(user, **query):
    response = get(user, "prompt/", **query)
    assert response.status_code == 200
    return [row["id"] for row in response.json()["events"]]


def test_the_prompt_is_for_staff_only(db):
    make_rows(5)
    assert get(make_user(accounts=[make_account()]), "prompt/").status_code == 403
    assert get(None, "prompt/").status_code == 401
    assert get(make_user(is_superuser=True), "prompt/").status_code == 200


@pytest.mark.parametrize("count", ["0", "4", "x", "-1"])
def test_the_prompt_takes_one_to_three_events(db, staff_a, count):
    assert get(staff_a, "prompt/", count=count).status_code == 400


def test_the_prompt_asks_about_leaks_the_user_has_not_rated(db, staff_a):
    rows = make_rows(40)
    for row in rows[:10]:
        row.predicted = "box"
        row.save()
    rows[10].reviewer_ids = [staff_a.id]
    rows[10].save()
    picked = prompt_ids(staff_a)
    assert len(picked) == 3
    allowed = {row.pk for row in rows[11:]}
    assert set(picked) <= allowed
    assert len(prompt_ids(staff_a, count="1")) == 1


def test_the_prompt_puts_one_evaluation_event_first_until_it_has_its_reviewers(db, staff_a):
    rows = make_rows(200)
    evaluation = [row for row in rows if in_evaluation_set(PROJECT, row.event_id)]
    assert evaluation
    body = get(staff_a, "prompt/").json()
    first = body["events"][0]["id"]
    assert first in {row.pk for row in evaluation} and body["evaluation"] == [first]
    # rated by enough reviewers: no evaluation event any more
    for row in evaluation:
        row.review_count = EVALUATION_REVIEWERS
        row.save()
    body = get(staff_a, "prompt/").json()
    assert body["evaluation"] == [] and len(body["events"]) == 3


def test_the_training_queue_takes_the_least_reviewed_and_the_most_uncertain_first(db, staff_a):
    rows = make_rows(120)
    queue = [row for row in rows if not in_evaluation_set(PROJECT, row.event_id)]
    for row in rows:
        # the evaluation events have their reviewers: out of the way
        row.review_count = EVALUATION_REVIEWERS if in_evaluation_set(PROJECT, row.event_id) else 1
        row.predicted_score = 0.95
    unsure = queue[:2] + queue[-1:]
    for row in unsure:
        row.review_count, row.predicted_score = 0, 0.52
    queue[5].review_count, queue[5].predicted_score = 0, 0.97  # unreviewed, but the rules are sure
    ProgeoMeasureEventIndex.objects.bulk_update(rows, ["review_count", "predicted_score"])
    assert set(prompt_ids(staff_a)) == {row.pk for row in unsure}
    assert queue[5].pk not in prompt_ids(staff_a)


def test_the_prompt_is_random_per_request(db, staff_a):
    rows = [row for row in make_rows(150) if not in_evaluation_set(PROJECT, row.event_id)]
    for row in rows:
        row.review_count = 1
        row.save()
    draws = {tuple(prompt_ids(staff_a, count="3")) for _ in range(6)}
    assert len(draws) > 1


def test_the_prompt_is_empty_without_leak_events(db, staff_b):
    body = get(staff_b, "prompt/").json()
    assert body["events"] == [] and body["evaluation"] == []


# ---------------------------------------------------------------------------- the figures of the page

index = api_tests.index
location = api_tests.location
leak_device = api_tests.leak_device
post = api_tests.post


def test_the_training_figures_count_sensors_levels_and_agreement(index, staff_a, staff_b):
    assert post(staff_a, f"{index.pk}/review/", {"sensor_orders": [3, 4], "ratings": {"leak": 100}}).status_code == 200
    assert post(staff_b, f"{index.pk}/review/",
                {"sensor_orders": [3], "ratings": {"leak": 75, "box": 0}}).status_code == 200
    body = get(staff_a, "training/").json()
    assert body["rated_sensors"] == 2 and body["reviewers"] == 2
    # leak: sensor 4 "Definitiv" (anna alone), sensor 3 100 and 75 - rated, not "Definitiv"
    assert body["classes"]["leak"] == {"sensors": 2, "definite": 1, "excluded": 0}
    assert body["classes"]["box"] == {"sensors": 1, "definite": 0, "excluded": 1}
    assert body["classes"]["step"] == {"sensors": 0, "definite": 0, "excluded": 0}
    # one pair of reviewers on one class of one sensor: 100 and 75 agree (one step apart)
    assert body["agreement"] == {"pairs": 1, "agree": 1, "leak_pairs": 1, "leak_agree": 1}
    assert body["goals"] == {"leak_sensors": 300, "leak_definite": 50, "evaluation_complete": 100}


def test_two_reviewers_far_apart_disagree(index, staff_a, staff_b):
    post(staff_a, f"{index.pk}/review/", {"sensor_orders": [3], "ratings": {"leak": 100}})
    post(staff_b, f"{index.pk}/review/", {"sensor_orders": [3], "ratings": {"leak": 0}})
    body = get(staff_a, "training/").json()
    assert body["agreement"]["leak_pairs"] == 1 and body["agreement"]["leak_agree"] == 0
    assert body["classes"]["leak"] == {"sensors": 1, "definite": 0, "excluded": 0}


def test_the_training_figures_of_the_evaluation_set(db, staff_a):
    rows = make_rows(300)
    evaluation = [row for row in rows if in_evaluation_set(PROJECT, row.event_id)]
    evaluation[0].review_count = 1
    evaluation[1].review_count = EVALUATION_REVIEWERS
    ProgeoMeasureEventIndex.objects.bulk_update(evaluation[:2], ["review_count"])
    body = get(staff_a, "training/").json()
    assert body["evaluation"] == {"events": len(evaluation), "started": 2, "complete": 1}
    assert body["rated_sensors"] == 0  # the index rows have no review rows behind them


def test_the_training_figures_are_for_staff_only(db):
    assert get(make_user(accounts=[make_account()]), "training/").status_code == 403
    assert get(None, "training/").status_code == 401
