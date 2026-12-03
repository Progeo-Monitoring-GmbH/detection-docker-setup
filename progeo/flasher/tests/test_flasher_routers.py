"""The routers of the LUA Flasher app (docs/specs/lua_flasher.md section 3,
progeo/flasher/routers.py): record, credentials, reports, backups - as the
app's client (RouterBackend.kt, progeo-core BackendClient) expects them."""

import base64
import copy
import io
import logging

import pytest
from django.core.management import call_command
from django.test import override_settings

from progeo.flasher import crypto
from progeo.flasher.models import FlasherAudit, RouterBackup, RouterCredentials, RouterRecord, RouterReport
from progeo.sentry import _before_send
from progeo.tests import factories as f

pytestmark = pytest.mark.django_db

SERIAL = "6009511745"
URL = f"/v1/flasher/routers/{SERIAL}/"
FLASHER = "module_flasher_enabled"
CREDENTIALS = "module_routers_credentials"
PASSWORD = "Geheim-Router-Passwort-4711"
WIFI_KEY = "WLAN-Schluessel-0815"

RECORD = {
    "serial": SERIAL,
    "model": "RUT901",
    "product_code": "RUT901000000",
    "imei": "860000000000000",
    "mac": "20:97:27:00:00:01",
    "batch": "0123",
    "firmware": "RUT9M_R_00.07.24.8",
    "cert_fingerprint": "AB:CD:EF",
    "username": "admin",
    "access": {"ssid": "smartex7011-1", "lan_ip": "192.168.1.1"},
    "pending_access": None,
    "factory_access": {"ssid": "RUT901_0001"},
    "template_id": None,
    "template_version": None,
    "overrides": {},
    "last_seen": "2026-11-26T09:47:15+01:00",
    "note": None,
}
SECRETS = {
    "username": "admin",
    "password": None,
    "pending_password": PASSWORD,
    "factory_password": "Werks-Passwort-1",
    "template_wifi_key": None,
    "wifi_key": WIFI_KEY,
    "pending_wifi_key": None,
    "factory_wifi_key": "Werks-WLAN-2",
}
REPORT = {
    "serial": SERIAL,
    "created": "2026-11-25T16:41:40+01:00",
    "model": "RUT901", "product_code": "RUT901000000", "imei": "860000000000000", "mac": "20:97:27:00:00:01",
    "firmware": "RUT9M_R_00.07.24.8",
    "wifi_ssid": "smartex7011-1",
    "template_id": None,
    "own_password": True,
    "steps_done": ["firmware", "wifi", "password", "mobile"],
    "modems": [{"operator": "Telekom", "technology": "LTE", "band": "B20", "rssi": -71, "rsrp": -98,
                "rsrq": -11, "sinr": 9, "quality": "good", "iccid": "8949", "sim_state": "inserted"}],
    "dhcp_clients": 1,
    "phone": "samsung SM-A546B",
    "note": "Antenne an der Nordwand",
}
BACKUP_BYTES = b"\x1f\x8b sysupgrade archive with option key 'WLAN-im-Backup-99'"


def backup(**changes):
    return {"created": "2026-11-25T16:40:02+01:00", "file_name": "backup-RUT901-2026-11-25.tar.gz",
            "content_base64": base64.b64encode(BACKUP_BYTES).decode(), **changes}


@pytest.fixture
def installer(api_client):
    user = f.make_user(perms=(FLASHER,))
    api_client.force_authenticate(user=user)
    return user


@pytest.fixture
def reader(api_client):
    user = f.make_user(perms=(FLASHER, CREDENTIALS))
    api_client.force_authenticate(user=user)
    return user


def post(api_client, path, data):
    return api_client.post(f"{URL}{path}", data, format="json")


def put_record(api_client, **changes):
    return post(api_client, "", {**copy.deepcopy(RECORD), **changes})


# ============================================================================== access


def test_without_login_401(api_client):
    response = api_client.get(URL)
    assert response.status_code == 401
    assert response.json()["reason"]


def test_without_the_permission_403_names_it(api_client):
    api_client.force_authenticate(user=f.make_user())
    response = api_client.post(URL, RECORD, format="json")
    assert response.status_code == 403
    assert response.json()["missing_permissions"] == [FLASHER]
    assert not RouterRecord.objects.using(f.DB).exists()


def test_off_without_flasher_enabled():
    """No /v1/flasher/ routes unless FLASHER_ENABLED - the switch in v1/urls.py."""
    from pathlib import Path

    urls = (Path(__file__).resolve().parents[2] / "v1" / "urls.py").read_text(encoding="utf-8")
    assert "if settings.FLASHER_ENABLED:" in urls
    assert "include('progeo.flasher.urls')" in urls.split("if settings.FLASHER_ENABLED:")[1]


