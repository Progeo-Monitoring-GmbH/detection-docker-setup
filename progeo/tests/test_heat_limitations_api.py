"""Heat limitations of a Lageplan: /v1/location/<id>/heat-limitations/ (and
/delete/) - staff-only areas the heatmap's heat field is limited to."""
import pytest

from progeo.tests import factories as f
from progeo.v1.models import Account, ProgeoLageplan

SQUARE = [[0.1, 0.1], [0.5, 0.1], [0.5, 0.5], [0.1, 0.5]]


@pytest.fixture
def setup(api_client):
    # The default account (helper/account_db.py) - staff see its locations.
    account = Account.objects.using(f.DB).get(pk=1)
    location = f.make_location(account)
    lageplan = ProgeoLageplan.objects.using(f.DB).create(location=location, name="EG")
    superuser = f.make_user(is_superuser=True, accounts=[account])
    api_client.force_authenticate(user=superuser)
    return location, lageplan


def _url(location, suffix=""):
    return f"/v1/location/{location.id}/heat-limitations/{suffix}"


def _areas(lageplan):
    lageplan.refresh_from_db(using=f.DB)
    return lageplan.heat_limitations


def test_superuser_creates_several_areas(api_client, setup):
    location, lageplan = setup

    first = api_client.post(_url(location), {"lageplan_id": lageplan.pk, "name": " Halle ", "points": SQUARE},
                            format="json")
    second = api_client.post(_url(location), {"lageplan_id": lageplan.pk, "points": SQUARE[:3]}, format="json")

    assert first.status_code == 200, first.content
    assert second.status_code == 200, second.content
    areas = _areas(lageplan)
    assert [area["name"] for area in areas] == ["Halle", ""]
    assert areas[0]["points"] == SQUARE
    assert areas[0]["id"] != areas[1]["id"]
    assert second.json()["heat_limitations"] == areas


def test_an_area_is_edited_and_deleted_by_its_id(api_client, setup):
    location, lageplan = setup
    api_client.post(_url(location), {"lageplan_id": lageplan.pk, "name": "A", "points": SQUARE}, format="json")
    api_client.post(_url(location), {"lageplan_id": lageplan.pk, "name": "B", "points": SQUARE}, format="json")
    first, second = _areas(lageplan)

    moved = [[0.2, 0.2], [0.9, 0.2], [0.9, 0.9]]
    response = api_client.post(
        _url(location), {"lageplan_id": lageplan.pk, "id": first["id"], "name": "A2", "points": moved}, format="json"
    )
    assert response.status_code == 200, response.content
    assert _areas(lageplan) == [{"id": first["id"], "name": "A2", "points": moved}, second]

    response = api_client.post(_url(location, "delete/"), {"lageplan_id": lageplan.pk, "id": first["id"]},
                               format="json")
    assert response.status_code == 200, response.content
    assert _areas(lageplan) == [second]


def test_the_active_plan_is_taken_without_lageplan_id(api_client, setup):
    location, lageplan = setup

    response = api_client.post(_url(location), {"points": SQUARE}, format="json")

    assert response.status_code == 200, response.content
    assert response.json()["lageplan_id"] == lageplan.pk
    assert len(_areas(lageplan)) == 1


@pytest.mark.parametrize(
    "points",
    [
        SQUARE[:2],  # no area
        [[0.1, 0.1], [0.5, 0.1], [1.5, 0.5]],  # off the plan
        [[0.1, 0.1], [0.5], [0.5, 0.5]],
        "not a list",
    ],
)
def test_invalid_areas_are_refused(api_client, setup, points):
    location, lageplan = setup

    response = api_client.post(_url(location), {"lageplan_id": lageplan.pk, "points": points}, format="json")

    assert response.status_code == 400
    assert _areas(lageplan) == []


def test_unknown_ids_are_refused(api_client, setup):
    location, lageplan = setup

    edit = api_client.post(_url(location), {"lageplan_id": lageplan.pk, "id": "nope", "points": SQUARE}, format="json")
    delete = api_client.post(_url(location, "delete/"), {"lageplan_id": lageplan.pk, "id": "nope"}, format="json")

    assert edit.status_code == 400
    assert delete.status_code == 400


