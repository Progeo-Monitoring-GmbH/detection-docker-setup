"""The device profiles of the LUA Flasher app (docs/specs/lua_flasher.md section 4,
progeo/flasher/profiles.py): versioned, encrypted, by the location of the
project number, with optimistic locking (base_version)."""

import copy
import uuid

import pytest
from django.test import override_settings

from progeo.flasher import crypto
from progeo.flasher.models import FlasherAudit, FlasherProfile, FlasherProfileVersion
from progeo.flasher.profiles import identity
from progeo.tests import factories as f

pytestmark = pytest.mark.django_db

FLASHER = "module_flasher_enabled"
PROFILE_ID = "a04991f3-c76a-4388-a436-8f1ce5ab9fb9"
URL = f"/v1/flasher/profiles/{PROFILE_ID}/"
WIFI_PWD = "WLAN-Passwort-7011"
TOKEN = "geraete-token-abcdef"
CONFIG = {
    "wifi": {"ssid": "smartex7011-1", "pwd": WIFI_PWD},
    "device": {"device_hash": "7011-01", "project_id": "7011"},
    "control": {"token": TOKEN},
}
M5_CONFIG = (
    "# Geraete-Konfiguration fuer die MicroPython-Firmware des M5\n"
    'PLATFORM_PROJECT_ID = "7011"\n'
    'PLATFORM_DEVICE_HASH = "7011-M5"                # Hash des Geraets\n'
    f'PLATFORM_TOKEN = "{TOKEN}"\n'
)


def body(**changes):
    data = {"kind": "lua", "name": "7011-01", "config": copy.deepcopy(CONFIG), "config_py": None,
            "board_read_at": None, "base_version": 0}
    data.update(changes)
    return data


@pytest.fixture
def site():
    account = f.make_account()
    f.make_location(account, name="Halle 7011", project_id=7011)
    other = f.make_account()
    f.make_location(other, name="Fremd", project_id=8022)
    return account


@pytest.fixture
def installer(api_client, site):
    user = f.make_user(perms=(FLASHER,), accounts=[site])
    api_client.force_authenticate(user=user)
    return user


def put(api_client, data, url=URL):
    return api_client.put(url, data, format="json")


# ============================================================================== PUT, GET


def test_put_creates_version_1_and_get_returns_it(api_client, installer):
    response = put(api_client, body())

    assert response.status_code == 200
    profile = response.json()
    assert profile["id"] == PROFILE_ID
    assert (profile["kind"], profile["name"], profile["version"]) == ("lua", "7011-01", 1)
    assert (profile["device_hash"], profile["project_id"]) == ("7011-01", "7011")
    assert profile["config"] == CONFIG and profile["config_py"] is None
    assert profile["updated_by"] == installer.username
    assert profile["updated_at"].endswith(("+01:00", "+02:00"))

    assert api_client.get(URL).json() == profile


def test_the_configuration_is_stored_encrypted(api_client, installer):
    put(api_client, body())

    row = FlasherProfileVersion.objects.using(f.DB).get()
    assert WIFI_PWD not in row.content and TOKEN not in row.content
    assert crypto.decrypt_json(row.content)["config"] == CONFIG
    stored = FlasherProfile.objects.using(f.DB).get()
    assert (stored.device_hash, stored.project_id) == ("7011-01", "7011")


def test_the_same_content_again_is_200_without_a_new_version(api_client, installer):
    put(api_client, body())
    # The answer got lost - the app sends the same job again (base_version 0).
    response = put(api_client, body())

    assert response.status_code == 200
    assert response.json()["version"] == 1
    assert FlasherProfileVersion.objects.using(f.DB).count() == 1


def test_a_change_on_the_current_version_is_a_new_version(api_client, installer):
    put(api_client, body())
    changed = copy.deepcopy(CONFIG)
    changed["wifi"]["pwd"] = "neu"

    response = put(api_client, body(config=changed, base_version=1))

    assert response.status_code == 200
    assert response.json()["version"] == 2
    assert response.json()["config"] == changed
    # The old version is kept (an overwritten password must be recoverable).
    first = FlasherProfileVersion.objects.using(f.DB).get(version=1)
    assert crypto.decrypt_json(first.content)["config"] == CONFIG


