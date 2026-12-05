"""The interface config's secrets (SMTP/Esendex passwords, messenger tokens,
the white-label owners' SMTP logins) are stored encrypted
(helper/config_secrets.py): read back decrypted, imported from the old
owner table without printing a password, plain old values encrypted on
request, re-encrypted by rotate_encryption_keys."""

import io
import json

import pytest
from django.core.management import call_command
from django.test import override_settings

from progeo.helper import config_secrets, interface_config
from progeo.tests import factories as f
from progeo.v1.models import SystemConfig

OLD = "old-secret-key-for-the-interface-0123456789"
NEW = "new-secret-key-for-the-interface-9876543210"

# Invented owners - never real logins.
OWNERS = [
    {"ID": "1", "Owner": "progeo", "Host": "smtp.progeo.com", "Port": "587", "UserName": "mailer@progeo.com",
     "PassWord": "Pw-Main#1", "FromMail": "noreply@progeo.com", "ReplyTo": "support@progeo.com",
     "ClearName": "Testportal", "AddBCC": "", "Domain": "portal.progeo.com", "Firma": "Testfirma GmbH",
     "Strasse": "Musterweg 1", "PLZ": "DE-12345", "Ort": "Musterstadt", "Phone": "+49-000-0"},
    {"ID": "2", "Owner": "partner", "Host": "smtp.progeo.com", "Port": "", "UserName": "partner@progeo.com",
     "PassWord": "Pw-Partner#2", "FromMail": "partner@progeo.com", "ReplyTo": "", "ClearName": "Partnerportal",
     "AddBCC": "partner@progeo.com", "Domain": "", "Firma": "", "Strasse": "", "PLZ": "", "Ort": "", "Phone": ""},
    {"ID": "3", "Owner": "", "Host": "ignored"},
]


@pytest.fixture(autouse=True)
def clean_config(monkeypatch):
    for name in interface_config._SMTP_ENV.values():
        monkeypatch.delenv(name, raising=False)
    SystemConfig.objects.using(f.DB).filter(
        key__in=[*interface_config.SECRET_FIELDS, interface_config.OWNER_SMTP_KEY]).delete()


def _row(key):
    return SystemConfig.objects.using(f.DB).get(key=key).value


@pytest.fixture
def owner_file(tmp_path):
    path = tmp_path / "bad_owner.php.json"
    path.write_text(json.dumps(OWNERS), encoding="utf-8")
    return path


def _call(*args):
    out = io.StringIO()
    call_command(*args, stdout=out)
    return out.getvalue()


# -- config_secrets ------------------------------------------------------------

def test_round_trip_and_empty():
    stored = config_secrets.encrypt("s3cret")

    assert stored.startswith(config_secrets.PREFIX)
    assert "s3cret" not in stored
    assert config_secrets.decrypt(stored) == "s3cret"
    assert config_secrets.encrypt(stored) == stored  # never twice
    assert config_secrets.encrypt("") == "" and config_secrets.decrypt("") == ""


def test_plain_old_value_is_read_as_it_is():
    assert config_secrets.decrypt("plain-old") == "plain-old"


def test_another_key_cannot_read_it():
    with override_settings(SECRET_KEY=OLD, INTERFACE_ENCRYPTION_KEY=""):
        stored = config_secrets.encrypt("s3cret")
    with override_settings(SECRET_KEY=NEW, INTERFACE_ENCRYPTION_KEY=""), pytest.raises(config_secrets.Unreadable):
        config_secrets.decrypt(stored)


# -- interface_config ----------------------------------------------------------

def test_smtp_config_is_stored_encrypted_and_read_decrypted():
    interface_config.set_smtp_config({"server": "smtp.progeo.com", "username": "u", "password": "s3cret"})

    assert config_secrets.is_encrypted(_row("smtp")["password"])
    assert interface_config.get_smtp_config()["password"] == "s3cret"


def test_unreadable_smtp_password_is_empty_without_env_fallback(monkeypatch):
    monkeypatch.setenv("MAIL_PW", "env-password")
    with override_settings(SECRET_KEY=OLD, INTERFACE_ENCRYPTION_KEY=""):
        interface_config.set_smtp_config({"server": "smtp.progeo.com", "password": "s3cret"})

    with override_settings(SECRET_KEY=NEW, INTERFACE_ENCRYPTION_KEY=""):
        assert interface_config.get_smtp_config()["password"] == ""
        # A masked save keeps the unreadable value - nothing overwrites it.
        before = _row("smtp")["password"]
        interface_config.set_smtp_config({"server": "smtp.progeo.com", "password": "********"})
        assert _row("smtp")["password"] == before


