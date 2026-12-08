"""The audit log of the password manager (progeo/vault/audit.py,
docs/specs/password_manager.md "Audit-Log"): complete, append-only - in the
model, in the database - and chained, so that a change, a removed or a
reordered entry is found."""

import io
import itertools
import uuid

import pytest
from django.core.management import CommandError, call_command
from django.db import DatabaseError, connection, transaction
from django.test import override_settings

from progeo.vault import audit
from progeo.vault.models import AppendOnly, VaultAudit
from progeo.vault.tests import helpers as h
from progeo.vault.tests.reference_client import Client

pytestmark = pytest.mark.django_db

Action = VaultAudit.Action
TABLE = VaultAudit._meta.db_table


def entries():
    return list(VaultAudit.objects.using(h.DB).order_by("id"))


@pytest.fixture
def history():
    """A few real entries: two users, a shared vault, an item read."""
    alice, bob = h.client(), h.client()
    vault = h.shared_vault(alice, (bob, "reader"))
    item = alice.create_item(vault, {"name": "x"}, {"password": "y"})
    bob.item(item)
    return alice, bob, vault, item


def without_the_trigger(sql, params=()):
    """What someone with the database's owner password could do: switch the
    table's protection off and change it. (Rolled back with the test.)"""
    with connection.cursor() as cursor:
        cursor.execute(f"ALTER TABLE {TABLE} DISABLE TRIGGER vault_audit_append_only")
        cursor.execute(sql, params)
        cursor.execute(f"ALTER TABLE {TABLE} ENABLE TRIGGER vault_audit_append_only")


# ============================================================================== what is written


def test_who_did_what_to_whom(history):
    alice, bob, vault, item = history
    log = [(entry.action, entry.user_id, str(entry.vault_id or ""), str(entry.item_id or ""), entry.target_user_id)
           for entry in entries()]
    personal = {client.user.pk: client.personal_vault() for client in (alice, bob)}
    assert log == [
        (Action.KEYS_ENROLLED, alice.user.pk, "", "", None),
        (Action.VAULT_CREATED, alice.user.pk, personal[alice.user.pk], "", None),
        (Action.UNLOCKED, alice.user.pk, "", "", None),
        (Action.KEYS_ENROLLED, bob.user.pk, "", "", None),
        (Action.VAULT_CREATED, bob.user.pk, personal[bob.user.pk], "", None),
        (Action.UNLOCKED, bob.user.pk, "", "", None),
        (Action.VAULT_CREATED, alice.user.pk, vault, "", None),
        (Action.MEMBER_ADDED, alice.user.pk, vault, "", bob.user.pk),
        (Action.ITEM_CREATED, alice.user.pk, vault, item, None),
        (Action.ITEM_SECRET_READ, bob.user.pk, vault, item, None),
    ]
    last = entries()[-1]
    assert (last.username, last.ip, last.detail) == (bob.user.username, "127.0.0.1", {"version": 1})


def test_an_entry_outlives_user_vault_and_item(history):
    alice, bob, vault, item = history
    assert alice.call("delete", f"vaults/{vault}/").status_code == 200
    bob_id, bob_name = bob.user.pk, bob.user.username
    bob.user.delete()
    kept = VaultAudit.objects.using(h.DB).get(action=Action.ITEM_SECRET_READ)
    assert (kept.user_id, kept.username, str(kept.vault_id), str(kept.item_id)) == (bob_id, bob_name, vault, item)
    assert audit.verify().ok


def test_a_refused_change_leaves_no_entry_of_a_change(history):
    """The entry is written in the transaction of what it records."""
    alice, bob, vault, item = history
    before = len(entries())
    assert bob.update_item(item, {"name": "x"}, {"password": "z"}).status_code == 403
    assert alice.call("post", f"vaults/{vault}/rotate/", {"key_version": 9}).status_code == 400
    new = entries()[before:]
    # Bob's read (his client fetched the item first) and the refusal - no change.
    assert [entry.action for entry in new] == [Action.ITEM_SECRET_READ, Action.DENIED]
    assert new[1].detail == {"code": "role_required", "method": "PUT", "view": "ItemView"}


# ============================================================================== append-only


def test_the_model_only_appends(history):
    entry = entries()[0]
    entry.username = "someone else"
    with pytest.raises(AppendOnly):
        entry.save()
    with pytest.raises(AppendOnly):
        entry.delete()
    with pytest.raises(AppendOnly):
        VaultAudit.objects.using(h.DB).filter(pk=entry.pk).update(username="someone else")
    with pytest.raises(AppendOnly):
        VaultAudit.objects.using(h.DB).all().delete()
    assert VaultAudit.objects.using(h.DB).get(pk=entry.pk).username != "someone else"


