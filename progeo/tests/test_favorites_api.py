"""Favorite locations of users: /v1/favorite/ - at most 25 for staff and
superusers, 10 for everyone else, in the order they were pinned. Staff pin
any location, customers the ones they see."""
import pytest

from progeo.tests import factories as f
from progeo.v1.models import ProgeoFavoriteLocation, ProgeoRecentLocation

URL = "/v1/favorite/"


@pytest.fixture
def staff(api_client):
    user = f.make_user(staff=True)
    api_client.force_authenticate(user=user)
    return user


def _pin(api_client, location, favorite=True):
    return api_client.post(URL, {"location": location.pk, "favorite": favorite}, format="json")


def test_staff_pins_and_unpins_locations(api_client, staff):
    account = f.make_account()
    first = f.make_location(account, name="Halle Nord", project_id=4711, city="Köln")
    second = f.make_location(account, name="Halle Süd")

    _pin(api_client, first)
    response = _pin(api_client, second)

    assert response.status_code == 200, response.content
    body = response.json()
    assert body["max"] == 25
    assert [row["location"] for row in body["favorites"]] == [first.pk, second.pk]
    assert body["favorites"][0] == {"location": first.pk, "name": "Halle Nord", "project_id": 4711, "city": "Köln"}

    removed = _pin(api_client, first, favorite=False).json()["favorites"]
    assert [row["location"] for row in removed] == [second.pk]
    assert [row["location"] for row in api_client.get(URL).json()["favorites"]] == [second.pk]


def test_pinning_twice_keeps_one_favorite(api_client, staff):
    location = f.make_location(f.make_account())

    _pin(api_client, location)
    _pin(api_client, location)

    assert ProgeoFavoriteLocation.objects.using(f.DB).filter(user_id=staff.pk).count() == 1


def test_staff_pin_at_most_twenty_five_favorites(api_client, staff):
    account = f.make_account()
    for _ in range(25):
        assert _pin(api_client, f.make_location(account)).status_code == 200

    response = _pin(api_client, f.make_location(account))

    assert response.status_code == 400
    assert response.json()["code"] == "favorites_full"
    assert "25" in response.json()["reason"]
    assert ProgeoFavoriteLocation.objects.using(f.DB).filter(user_id=staff.pk).count() == 25


def test_superusers_get_the_staff_limit(api_client):
    user = f.make_user()
    user.is_superuser = True
    user.save(update_fields=["is_superuser"])
    api_client.force_authenticate(user=user)

    assert api_client.get(URL).json()["max"] == 25


def test_customers_pin_at_most_ten_favorites(api_client):
    account = f.make_account()
    user = f.make_user(accounts=[account])
    api_client.force_authenticate(user=user)
    assert api_client.get(URL).json()["max"] == 10
    for _ in range(10):
        assert _pin(api_client, f.make_location(account)).status_code == 200

    response = _pin(api_client, f.make_location(account))

    assert response.status_code == 400
    assert response.json()["code"] == "favorites_full"
    assert ProgeoFavoriteLocation.objects.using(f.DB).filter(user_id=user.pk).count() == 10


def test_favorites_are_per_user(api_client, staff):
    location = f.make_location(f.make_account())
    _pin(api_client, location)

    api_client.force_authenticate(user=f.make_user(staff=True))

    assert api_client.get(URL).json()["favorites"] == []


def test_customers_pin_the_locations_they_see(api_client):
    account = f.make_account()
    location = f.make_location(account, name="Halle Ost")
    user = f.make_user(accounts=[account])
    api_client.force_authenticate(user=user)

    response = _pin(api_client, location)

    assert response.status_code == 200, response.content
    assert [row["location"] for row in response.json()["favorites"]] == [location.pk]
    assert [row["location"] for row in _pin(api_client, location, favorite=False).json()["favorites"]] == []


def test_customers_cannot_pin_other_locations(api_client):
    foreign = f.make_location(f.make_account())
    user = f.make_user(accounts=[f.make_account()])
    api_client.force_authenticate(user=user)

    assert _pin(api_client, foreign).status_code == 404
    assert not ProgeoFavoriteLocation.objects.using(f.DB).filter(user_id=user.pk).exists()


def test_favorites_of_lost_locations_are_hidden_but_can_be_removed(api_client):
    from progeo.v1.viewsets.favorite_viewset import forget_favorites

    account = f.make_account()
    location = f.make_location(account)
    user = f.make_user(accounts=[account])
    api_client.force_authenticate(user=user)
    _pin(api_client, location)

    account.users.remove(user)
    forget_favorites(user.pk)

    assert api_client.get(URL).json()["favorites"] == []
    assert _pin(api_client, location, favorite=False).status_code == 200
    assert not ProgeoFavoriteLocation.objects.using(f.DB).filter(user_id=user.pk).exists()


def test_invalid_requests_are_refused(api_client, staff):
    location = f.make_location(f.make_account())

    assert api_client.post(URL, {"location": "x"}, format="json").status_code == 400
    assert api_client.post(URL, {"location": 999999999}, format="json").status_code == 404
    assert api_client.post(URL, {"location": location.pk, "favorite": "yes"}, format="json").status_code == 400


# -- recently visited: /v1/favorite/recent/ ------------------------------------------

RECENT_URL = f"{URL}recent/"


def _visit(api_client, location):
    return api_client.post(RECENT_URL, {"location": location.pk}, format="json")


def _recent(api_client):
    return [row["location"] for row in api_client.get(RECENT_URL).json()["recent"]]


def test_visits_are_listed_newest_first_once_each(api_client, staff):
    account = f.make_account()
    first = f.make_location(account, name="Halle Nord", project_id=4711, city="Köln")
    second = f.make_location(account, name="Halle Süd")

    for location in (first, second, first):
        assert _visit(api_client, location).status_code == 200

    body = api_client.get(RECENT_URL).json()
    assert body["max"] == 50
    assert [row["location"] for row in body["recent"]] == [first.pk, second.pk]
    row = body["recent"][0]
    assert {key: row[key] for key in ("name", "project_id", "city")} == {
        "name": "Halle Nord", "project_id": 4711, "city": "Köln"}


def test_only_the_last_fifty_visits_are_kept(api_client, staff):
    account = f.make_account()
    locations = [f.make_location(account) for _ in range(52)]

    for location in locations:
        _visit(api_client, location)

    assert _recent(api_client) == [location.pk for location in reversed(locations[2:])]
    assert ProgeoRecentLocation.objects.using(f.DB).filter(user_id=staff.pk).count() == 50


def test_visits_are_per_user(api_client, staff):
    _visit(api_client, f.make_location(f.make_account()))

    api_client.force_authenticate(user=f.make_user(staff=True))

    assert _recent(api_client) == []


def test_customers_record_only_what_they_see_and_lose_lost_locations(api_client):
    account = f.make_account()
    own = f.make_location(account)
    user = f.make_user(accounts=[account])
    api_client.force_authenticate(user=user)

    assert _visit(api_client, f.make_location(f.make_account())).status_code == 404
    assert _visit(api_client, own).status_code == 200
    assert _recent(api_client) == [own.pk]

    account.users.remove(user)

    assert _recent(api_client) == []


def test_invalid_visits_are_refused(api_client, staff):
    assert api_client.post(RECENT_URL, {"location": "x"}, format="json").status_code == 400
    assert api_client.post(RECENT_URL, {"location": 999999999}, format="json").status_code == 404
