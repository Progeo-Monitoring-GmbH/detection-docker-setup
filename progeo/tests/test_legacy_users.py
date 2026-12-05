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
from progeo.v1.models import MigrationInvite, ProgeoAccess, UserProfile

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
        _rel("nur-mail@kunde.progeo.com", 4711, status="Mail", EAlarm=1, SAlarm=1),
        _rel("geloescht@kunde.progeo.com", 9999),  # contact without a known project
        _rel("ehemalig@progeo.com", 4711, status="Usr"),  # ProGeo address without a login row
    ]

    doc = legacy_users.build(users, relations, PROJECTS, now=NOW)

    assert [(user["email"], user["kind"], user["invite"]) for user in doc["users"]] == [
        ("erika@kunde.progeo.com", "user", True), ("nur-mail@kunde.progeo.com", "contact", False)]
    erika, contact = doc["users"]
    assert erika["mobile"] == "+49151000111" and erika["language"] == "en"
    # Contacts have no mobile number: mail only.
    assert contact["access"] == [
        {"project_id": 4711, "transport": 1, "type": 1, "legacy_status": "Mail", "confirmed": True}]
    assert erika["access"] == [
        {"project_id": 4711, "transport": 1, "type": 7, "legacy_status": "Usr", "confirmed": True},
        {"project_id": 4712, "transport": 3, "type": 1, "legacy_status": "SUsr", "confirmed": False},
    ]
    reasons = {row["email"]: row["reason"] for row in doc["skipped"]}
    assert reasons == {"chef@progeo.com": "progeo_address", "admin@kunde.progeo.com": "legacy_admin",
                       "offen@kunde.progeo.com": "unconfirmed", "leer@kunde.progeo.com": "no_projects",
                       "info#kunde.progeo.com": "invalid_email", "geloescht@kunde.progeo.com": "contact_no_projects",
                       "ehemalig@progeo.com": "contact_progeo_address"}
    assert doc["stats"]["relations_unknown_project"] == 2
    assert (doc["stats"]["users"], doc["stats"]["contacts"], doc["stats"]["projects"]) == (1, 1, 2)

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
    relations = [_rel(user["email"], 4711) for user in users] + [_rel("kontakt@kunde.progeo.com", 4711, status="Mail")]
    logins = legacy_users.read_logins([
        {"user_id": "1", "zeit": str(int(datetime(2025, 1, 2, tzinfo=UTC).timestamp()))},
        {"email": "alt@kunde.progeo.com", "date": "2022-06-30 10:00:00"},
        {"user_id": "1", "zeit": "1000"},  # older login of user 1 - the latest wins
    ], users)
    since = legacy_users.months_before(NOW, 36)
    assert since == datetime(2023, 12, 5, 12, 0, tzinfo=UTC)

    doc = legacy_users.build(users, relations, PROJECTS, logins=logins, since=since, now=NOW)

    # Contacts never had a login - the filter leaves them in.
    assert [user["email"] for user in doc["users"]] == ["neu@kunde.progeo.com", "kontakt@kunde.progeo.com"]
    assert {row["email"] for row in doc["skipped"] if row["reason"] == "no_recent_login"} == {
        "alt@kunde.progeo.com", "nie@kunde.progeo.com"}
    with pytest.raises(ValueError):
        legacy_users.read_logins([{"name": "x"}], users)


