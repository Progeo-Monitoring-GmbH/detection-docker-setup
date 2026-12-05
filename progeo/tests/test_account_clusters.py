"""Customer accounts for the migration: clusters from the users and projects
(helper/account_clusters.py, build_account_clusters) and applying them
(apply_account_clusters: account, locations, customer admins)."""
import json
from io import StringIO

import pytest
from django.core.management import call_command
from django.core.management.base import CommandError
from django.utils import timezone

from progeo.helper import account_clusters
from progeo.tests import factories as f
from progeo.v1.models import CUSTOMER_ADMIN_PERMISSION, Account, ProgeoLocation


def _project(pid, kdname="", manager="", owner="progeo", name=None):
    return {"project_ID": str(pid), "project_name": name or f"Objekt {pid}", "project_kdname": kdname,
            "project_manager": manager, "owner": owner}


def _user(email, projects, rights="u", status="Usr", kind="user"):
    return {"kind": kind, "email": email, "legacy_rights": rights, "company": "",
            "access": [{"project_id": pid, "legacy_status": status} for pid in projects]}


LEGACY = [{"email": "chef@progeo.com", "name": "Musterchef", "rights": "a"}]


def test_build_splits_dfh_and_drops_small_clusters():
    projects = (
        [_project(1000 + i, kdname="DFH", manager="Dachbau Nord") for i in range(6)]
        + [_project(1100 + i, kdname="DFH", manager="Dachbau Sued") for i in range(3)]  # too small: rest of DFH
        + [_project(1200 + i, kdname="DFH") for i in range(4)]
        + [_project(1300 + i, kdname="DFH", manager="Musterchef") for i in range(2)]  # ProGeo staff: no group
        + [_project(2000 + i) for i in range(5)]
        + [_project(3000 + i) for i in range(4)]
        + [_project(4000 + i, owner="partnerlabel") for i in range(5)]
    )
    migration = {"users": [
        _user("boss@bau.kunde.progeo.com", [2000, 2001, 2002], rights="s"),
        _user("team@bau.kunde.progeo.com", [2003, 2004]),
        _user("test.user@bau.kunde.progeo.com", [2003], rights="s"),  # test login: no customer admin
        _user("klein@klein.kunde.progeo.com", [3000, 3001, 3002, 3003], status="SUsr"),
        _user("privat@gmail.com", [2000], rights="s"),
    ]}

    doc = account_clusters.build(migration, projects, LEGACY, min_projects=5)

    by_name = {cluster["name"]: cluster for cluster in doc["clusters"]}
    assert set(by_name) == {"DFH - Dachbau Nord", "DFH", "bau.kunde.progeo.com", "partnerlabel"}
    assert len(by_name["DFH - Dachbau Nord"]["projects"]) == 6
    assert len(by_name["DFH"]["projects"]) == 9  # Sued (3) + no manager (4) + staff manager (2)
    assert by_name["bau.kunde.progeo.com"]["superusers"] == ["boss@bau.kunde.progeo.com"]
    assert by_name["bau.kunde.progeo.com"]["projects"] == [2000, 2001, 2002, 2003, 2004]
    assert by_name["partnerlabel"]["signal"] == "company"
    # klein (4 projects) is below the minimum; the free-mail superuser has one project.
    assert doc["summary"]["superusers_without_cluster"] == ["klein@klein.kunde.progeo.com", "privat@gmail.com"]
    assert by_name["DFH"]["account_hash"] == account_clusters.account_hash(by_name["DFH"]["key"])


def test_is_test_address():
    assert account_clusters.is_test_address("test.user@bau.kunde.progeo.com")
    assert account_clusters.is_test_address("TEST@bau.kunde.progeo.com")
    assert not account_clusters.is_test_address("tester@bau.kunde.progeo.com")
    assert not account_clusters.is_test_address("st.superuser@bau.kunde.progeo.com")


def test_build_ignores_private_addresses_of_staff():
    legacy = [{"email": "musterchef@progeo.com", "name": "Musterchef", "rights": "a"}]
    migration = {"users": [{**_user("m.musterchef@gmail.com", [10, 11, 12, 13, 14], rights="s"),
                            "last_name": "Musterchef"}]}
    doc = account_clusters.build(migration, [_project(p) for p in range(10, 15)], legacy, min_projects=5)
    assert doc["clusters"] == []


def _clusters_file(tmp_path, clusters):
    path = tmp_path / "account_clusters.json"
    path.write_text(json.dumps({"version": account_clusters.FORMAT_VERSION, "clusters": clusters}), encoding="utf-8")
    return path


def test_apply_creates_account_moves_locations_and_makes_customer_admins(tmp_path):
    base = 820000 + int(timezone.now().timestamp()) % 9999
    source, other = f.make_account(), f.make_account()
    moving = f.make_location(source, project_id=base)
    foreign = f.make_location(other, project_id=base + 1)
    boss = f.make_user(email=f"{f.unique('boss')}@bau.kunde.progeo.com")
    staff = f.make_user(email=f"{f.unique('staff')}@bau.kunde.progeo.com", staff=True)
    key = f"domain:{f.unique('bau')}"
    path = _clusters_file(tmp_path, [
        {"key": key, "name": "Bau GmbH", "projects": [base, base + 1, base + 2],
         "superusers": [boss.email, staff.email, "fehlt@bau.kunde.progeo.com"]},
        {"key": f"{key}-aus", "name": "Abgewählt", "apply": False, "projects": [base], "superusers": []},
    ])

    out = StringIO()
    call_command("apply_account_clusters", str(path), "--from-account", str(source.pk), "--dry-run", stdout=out)
    assert not Account.objects.using(f.DB).filter(raw_hash=account_clusters.account_hash(key)).exists()
    assert ProgeoLocation.objects.using(f.DB).get(pk=moving.pk).account_id == source.pk
    assert "[dry run] 1 accounts created, 1 locations moved, 1 customer admins." in out.getvalue()

    out = StringIO()
    call_command("apply_account_clusters", str(path), "--from-account", str(source.pk), stdout=out)
    account = Account.objects.using(f.DB).get(raw_hash=account_clusters.account_hash(key))
    assert account.name == "Bau GmbH"
    assert ProgeoLocation.objects.using(f.DB).get(pk=moving.pk).account_id == account.pk
    assert ProgeoLocation.objects.using(f.DB).get(pk=foreign.pk).account_id == other.pk
    assert list(account.users.values_list("pk", flat=True)) == [boss.pk]
    boss = type(boss).objects.using(f.DB).get(pk=boss.pk)  # fresh permission cache
    assert boss.has_perm(f"progeo.{CUSTOMER_ADMIN_PERMISSION}")
    text = out.getvalue()
    assert f"{base + 1} (account {other.pk})" in text and f"no location for projects: [{base + 2}]" in text
    assert "fehlt@bau.kunde.progeo.com" in text and f"staff, no customer admin: {staff.email}" in text
    assert "skip Abgewählt" in text

    # Again: the same account, nothing more to move.
    out = StringIO()
    call_command("apply_account_clusters", str(path), "--from-account", str(source.pk), stdout=out)
    assert Account.objects.using(f.DB).filter(raw_hash=account_clusters.account_hash(key)).count() == 1
    assert "0 accounts created, 0 locations moved" in out.getvalue()


def test_apply_refuses_foreign_files(tmp_path):
    path = tmp_path / "x.json"
    path.write_text("[]", encoding="utf-8")
    with pytest.raises(CommandError, match="not an account_clusters"):
        call_command("apply_account_clusters", str(path), stdout=StringIO())
