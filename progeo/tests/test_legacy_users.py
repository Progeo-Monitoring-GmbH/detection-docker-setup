"""Migration of the old platform's users: migration.json from the bad_*.php
exports (helper/legacy_users.py, build_migration_json) and its import
(import_users *.json, helper/user_provisioning.py)."""
import json
from datetime import UTC, datetime
from io import StringIO

import pytest
from django.contrib.auth.models import User
from django.core.management import call_command
from django.core.management.base import CommandError
from django.utils import timezone

from progeo.helper import legacy_users
from progeo.tests import factories as f
from progeo.v1.models import ProgeoAccess, UserProfile

NOW = datetime(2026, 12, 5, 12, 0, tzinfo=UTC)


def _user(uid, email, rights="u", confirm="yes", **extra):
    return {"id": str(uid), "name": "Muster", "vname": "Erika", "email": email, "mobil": "", "rights": rights,
            "confirm": confirm, "Lang": "DE", "owner": "progeo", "cmp": "", **extra}


def _rel(email, project, status="Usr", conf="y", **flags):
    row = {"email": email, "project_id": str(project), "status": status, "conf": conf,
           "EAlarm": "0", "EPost": "0", "ETO": "0", "SAlarm": "0", "STO": "0"}
    row.update({key: str(value) for key, value in flags.items()})
    return row


PROJECTS = [{"project_ID": "4711"}, {"project_ID": "4712"}]


def test_build_picks_customers_with_projects():
    users = [
        _user(1, "erika@kunde.progeo.com", mobil="+49-151 000/111", Lang="FR"),
        _user(2, "chef@progeo.com", rights="s"),
        _user(3, "admin@kunde.progeo.com", rights="a"),
        _user(4, "offen@kunde.progeo.com", confirm="no"),
        _user(5, "leer@kunde.progeo.com"),
        _user(6, "info#kunde.progeo.com"),
    ]
    relations = [
        _rel("Erika@Kunde.progeo.com\r", 4711, EAlarm=1, ETO=1, EPost=1),
        _rel("erika@kunde.progeo.com", 4712, status="SUsr", conf="0", EAlarm=1, SAlarm=1),
        _rel("erika@kunde.progeo.com", 9999),  # no such project
        _rel("erika@kunde.progeo.com", 4711, status="Admin"),
        _rel("chef@progeo.com", 4711, status="Admin"),
        _rel("nur-mail@kunde.progeo.com", 4711, status="Mail"),
    ]

    doc = legacy_users.build(users, relations, PROJECTS, now=NOW)

    assert [user["email"] for user in doc["users"]] == ["erika@kunde.progeo.com"]
    erika = doc["users"][0]
    assert erika["mobile"] == "+49151000111" and erika["language"] == "en"
    assert erika["access"] == [
        {"project_id": 4711, "transport": 1, "type": 7, "legacy_status": "Usr", "confirmed": True},
        {"project_id": 4712, "transport": 3, "type": 1, "legacy_status": "SUsr", "confirmed": False},
    ]
    reasons = {row["email"]: row["reason"] for row in doc["skipped"]}
    assert reasons == {"chef@progeo.com": "progeo_address", "admin@kunde.progeo.com": "legacy_admin",
                       "offen@kunde.progeo.com": "unconfirmed", "leer@kunde.progeo.com": "no_projects",
                       "info#kunde.progeo.com": "invalid_email"}
    assert doc["contacts"] == [{"email": "nur-mail@kunde.progeo.com", "states": {"Mail": 1}, "projects": [4711]}]
    assert doc["stats"]["relations_unknown_project"] == 1

    only_confirmed = legacy_users.build(users, relations, PROJECTS, confirmed_only=True, now=NOW)
    assert [a["project_id"] for a in only_confirmed["users"][0]["access"]] == [4711]


def test_notification_bits():
    assert legacy_users.notification_bits(_rel("x", 1), True) == (0, 0, False)
    # SMS for alarms, mail for timeouts: one rule sends both channels for both.
    assert legacy_users.notification_bits(_rel("x", 1, SAlarm=1, ETO=1), True) == (3, 3, True)
    # No mobile number: the SMS flags go.
    assert legacy_users.notification_bits(_rel("x", 1, SAlarm=1, STO=1), False) == (0, 0, False)