def test_read_logins_from_the_activity_log():
    """bad_usrlog: one row per action, "id" numbers the log row (never a user)."""
    users = [_user(1, "erika@kunde.progeo.com"), _user(2, "max@kunde.progeo.com")]
    rows = [
        {"id": "1", "name": "Muster", "email": "", "logtime": "2026-11-30 10:00:00", "activity": "login"},
        {"id": "2", "name": "Muster", "email": "Erika@Kunde.progeo.com", "logtime": "2024-03-01 08:00:00",
         "activity": "login"},
        {"id": "3", "name": "Muster", "email": "erika@kunde.progeo.com", "logtime": "2026-11-01 09:00:00",
         "activity": "logout"},
        {"id": "4", "name": "", "email": "max@kunde.progeo.com", "logtime": "2026-11-02 09:00:00",
         "activity": "unzul. Anmeldevers."},
        {"id": "5", "name": "", "email": "progeo@progeo.com", "logtime": "2026-11-03 09:00:00",
         "activity": "neues System"},
    ]
    assert legacy_users.read_logins(rows, users) == {
        "erika@kunde.progeo.com": datetime(2024, 3, 1, 8, 0, tzinfo=UTC)}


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
    contact_email = f"{f.unique('kontakt')}@kunde.progeo.com"
    doc = {"version": legacy_users.FORMAT_VERSION, "users": [{
        "kind": "user", "invite": True, "legacy_id": 77, "email": email, "first_name": "Erika",
        "last_name": "Muster", "language": "nl", "mobile": "+49151000222",
        "access": [{"project_id": project_id, "transport": 3, "type": 3},
                   {"project_id": 999998, "transport": 1, "type": 1}],
    }, {
        "kind": "contact", "invite": False, "legacy_id": None, "email": contact_email,
        "access": [{"project_id": project_id, "transport": 1, "type": 1}],
    }]}
    path = tmp_path / "migration.json"
    path.write_text(json.dumps(doc), encoding="utf-8")
    project_list = tmp_path / "projects.csv"

    out = StringIO()
    call_command("import_users", str(path), "--dry-run", "--invite", "--project-list", str(project_list),
                 stdout=out)
    assert not User.objects.using(f.DB).filter(email=email).exists()
    assert "[dry run] 1 users would be queued" in out.getvalue()
    assert f"[dry run] Projects with new access (1): {project_id}" in out.getvalue()
    assert project_list.read_text(encoding="utf-8").splitlines() == [
        "project_id;status;new_access;had_access", f"{project_id};found;2;0", "999998;unknown;0;0"]

    out = StringIO()
    call_command("import_users", str(path), "--invite", stdout=out)
    user = User.objects.using(f.DB).get(email=email)
    rule = ProgeoAccess.objects.using(f.DB).get(location=location, user_id=user.pk)
    assert (rule.transport, rule.type) == (3, 3)
    profile = UserProfile.objects.using(f.DB).get(user_id=user.pk)
    assert (profile.mobile, profile.language) == ("+49151000222", "nl")
    assert "user 77: new" in out.getvalue() and "Unknown project numbers: [999998]" in out.getvalue()
    # The contact gets its user and access, but no info mail.
    contact = User.objects.using(f.DB).get(email=contact_email)
    assert not contact.has_usable_password()
    assert ProgeoAccess.objects.using(f.DB).filter(location=location, user_id=contact.pk).exists()
    assert set(MigrationInvite.objects.using(f.DB).filter(user_id__in=[user.pk, contact.pk])
               .values_list("user_id", flat=True)) == {user.pk}
    assert "1 new users are not invited" in out.getvalue()

    # Again: nothing doubled, settings changed in the meantime are kept.
    rule.transport = 1
    rule.save(using=f.DB)
    out = StringIO()
    call_command("import_users", str(path), stdout=out)
    assert ProgeoAccess.objects.using(f.DB).get(location=location, user_id=user.pk).transport == 1
    assert f"Projects with access already there (1): {project_id}" in out.getvalue()


