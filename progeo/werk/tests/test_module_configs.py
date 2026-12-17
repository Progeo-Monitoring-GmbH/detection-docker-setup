"""The display measuring modules' configurations and flashing
(werk/module_configs.py, docs/specs/messmodul_lcd349.md): passwords go in,
never out again - except in the one config line of a flash; a flash gives
the module a token of its own, its result decides which token stays."""

import hashlib
import json
import logging

import pytest

from progeo.flasher import crypto
from progeo.helper.firmware import list_bundles
from progeo.tests import factories as f
from progeo.werk.models import (
    MeasuringModule,
    ModuleConfigTemplate,
    ModuleFlash,
    ModuleUploadToken,
)

pytestmark = pytest.mark.django_db

PASSWORD = "geheim-im-buero"
HOTSPOT_PASSWORD = "hotspot-123"
BUNDLE_ID = "lcd349-rx-2.3.0"
ZIP = b"PK\x03\x04 lcd349 bundle bytes"
SIG = "main:c2lnbmF0dXJl"


@pytest.fixture
def firmware(tmp_path, settings):
    """The display modules' channel "lcdrx" with one bundle - and a Lua channel beside it."""
    settings.FIRMWARE_DIR = str(tmp_path)
    settings.DEVICE_SAMPLE_BASE_URL = "https://api.example.test"
    (tmp_path / "bundles").mkdir()
    (tmp_path / "channels").mkdir()
    (tmp_path / "bundles" / f"{BUNDLE_ID}.zip").write_bytes(ZIP)
    (tmp_path / "bundles" / f"{BUNDLE_ID}.zip.sig").write_text(SIG + "\n")
    (tmp_path / "channels" / "lcdrx.json").write_text(json.dumps({
        "format": 1, "channel": "lcdrx", "device": "esp32s3-lcd349", "latest": BUNDLE_ID,
        "bundles": [{"id": BUNDLE_ID, "release": "v2.3.0", "firmware": "2.3.0",
                     "url": f"bundles/{BUNDLE_ID}.zip", "sig_url": f"bundles/{BUNDLE_ID}.zip.sig",
                     "size": len(ZIP), "sha256": hashlib.sha256(ZIP).hexdigest(),
                     "created": "2026-12-17T11:25:31Z"}],
    }))
    return tmp_path


@pytest.fixture
def staff(api_client):
    user = f.make_user(staff=True, first_name="Sara", last_name="Staff")
    api_client.force_authenticate(user=user)
    return user


def create(api_client, **changes):
    body = {"name": "Werk Büro", "einsatz": "werk", "notizen": "Büro EG",
            "wlan": [{"ssid": "ProGeo Büro", "pwd": PASSWORD}, {"ssid": "Hotspot", "pwd": HOTSPOT_PASSWORD}],
            **changes}
    return api_client.post("/v1/werk/modul-konfig/", body, format="json")


def start(api_client, template_id, module="567bd8", bundle=BUNDLE_ID):
    return api_client.post(f"/v1/werk/messmodule/{module}/flash/", {"konfig": template_id, "bundle": bundle},
                           format="json")


def finish(api_client, flash_id, ok=True, module="567BD8", **extra):
    return api_client.post(f"/v1/werk/messmodule/{module}/flash/{flash_id}/ergebnis/",
                           {"ok": ok, "fw": "2.3.0", **extra}, format="json")


def config_of(line):
    assert line.startswith("config ")
    return json.loads(line[len("config "):])


# -- configurations ------------------------------------------------------------------------

def test_a_configuration_keeps_its_passwords_encrypted_and_never_hands_them_out(api_client, staff):
    response = create(api_client)

    assert response.status_code == 201, response.content
    assert PASSWORD not in response.content.decode()
    assert response.json()["wlan"] == [{"ssid": "ProGeo Büro"}, {"ssid": "Hotspot"}]
    template = ModuleConfigTemplate.objects.using(f.DB).get()
    assert PASSWORD not in template.secret
    assert crypto.decrypt_json(template.secret)["wlan"][0] == {"ssid": "ProGeo Büro", "pwd": PASSWORD}
    listed = api_client.get("/v1/werk/modul-konfig/")
    assert listed.status_code == 200
    assert PASSWORD not in listed.content.decode() and HOTSPOT_PASSWORD not in listed.content.decode()
    assert listed.json()["konfigurationen"][0]["geaendert_von"]


def test_only_staff_may_see_or_change_configurations(api_client):
    api_client.force_authenticate(user=f.make_user(perms=("module_manusensor_enabled",)))
    assert api_client.get("/v1/werk/modul-konfig/").status_code == 403
    assert create(api_client).status_code == 403
    api_client.force_authenticate(user=None)
    assert api_client.get("/v1/werk/modul-konfig/").status_code == 401


