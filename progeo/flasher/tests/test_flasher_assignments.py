"""Assignments of the LUA Flasher (progeo/flasher/assignments.py): staff hand
single profiles and routers to single users, the user's app loads them
(GET assigned/) - a profile also outside the user's locations, a router's
credentials only when assigned with them."""

import copy

import pytest
from django.apps import apps
from django.db.migrations.autodetector import MigrationAutodetector
from django.db.migrations.loader import MigrationLoader
from django.db.migrations.questioner import NonInteractiveMigrationQuestioner
from django.db.migrations.state import ProjectState

from progeo.flasher.models import FlasherAssignment, FlasherAudit
from progeo.tests import factories as f

pytestmark = pytest.mark.django_db

FLASHER ="module_flasher_enabled"
CREDENTIALS = "module_routers_credentials"
PROFILE_ID = "a04991f3-c76a-4388-a436-8f1ce5ab9fb9"
SERIAL = "6009511745"
WIFI_PWD = "WLAN-Passwort-7011"
ROUTER_PASSWORD = "Geheim-Router-Passwort-4711"
CONFIG = {
    "wifi": {"ssid": "smartex7011-1", "pwd": WIFI_PWD},
    "device": {"device_hash": "7011-01", "project_id": "7011"},
    "control": {"token": "geraete-token-abcdef"},
}
SECRETS = {
    "username": "admin", "password": ROUTER_PASSWORD, "pending_password": None, "factory_password": None,
    "template_wifi_key": None, "wifi_key": None, "pending_wifi_key": None, "factory_wifi_key": None,
}
ASSIGNED = "/v1/flasher/assigned/"
ASSIGNMENTS = "/v1/flasher/assignments/"
REMOVE = "/v1/flasher/assignments/remove/"


def profile_body(**changes):
    data = {"kind": "lua", "name": "7011-01", "config": copy.deepcopy(CONFIG), "config_py": None,
            "board_read_at": None, "base_version": 0}
    data.update(changes)
    return data


@pytest.fixture
def stored(api_client):
    """A profile of project 7011 and a router with credentials - stored by an
    installer of the 7011 location."""
    account = f.make_account()
    f.make_location(account, name="Halle 7011", project_id=7011)
    other = f.make_account()
    f.make_location(other, name="Fremd", project_id=8022)
    installer = f.make_user(perms=(FLASHER,), accounts=[account])
    api_client.force_authenticate(user=installer)
    assert api_client.put(f"/v1/flasher/profiles/{PROFILE_ID}/", profile_body(), format="json").status_code == 200
    assert api_client.post(f"/v1/flasher/routers/{SERIAL}/", {"model": "RUT901"}, format="json").status_code == 200
    assert api_client.post(f"/v1/flasher/routers/{SERIAL}/credentials/", SECRETS, format="json").status_code == 200
    return {"other": other}


@pytest.fixture
def staff():
    return f.make_user(staff=True)


@pytest.fixture
def colleague(stored):
    """An app user of another location: no access to project 7011."""
    return f.make_user(perms=(FLASHER,), accounts=[stored["other"]])


def assign(api_client, staff, user, profiles=(), routers=(), include_credentials=False):
    api_client.force_authenticate(user=staff)
    return api_client.post(ASSIGNMENTS, {"user": user.id, "profiles": list(profiles), "routers": list(routers),
                                         "include_credentials": include_credentials}, format="json")


def test_the_migrations_match_the_models():
    """0002 is written by hand - it must end where the models are."""
    loader = MigrationLoader(None, ignore_no_migrations=True)
    changes = MigrationAutodetector(
        loader.project_state(), ProjectState.from_apps(apps),
        NonInteractiveMigrationQuestioner(specified_apps={"flasher"}, dry_run=True),
    ).changes(graph=loader.graph, trim_to_apps={"flasher"})
    assert "flasher" not in changes


# ============================================================================== staff only


def test_only_staff_manage_assignments(api_client, colleague):
    api_client.force_authenticate(user=colleague)

    assert api_client.get(ASSIGNMENTS).status_code == 403
    response = api_client.post(ASSIGNMENTS, {"user": colleague.id, "profiles": [PROFILE_ID]}, format="json")
    assert response.status_code == 403
    assert response.json()["reason"]
    assert api_client.post(REMOVE, {"ids": [1]}, format="json").status_code == 403
    assert not FlasherAssignment.objects.using(f.DB).exists()


def test_a_superuser_manages_them_too(api_client, colleague):
    response = assign(api_client, f.make_user(is_superuser=True), colleague, profiles=[PROFILE_ID])
    assert response.status_code == 200