@pytest.mark.parametrize("fields", [{"staff": True}, {"is_superuser": True}])
def test_staff_users_edit_areas(api_client, setup, fields):
    location, lageplan = setup
    account = location.account
    api_client.force_authenticate(user=f.make_user(accounts=[account], **fields))

    response = api_client.post(_url(location), {"lageplan_id": lageplan.pk, "points": SQUARE}, format="json")

    assert response.status_code == 200, response.content
    assert len(_areas(lageplan)) == 1


def test_normal_users_cannot_edit_areas(api_client, setup):
    location, lageplan = setup
    account = location.account
    api_client.force_authenticate(user=f.make_user(accounts=[account]))

    response = api_client.post(_url(location), {"lageplan_id": lageplan.pk, "points": SQUARE}, format="json")

    assert response.status_code == 403
    assert response.json()["reason"] == "Staff access required"
    assert _areas(lageplan) == []


def test_heat_limitations_can_be_copied(api_client, setup):
    location, lageplan = setup
    api_client.post(_url(location), {"lageplan_id": lageplan.pk, "name": "Halle", "points": SQUARE}, format="json")
    inactive = ProgeoLageplan.objects.using(f.DB).create(location=location, name="OG", is_active=False)

    body = api_client.get(_url(location), {"lageplan_id": lageplan.pk}).json()

    assert body["location_id"] == location.pk
    assert body["lageplan_id"] == lageplan.pk
    assert [plan["id"] for plan in body["plans"]] == [lageplan.pk, inactive.pk]
    assert body["plans"][0]["name"] == "EG" and body["plans"][0]["is_active"] is True
    assert body["plans"][0]["url"] is None
    assert body["plans"][0]["heat_limitations"] == _areas(lageplan)
    assert body["heat_limitations"] == _areas(lageplan)
    # The other plan has no areas to copy.
    other = api_client.get(_url(location), {"lageplan_id": inactive.pk}).json()
    assert (other["lageplan_id"], other["heat_limitations"]) == (inactive.pk, [])
    # Without lageplan_id the active plan is the target.
    assert api_client.get(_url(location)).json()["lageplan_id"] == lageplan.pk


def test_normal_users_cannot_read_the_copy_payload(api_client, setup):
    location, _lageplan = setup
    api_client.force_authenticate(user=f.make_user(accounts=[location.account]))

    response = api_client.get(_url(location))

    assert response.status_code == 403
    assert response.json()["reason"] == "Staff access required"


def test_the_areas_come_with_the_lageplan(api_client, setup):
    location, lageplan = setup
    api_client.post(_url(location), {"lageplan_id": lageplan.pk, "name": "Halle", "points": SQUARE}, format="json")

    plans = api_client.get(f"/v1/location/{location.id}/").json()["lageplans"]

    assert plans[0]["heat_limitations"][0]["name"] == "Halle"
    assert plans[0]["heat_limitations"][0]["points"] == SQUARE


# -- σ (heat_sigma) --------------------------------------------------------------

def _sigma(api_client, location, lageplan, sigma):
    return api_client.post(
        f"/v1/location/{location.id}/heat-sigma/", {"lageplan_id": lageplan.pk, "sigma": sigma}, format="json"
    )


def test_staff_store_the_sigma_of_a_plan_and_reset_it_to_auto(api_client, setup):
    location, lageplan = setup

    response = _sigma(api_client, location, lageplan, 0.04)

    assert response.status_code == 200, response.content
    assert response.json()["heat_sigma"] == 0.04
    lageplan.refresh_from_db(using=f.DB)
    assert lageplan.heat_sigma == 0.04
    # Everyone's heatmap gets it with the plan.
    plan = api_client.get(f"/v1/location/{location.id}/").json()["lageplans"][0]
    assert plan["heat_sigma"] == 0.04

    assert _sigma(api_client, location, lageplan, None).json()["heat_sigma"] is None
    lageplan.refresh_from_db(using=f.DB)
    assert lageplan.heat_sigma is None


def test_sigma_is_staff_only_and_in_range(api_client, setup):
    location, lageplan = setup
    for bad in (0.0001, 0.9, "x"):
        assert _sigma(api_client, location, lageplan, bad).status_code == 400, bad

    user = f.make_user(accounts=[location.account])
    api_client.force_authenticate(user=user)
    assert _sigma(api_client, location, lageplan, 0.04).status_code == 403
    lageplan.refresh_from_db(using=f.DB)
    assert lageplan.heat_sigma is None


# -- the "Potenzierungsfaktor" (heat_exponent) -----------------------------------

