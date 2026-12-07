"""A detail route's <pk> is a database id: only digits reach a view
(progeo/drf_router.py). /v1/location/NaN/heatmap/ - a page that had no
location id yet - used to end in filter(pk="NaN"): ValueError, a 500."""
import pytest
from rest_framework import viewsets

from progeo.drf_router import ID_PATTERN, CustomRouter
from progeo.tests import factories as f
from progeo.v1.viewsets.locations_viewset import LocationViewSet


class _Plain(viewsets.ViewSet):
    def retrieve(self, request, pk=None):
        return None


class _Named(_Plain):
    lookup_value_regex = r"[a-z]+"


def test_router_takes_digits_unless_the_viewset_says_otherwise():
    router = CustomRouter()

    assert router.get_lookup_regex(_Plain) == f"(?P<pk>{ID_PATTERN})"
    assert router.get_lookup_regex(_Named) == "(?P<pk>[a-z]+)"


@pytest.mark.parametrize(
    "method, url",
    [
        ("get", "/v1/location/NaN/heatmap/?from=2026-11-28T01%3A00%3A00.000Z&to=2026-12-07T01%3A30%3A00.000Z&step=1800"),
        ("get", "/v1/location/NaN/"),
        ("get", "/v1/location/undefined/climate/"),
        ("patch", "/v1/location/null/"),
        ("get", "/v1/demo/NaN/heatmap/"),
        ("post", "/v1/alarm/NaN/acknowledge/"),
        ("get", "/v1/alarm-report/NaN/"),
        ("post", "/v1/backup/NaN/restore/"),
        ("get", "/v1/device/NaN/"),
        ("get", "/v1/device/NaN/measurements/"),
        ("get", "/v1/device/NaN/commands/"),
        ("get", "/v1/escalation/NaN/"),
        ("get", "/v1/notification-case/NaN/"),
    ],
)
def test_a_pk_that_is_no_number_is_not_found(api_client, method, url):
    api_client.force_authenticate(user=f.make_user(staff=True, is_superuser=True))

    response = getattr(api_client, method)(url)

    assert response.status_code == 404, response.content


def test_numbers_still_reach_the_view(api_client):
    account = f.make_account()
    location = f.make_location(account)
    user = f.make_user(perms=("module_locations_enabled", "module_measurements_enabled"), accounts=[account])
    api_client.force_authenticate(user=user)

    assert api_client.get(f"/v1/location/{location.pk}/heatmap/?latest=1").status_code == 200


@pytest.mark.parametrize("path", ["sample/", "sample/cc/", "sample/cc/file/1/0/", "sms/"])
def test_controller_routes_take_a_project_number_only(api_client, path):
    """/v1/device/<project_id>/...: a number reaches the view (which asks for
    the token), anything else is no route."""
    call = api_client.get if "file" in path else api_client.post

    assert call(f"/v1/device/not-a-number/{path}").status_code == 404
    assert call(f"/v1/device/1312/{path}").status_code in (401, 403)


def test_find_location_takes_no_text_as_pk(rf):
    request = rf.get("/")
    request.user = f.make_user(staff=True)

    assert LocationViewSet._find_location(request, pk="NaN") == (None, None)