def test_an_outdated_base_version_is_409_with_the_current_state(api_client, installer):
    put(api_client, body())
    put(api_client, body(name="7011-01 neu", base_version=1))

    response = put(api_client, body(name="7011-01 anders", base_version=1))

    assert response.status_code == 409
    assert response.json()["reason"] == "Das Profil wurde inzwischen geändert."
    assert response.json()["current"]["name"] == "7011-01 neu"
    assert response.json()["current"]["version"] == 2
    assert FlasherProfile.objects.using(f.DB).get().version == 2


def test_a_profile_without_project_number_is_400(api_client, installer):
    config = copy.deepcopy(CONFIG)
    del config["device"]["project_id"]
    response = put(api_client, body(config=config))
    assert response.status_code == 400
    assert "device.project_id" in response.json()["reason"]


def test_another_location_is_403(api_client, installer):
    config = copy.deepcopy(CONFIG)
    config["device"]["project_id"] = "8022"
    response = put(api_client, body(config=config))
    assert response.status_code == 403
    assert response.json()["reason"]
    assert not FlasherProfile.objects.using(f.DB).exists()


def test_a_foreign_profile_can_neither_be_read_nor_taken_over(api_client, installer):
    foreign = f.make_user(staff=True)
    api_client.force_authenticate(user=foreign)
    config = copy.deepcopy(CONFIG)
    config["device"]["project_id"] = "8022"
    assert put(api_client, body(config=config)).status_code == 200

    api_client.force_authenticate(user=installer)
    assert api_client.get(URL).status_code == 403
    # Moving it to the own project does not help either.
    assert put(api_client, body(base_version=1)).status_code == 403
    assert api_client.delete(URL).status_code == 403
    assert FlasherProfile.objects.using(f.DB).get().project_id == "8022"


def test_staff_may_save_a_project_without_location(api_client):
    api_client.force_authenticate(user=f.make_user(staff=True))
    config = copy.deepcopy(CONFIG)
    config["device"]["project_id"] = "9999"
    assert put(api_client, body(config=config)).status_code == 200


def test_without_the_permission_403(api_client, site):
    api_client.force_authenticate(user=f.make_user(accounts=[site]))
    response = put(api_client, body())
    assert response.status_code == 403
    assert response.json()["missing_permissions"] == [FLASHER]


def test_an_m5_profile_reads_hash_and_project_from_config_py(api_client, installer):
    response = put(api_client, body(kind="m5", name="7011-M5", config=None, config_py=M5_CONFIG))

    assert response.status_code == 200
    profile = response.json()
    assert (profile["device_hash"], profile["project_id"]) == ("7011-M5", "7011")
    assert profile["config"] is None and profile["config_py"] == M5_CONFIG


LCD349_CONFIG = {
    "project_id": "7011",
    "server_url": "https://example.invalid/dm/",
    "server_token": TOKEN,
    "wifi": [{"ssid": "Buero", "pwd": WIFI_PWD}, {"ssid": "Handy Hotspot", "pwd": ""}],
    "mode": "baustelle",
}


def lcd349_body(**config_changes):
    config = {**copy.deepcopy(LCD349_CONFIG), **config_changes}
    return body(kind="lcd349", name="Prüfgerät 7011", config=config)


def test_an_lcd349_profile_takes_the_project_from_its_config(api_client, installer):
    response = put(api_client, lcd349_body())

    assert response.status_code == 200
    profile = response.json()
    assert (profile["kind"], profile["version"]) == ("lcd349", 1)
    assert (profile["device_hash"], profile["project_id"]) == (None, "7011")
    assert profile["config"] == LCD349_CONFIG and profile["config_py"] is None
    row = FlasherProfileVersion.objects.using(f.DB).get()
    assert TOKEN not in row.content and WIFI_PWD not in row.content


@pytest.mark.parametrize("changes", [
    {"wifi": [{"ssid": f"net{i}", "pwd": ""} for i in range(6)]},
    {"wifi": [{"ssid": " ", "pwd": ""}]},
    {"wifi": [{"ssid": "a", "pwd": 12345678}]},
    {"wifi": "Buero"},
    {"server_url": 1},
    {"server_token": None},
    {"mode": "labor"},
])
def test_a_malformed_lcd349_config_is_400(api_client, installer, changes):
    response = put(api_client, lcd349_body(**changes))
    assert response.status_code == 400
    assert FlasherProfile.objects.using(f.DB).count() == 0


def test_an_lcd349_profile_without_project_number_is_400(api_client, installer):
    response = put(api_client, lcd349_body(project_id=None))
    assert response.status_code == 400
    assert "project_id" in response.json()["reason"]