@pytest.mark.parametrize("sql", [
    f"UPDATE {TABLE} SET username = 'someone else'",
    f"UPDATE {TABLE} SET detail = '{{}}' WHERE action = 'item_secret_read'",
    f"DELETE FROM {TABLE}",
    f"DELETE FROM {TABLE} WHERE action = 'unlock_failed'",
])
def test_the_table_itself_refuses_changes(history, sql):
    """Raw SQL, a shell, another program: the database says no (migration 0002)."""
    Client(history[0].user, "wrong").unlock()
    count = len(entries())
    with pytest.raises(DatabaseError, match="append-only"), transaction.atomic(), connection.cursor() as cursor:
        cursor.execute(sql)
    assert len(entries()) == count
    assert audit.verify().ok


# ============================================================================== the chain


def test_the_chain_links_every_entry_to_the_one_before(history):
    log = entries()
    assert log[0].prev_hash == audit.GENESIS
    for previous, entry in itertools.pairwise(log):
        assert entry.prev_hash == previous.entry_hash
    assert len({entry.entry_hash for entry in log}) == len(log)
    result = audit.verify()
    assert (result.ok, result.entries, result.broken_at, result.head) == (True, len(log), None, log[-1].entry_hash)


@pytest.mark.parametrize("change", [
    "UPDATE {table} SET user_id = user_id + 1 WHERE id = %s",
    "UPDATE {table} SET username = 'someone else' WHERE id = %s",
    "UPDATE {table} SET action = 'vault_deleted' WHERE id = %s",
    "UPDATE {table} SET detail = '{{\"role\": \"manager\"}}' WHERE id = %s",
    "UPDATE {table} SET target_user_id = 1 WHERE id = %s",
    "UPDATE {table} SET ip = '10.0.0.1' WHERE id = %s",
    "UPDATE {table} SET ts = ts - 86400 WHERE id = %s",
    "UPDATE {table} SET vault_id = '7d0b5a2e-3c1f-4e6a-9b8d-2f4a6c8e0b1d' WHERE id = %s",
])
def test_a_changed_entry_breaks_the_chain(history, change):
    target = entries()[7]  # member_added
    without_the_trigger(change.format(table=TABLE), [target.pk])
    result = audit.verify()
    assert (result.ok, result.broken_at) == (False, target.pk)
    assert "changed" in result.reason and result.entries == 8


def test_a_removed_entry_breaks_the_chain(history):
    log = entries()
    without_the_trigger(f"DELETE FROM {TABLE} WHERE id = %s", [log[-1 - 1].pk])
    result = audit.verify()
    assert (result.ok, result.broken_at) == (False, log[-1].pk)
    assert "removed or reordered" in result.reason


def test_an_entry_slipped_in_breaks_the_chain(history):
    """Without the key nobody makes an entry that fits - not even with every
    other value copied from a real one."""
    log = entries()
    without_the_trigger(
        f"INSERT INTO {TABLE} (created_at, user_id, username, action, detail, ip, ts, key_id, prev_hash, entry_hash) "
        "VALUES (now(), %s, 'alice', 'item_secret_read', '{}', '', %s, %s, %s, %s)",
        [log[0].user_id, log[-1].ts, log[-1].key_id, log[-1].entry_hash, "f" * 64])
    result = audit.verify()
    assert result.ok is False and "changed" in result.reason


def test_the_hash_needs_the_key(history):
    """A chain recomputed by someone who has the table but not the key fails."""
    with override_settings(VAULT_AUDIT_KEY="another key"):
        result = audit.verify()
    assert (result.ok, result.broken_at) == (False, entries()[0].pk)
    assert "key" in result.reason


def test_after_a_key_change_the_old_entries_verify_with_the_old_key(history):
    count = len(entries())
    with override_settings(VAULT_AUDIT_KEY="the new audit key"):
        audit.record(Action.LOCKED, user=history[0].user, sessions=1)
        assert audit.verify().ok is False
        from django.conf import settings

        result = audit.verify(old_secrets=[settings.SECRET_KEY])
        assert (result.ok, result.entries) == (True, count + 1)
    assert len({entry.key_id for entry in entries()}) == 2


def test_the_own_key_wins_over_the_secret_key():
    with override_settings(VAULT_AUDIT_KEY=""):
        from_secret_key = audit.chain_key()
    with override_settings(VAULT_AUDIT_KEY="own"):
        assert audit.chain_key() != from_secret_key
        assert audit.key_id(audit.chain_key()) != audit.key_id(from_secret_key)