# ============================================================================== record (3.1, 3.2)


def test_an_unknown_router_is_404_with_a_json_body(api_client, installer):
    response = api_client.get(URL)
    assert response.status_code == 404
    assert response.json() == {"reason": "Router unbekannt."}


def test_post_stores_and_get_returns_the_record(api_client, installer):
    response = put_record(api_client)
    assert response.status_code == 200
    assert response.json() == RECORD

    stored = api_client.get(URL)
    assert stored.status_code == 200
    assert stored.json() == RECORD
    assert "credentials" not in stored.json()


def test_post_twice_is_one_record(api_client, installer):
    assert put_record(api_client).status_code == 200
    assert put_record(api_client).status_code == 200
    assert RouterRecord.objects.using(f.DB).filter(serial=SERIAL).count() == 1


def test_missing_fields_stay_null_empties_unknown_ones_are_kept(api_client, installer):
    put_record(api_client, future_field={"a": 1})

    answer = post(api_client, "", {"firmware": "RUT9M_R_00.07.25", "note": "neu", "batch": None}).json()

    assert answer["firmware"] == "RUT9M_R_00.07.25"
    assert answer["model"] == "RUT901"  # not in the body: unchanged
    assert answer["batch"] is None  # null: emptied
    assert answer["future_field"] == {"a": 1}  # unknown: stored and handed back
    assert api_client.get(URL).json()["future_field"] == {"a": 1}


def test_no_secret_is_stored_with_the_record(api_client, installer):
    put_record(api_client, access={"ssid": "s", "key": WIFI_KEY}, credentials=SECRETS, wifi_key=WIFI_KEY)

    record = RouterRecord.objects.using(f.DB).get(serial=SERIAL)
    assert record.access == {"ssid": "s"}
    assert WIFI_KEY not in str(record.extra) and PASSWORD not in str(record.extra)
    assert not RouterCredentials.objects.using(f.DB).exists()


def test_a_serial_that_does_not_match_the_path_is_400(api_client, installer):
    response = put_record(api_client, serial="6009511746")
    assert response.status_code == 400
    assert "Seriennummer" in response.json()["reason"]


def test_a_malformed_serial_is_400(api_client, installer):
    response = api_client.get("/v1/flasher/routers/abc/")
    assert response.status_code == 400
    assert response.json()["reason"]


def test_wrong_types_are_400_with_a_reason(api_client, installer):
    response = put_record(api_client, model=901)
    assert response.status_code == 400
    assert response.json() == {"reason": "model: Text erwartet."}


def test_broken_json_is_400_with_a_reason(api_client, installer):
    response = api_client.post(URL, "{nope", content_type="application/json")
    assert response.status_code == 400
    assert response.json() == {"reason": "Kein gültiges JSON."}


def test_the_list_has_no_credentials(api_client, reader):
    put_record(api_client)
    post(api_client, "credentials/", SECRETS)

    response = api_client.get("/v1/flasher/routers/")
    assert response.status_code == 200
    assert [router["serial"] for router in response.json()["routers"]] == [SERIAL]
    assert PASSWORD not in response.content.decode()
    assert api_client.get("/v1/flasher/routers/", {"changed_since": "2099-01-01T00:00:00+01:00"}).json() == \
        {"routers": []}


# ============================================================================== credentials (3.3)


def test_credentials_are_stored_encrypted_without_echo(api_client, installer):
    response = post(api_client, "credentials/", SECRETS)

    assert response.status_code == 200
    assert response.json() == {"stored": True, "version": 1}
    row = RouterCredentials.objects.using(f.DB).get()
    assert PASSWORD not in row.secret and row.secret.startswith("fernet:")
    assert crypto.decrypt_json(row.secret) == SECRETS
    # Created the record, too (3.2 usually comes first - not relied upon).
    assert RouterRecord.objects.using(f.DB).filter(serial=SERIAL).exists()


def test_the_same_credentials_twice_are_one_version(api_client, installer):
    assert post(api_client, "credentials/", SECRETS).json() == {"stored": True, "version": 1}
    assert post(api_client, "credentials/", SECRETS).json() == {"stored": True, "version": 1}
    assert RouterCredentials.objects.using(f.DB).count() == 1


def test_a_password_change_is_two_versions_the_old_one_kept(api_client, installer):
    post(api_client, "credentials/", SECRETS)
    done = {**SECRETS, "password": PASSWORD, "pending_password": None}

    assert post(api_client, "credentials/", done).json() == {"stored": True, "version": 2}

    first, second = RouterCredentials.objects.using(f.DB).order_by("version")
    assert crypto.decrypt_json(first.secret) == SECRETS
    assert crypto.decrypt_json(second.secret) == done
    assert second.changed_fields == ["password", "pending_password"]