def test_login_filter_keeps_recent_users_only():
    users = [_user(1, "neu@kunde.progeo.com"), _user(2, "alt@kunde.progeo.com"), _user(3, "nie@kunde.progeo.com")]
    relations = [_rel(user["email"], 4711) for user in users]
    logins = legacy_users.read_logins([
        {"user_id": "1", "zeit": str(int(datetime(2025, 1, 2, tzinfo=UTC).timestamp()))},
        {"email": "alt@kunde.progeo.com", "date": "2022-06-30 10:00:00"},
        {"user_id": "1", "zeit": "1000"},  # older login of user 1 - the latest wins
    ], users)
    since = legacy_users.months_before(NOW, 36)
    assert since == datetime(2023, 12, 5, 12, 0, tzinfo=UTC)

    doc = legacy_users.build(users, relations, PROJECTS, logins=logins, since=since, now=NOW)

    assert [user["email"] for user in doc["users"]] == ["neu@kunde.progeo.com"]
    assert {row["email"] for row in doc["skipped"] if row["reason"] == "no_recent_login"} == {
        "alt@kunde.progeo.com", "nie@kunde.progeo.com"}
    with pytest.raises(ValueError):
        legacy_users.read_logins([{"name": "x"}], users)


def test_months_before_clamps_the_day():
    assert legacy_users.months_before(datetime(2026, 5, 31), 3) == datetime(2026, 2, 28)


def test_build_command_needs_the_login_log(tmp_path):
    users = [_user(1, "erika@kunde.progeo.com")]
    for name, rows in (("bad_user", users), ("bad_reluser", [_rel("erika@kunde.progeo.com", 4711)]),
                       ("bad_projects", PROJECTS)):
        (tmp_path / f"{name}.php.json").write_text(json.dumps(rows), encoding="utf-8")
    (tmp_path / "bad_usrlog.php.json").write_text(json.dumps(users), encoding="utf-8")

    with pytest.raises(CommandError, match="--logins"):
        call_command("build_migration_json", "--dir", str(tmp_path), stdout=StringIO())
    with pytest.raises(CommandError, match="user table again"):
        call_command("build_migration_json", "--dir", str(tmp_path), "--logins",
                     str(tmp_path / "bad_usrlog.php.json"), stdout=StringIO())

    call_command("build_migration_json", "--dir", str(tmp_path), "--no-login-filter", stdout=StringIO())
    doc = json.loads((tmp_path / "migration.json").read_text(encoding="utf-8"))
    assert doc["version"] == legacy_users.FORMAT_VERSION and len(doc["users"]) == 1


def test_import_users_runs_migration_json(tmp_path):
    project_id = 850000 + int(timezone.now().timestamp()) % 9999
    location = f.make_location(f.make_account(), project_id=project_id)
    email = f"{f.unique('mig')}@kunde.progeo.com"
    doc = {"version": legacy_users.FORMAT_VERSION, "users": [{
        "legacy_id": 77, "email": email, "first_name": "Erika", "last_name": "Muster", "language": "nl",
        "mobile": "+49151000222",
        "access": [{"project_id": project_id, "transport": 3, "type": 3},
                   {"project_id": 999998, "transport": 1, "type": 1}],
    }]}
    path = tmp_path / "migration.json"
    path.write_text(json.dumps(doc), encoding="utf-8")

    out = StringIO()
    call_command("import_users", str(path), "--dry-run", stdout=out)
    assert not User.objects.using(f.DB).filter(email=email).exists()

    out = StringIO()
    call_command("import_users", str(path), stdout=out)
    user = User.objects.using(f.DB).get(email=email)
    rule = ProgeoAccess.objects.using(f.DB).get(location=location, user_id=user.pk)
    assert (rule.transport, rule.type) == (3, 3)
    profile = UserProfile.objects.using(f.DB).get(user_id=user.pk)
    assert (profile.mobile, profile.language) == ("+49151000222", "nl")
    assert "user 77: new" in out.getvalue() and "Unknown project numbers: [999998]" in out.getvalue()

    # Again: nothing doubled, settings changed in the meantime are kept.
    rule.transport = 1
    rule.save(using=f.DB)
    call_command("import_users", str(path), stdout=StringIO())
    assert ProgeoAccess.objects.using(f.DB).get(location=location, user_id=user.pk).transport == 1


def test_import_users_refuses_foreign_json(tmp_path):
    path = tmp_path / "other.json"
    path.write_text(json.dumps([{"email": "x"}]), encoding="utf-8")
    with pytest.raises(CommandError, match=r"not a migration.json"):
        call_command("import_users", str(path), stdout=StringIO())
