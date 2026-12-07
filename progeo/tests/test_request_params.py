"""helper/request_params.py and RequestError (helper/basics.py): parameters
read in one line, the refusal answered like the views did it by hand."""
import datetime

import pytest

from progeo.helper.basics import RequestError, request_exception_handler
from progeo.helper.request_params import datetime_param, int_param
from progeo.tests import factories as f


@pytest.mark.parametrize(("params", "expected"), [
    ({}, 7),
    ({"n": ""}, 7),
    ({"n": "12"}, 12),
    ({"n": 3}, 3),
    ({"n": "-5"}, 1),
    ({"n": "999"}, 50),
])
def test_int_param_reads_defaults_and_clamps(params, expected):
    assert int_param(params, "n", 7, minimum=1, maximum=50) == expected


def test_int_param_without_a_default_is_none():
    assert int_param({}, "year") is None


@pytest.mark.parametrize("raw", ["x", "1.5", [1]])
def test_int_param_refuses_what_is_no_integer(raw):
    with pytest.raises(RequestError) as refusal:
        int_param({"n": raw}, "n")

    assert (refusal.value.reason, refusal.value.status) == ("n must be an integer", 400)


def test_datetime_param_reads_iso_timestamps():
    assert datetime_param({"to": "2026-11-03T10:15:00"}, "to") == datetime.datetime(2026, 11, 3, 10, 15)
    assert datetime_param({"to": ""}, "to") is None
    with pytest.raises(RequestError) as refusal:
        datetime_param({"to": "tomorrow"}, "to")
    assert refusal.value.reason == "to must be an ISO-8601 timestamp"


def test_a_request_error_answers_like_request_failed():
    response = request_exception_handler(RequestError("Lageplan not found", status=404, lageplan=3), {})

    assert response.status_code == 404
    assert response.data == {"reason": "Lageplan not found", "lageplan": 3, "success": False}


def test_other_exceptions_keep_the_answer_of_the_framework():
    from rest_framework.exceptions import NotFound

    response = request_exception_handler(NotFound(), {})

    assert response.status_code == 404
    assert "detail" in response.data


def test_views_answer_a_raised_request_error(api_client):
    """Through the whole view: an unknown location and a bad parameter."""
    account = f.make_account()
    location = f.make_location(account, project_id=4343)
    perms = ("module_locations_enabled", "module_measurements_enabled")
    api_client.force_authenticate(user=f.make_user(perms=perms, accounts=[account]))

    missing = api_client.get(f"/v1/location/{location.id + 100000}/measurements/")
    bad = api_client.get(f"/v1/location/{location.id}/measurements/?limit=many")

    assert (missing.status_code, missing.json()) == (400, {"reason": "Location not found", "success": False})
    assert (bad.status_code, bad.json()) == (400, {"reason": "limit must be an integer", "success": False})
