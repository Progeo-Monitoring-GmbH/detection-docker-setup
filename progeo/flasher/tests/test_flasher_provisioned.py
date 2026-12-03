"""Profiles of provisioned devices (progeo/flasher/provisioned.py): the
provisioning page stores the new device's config as a profile of the LUA
Flasher app, assigned to its user (and to whom staff pick); the command
create_device_profiles does so afterwards for devices created before. And:
no secrets in the MfS log (helper/mfs_log.py, redact_mfs_secrets)."""

import itertools
import json
import re

import pytest
from django.core.management import CommandError, call_command
from django.core.signing import b64_encode

from progeo.flasher.models import FlasherAssignment, FlasherProfile
from progeo.helper import device_provisioning as provisioning
from progeo.helper.account_db import default_account
from progeo.helper.mfs_log import without_secrets
from progeo.tests import factories as f
from progeo.v1.models import Account, LimitedToken, MfSLog, ProgeoDevice
from progeo.v1.viewsets.device_provisioning_mixin import DeviceProvisioningMixin

pytestmark = pytest.mark.django_db

FLASHER = "module_flasher_enabled"
PROVISION = "module_devices_provision"
ASSIGNED = "/v1/flasher/assigned/"
PREVIEW = "/v1/device/provision/preview/"
CONFIRM = "/v1/device/provision/confirm/"
WIFI = {"wifi_ssid": "Halle-7011", "wifi_pwd": "WLAN-Passwort-7011", "router_user": "admin",
        "router_pwd": "Router-Passwort-7011"}
_project_ids = itertools.count(970001)


@pytest.fixture
def location():
    # The default account (helper/account_db.py) - staff see its locations.
    return f.make_location(Account.objects.using(f.DB).get(pk=1), project_id=next(_project_ids))


@pytest.fixture(autouse=True)
def _environment(settings, tmp_path):
    settings.DEVICE_SAMPLE_BASE_URL = "https://api.progeo.com"
    settings.FIRMWARE_DIR = str(tmp_path / "firmware")


@pytest.fixture
def staff():
    return f.make_user(staff=True)


def preview(client, location, **settings):
    response = client.post(PREVIEW, {"location": location.pk, **settings}, format="json")
    assert response.status_code == 200, response.content
    return response.json()


def confirm(client, body, **extra):
    return client.post(CONFIRM, {"signed": body["signed"], **extra}, format="json")


def assigned_profiles(client, user):
    client.force_authenticate(user=user)
    response = client.get(ASSIGNED)
    assert response.status_code == 200, response.content
    return response.json()["profiles"]


# ---------------------------------------------------------------------------- config as data

def _lua_value(text):
    if text.startswith('"'):
        return json.loads(text)
    if text in ("true", "false"):
        return text == "true"
    return int(text)


def parse_lua_config(text):
    """The table of render_config's output (its format only: sections of
    scalars, "--" comments)."""
    table, section = {}, None
    for raw in text.splitlines():
        line = re.sub(r'\s*--[^"]*$', "", raw).strip()
        if line in ("return {", "}", ""):
            continue
        if match := re.fullmatch(r"(\w+) = \{", line):
            section = table.setdefault(match[1], {})
        elif line in ("},", "}"):
            section = None
        else:
            name, value = re.fullmatch(r"(\w+) = (.+?),?", line).groups()
            section[name] = _lua_value(value)
    return table


@pytest.mark.parametrize("changes", [
    {},
    {"router_user": "", "router_pwd": ""},
    {"rpi": True, "firmware_bundle": "v1.7.0_2026-11-20", "firmware_version": "v1.7.0"},
    {"wifi_ssid": 'Halle "7011" \\ Süd', "wifi_pwd": "a\nb", "router_pwd": "x"},
])
def test_config_table_is_render_config(changes):
    settings = provisioning.parse_settings({**WIFI, "sensors": 8, "interval_sec": 600, "protective_earth": 1})
    plan = {**settings, "location": 1, "project_id": 7011, "device_hash": "7011-03", "token": "abcDEF123",
            "url": "https://api.progeo.com/v1/device/7011/sample/", **changes}
    assert provisioning.config_table(plan) == parse_lua_config(provisioning.render_config(plan))


# ---------------------------------------------------------------------------- provision/confirm