def test_an_lcd349_profile_is_listed_and_checked_by_its_location(api_client, installer):
    assert put(api_client, lcd349_body()).status_code == 200
    assert put(api_client, lcd349_body(project_id="8022"), url=f"/v1/flasher/profiles/{uuid.uuid4()}/").status_code == 403

    profiles = api_client.get("/v1/flasher/profiles/").json()["profiles"]
    assert [(p["kind"], p["project_id"]) for p in profiles] == [("lcd349", "7011")]


def test_identity_of_numbers_and_comments():
    assert identity("lua", {"device": {"device_hash": "1-1", "project_id": 7011}}, None) == ("1-1", "7011")
    assert identity("lua", {"device": {"project_id": "07011"}}, None) == (None, "7011")
    assert identity("m5", None, "PLATFORM_PROJECT_ID = 7011  # Projekt\nPLATFORM_DEVICE_HASH = 'a#b'\n") == \
        ("a#b", "7011")
    assert identity("m5", None, "X = 1\n") == (None, None)
    assert identity("lcd349", {"project_id": 7011}, None) == (None, "7011")
    assert identity("lcd349", {}, None) == (None, None)


def test_an_unknown_or_malformed_id_is_404(api_client, installer):
    assert api_client.get(f"/v1/flasher/profiles/{uuid.uuid4()}/").status_code == 404
    response = api_client.get("/v1/flasher/profiles/kein-uuid/")
    assert response.status_code == 404
    assert response.json() == {"reason": "Profil unbekannt."}


def test_an_unreadable_profile_is_500_never_empty(api_client, installer):
    with override_settings(FLASHER_ENCRYPTION_KEY="a-key-that-is-gone"):
        put(api_client, body())

    response = api_client.get(URL)

    assert response.status_code == 500
    assert "config" not in response.json()


# ============================================================================== list, delete


def test_the_list_has_the_projects_the_user_may_open(api_client, installer):
    put(api_client, body())
    staff = f.make_user(staff=True)
    api_client.force_authenticate(user=staff)
    config = copy.deepcopy(CONFIG)
    config["device"]["project_id"] = "8022"
    put(api_client, body(config=config), url=f"/v1/flasher/profiles/{uuid.uuid4()}/")

    api_client.force_authenticate(user=installer)
    assert [p["id"] for p in api_client.get("/v1/flasher/profiles/").json()["profiles"]] == [PROFILE_ID]
    assert api_client.get("/v1/flasher/profiles/", {"project": "8022"}).json() == {"profiles": []}
    api_client.force_authenticate(user=staff)
    assert len(api_client.get("/v1/flasher/profiles/").json()["profiles"]) == 2
    assert len(api_client.get("/v1/flasher/profiles/", {"project": "7011"}).json()["profiles"]) == 1


def test_delete_is_a_mark_the_versions_stay(api_client, installer):
    put(api_client, body())

    response = api_client.delete(URL)

    assert response.status_code == 200
    assert response.json() == {"deleted": True}
    assert api_client.get(URL).status_code == 404
    assert api_client.delete(URL).json() == {"deleted": True}  # again: the same
    profile = FlasherProfile.objects.using(f.DB).get()
    assert profile.deleted_at is not None and profile.version == 2
    assert FlasherProfileVersion.objects.using(f.DB).filter(profile=profile).count() == 2
    assert api_client.delete(f"/v1/flasher/profiles/{uuid.uuid4()}/").status_code == 404


def test_deleted_profiles_are_listed_only_with_changed_since(api_client, installer):
    put(api_client, body())
    api_client.delete(URL)

    assert api_client.get("/v1/flasher/profiles/").json() == {"profiles": []}
    # The "+" unencoded in the query string arrives as a space - still read.
    changed = api_client.get("/v1/flasher/profiles/?changed_since=2020-01-01T00:00:00+01:00").json()
    assert changed == {"profiles": [{"id": PROFILE_ID, "deleted": True, "version": 2}]}
    assert api_client.get("/v1/flasher/profiles/", {"changed_since": "2099-01-01T00:00:00+01:00"}).json() == \
        {"profiles": []}


def test_reads_and_writes_are_logged_without_values(api_client, installer):
    put(api_client, body())
    api_client.get(URL)
    api_client.delete(URL)

    entries = list(FlasherAudit.objects.using(f.DB).order_by("pk"))
    assert [entry.action for entry in entries] == ["profile_saved", "profile_read", "profile_deleted"]
    assert all(str(entry.profile_id) == PROFILE_ID for entry in entries)
    assert all(WIFI_PWD not in str(entry.detail) for entry in entries)