def _exponent(api_client, location, lageplan, exponent):
    return api_client.post(
        f"/v1/location/{location.id}/heat-exponent/", {"lageplan_id": lageplan.pk, "exponent": exponent},
        format="json",
    )


def test_staff_store_the_exponent_of_a_plan_and_everyone_gets_it(api_client, setup):
    location, lageplan = setup

    response = _exponent(api_client, location, lageplan, 6.6)

    assert response.status_code == 200, response.content
    assert response.json()["heat_exponent"] == 6.6
    lageplan.refresh_from_db(using=f.DB)
    assert lageplan.heat_exponent == 6.6
    # Applied to everyone's heatmap of the plan - it comes with the plan.
    user = f.make_user(perms=("module_locations_enabled",), accounts=[location.account])
    api_client.force_authenticate(user=user)
    plan = api_client.get(f"/v1/location/{location.id}/").json()["lageplans"][0]
    assert plan["heat_exponent"] == 6.6


def test_an_exponent_of_one_or_none_is_stored_as_linear(api_client, setup):
    location, lageplan = setup
    _exponent(api_client, location, lageplan, 3)

    assert _exponent(api_client, location, lageplan, 1).json()["heat_exponent"] is None
    _exponent(api_client, location, lageplan, 3)
    assert _exponent(api_client, location, lageplan, None).json()["heat_exponent"] is None
    lageplan.refresh_from_db(using=f.DB)
    assert lageplan.heat_exponent is None


def test_the_exponent_is_staff_only_and_in_range(api_client, setup):
    location, lageplan = setup
    for bad in (0.5, 10.5, "x"):
        assert _exponent(api_client, location, lageplan, bad).status_code == 400, bad

    user = f.make_user(accounts=[location.account])
    api_client.force_authenticate(user=user)
    assert _exponent(api_client, location, lageplan, 4).status_code == 403
    lageplan.refresh_from_db(using=f.DB)
    assert lageplan.heat_exponent is None


def test_cutouts_and_hard_borders_are_stored_with_their_kind(api_client, setup):
    location, lageplan = setup
    line = [[0.2, 0.1], [0.2, 0.9]]

    cutout = api_client.post(_url(location), {"lageplan_id": lageplan.pk, "kind": "cutout", "points": SQUARE},
                             format="json")
    border = api_client.post(_url(location), {"lageplan_id": lageplan.pk, "kind": "barrier", "points": line},
                             format="json")
    area = api_client.post(_url(location), {"lageplan_id": lageplan.pk, "kind": "area", "points": SQUARE},
                           format="json")

    assert (cutout.status_code, border.status_code, area.status_code) == (200, 200, 200), border.content
    # An area is stored without a kind - as before.
    assert [(entry.get("kind"), entry["points"]) for entry in _areas(lageplan)] == [
        ("cutout", SQUARE), ("barrier", line), (None, SQUARE)]


@pytest.mark.parametrize("data, reason", [
    ({"kind": "wall", "points": SQUARE}, "kind must be one of area, cutout, barrier"),
    ({"kind": "barrier", "points": SQUARE[:1]}, "a hard border needs 2 to 200 points"),
    ({"kind": "cutout", "points": SQUARE[:2]}, "an area needs 3 to 200 points"),
])
def test_unknown_kinds_and_too_few_points_are_refused(api_client, setup, data, reason):
    location, lageplan = setup

    body = api_client.post(_url(location), {"lageplan_id": lageplan.pk, **data}, format="json").json()

    assert body["reason"] == reason
    assert _areas(lageplan) == []


def test_replacing_the_areas_keeps_the_cutouts_and_hard_borders(api_client, setup):
    location, lageplan = setup
    for data in ({"name": "old", "points": SQUARE}, {"kind": "cutout", "points": SQUARE},
                 {"kind": "barrier", "points": SQUARE[:2]}):
        api_client.post(_url(location), {"lageplan_id": lageplan.pk, **data}, format="json")

    response = api_client.post(_url(location, "replace/"), {"lageplan_id": lageplan.pk, "areas": [
        {"name": "Auto 1", "points": SQUARE}]}, format="json")

    assert response.status_code == 200, response.content
    assert [(entry.get("kind"), entry["name"]) for entry in _areas(lageplan)] == [
        ("cutout", ""), ("barrier", ""), (None, "Auto 1")]