def test_encrypt_stored_secrets_encrypts_plain_ones():
    SystemConfig.objects.using(f.DB).create(key="smtp", value={**interface_config.DEFAULT_SMTP, "password": "plain"})
    SystemConfig.objects.using(f.DB).create(key="matrix", value={"homeserver": "h", "access_token": ""})

    output = _call("encrypt_interface_secrets")
    assert _row("smtp")["password"] == "plain"
    assert "Dry run" in output

    output = _call("encrypt_interface_secrets", "--apply")
    assert config_secrets.is_encrypted(_row("smtp")["password"])
    assert interface_config.get_smtp_config()["password"] == "plain"
    assert "plain" not in output.replace("plain text", "")
    assert interface_config.encrypt_stored_secrets(apply=True) == {"encrypted": 0, "current": 1, "empty": 1}


# -- owners' SMTP configs ------------------------------------------------------

def test_import_owner_smtp_stores_the_passwords_encrypted(owner_file):
    output = _call("import_owner_smtp", str(owner_file))

    stored = _row(interface_config.OWNER_SMTP_KEY)
    assert set(stored) == {"progeo", "partner"}
    assert all(config_secrets.is_encrypted(values["password"]) for values in stored.values())
    assert "Pw-Main#1" not in json.dumps(stored) and "Pw-Partner#2" not in json.dumps(stored)
    assert "Pw-Main#1" not in output and "Pw-Partner#2" not in output

    progeo = interface_config.get_owner_smtp_config("progeo")
    assert progeo["password"] == "Pw-Main#1"
    assert progeo["server"] == "smtp.progeo.com"
    assert progeo["port"] == 587
    assert progeo["sender"] == "noreply@progeo.com"
    assert progeo["sender_name"] == "Testportal"
    assert progeo["company"] == "Testfirma GmbH"
    partner = interface_config.get_owner_smtp_config("partner")
    assert partner["port"] == 587 and partner["bcc"] == "partner@progeo.com"
    assert interface_config.get_owner_smtp_config("unknown") is None


def test_import_owner_smtp_dry_run_writes_nothing(owner_file):
    output = _call("import_owner_smtp", str(owner_file), "--dry-run")

    assert not SystemConfig.objects.using(f.DB).filter(key=interface_config.OWNER_SMTP_KEY).exists()
    assert "[dry run]" in output


def test_import_owner_smtp_again_updates_and_keeps_other_owners(owner_file):
    interface_config.set_owner_smtp_config("other", {"server": "s", "username": "x", "password": "keep"})
    _call("import_owner_smtp", str(owner_file))
    changed = [{**OWNERS[0], "PassWord": "Pw-New#3"}]
    owner_file.write_text(json.dumps(changed), encoding="utf-8")

    _call("import_owner_smtp", str(owner_file))

    configs = interface_config.owner_smtp_configs()
    assert configs["progeo"]["password"] == "Pw-New#3"
    assert configs["partner"]["password"] == "Pw-Partner#2"
    assert configs["other"]["password"] == "keep"


def test_owner_masked_password_never_follows_a_new_server():
    interface_config.set_owner_smtp_config("progeo", {"server": "a", "username": "u", "password": "pw"})

    interface_config.set_owner_smtp_config("progeo", {"server": "a", "username": "u", "password": "********"})
    assert interface_config.get_owner_smtp_config("progeo")["password"] == "pw"
    interface_config.set_owner_smtp_config("progeo", {"server": "b", "username": "u", "password": "********"})
    assert interface_config.get_owner_smtp_config("progeo")["password"] == ""


# -- key rotation --------------------------------------------------------------

@override_settings(SECRET_KEY=NEW, INTERFACE_ENCRYPTION_KEY="", TWO_FACTOR_ENCRYPTION_KEY="",
                   DEVICE_COMMAND_ENCRYPTION_KEY="", FLASHER_ENCRYPTION_KEY="")
def test_rotate_encryption_keys_re_encrypts_the_interface_secrets(monkeypatch):
    with override_settings(SECRET_KEY=OLD):
        interface_config.set_smtp_config({"server": "s", "password": "smtp-pw"})
        interface_config.set_owner_smtp_config("progeo", {"server": "s", "username": "u", "password": "owner-pw"})
    assert interface_config.get_smtp_config()["password"] == ""  # unreadable with the new key

    monkeypatch.setenv("ROTATE_OLD_SECRET_KEY", OLD)
    output = _call("rotate_encryption_keys", "--apply")

    assert interface_config.get_smtp_config()["password"] == "smtp-pw"
    assert interface_config.get_owner_smtp_config("progeo")["password"] == "owner-pw"
    assert "Interface secrets - rotated: 2" in output
    assert "smtp-pw" not in output and "owner-pw" not in output
