"""Superusers move a location to another account (/v1/location/<pk>/account/) -
the account column of every location table. Staff (without superuser) and
customers can't; the flags the tables load carry the account."""
import pytest

from progeo.tests import factories as f
from progeo.v1.models import ProgeoLocation


@pytest.fixture
def world():
    old, new = f.make_account(name="Bauhof Nord"), f.make_account(name="Bauhof Süd")
    location = f.make_location(old, name="Halle 7")
    return {
        "old": old,
        "new": new,
        "location": location,
        "superuser": f.make_user(is_superuser=True),
        "staff": f.make_user(staff=True, perms=("module_locations_enabled",), accounts=[old]),
        "customer": f.make_user(perms=("module_locations_enabled", "module_locations_edit"), accounts=[old]),
    }


def _move(api_client, user, location, account_id):
    api_client.force_authenticate(user=user)
    return api_client.post(f"/v1/location/{location.pk}/account/", {"account_id": account_id}, format="json")


def _account_of(location):
    return ProgeoLocation.objects.using(f.DB).get(pk=location.pk).account_id


def test_a_superuser_moves_the_location(api_client, world):
    response = _move(api_client, world["superuser"], world["location"], world["new"].pk)

    assert response.status_code == 200, response.content
    assert response.json()["location"] == {
        "id": world["location"].pk, "account_id": world["new"].pk, "account_name": "Bauhof Süd",
    }
    assert response.json()["moved"] == [world["location"].pk]
    assert _account_of(world["location"]) == world["new"].pk


def test_the_parts_under_it_move_along(api_client, world):
    part = f.make_location(world["old"], name="Halle 7 Teil", parent_location=world["location"])
    sub_part = f.make_location(world["old"], name="Halle 7 Teil b", parent_location=part)
    unrelated = f.make_location(world["old"], name="Halle 8")

    response = _move(api_client, world["superuser"], world["location"], world["new"].pk)

    assert sorted(response.json()["moved"]) == sorted([world["location"].pk, part.pk, sub_part.pk])
    assert _account_of(part) == _account_of(sub_part) == world["new"].pk
    assert _account_of(unrelated) == world["old"].pk


def test_the_same_account_moves_nothing(api_client, world):
    response = _move(api_client, world["superuser"], world["location"], world["old"].pk)

    assert response.status_code == 200, response.content
    assert response.json()["moved"] == []


@pytest.mark.parametrize("account_id", [None, "abc", 999_999_999])
def test_an_unknown_account_is_refused(api_client, world, account_id):
    response = _move(api_client, world["superuser"], world["location"], account_id)

    assert response.status_code == 400
    assert _account_of(world["location"]) == world["old"].pk


@pytest.mark.parametrize("who", ["staff", "customer"])
def test_only_superusers_move_locations(api_client, world, who):
    response = _move(api_client, world[who], world["location"], world["new"].pk)

    assert response.status_code == 403
    assert _account_of(world["location"]) == world["old"].pk


def test_the_flags_carry_the_account(api_client, world):
    api_client.force_authenticate(user=world["staff"])

    flags = api_client.get(f"/v1/location/flags/?ids={world['location'].pk}").json()["flags"]

    assert flags[str(world["location"].pk)]["account_id"] == world["old"].pk