def test_the_new_device_is_a_profile_the_app_of_its_user_loads(api_client, location, staff):
    api_client.force_authenticate(user=staff)
    body = preview(api_client, location, sensors=8, **WIFI)

    response = confirm(api_client, body)

    assert response.status_code == 200, response.content
    answer = response.json()["profile"]
    assert answer["name"] == body["device_hash"]
    assert answer["assigned_to"] == [staff.username]
    [profile] = assigned_profiles(api_client, staff)
    assert profile["id"] == answer["id"]
    assert (profile["kind"], profile["name"], profile["version"]) == ("lua", body["device_hash"], 1)
    assert profile["project_id"] == str(location.project_id)
    assert profile["device_hash"] == body["device_hash"]
    # Exactly the config of the QR code - with the Wi-Fi, the router and the token.
    assert profile["config"] == parse_lua_config(body["config"])
    assert profile["config"]["wifi"]["pwd"] == WIFI["wifi_pwd"]
    assert profile["config"]["control"]["token"] == body["token"]


def test_an_m5_gets_the_text_of_its_config_qr_code(api_client, location, staff):
    api_client.force_authenticate(user=staff)
    body = preview(api_client, location, model="M5 AIN4")

    assert confirm(api_client, body).status_code == 200

    [profile] = assigned_profiles(api_client, staff)
    assert (profile["kind"], profile["config"]) == ("m5", None)
    assert profile["config_py"] == body["config_qr_text"]
    assert profile["device_hash"] == body["device_hash"]


def test_staff_give_it_to_installers_too(api_client, location, staff):
    installer = f.make_user(perms=(FLASHER,))
    api_client.force_authenticate(user=staff)
    body = preview(api_client, location)

    response = confirm(api_client, body, assign_to=[installer.id, staff.id])

    assert response.status_code == 200, response.content
    assert sorted(response.json()["profile"]["assigned_to"]) == sorted([staff.username, installer.username])
    assert [p["name"] for p in assigned_profiles(api_client, installer)] == [body["device_hash"]]


@pytest.mark.parametrize("who", ["provisioner", "unknown user"])
def test_a_refused_assignment_creates_nothing(api_client, location, staff, who):
    from progeo.v1.viewsets.staff_admin_viewset import _permission_objects

    _permission_objects([PROVISION])
    if who == "provisioner":
        # Not staff: may create devices, but not hand profiles to others.
        user = f.make_user(perms=(PROVISION,), accounts=[default_account()])
        assign_to = [staff.id]
    else:
        user, assign_to = staff, [987654321]
    api_client.force_authenticate(user=user)
    body = preview(api_client, location)

    response = confirm(api_client, body, assign_to=assign_to)

    assert response.status_code != 200
    assert not ProgeoDevice.objects.using(f.DB).filter(raw_hash=body["device_hash"]).exists()
    assert not FlasherProfile.objects.using(f.DB).filter(device_hash=body["device_hash"]).exists()


def test_a_provisioner_gets_the_profile_alone(api_client, location):
    from progeo.v1.viewsets.staff_admin_viewset import _permission_objects

    _permission_objects([PROVISION])
    user = f.make_user(perms=(PROVISION,), accounts=[default_account()])
    api_client.force_authenticate(user=user)
    options = api_client.get("/v1/device/provision/locations/").json()
    assert (options["flasher_profiles"], options["flasher_users"]) == (True, [])
    body = preview(api_client, location)

    assert confirm(api_client, body).json()["profile"]["assigned_to"] == [user.username]


def test_staff_see_whom_they_can_give_it(api_client, staff):
    installer = f.make_user(perms=(FLASHER,))
    outsider = f.make_user()
    api_client.force_authenticate(user=staff)

    users = {row["id"] for row in api_client.get("/v1/device/provision/locations/").json()["flasher_users"]}

    assert {installer.id, staff.id} <= users
    assert outsider.id not in users


def test_device_token_and_profile_are_one_transaction(api_client, location, staff, monkeypatch):
    from progeo.flasher import provisioned

    def broken(*_args, **_kwargs):
        raise RuntimeError("profile store down")

    monkeypatch.setattr(provisioned, "store_device_profile", broken)
    api_client.force_authenticate(user=staff)
    body = preview(api_client, location)

    with pytest.raises(RuntimeError):
        confirm(api_client, body)

    assert not ProgeoDevice.objects.using(f.DB).filter(raw_hash=body["device_hash"]).exists()
    assert not LimitedToken.objects.using(f.DB).filter(raw_hash=body["token"]).exists()