def test_credentials_need_every_field(api_client, installer):
    incomplete = {key: value for key, value in SECRETS.items() if key != "wifi_key"}
    response = post(api_client, "credentials/", incomplete)
    assert response.status_code == 400
    assert "wifi_key" in response.json()["reason"]
    assert not RouterCredentials.objects.using(f.DB).exists()


def test_without_the_read_permission_get_has_no_credentials(api_client, installer):
    put_record(api_client)
    post(api_client, "credentials/", SECRETS)

    response = api_client.get(URL)

    assert response.status_code == 200
    assert "credentials" not in response.json()
    assert PASSWORD not in response.content.decode()
    assert not FlasherAudit.objects.using(f.DB).filter(action=FlasherAudit.Action.CREDENTIALS_READ).exists()


def test_with_the_read_permission_get_has_the_newest_version_and_it_is_logged(api_client, reader):
    put_record(api_client)
    post(api_client, "credentials/", SECRETS)
    newest = {**SECRETS, "password": PASSWORD, "pending_password": None}
    post(api_client, "credentials/", newest)

    response = api_client.get(URL)

    assert response.json()["credentials"] == newest
    entry = FlasherAudit.objects.using(f.DB).get(action=FlasherAudit.Action.CREDENTIALS_READ)
    assert (entry.user_id, entry.serial, entry.detail) == (reader.pk, SERIAL, {"version": 2})


def test_staff_read_credentials_like_every_module_permission(api_client):
    api_client.force_authenticate(user=f.make_user(staff=True))
    post(api_client, "credentials/", SECRETS)
    assert api_client.get(URL).json()["credentials"] == SECRETS


def test_an_unreadable_version_is_500_never_empty_and_never_overwritten(api_client, reader):
    with override_settings(FLASHER_ENCRYPTION_KEY="a-key-that-is-gone"):
        post(api_client, "credentials/", SECRETS)
    lost = RouterCredentials.objects.using(f.DB).get().secret

    response = api_client.get(URL)

    assert response.status_code == 500
    assert "credentials" not in response.json() and response.json()["reason"]
    # A new version is stored next to it - the unreadable one stays as it was.
    assert post(api_client, "credentials/", SECRETS).json() == {"stored": True, "version": 2}
    first = RouterCredentials.objects.using(f.DB).get(version=1)
    assert first.secret == lost
    assert api_client.get(URL).json()["credentials"] == SECRETS


# ============================================================================== reports, backups (3.4, 3.5)


def test_a_report_twice_is_stored_once(api_client, installer):
    for _ in range(2):
        response = post(api_client, "reports/", REPORT)
        assert response.status_code == 200
        assert response.json() == {"stored": True}

    report = RouterReport.objects.using(f.DB).get()
    assert report.data == REPORT  # as sent - also "own_password": true
    assert report.created_text == REPORT["created"]


def test_a_report_needs_its_time(api_client, installer):
    response = post(api_client, "reports/", {**REPORT, "created": "gestern"})
    assert response.status_code == 400
    assert response.json() == {"reason": "created: ISO-Zeit erwartet."}


def test_a_backup_twice_is_stored_once_and_encrypted(api_client, installer):
    for _ in range(2):
        response = post(api_client, "backups/", backup())
        assert response.json() == {"stored": True}

    stored = RouterBackup.objects.using(f.DB).get()
    assert b"WLAN-im-Backup-99" not in stored.content.encode()
    assert crypto.decrypt_bytes(stored.content) == BACKUP_BYTES
    assert (stored.size, stored.file_name) == (len(BACKUP_BYTES), "backup-RUT901-2026-11-25.tar.gz")


def test_a_backup_with_line_breaks_in_its_base64_is_fine(api_client, installer):
    encoded = base64.b64encode(BACKUP_BYTES).decode()
    wrapped = "\n".join(encoded[index:index + 20] for index in range(0, len(encoded), 20))
    assert post(api_client, "backups/", backup(content_base64=wrapped)).status_code == 200
    assert crypto.decrypt_bytes(RouterBackup.objects.using(f.DB).get().content) == BACKUP_BYTES


def test_a_backup_over_10_mb_is_400(api_client, installer, monkeypatch):
    from progeo.flasher import routers

    monkeypatch.setattr(routers, "MAX_BACKUP_BYTES", 16)
    response = post(api_client, "backups/", backup())
    assert response.status_code == 400
    assert "10 MB" in response.json()["reason"]


def test_a_backup_that_is_no_base64_is_400(api_client, installer):
    response = post(api_client, "backups/", backup(content_base64="nicht base64!"))
    assert response.status_code == 400
    assert response.json()["reason"]


# ============================================================================== answers, secrets, audit