@pytest.mark.parametrize("wlan, field", [
    ([{"ssid": "", "pwd": PASSWORD}], "wlan.0.ssid"),
    ([{"ssid": "x" * 33, "pwd": PASSWORD}], "wlan.0.ssid"),
    ([{"ssid": "Büro", "pwd": "kurz"}], "wlan.0.pwd"),
    ([{"ssid": "Büro", "pwd": "x" * 64}], "wlan.0.pwd"),
    ([{"ssid": "Büro"}], "wlan.0.pwd"),
    ([{"ssid": "A", "pwd": PASSWORD}, {"ssid": "A", "pwd": PASSWORD}], "wlan.1.ssid"),
    ([{"ssid": f"N{n}", "pwd": PASSWORD} for n in range(6)], "wlan"),
])
def test_networks_the_module_could_not_take_are_refused(api_client, staff, wlan, field):
    response = create(api_client, wlan=wlan)

    assert response.status_code == 422, response.content
    assert response.json()["feld"] == field
    assert not ModuleConfigTemplate.objects.using(f.DB).exists()


def test_an_open_network_has_an_empty_password(api_client, staff):
    assert create(api_client, wlan=[{"ssid": "Gast", "pwd": ""}]).status_code == 201


def test_a_name_is_unique_regardless_of_case(api_client, staff):
    create(api_client)
    response = create(api_client, name="werk büro")
    assert response.status_code == 409
    assert response.json()["fehler"] == "konfig_vorhanden"


def test_a_change_without_password_keeps_it_and_counts_a_version(api_client, staff):
    template_id = create(api_client).json()["id"]

    response = api_client.patch(f"/v1/werk/modul-konfig/{template_id}/", {
        "wlan": [{"ssid": "Hotspot"}, {"ssid": "Halle 3", "pwd": "halle3-passwort"}]}, format="json")

    assert response.status_code == 200, response.content
    assert response.json()["version"] == 2
    template = ModuleConfigTemplate.objects.using(f.DB).get()
    assert template.ssids == ["Hotspot", "Halle 3"]
    assert crypto.decrypt_json(template.secret)["wlan"] == [
        {"ssid": "Hotspot", "pwd": HOTSPOT_PASSWORD}, {"ssid": "Halle 3", "pwd": "halle3-passwort"}]


def test_notes_and_archiving_are_no_new_version(api_client, staff):
    template_id = create(api_client).json()["id"]

    response = api_client.patch(f"/v1/werk/modul-konfig/{template_id}/", {"notizen": "", "archiviert": True},
                                format="json")

    assert response.status_code == 200, response.content
    assert (response.json()["version"], response.json()["notizen"]) == (1, "")
    assert response.json()["archiviert_am"]
    same = api_client.patch(f"/v1/werk/modul-konfig/{template_id}/", {
        "wlan": [{"ssid": "ProGeo Büro"}, {"ssid": "Hotspot"}]}, format="json")
    assert same.json()["version"] == 1


def test_an_unreadable_configuration_is_a_500_never_empty_passwords(api_client, staff, firmware, caplog):
    template_id = create(api_client).json()["id"]
    ModuleConfigTemplate.objects.using(f.DB).filter(pk=template_id).update(secret="fernet:kaputt")

    patched = api_client.patch(f"/v1/werk/modul-konfig/{template_id}/", {"wlan": [{"ssid": "Hotspot"}]},
                               format="json")
    flashed = start(api_client, template_id)

    assert (patched.status_code, flashed.status_code) == (500, 500)
    assert flashed.json()["fehler"] == "konfig_unlesbar"
    assert ModuleConfigTemplate.objects.using(f.DB).get().secret == "fernet:kaputt"
    assert not ModuleUploadToken.objects.using(f.DB).exists()


# -- firmware ------------------------------------------------------------------------------

def test_the_firmware_list_has_the_display_bundles_and_lua_never_sees_them(api_client, staff, firmware):
    response = api_client.get("/v1/werk/lcd349/firmware/")

    assert response.status_code == 200, response.content
    assert response.json()["vorgabe"] == BUNDLE_ID
    bundle = response.json()["bundles"][0]
    assert (bundle["id"], bundle["size"], bundle["sig"]) == (BUNDLE_ID, len(ZIP), SIG)
    assert list_bundles() == []
    download = api_client.get(f"/v1/werk/lcd349/firmware/{BUNDLE_ID}/")
    assert download.status_code == 200
    assert b"".join(download.streaming_content) == ZIP
    assert api_client.get("/v1/werk/lcd349/firmware/lua-wlan-v1/").status_code == 404


# -- flashing ------------------------------------------------------------------------------