def test_ids_are_hashed_in_one_spelling():
    vault = uuid.uuid4()
    audit.record(Action.VAULT_CREATED, vault_id=str(vault).upper(), item_id=vault)
    assert audit.verify().ok


# ============================================================================== verifying


def test_the_command_verifies_the_chain(history, tmp_path):
    out = io.StringIO()
    call_command("vault_audit_verify", stdout=out)
    assert f"Audit log intact: {len(entries())} entries, head {entries()[-1].entry_hash}" in out.getvalue()

    target = entries()[3]
    without_the_trigger(f"UPDATE {TABLE} SET username = 'someone else' WHERE id = %s", [target.pk])
    with pytest.raises(CommandError, match=f"broken at entry {target.pk}"):
        call_command("vault_audit_verify", stdout=io.StringIO())


def test_the_command_takes_old_keys_from_a_file(history, tmp_path):
    from django.conf import settings

    old_keys = tmp_path / "old_keys.txt"
    old_keys.write_text(f"\nnot this one\n{settings.SECRET_KEY}\n", encoding="utf-8")
    with override_settings(VAULT_AUDIT_KEY="the new audit key"):
        with pytest.raises(CommandError, match="key"):
            call_command("vault_audit_verify", stdout=io.StringIO())
        out = io.StringIO()
        call_command("vault_audit_verify", old_keys_file=str(old_keys), stdout=out)
        assert "Audit log intact" in out.getvalue()
        with pytest.raises(CommandError, match="--old-keys-file"):
            call_command("vault_audit_verify", old_keys_file=str(tmp_path / "missing.txt"))


# ============================================================================== reading it


@pytest.fixture
def admin():
    return Client(h.member(h.ADMIN), "no vault of their own")


def test_the_administrator_reads_and_verifies_the_log(history, admin):
    _alice, bob, vault, item = history
    answer = admin.ok("get", "admin/audit/")
    assert [entry["action"] for entry in answer["entries"]][:2] == [Action.ITEM_SECRET_READ, Action.ITEM_CREATED]
    assert answer["next_before"] is None and len(answer["entries"]) == 10
    assert answer["entries"][0] == {
        "id": entries()[-1].pk, "time": entries()[-1].ts, "user_id": bob.user.pk, "username": bob.user.username,
        "action": "item_secret_read", "vault_id": vault, "item_id": item, "target_user_id": None,
        "detail": {"version": 1}, "ip": "127.0.0.1"}
    # Filters and pages.
    assert len(admin.ok("get", f"admin/audit/?user={bob.user.pk}")["entries"]) == 4
    assert len(admin.ok("get", f"admin/audit/?vault={vault}")["entries"]) == 4
    assert len(admin.ok("get", "admin/audit/?action=unlocked")["entries"]) == 2
    page = admin.ok("get", "admin/audit/?limit=3")
    assert len(page["entries"]) == 3 and page["next_before"] == page["entries"][-1]["id"]
    older = admin.ok("get", f"admin/audit/?limit=3&before={page['next_before']}")
    assert older["entries"][0]["id"] < page["entries"][-1]["id"]
    for wrong in ("?limit=x", "?before=x", "?user=x", "?vault=x"):
        assert admin.call("get", f"admin/audit/{wrong}").status_code == 400

    verified = admin.ok("get", "admin/audit/verify/")
    assert verified == {"ok": True, "entries": 10, "broken_at": None, "reason": "", "head": entries()[-1].entry_hash}
    without_the_trigger(f"UPDATE {TABLE} SET username = 'x' WHERE id = %s", [entries()[2].pk])
    verified = admin.ok("get", "admin/audit/verify/")
    assert (verified["ok"], verified["broken_at"]) == (False, entries()[2].pk)


def test_a_vaults_log_is_for_its_managers(history):
    alice, bob, vault, _item = history
    answer = alice.ok("get", f"vaults/{vault}/audit/")
    assert [entry["action"] for entry in answer["entries"]] == [
        Action.ITEM_SECRET_READ, Action.ITEM_CREATED, Action.MEMBER_ADDED, Action.VAULT_CREATED]
    assert all(entry["vault_id"] == vault for entry in answer["entries"])
    response = bob.call("get", f"vaults/{vault}/audit/")
    assert (response.status_code, response.json()["code"]) == (403, "role_required")
    assert alice.call("get", "admin/audit/").status_code == 403