def test_every_success_has_a_json_body(api_client, reader):
    responses = [
        put_record(api_client),
        post(api_client, "credentials/", SECRETS),
        post(api_client, "reports/", REPORT),
        post(api_client, "backups/", backup()),
        api_client.get(URL),
        api_client.get("/v1/flasher/routers/"),
    ]
    for response in responses:
        assert response.status_code == 200
        assert response["Content-Type"].startswith("application/json")
        assert response.json()


def test_no_secret_in_logs_errors_and_answers(api_client, reader, caplog):
    caplog.set_level(logging.DEBUG)
    put_record(api_client)
    answers = [
        post(api_client, "credentials/", SECRETS),
        post(api_client, "credentials/", {**SECRETS, "password": 4711}),  # 400
        post(api_client, "backups/", backup()),
    ]
    with override_settings(FLASHER_ENCRYPTION_KEY="another-key"):
        answers.append(api_client.get(URL))  # 500

    texts = [response.content.decode() for response in answers] + [caplog.text]
    texts += [str(entry.detail) for entry in FlasherAudit.objects.using(f.DB).all()]
    for text in texts:
        for secret in (PASSWORD, WIFI_KEY, "Werks-Passwort-1", "WLAN-im-Backup-99"):
            assert secret not in text


def test_every_write_and_every_handing_out_is_logged(api_client, reader):
    put_record(api_client)
    post(api_client, "credentials/", SECRETS)
    post(api_client, "reports/", REPORT)
    post(api_client, "backups/", backup())
    api_client.get(URL)

    actions = list(FlasherAudit.objects.using(f.DB).order_by("pk").values_list("action", "username", "serial"))
    assert actions == [
        (action, reader.username, SERIAL) for action in (
            "router_saved", "credentials_stored", "report_stored", "backup_stored", "credentials_read",
        )
    ]


def test_sentry_events_of_the_flasher_carry_no_body_and_no_frame_variables():
    event = {
        "request": {"url": f"https://example.org{URL}credentials/", "data": {"password": PASSWORD}},
        "exception": {"values": [{"stacktrace": {"frames": [{"function": "post", "vars": {"data": PASSWORD}}]}}]},
    }
    cleaned = _before_send(copy.deepcopy(event), None)

    assert PASSWORD not in str(cleaned)
    other = {"request": {"url": "https://example.org/v1/location/", "data": {"name": "x"}}}
    assert _before_send(copy.deepcopy(other), None)["request"]["data"] == {"name": "x"}


# ============================================================================== key rotation


OLD = "old-leaked-secret-key-0123456789abcdef"
NEW = "new-secret-key-fedcba9876543210-rotated"


@override_settings(SECRET_KEY=NEW, FLASHER_ENCRYPTION_KEY="", TWO_FACTOR_ENCRYPTION_KEY="",
                   DEVICE_COMMAND_ENCRYPTION_KEY="")
def test_rotate_encryption_keys_re_encrypts_the_flasher_secrets(monkeypatch):
    from progeo.flasher.common import DB
    from progeo.flasher.models import FlasherProfile, FlasherProfileVersion

    record = RouterRecord.objects.using(DB).create(serial=SERIAL)
    with override_settings(SECRET_KEY=OLD):
        credentials = RouterCredentials.objects.using(DB).create(
            router=record, version=1, secret=crypto.encrypt_json(SECRETS))
        stored_backup = RouterBackup.objects.using(DB).create(
            router=record, created="2026-11-25 16:40:02", created_text="x", file_name="b", size=1, sha256="0",
            content=crypto.encrypt_bytes(BACKUP_BYTES))
        profile = FlasherProfile.objects.using(DB).create(kind="lua", name="7011-01", project_id="7011", version=1,
                                                          updated_at="2026-12-03 13:28:00")
        version = FlasherProfileVersion.objects.using(DB).create(
            profile=profile, version=1, kind="lua", name="7011-01", project_id="7011",
            content=crypto.encrypt_json({"config": {"wifi": {"pwd": WIFI_KEY}}, "config_py": None}))
    with pytest.raises(crypto.Unreadable):
        crypto.decrypt_json(credentials.secret)

    monkeypatch.setenv("ROTATE_OLD_SECRET_KEY", OLD)
    out = io.StringIO()
    call_command("rotate_encryption_keys", "--apply", stdout=out)

    assert "LUA Flasher secrets - rotated: 3" in out.getvalue()
    assert PASSWORD not in out.getvalue()
    for row in (credentials, stored_backup, version):
        row.refresh_from_db(using=DB)
    assert crypto.decrypt_json(credentials.secret) == SECRETS
    assert crypto.decrypt_bytes(stored_backup.content) == BACKUP_BYTES
    assert crypto.decrypt_json(version.content)["config"]["wifi"]["pwd"] == WIFI_KEY