def test_without_the_flasher_module_no_profile(api_client, location, staff, monkeypatch):
    monkeypatch.setattr(DeviceProvisioningMixin, "_flasher_profiles", staticmethod(lambda: None))
    api_client.force_authenticate(user=staff)
    assert api_client.get("/v1/device/provision/locations/").json()["flasher_profiles"] is False
    body = preview(api_client, location)

    response = confirm(api_client, body, assign_to=[staff.id])

    assert response.status_code == 200, response.content
    assert response.json()["profile"] is None
    assert ProgeoDevice.objects.using(f.DB).filter(raw_hash=body["device_hash"]).exists()
    assert not FlasherProfile.objects.using(f.DB).filter(device_hash=body["device_hash"]).exists()


# ---------------------------------------------------------------------------- MfS log

def test_confirm_logs_no_plan(api_client, location, staff):
    api_client.force_authenticate(user=staff)
    body = preview(api_client, location, **WIFI)
    assert confirm(api_client, body).status_code == 200

    log = MfSLog.objects.using(f.DB).filter(url=CONFIRM).order_by("-id").first()
    assert log is not None
    assert "signed" not in log.data
    assert WIFI["wifi_pwd"] not in json.dumps(log.data)


def test_without_secrets_keeps_the_rest():
    data = {"signed": "x", "password": "p", "wifi_pwd": "w", "router_pwd": "r", "token": "t", "location": 5}
    assert without_secrets(data) == {"location": 5}


def test_redact_mfs_secrets_removes_only_the_secrets():
    plan = b64_encode(json.dumps({"wifi_pwd": WIFI["wifi_pwd"]}).encode()).decode()
    leaky = MfSLog.objects.using(f.DB).create(account=default_account(), url=CONFIRM,
                                              data={"signed": f"{plan}:sig", "assign_to": [1]})
    clean = MfSLog.objects.using(f.DB).create(account=default_account(), url="/v1/x/", data={"name": "Halle"})

    call_command("redact_mfs_secrets", "--dry-run")
    leaky.refresh_from_db(using=f.DB)
    assert "signed" in leaky.data

    call_command("redact_mfs_secrets")
    leaky.refresh_from_db(using=f.DB)
    clean.refresh_from_db(using=f.DB)
    assert leaky.data == {"assign_to": [1]}
    assert clean.data == {"name": "Halle"}


# ---------------------------------------------------------------------------- create_device_profiles

def _device_before_profiles(location, **settings):
    """A device provisioned before the page stored profiles."""
    plan = provisioning.build_plan(location, f.DB, provisioning.parse_settings({**WIFI, **settings}))
    provisioning.create_device(plan, location, f.DB, default_account())
    return plan


def test_the_command_rebuilds_the_profile_without_the_passwords(api_client, location, staff):
    installer = f.make_user(perms=(FLASHER,))
    plan = _device_before_profiles(location, sensors=12, interval_sec=900)

    call_command("create_device_profiles", "--days", "1", "--assign-to", installer.username)

    [profile] = assigned_profiles(api_client, installer)
    config = profile["config"]
    assert profile["name"] == plan["device_hash"]
    assert config["device"]["device_hash"] == plan["device_hash"]
    assert config["control"]["token"] == plan["token"]
    assert config["control"]["url"] == plan["url"]
    assert (config["measurement"]["sensors"], config["measurement"]["interval_sec"]) == (12, 900)
    # Never kept on the server.
    assert config["wifi"] == {"ssid": "", "pwd": ""}
    assert "router" not in config


def test_the_command_skips_devices_with_a_profile_and_dry_runs(location):
    plan = _device_before_profiles(location)

    call_command("create_device_profiles", "--dry-run")
    assert not FlasherProfile.objects.using(f.DB).filter(device_hash=plan["device_hash"]).exists()

    call_command("create_device_profiles")
    call_command("create_device_profiles")
    assert FlasherProfile.objects.using(f.DB).filter(device_hash=plan["device_hash"]).count() == 1
    profile = FlasherProfile.objects.using(f.DB).get(device_hash=plan["device_hash"])
    assert not FlasherAssignment.objects.using(f.DB).filter(profile=profile).exists()


def test_the_command_rebuilds_an_m5(location):
    plan = _device_before_profiles(location, model="M5 AIN4")

    call_command("create_device_profiles")

    profile = FlasherProfile.objects.using(f.DB).get(device_hash=plan["device_hash"])
    assert profile.kind == "m5"


def test_the_command_refuses_unknown_users():
    with pytest.raises(CommandError, match="nobody-7011"):
        call_command("create_device_profiles", "--assign-to", "nobody-7011")