def test_the_overview_has_users_profiles_and_routers_without_secrets(api_client, staff, colleague):
    api_client.force_authenticate(user=staff)
    response = api_client.get(ASSIGNMENTS)

    assert response.status_code == 200
    data = response.json()
    user = next(row for row in data["users"] if row["id"] == colleague.id)
    assert (user["flasher"], user["credentials"]) == (True, False)
    assert data["profiles"][0]["id"] == PROFILE_ID
    assert data["profiles"][0]["project_id"] == "7011"
    assert "config" not in data["profiles"][0]
    assert data["routers"] == [{"serial": SERIAL, "model": "RUT901", "ssid": None, "note": None,
                                "last_seen": None, "has_credentials": True}]
    assert WIFI_PWD not in response.content.decode() and ROUTER_PASSWORD not in response.content.decode()


# ============================================================================== assign, remove


def test_assigning_twice_keeps_one_assignment_and_is_audited_once(api_client, staff, colleague):
    first = assign(api_client, staff, colleague, profiles=[PROFILE_ID], routers=[SERIAL])
    second = assign(api_client, staff, colleague, profiles=[PROFILE_ID], routers=[SERIAL])

    assert first.status_code == second.status_code == 200
    assert len(second.json()["assignments"]) == 2
    assert FlasherAssignment.objects.using(f.DB).count() == 2
    added = FlasherAudit.objects.using(f.DB).filter(action=FlasherAudit.Action.ASSIGNMENT_ADDED)
    assert added.count() == 2
    assert all(entry.detail["for_user"] == colleague.username and entry.username == staff.username
               for entry in added)


def test_assigning_again_changes_include_credentials(api_client, staff, colleague):
    assign(api_client, staff, colleague, routers=[SERIAL])
    response = assign(api_client, staff, colleague, routers=[SERIAL], include_credentials=True)

    assert response.json()["assignments"][0]["include_credentials"] is True
    assert FlasherAssignment.objects.using(f.DB).get().include_credentials


def test_unknown_targets_assign_nothing(api_client, staff, colleague):
    response = assign(api_client, staff, colleague, profiles=[PROFILE_ID], routers=["1234567890"])

    assert response.status_code == 404
    assert "1234567890" in response.json()["reason"]
    assert not FlasherAssignment.objects.using(f.DB).exists()


@pytest.mark.parametrize("body", [
    {"profiles": [PROFILE_ID]},
    {"user": "x", "profiles": [PROFILE_ID]},
    {"user": 0, "profiles": []},
    {"user": 0, "profiles": PROFILE_ID},
    {"user": 0, "profiles": ["no-uuid"]},
    {"user": 0, "routers": [SERIAL], "include_credentials": "ja"},
])
def test_malformed_requests_are_400_or_404(api_client, staff, colleague, body):
    if body.get("user") == 0:
        body = {**body, "user": colleague.id}
    api_client.force_authenticate(user=staff)
    response = api_client.post(ASSIGNMENTS, body, format="json")
    assert response.status_code in (400, 404)
    assert response.json()["reason"]


def test_remove_deletes_and_audits(api_client, staff, colleague):
    ids = [row["id"] for row in assign(api_client, staff, colleague, profiles=[PROFILE_ID],
                                       routers=[SERIAL]).json()["assignments"]]

    response = api_client.post(REMOVE, {"ids": ids}, format="json")
    again = api_client.post(REMOVE, {"ids": ids}, format="json")

    assert response.json() == {"deleted": 2}
    assert again.json() == {"deleted": 0}
    assert not FlasherAssignment.objects.using(f.DB).exists()
    assert FlasherAudit.objects.using(f.DB).filter(action=FlasherAudit.Action.ASSIGNMENT_REMOVED).count() == 2


# ============================================================================== the user's app


def test_nothing_assigned_is_two_empty_lists_even_without_the_module(api_client):
    api_client.force_authenticate(user=f.make_user())
    response = api_client.get(ASSIGNED)
    assert response.status_code == 200
    assert response.json() == {"profiles": [], "routers": []}


def test_assigned_without_login_is_401(api_client):
    assert api_client.get(ASSIGNED).status_code == 401