def test_a_flash_registers_the_module_and_hands_out_its_config_line_once(api_client, staff, firmware):
    template_id = create(api_client).json()["id"]

    response = start(api_client, template_id)

    assert response.status_code == 201, response.content
    answer = response.json()
    config = config_of(answer["config_line"])
    assert config["v"] == 1
    assert config["server"] == "https://api.example.test/v1/werk/messmodule/567BD8/messungen"
    assert config["wlan"] == [{"ssid": "ProGeo Büro", "pwd": PASSWORD}, {"ssid": "Hotspot", "pwd": HOTSPOT_PASSWORD}]
    assert (config["mode"], config["cfg"]) == ("werk", {"name": "Werk Büro", "version": 1})
    assert len(answer["config_line"].encode()) < 2048
    module = MeasuringModule.objects.using(f.DB).get(device_id="567BD8")
    assert (module.hardware, module.use) == ("ESP32S3_LCD349_Rx", "werk")
    token = ModuleUploadToken.objects.using(f.DB).get()
    # Only the hash is kept.
    assert token.token_hash == hashlib.sha256(config["token"].encode()).hexdigest()
    assert config["token"] not in json.dumps(api_client.get("/v1/werk/messmodule/567BD8/verlauf/").json())
    flash = ModuleFlash.objects.using(f.DB).get(pk=answer["flash"])
    assert (flash.template_name, flash.bundle, flash.firmware, flash.ok) == ("Werk Büro", BUNDLE_ID, "2.3.0", None)


def test_nothing_secret_is_logged_while_flashing(api_client, staff, firmware, caplog):
    caplog.set_level(logging.DEBUG)
    template_id = create(api_client).json()["id"]
    config = config_of(start(api_client, template_id).json()["config_line"])

    assert PASSWORD not in caplog.text and config["token"] not in caplog.text


def test_a_successful_flash_revokes_the_modules_older_tokens(api_client, staff, firmware):
    template_id = create(api_client).json()["id"]
    first = start(api_client, template_id).json()
    assert finish(api_client, first["flash"]).status_code == 200
    second = start(api_client, template_id).json()
    # Unfinished: the module may hold either token.
    assert ModuleUploadToken.objects.using(f.DB).filter(revoked_at__isnull=True).count() == 2

    response = finish(api_client, second["flash"])

    assert response.status_code == 200, response.content
    active = ModuleUploadToken.objects.using(f.DB).get(revoked_at__isnull=True)
    assert active.flash_id == second["flash"]
    assert MeasuringModule.objects.using(f.DB).get().firmware == "2.3.0"
    # A repeat of the same result is fine, another one is not.
    assert finish(api_client, second["flash"]).status_code == 200
    assert finish(api_client, second["flash"], ok=False).status_code == 409


def test_a_failed_flash_revokes_only_its_own_token(api_client, staff, firmware):
    template_id = create(api_client).json()["id"]
    first = start(api_client, template_id).json()
    finish(api_client, first["flash"])
    second = start(api_client, template_id).json()

    response = finish(api_client, second["flash"], ok=False, fehler="Modul antwortet nicht auf config")

    assert response.status_code == 200, response.content
    assert response.json()["fehler"] == "Modul antwortet nicht auf config"
    active = ModuleUploadToken.objects.using(f.DB).get(revoked_at__isnull=True)
    assert active.flash_id == first["flash"]


def test_a_flash_needs_an_active_configuration_and_a_known_bundle(api_client, staff, firmware):
    template_id = create(api_client).json()["id"]

    assert start(api_client, template_id, bundle="lcd349-rx-9.9.9").status_code == 404
    assert start(api_client, 999).status_code == 404
    assert start(api_client, template_id, module="nicht-hex").status_code == 422
    api_client.patch(f"/v1/werk/modul-konfig/{template_id}/", {"archiviert": True}, format="json")
    assert start(api_client, template_id).json()["fehler"] == "konfig_archiviert"
    assert not ModuleFlash.objects.using(f.DB).exists()


def test_a_retired_module_is_not_flashed(api_client, staff, firmware):
    template_id = create(api_client).json()["id"]
    MeasuringModule.objects.using(f.DB).create(device_id="567BD8", retired_at="2026-12-01T00:00:00Z")

    response = start(api_client, template_id)

    assert response.status_code == 409
    assert response.json()["fehler"] == "modul_ausgemustert"
    assert not ModuleUploadToken.objects.using(f.DB).exists()


def test_flashing_is_staff_only(api_client, firmware):
    api_client.force_authenticate(user=f.make_user(staff=True))
    template_id = create(api_client).json()["id"]
    api_client.force_authenticate(user=f.make_user(perms=("module_manusensor_enabled",)))

    assert start(api_client, template_id).status_code == 403
    assert api_client.get("/v1/werk/lcd349/firmware/").status_code == 403
    assert api_client.get(f"/v1/werk/lcd349/firmware/{BUNDLE_ID}/").status_code == 403