def test_invite_reaches_users_of_an_earlier_run(tmp_path):
    """First run without --invite (or interrupted), second with it: the users
    created the first time are queued too - the contacts still are not."""
    project_id = 830000 + int(timezone.now().timestamp()) % 9999
    f.make_location(f.make_account(), project_id=project_id)
    email, contact_email = f"{f.unique('erst')}@kunde.progeo.com", f"{f.unique('kon')}@kunde.progeo.com"
    access = [{"project_id": project_id, "transport": 1, "type": 1}]
    path = tmp_path / "migration.json"
    path.write_text(json.dumps({"version": legacy_users.FORMAT_VERSION, "users": [
        {"kind": "user", "invite": True, "email": email, "access": access},
        {"kind": "contact", "invite": False, "email": contact_email, "access": access},
    ]}), encoding="utf-8")

    call_command("import_users", str(path), stdout=StringIO())
    assert not MigrationInvite.objects.using(f.DB).filter(user__email__in=[email, contact_email]).exists()

    out = StringIO()
    call_command("import_users", str(path), "--invite", stdout=out)
    assert list(MigrationInvite.objects.using(f.DB).filter(user__email__in=[email, contact_email])
                .values_list("user__email", flat=True)) == [email]
    assert "0 users created, 2 existing updated" in out.getvalue()


def test_bulk_grant_visits_each_database_once():
    """Many users at once: the existing rows of a database are read in one
    query for all of them, not one exists() per user and location."""
    from django.db import connections
    from django.test.utils import CaptureQueriesContext

    from progeo.helper.user_provisioning import grant_project_access_bulk

    base = 810000 + int(timezone.now().timestamp()) % 9999
    account = f.make_account()
    first, second = f.make_location(account, project_id=base), f.make_location(account, project_id=base + 1)
    users = [f.make_user(email=f"{f.unique('bulk')}@kunde.progeo.com") for _ in range(6)]
    member = f.make_user(email=f"{f.unique('member')}@kunde.progeo.com", accounts=[account])
    ProgeoAccess.objects.using(f.DB).create(location=first, user_id=users[0].pk, transport=1, type=1)

    entries = [(user, [base, base + 1, 999997], {base: (3, 3)}) for user in users]
    entries += [(users[1], [base], None), (member, [base], None)]  # twice in one run; a member
    with CaptureQueriesContext(connections[f.DB]) as queries:
        results = grant_project_access_bulk(entries)
    reads = [q["sql"] for q in queries.captured_queries
             if "progeo_progeoaccess" in q["sql"] and q["sql"].lstrip().upper().startswith("SELECT")
             and '"location_id" IN' in q["sql"]]
    assert len(reads) == 1  # one database here (split off) - one read for all users

    assert results[0] == {"granted": [base + 1], "existing": [base], "missing": [999997]}
    assert results[1] == {"granted": [base, base + 1], "existing": [], "missing": [999997]}
    assert results[6] == {"granted": [], "existing": [base], "missing": []}
    assert results[7] == {"granted": [], "existing": [base], "missing": []}
    assert ProgeoAccess.objects.using(f.DB).filter(location=first, user_id=users[1].pk).count() == 1
    rule = ProgeoAccess.objects.using(f.DB).get(location=first, user_id=users[2].pk)
    assert (rule.transport, rule.type) == (3, 3)
    assert not ProgeoAccess.objects.using(f.DB).filter(user_id=member.pk).exists()
    assert ProgeoAccess.objects.using(f.DB).filter(location=second, user_id__in=[u.pk for u in users]).count() == 6


def test_grant_releases_every_project_connection(monkeypatch):
    """Hundreds of project databases: the import closes each one after use
    instead of keeping a connection per project ("too many clients")."""
    from progeo.helper import project_dbs
    from progeo.helper.user_provisioning import provision_user

    project_id = 840000 + int(timezone.now().timestamp()) % 9999
    location = f.make_location(f.make_account(), project_id=project_id)
    released = []
    monkeypatch.setattr(project_dbs, "release_connection", released.append)

    provision_user(f"{f.unique('conn')}@kunde.progeo.com", project_ids=[project_id])

    assert project_dbs.location_db(location, location.account) in released


def test_import_users_refuses_foreign_json(tmp_path):
    path = tmp_path / "other.json"
    path.write_text(json.dumps([{"email": "x"}]), encoding="utf-8")
    with pytest.raises(CommandError, match=r"not a migration.json"):
        call_command("import_users", str(path), stdout=StringIO())