def test_an_assigned_profile_reaches_a_user_of_another_location(api_client, staff, colleague):
    api_client.force_authenticate(user=colleague)
    assert api_client.get(f"/v1/flasher/profiles/{PROFILE_ID}/").status_code == 403

    assign(api_client, staff, colleague, profiles=[PROFILE_ID])
    api_client.force_authenticate(user=colleague)
    response = api_client.get(ASSIGNED)

    profile = response.json()["profiles"][0]
    assert (profile["id"], profile["name"], profile["version"]) == (PROFILE_ID, "7011-01", 1)
    assert profile["config"] == CONFIG
    assert profile["assigned_at"]
    # Also in the regular endpoints now.
    assert api_client.get(f"/v1/flasher/profiles/{PROFILE_ID}/").status_code == 200
    assert [item["id"] for item in api_client.get("/v1/flasher/profiles/").json()["profiles"]] == [PROFILE_ID]
    read = FlasherAudit.objects.using(f.DB).get(action=FlasherAudit.Action.PROFILE_READ, user=colleague,
                                                detail__assigned=True)
    assert read.detail["ids"] == [PROFILE_ID] and WIFI_PWD not in str(read.detail)


def test_an_assigned_profile_may_be_saved_but_not_moved_or_deleted(api_client, staff, colleague):
    assign(api_client, staff, colleague, profiles=[PROFILE_ID])
    api_client.force_authenticate(user=colleague)
    url = f"/v1/flasher/profiles/{PROFILE_ID}/"

    changed = copy.deepcopy(CONFIG)
    changed["wifi"]["pwd"] = "neu"
    saved = api_client.put(url, profile_body(config=changed, base_version=1), format="json")
    moved = copy.deepcopy(changed)
    moved["device"]["project_id"] = "9999"
    refused = api_client.put(url, profile_body(config=moved, base_version=2), format="json")

    assert saved.status_code == 200 and saved.json()["version"] == 2
    assert refused.status_code == 403
    assert api_client.delete(url).status_code == 403


def test_a_removed_assignment_takes_the_access_back(api_client, staff, colleague):
    ids = [row["id"] for row in assign(api_client, staff, colleague, profiles=[PROFILE_ID]).json()["assignments"]]
    api_client.post(REMOVE, {"ids": ids}, format="json")

    api_client.force_authenticate(user=colleague)
    assert api_client.get(ASSIGNED).json()["profiles"] == []
    assert api_client.get(f"/v1/flasher/profiles/{PROFILE_ID}/").status_code == 403


def test_a_deleted_profile_is_not_handed_out(api_client, staff, colleague, stored):
    assign(api_client, staff, colleague, profiles=[PROFILE_ID])
    api_client.force_authenticate(user=staff)
    assert api_client.delete(f"/v1/flasher/profiles/{PROFILE_ID}/").status_code == 200

    api_client.force_authenticate(user=colleague)
    assert api_client.get(ASSIGNED).json()["profiles"] == []


def test_an_assigned_router_has_credentials_only_when_assigned_with_them(api_client, staff, colleague):
    assign(api_client, staff, colleague, routers=[SERIAL])
    api_client.force_authenticate(user=colleague)

    router = api_client.get(ASSIGNED).json()["routers"][0]
    assert router["serial"] == SERIAL and router["model"] == "RUT901"
    assert "credentials" not in router
    assert "credentials" not in api_client.get(f"/v1/flasher/routers/{SERIAL}/").json()

    assign(api_client, staff, colleague, routers=[SERIAL], include_credentials=True)
    api_client.force_authenticate(user=colleague)

    router = api_client.get(ASSIGNED).json()["routers"][0]
    assert router["credentials"]["password"] == ROUTER_PASSWORD
    assert api_client.get(f"/v1/flasher/routers/{SERIAL}/").json()["credentials"]["password"] == ROUTER_PASSWORD
    read = FlasherAudit.objects.using(f.DB).filter(action=FlasherAudit.Action.CREDENTIALS_READ, user=colleague)
    assert read.count() == 2 and read.filter(detail__assigned=True).count() == 1


def test_the_credentials_permission_still_counts_for_assigned_routers(api_client, staff, stored):
    reader = f.make_user(perms=(FLASHER, CREDENTIALS))
    assign(api_client, staff, reader, routers=[SERIAL])
    api_client.force_authenticate(user=reader)
    assert api_client.get(ASSIGNED).json()["routers"][0]["credentials"]["password"] == ROUTER_PASSWORD


def test_a_user_without_the_module_loads_what_is_assigned_but_uploads_nothing(api_client, staff, stored):
    outsider = f.make_user()
    assign(api_client, staff, outsider, profiles=[PROFILE_ID], routers=[SERIAL], include_credentials=True)
    api_client.force_authenticate(user=outsider)

    data = api_client.get(ASSIGNED).json()
    assert [item["id"] for item in data["profiles"]] == [PROFILE_ID]
    assert data["routers"][0]["credentials"]["password"] == ROUTER_PASSWORD
    response = api_client.put(f"/v1/flasher/profiles/{PROFILE_ID}/", profile_body(base_version=1), format="json")
    assert response.status_code == 403
    assert response.json()["missing_permissions"] == [FLASHER]
