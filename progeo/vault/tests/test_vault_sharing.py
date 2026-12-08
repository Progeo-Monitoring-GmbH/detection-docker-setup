"""Vaults and their levels of access (progeo/vault/vaults.py,
docs/specs/password_manager.md "Tresore und Freigaben"): who sees a vault,
what each role may do, how a vault key gets to a member and is taken away
again - rotation - and what an administrator can and cannot do."""

import os
import uuid

import pytest
from django.contrib.auth.models import User

from progeo.tests import factories as f
from progeo.vault import protocol
from progeo.vault.models import Vault, VaultAudit, VaultItem, VaultMember
from progeo.vault.protocol import b64u
from progeo.vault.tests import helpers as h
from progeo.vault.tests.reference_client import Client, Refused, seal

pytestmark = pytest.mark.django_db

Action = VaultAudit.Action
META = {"name": "Router Baustelle Nord", "username": "admin", "urls": ["https://router.example.com/login"]}
SECRET = {"password": "Sehr-geheimes-Router-Passwort", "notes": "Seriennummer 4711"}


def code(response):
    return response.status_code, response.json().get("code")


def member_row(vault_id, client):
    return VaultMember.objects.using(h.DB).get(vault_id=vault_id, user=client.user)


# ============================================================================== creating and seeing


def test_creating_a_shared_vault_needs_the_share_permission():
    alice = h.client(h.USE)
    response = alice.call("post", "vaults/", alice.new_vault_body("Technik"))
    assert code(response) == (403, "permission_required")
    assert response.json()["missing_permissions"] == [h.SHARE]
    assert Vault.objects.using(h.DB).filter(kind=Vault.Kind.SHARED).count() == 0


def test_a_new_vault_is_its_creators():
    alice = h.client()
    vault_id = alice.create_vault("Technik")
    vault = alice.vaults()[vault_id]
    assert (vault["kind"], vault["role"], vault["has_key"], vault["members"], vault["items"]) == \
        ("shared", "manager", True, 1, 0)
    assert alice.vault_name(vault_id) == "Technik"
    # The server holds the name as ciphertext.
    assert "Technik" not in Vault.objects.using(h.DB).get(pk=vault_id).name


def test_a_vault_id_is_taken_once():
    alice, bob = h.client(), h.client()
    vault_id = alice.create_vault("Technik")
    response = bob.call("post", "vaults/", bob.new_vault_body("Meins", vault_id=vault_id))
    assert code(response) == (409, "id_taken")
    assert member_row(vault_id, alice).role == VaultMember.Role.MANAGER
    assert not VaultMember.objects.using(h.DB).filter(vault_id=vault_id, user=bob.user).exists()


def test_who_is_no_member_sees_nothing_of_a_vault():
    """Not in the list, and every route answers as if the vault did not exist."""
    alice, stranger = h.client(), h.client()
    vault_id = alice.create_vault("Technik")
    item_id = alice.create_item(vault_id, META, SECRET)
    unknown = str(uuid.uuid4())
    assert vault_id not in stranger.vaults()
    for method, path in (
            ("get", "vaults/{v}/"), ("patch", "vaults/{v}/"), ("delete", "vaults/{v}/"), ("get", "vaults/{v}/items/"),
            ("post", "vaults/{v}/items/"), ("post", "vaults/{v}/members/"), ("post", "vaults/{v}/rotate/"),
            ("get", "vaults/{v}/audit/"), ("delete", f"vaults/{{v}}/members/{alice.user.pk}/"),
            ("get", "items/{i}/"), ("put", "items/{i}/"), ("delete", "items/{i}/")):
        body = stranger.item_body(stranger.personal_vault(), META, SECRET) if method in ("post", "put") else None
        there = stranger.call(method, path.format(v=vault_id, i=item_id), body)
        nowhere = stranger.call(method, path.format(v=unknown, i=unknown), body)
        assert there.status_code == 404, (method, path, there.content)
        assert there.json() == nowhere.json() == {"success": False, "code": "not_found", "reason": "Not found."}
    assert Vault.objects.using(h.DB).filter(pk=vault_id).exists()
    assert alice.item(item_id)["secret"] == SECRET


# ============================================================================== handing the key over


def test_sharing_hands_the_vault_key_to_the_member():
    alice, bob = h.client(), h.client()
    vault_id = alice.create_vault("Technik")
    item_id = alice.create_item(vault_id, META, SECRET)
    response = alice.add_member(vault_id, bob.user, "reader")
    assert response.status_code == 201
    assert response.json()["has_key"] is True and response.json()["role"] == "reader"
    # Bob's client verifies Alice's grant, opens the key and reads.
    assert bob.vault_name(vault_id) == "Technik"
    assert bob.item(item_id) == {"id": item_id, "vault_id": vault_id, "version": 1, "meta": META, "secret": SECRET}
    row = member_row(vault_id, bob)
    assert (row.granted_by_id, row.key_fingerprint, row.granted_by_fingerprint) == \
        (alice.user.pk, bob.keys.fingerprint, alice.keys.fingerprint)
    entry = VaultAudit.objects.using(h.DB).filter(action=Action.MEMBER_ADDED).get()
    assert (entry.user_id, entry.target_user_id, entry.detail) == \
        (alice.user.pk, bob.user.pk, {"role": "reader", "with_key": True})


@pytest.mark.parametrize("suites", [("x25519", "hybrid"), ("hybrid", "x25519"), ("x25519", "x25519")])
def test_members_with_different_suites_share_a_vault(suites):
    from progeo.vault import policy

    names = {"hybrid": policy.SUITE_HYBRID, "x25519": policy.SUITE_X25519}
    alice, bob = h.client(suite=names[suites[0]]), h.client(suite=names[suites[1]])
    vault_id = h.shared_vault(alice, (bob, "editor"))
    item_id = bob.create_item(vault_id, META, SECRET)
    assert alice.item(item_id)["secret"] == SECRET


def test_a_grant_is_only_stored_with_its_granters_signature():
    """The server takes no vault key it cannot attribute: not unsigned, not
    signed by someone else, not signed for another vault, version or user."""
    alice, bob, carol = h.client(), h.client(), h.client()
    vault_id, other_vault = alice.create_vault("Technik"), alice.create_vault("Vertrieb")
    key = alice.vault_key(vault_id)
    bobs = alice.directory()[bob.user.pk]["keys"]

    def add(**changes):
        body = {"user_id": bob.user.pk, "role": "reader", **alice.grant_body(vault_id, 1, key, bob.user.pk, bobs)}
        body.pop("recipient_fingerprint")
        return alice.call("post", f"vaults/{vault_id}/members/", {**body, **changes})

    assert code(add(grant_signature=b64u(os.urandom(64)))) == (400, "invalid_signature")
    assert code(add(grant_signature=None)) == (400, "invalid_format")
    for wrong in (
            carol.grant_body(vault_id, 1, key, bob.user.pk, bobs),          # signed by someone else
            alice.grant_body(other_vault, 1, key, bob.user.pk, bobs),       # for another vault
            alice.grant_body(vault_id, 2, key, bob.user.pk, bobs),          # for another key version
            alice.grant_body(vault_id, 1, key, carol.user.pk, bobs),        # for another user
    ):
        assert code(add(grant_signature=wrong["grant_signature"])) == (400, "invalid_signature")
    # The signature covers the sealed key: another one under a good signature is refused.
    swapped = seal(bobs["suite"], bobs["enc_public_key"], os.urandom(32), protocol.hpke_info(vault_id, 1, bob.user.pk))
    assert code(add(wrapped_key=swapped)) == (400, "invalid_signature")
    assert not VaultMember.objects.using(h.DB).filter(vault_id=vault_id, user=bob.user).exists()
    assert add().status_code == 201


def test_a_sealed_key_must_have_the_shape_of_the_recipients_suite():
    from progeo.vault import policy

    alice, bob = h.client(suite=policy.SUITE_HYBRID), h.client(suite=policy.SUITE_X25519)
    vault_id = alice.create_vault("Technik")
    body = {"user_id": bob.user.pk, "role": "reader", "grant_signature": b64u(os.urandom(64))}
    for wrapped in ("the vault key in plain text", b64u(os.urandom(32)),
                    f"pgv1.{policy.SUITE_HYBRID}.{b64u(os.urandom(1168))}",       # not Bob's suite
                    f"pgv1.{policy.SUITE_X25519}.{b64u(os.urandom(79))}",         # not a sealed 32-byte key
                    f"pgv2.{policy.SUITE_X25519}.{b64u(os.urandom(80))}"):
        response = alice.call("post", f"vaults/{vault_id}/members/", {**body, "wrapped_key": wrapped})
        assert code(response) == (400, "invalid_format"), wrapped[:30]


def test_a_grant_for_keys_that_changed_meanwhile_is_a_conflict():
    alice, bob = h.client(), h.client()
    vault_id = alice.create_vault("Technik")
    stale = alice.directory()[bob.user.pk]["keys"]
    bob.user.set_password("Login-1")
    bob.user.save()
    assert bob.call("post", "keys/reset/", {"password": "Login-1"}).status_code == 200
    Client(bob.user, "neu").setup()
    body = {"user_id": bob.user.pk, "role": "reader",
            **alice.grant_body(vault_id, 1, alice.vault_key(vault_id), bob.user.pk, stale)}
    assert code(alice.call("post", f"vaults/{vault_id}/members/", body)) == (409, "recipient_keys_changed")


def test_who_has_no_keys_yet_waits_for_them():
    """A membership without the key is pending: visible, and nothing more."""
    alice = h.client()
    carol = Client(h.member(), h.MASTER_PASSWORD)
    vault_id = alice.create_vault("Technik")
    item_id = alice.create_item(vault_id, META, SECRET)
    # With a key is not possible - there is nothing to seal it to.
    body = {"user_id": carol.user.pk, "role": "editor",
            **alice.grant_body(vault_id, 1, alice.vault_key(vault_id), carol.user.pk, alice.my_public_keys())}
    assert code(alice.call("post", f"vaults/{vault_id}/members/", body)) == (409, "recipient_not_enrolled")
    response = alice.add_member(vault_id, carol.user, "editor", with_key=False)
    assert response.status_code == 201
    assert (response.json()["has_key"], response.json()["enrolled"]) == (False, False)

    carol.setup()
    vault = carol.vaults()[vault_id]
    assert (vault["has_key"], vault["key"], vault["role"]) == (False, None, "editor")
    with pytest.raises(Refused):
        carol.vault_key(vault_id)
    for method, path in (("get", f"vaults/{vault_id}/items/"), ("get", f"items/{item_id}/"),
                         ("delete", f"items/{item_id}/")):
        assert code(carol.call(method, path)) == (403, "membership_pending")
    assert carol.lookup("https://router.example.com/") == []

    # A manager's client sees the new keys and hands the vault key over.
    assert alice.grant(vault_id, carol.user).json()["has_key"] is True
    assert carol.item(item_id)["secret"] == SECRET
    assert VaultAudit.objects.using(h.DB).filter(action=Action.MEMBER_KEY_GRANTED, target_user_id=carol.user.pk).count() == 1


def test_only_who_may_use_the_password_manager_becomes_a_member():
    alice = h.client()
    vault_id = alice.create_vault("Technik")
    customer = f.make_user()
    gone = h.member(is_active=False)
    for user_id in (customer.pk, gone.pk, 999_999_999, None, "1", True, [alice.user.pk]):
        response = alice.call("post", f"vaults/{vault_id}/members/", {"user_id": user_id, "role": "reader"})
        assert code(response) == (400, "user_not_eligible"), user_id
    response = alice.call("post", f"vaults/{vault_id}/members/", {"user_id": alice.user.pk, "role": "reader"})
    assert code(response) == (409, "already_member")
    for role in ("owner", "MANAGER", 30, None):
        response = alice.call("post", f"vaults/{vault_id}/members/", {"user_id": h.member().pk, "role": role})
        assert code(response) == (400, "invalid_format")
    assert VaultMember.objects.using(h.DB).filter(vault_id=vault_id).count() == 1


# ============================================================================== the roles


@pytest.fixture
def team():
    """A vault of Alice (manager) with an editor, a reader and one item."""
    alice, editor, reader = h.client(), h.client(), h.client()
    vault_id = h.shared_vault(alice, (editor, "editor"), (reader, "reader"))
    item_id = alice.create_item(vault_id, META, SECRET)
    return alice, editor, reader, vault_id, item_id


def test_a_reader_reads_and_changes_nothing(team):
    alice, _editor, reader, vault_id, item_id = team
    assert reader.items(vault_id)[0]["meta"] == META
    assert reader.item(item_id)["secret"] == SECRET
    assert reader.lookup("https://router.example.com/x")[0]["id"] == item_id
    refused = [
        reader.call("post", f"vaults/{vault_id}/items/", reader.item_body(vault_id, META, SECRET)),
        reader.update_item(item_id, META, {"password": "neu"}),
        reader.call("delete", f"items/{item_id}/"),
    ]
    for response in refused:
        assert code(response) == (403, "role_required")
        assert response.json()["required"] == "editor"
    assert alice.item(item_id) == {"id": item_id, "vault_id": vault_id, "version": 1, "meta": META, "secret": SECRET}
    assert VaultItem.objects.using(h.DB).filter(vault_id=vault_id).count() == 1
    # Tried and refused: in the audit log.
    denied = VaultAudit.objects.using(h.DB).filter(action=Action.DENIED, user_id=reader.user.pk)
    assert [entry.detail["code"] for entry in denied] == ["role_required"] * 3


def test_an_editor_changes_items_and_nothing_else(team):
    alice, editor, reader, vault_id, item_id = team
    assert editor.update_item(item_id, META, {"password": "neu"}).status_code == 200
    new = editor.create_item(vault_id, {"name": "NAS"}, {"password": "p"})
    assert editor.call("delete", f"items/{new}/").status_code == 200
    newcomer = h.client()
    refused = [
        editor.call("patch", f"vaults/{vault_id}/", {"name": editor.new_vault_body("x")["name"]}),
        editor.call("delete", f"vaults/{vault_id}/"),
        editor.add_member(vault_id, newcomer.user, "reader"),
        editor.call("patch", f"vaults/{vault_id}/members/{reader.user.pk}/", {"role": "manager"}),
        editor.call("patch", f"vaults/{vault_id}/members/{editor.user.pk}/", {"role": "manager"}),
        editor.call("delete", f"vaults/{vault_id}/members/{reader.user.pk}/"),
        editor.rotate(vault_id),
        editor.call("get", f"vaults/{vault_id}/audit/"),
    ]
    for response in refused:
        assert code(response) == (403, "role_required"), response.content
        assert response.json()["required"] == "manager"
    assert VaultMember.objects.using(h.DB).filter(vault_id=vault_id).count() == 3
    assert member_row(vault_id, editor).role == VaultMember.Role.EDITOR
    assert alice.vault_name(vault_id) == "Technik"


def test_a_manager_manages(team):
    alice, editor, reader, vault_id, _item_id = team
    name = alice.new_vault_body("Technik & Betrieb", vault_id=vault_id, vault_key=alice.vault_key(vault_id))["name"]
    assert alice.call("patch", f"vaults/{vault_id}/", {"name": name}).status_code == 200
    assert reader.vault_name(vault_id) == "Technik & Betrieb"
    response = alice.call("patch", f"vaults/{vault_id}/members/{reader.user.pk}/", {"role": "editor"})
    assert response.json()["role"] == "editor"
    assert reader.create_item(vault_id, {"name": "x"}, {"password": "y"})
    entry = VaultAudit.objects.using(h.DB).filter(action=Action.MEMBER_ROLE_CHANGED).get()
    assert entry.detail == {"role": "editor", "before": "reader"}
    assert alice.call("delete", f"vaults/{vault_id}/").json() == {"deleted": True}
    assert not Vault.objects.using(h.DB).filter(pk=vault_id).exists()
    assert not VaultItem.objects.using(h.DB).filter(vault_id=vault_id).exists()
    assert code(editor.call("get", f"vaults/{vault_id}/")) == (404, "not_found")


def test_every_member_sees_who_else_has_access(team):
    alice, editor, reader, vault_id, _item_id = team
    members = reader.ok("get", f"vaults/{vault_id}/")["member_list"]
    assert [(entry["user_id"], entry["role"], entry["has_key"]) for entry in members] == [
        (alice.user.pk, "manager", True), (editor.user.pk, "editor", True), (reader.user.pk, "reader", True)]
    assert members[0]["keys"]["fingerprint"] == alice.keys.fingerprint


def test_nobody_gives_themselves_a_key_or_a_role():
    alice = h.client()
    pending = h.client()
    vault_id = alice.create_vault("Technik")
    alice.add_member(vault_id, pending.user, "reader", with_key=False)
    made_up = pending.grant_body(vault_id, 1, os.urandom(32), pending.user.pk, pending.my_public_keys())
    response = pending.call("patch", f"vaults/{vault_id}/members/{pending.user.pk}/", made_up)
    assert code(response) == (403, "role_required")
    assert member_row(vault_id, pending).wrapped_key == ""


def test_a_manager_without_the_key_cannot_hand_it_on():
    """Role and key are two things: a manager whose keys are new has to get
    the vault key back before sharing it."""
    alice, bob, carol = h.client(), h.client(), h.client()
    vault_id = h.shared_vault(alice, (bob, "manager"))
    VaultMember.objects.using(h.DB).filter(vault_id=vault_id, user=bob.user).update(wrapped_key="", key_version=0)
    grant = bob.grant_body(vault_id, 1, os.urandom(32), carol.user.pk, bob.directory()[carol.user.pk]["keys"])
    response = bob.call("post", f"vaults/{vault_id}/members/", {"user_id": carol.user.pk, "role": "reader", **grant})
    assert code(response) == (403, "membership_pending")


# ============================================================================== taking access away


def test_removing_a_member_ends_their_access_and_asks_for_a_rotation(team):
    alice, editor, reader, vault_id, item_id = team
    response = alice.call("delete", f"vaults/{vault_id}/members/{reader.user.pk}/")
    assert response.json() == {"removed": True, "rotation_required": True}
    for method, path in (("get", f"vaults/{vault_id}/"), ("get", f"vaults/{vault_id}/items/"), ("get", f"items/{item_id}/")):
        assert code(reader.call(method, path)) == (404, "not_found")
    assert reader.lookup("https://router.example.com/") == []
    assert vault_id not in reader.vaults()
    # The others are told: this key was known to someone who left.
    assert editor.vaults()[vault_id]["rotation_required"] is True
    entry = VaultAudit.objects.using(h.DB).filter(action=Action.MEMBER_REMOVED).get()
    assert (entry.target_user_id, entry.detail) == (reader.user.pk, {"held_key": True, "by_admin": False})


def test_a_member_can_leave(team):
    alice, _editor, reader, vault_id, _item_id = team
    assert reader.call("delete", f"vaults/{vault_id}/members/{reader.user.pk}/").status_code == 200
    assert vault_id not in reader.vaults()
    assert alice.vaults()[vault_id]["rotation_required"] is True


def test_a_vault_keeps_a_manager(team):
    alice, editor, _reader, vault_id, _item_id = team
    assert code(alice.call("delete", f"vaults/{vault_id}/members/{alice.user.pk}/")) == (409, "last_manager")
    assert code(alice.call("patch", f"vaults/{vault_id}/members/{alice.user.pk}/", {"role": "reader"})) == \
        (409, "last_manager")
    assert alice.call("patch", f"vaults/{vault_id}/members/{editor.user.pk}/", {"role": "manager"}).status_code == 200
    assert alice.call("delete", f"vaults/{vault_id}/members/{alice.user.pk}/").status_code == 200
    assert editor.vaults()[vault_id]["role"] == "manager"


def test_the_personal_vault_is_one_persons():
    alice, bob = h.client(), h.client()
    personal = alice.personal_vault()
    grant = alice.grant_body(personal, 1, alice.vault_key(personal), bob.user.pk, alice.directory()[bob.user.pk]["keys"])
    response = alice.call("post", f"vaults/{personal}/members/", {"user_id": bob.user.pk, "role": "reader", **grant})
    assert code(response) == (400, "personal_vault")
    assert code(alice.call("delete", f"vaults/{personal}/")) == (400, "personal_vault")
    assert code(alice.call("delete", f"vaults/{personal}/members/{alice.user.pk}/")) == (400, "personal_vault")
    assert code(alice.call("patch", f"vaults/{personal}/members/{alice.user.pk}/", {"role": "reader"})) == \
        (400, "personal_vault")
    assert VaultMember.objects.using(h.DB).filter(vault_id=personal).count() == 1


def test_deleting_a_user_marks_their_vaults_for_rotation(team):
    alice, _editor, reader, vault_id, _item_id = team
    reader.user.delete()
    assert alice.vaults()[vault_id]["rotation_required"] is True
    assert VaultMember.objects.using(h.DB).filter(vault_id=vault_id).count() == 2


# ============================================================================== rotation


def test_a_rotation_gives_the_vault_a_new_key(team):
    alice, editor, reader, vault_id, item_id = team
    second = alice.create_item(vault_id, {"name": "NAS", "urls": ["nas.example.com"]}, {"password": "nas-pw"})
    alice.call("delete", f"vaults/{vault_id}/members/{reader.user.pk}/")
    old_key = alice.vault_key(vault_id)
    old_wraps = {str(item.pk): item.wrapped_item_key for item in VaultItem.objects.using(h.DB).filter(vault_id=vault_id)}

    response = alice.rotate(vault_id)
    assert response.status_code == 200
    assert response.json() == {"id": vault_id, "key_version": 2, "pending": []}
    vault = alice.vaults()[vault_id]
    assert (vault["key_version"], vault["rotation_required"], vault["key"]["key_version"]) == (2, False, 2)
    new_key = alice.vault_key(vault_id)
    assert new_key != old_key and editor.vault_key(vault_id) == new_key
    # Everything opens under the new key - and only the item keys were touched.
    assert editor.vault_name(vault_id) == "Technik"
    assert editor.item(item_id)["secret"] == SECRET and editor.item(second)["secret"] == {"password": "nas-pw"}
    for item in VaultItem.objects.using(h.DB).filter(vault_id=vault_id):
        assert item.key_version == 2 and item.version == 1
        assert item.wrapped_item_key != old_wraps[str(item.pk)]
    # Found again with the tags of the new key.
    assert [item["id"] for item in editor.lookup("https://nas.example.com")] == [second]
    entry = VaultAudit.objects.using(h.DB).filter(action=Action.VAULT_ROTATED).get()
    assert entry.detail == {"key_version": 2, "items": 2, "members": 2, "pending": 0}


def test_a_member_left_out_of_a_rotation_has_no_key_any_more(team):
    alice, editor, reader, vault_id, item_id = team
    response = alice.rotate(vault_id, keep={alice.user.pk, editor.user.pk})
    assert response.json()["pending"] == [reader.user.pk]
    assert reader.vaults()[vault_id]["has_key"] is False
    assert code(reader.call("get", f"items/{item_id}/")) == (403, "membership_pending")
    assert editor.item(item_id)["secret"] == SECRET
    assert alice.grant(vault_id, reader.user).status_code == 200
    assert reader.item(item_id)["secret"] == SECRET


def test_a_rotation_is_all_or_nothing(team):
    """Not one item with the old key, not one unsigned member key - else
    nothing happens at all."""
    alice, editor, reader, vault_id, item_id = team
    second = alice.create_item(vault_id, {"name": "NAS"}, {"password": "nas-pw"})
    before = alice.rotate_body(vault_id)

    def attempt(change):
        body = alice.rotate_body(vault_id)
        change(body)
        return alice.call("post", f"vaults/{vault_id}/rotate/", body)

    def stale_item(body):
        assert editor.update_item(second, {"name": "NAS"}, {"password": "changed meanwhile"}).status_code == 200

    def foreign_member(body):
        outsider = h.client()
        body["members"].append({"user_id": outsider.user.pk, **alice.grant_body(
            vault_id, 2, os.urandom(32), outsider.user.pk, alice.directory()[outsider.user.pk]["keys"])})

    cases = [
        (lambda body: body["items"].pop(), (409, "items_changed")),
        (lambda body: body["items"].append(dict(body["items"][0])), (409, "items_changed")),
        (lambda body: body["items"][0].update(id=str(uuid.uuid4())), (409, "items_changed")),
        (lambda body: body["items"][0].update(version=7), (409, "items_changed")),
        (lambda body: body["items"][0].update(wrapped_item_key="the item key"), (400, "invalid_format")),
        (lambda body: body.update(key_version=3), (409, "key_version_mismatch")),
        (lambda body: body.update(key_version=1), (409, "key_version_mismatch")),
        (lambda body: body.update(name="Technik"), (400, "invalid_format")),
        (lambda body: body.update(members=[m for m in body["members"] if m["user_id"] != alice.user.pk]),
         (400, "invalid_members")),
        (lambda body: body["members"].append(dict(body["members"][0])), (400, "invalid_members")),
        (foreign_member, (400, "invalid_members")),
        (lambda body: body["members"][1].update(grant_signature=b64u(os.urandom(64))), (400, "invalid_signature")),
        (lambda body: body["members"][1].update(wrapped_key=body["members"][2]["wrapped_key"]), (400, "invalid_signature")),
        (lambda body: body.update(items="all"), (400, "invalid_format")),
    ]
    for change, expected in cases:
        assert code(attempt(change)) == expected
        vault = Vault.objects.using(h.DB).get(pk=vault_id)
        assert vault.key_version == 1
        assert not VaultItem.objects.using(h.DB).filter(vault_id=vault_id).exclude(key_version=1).exists()
        assert not VaultMember.objects.using(h.DB).filter(vault_id=vault_id).exclude(key_version=1).exists()
    assert editor.item(item_id)["secret"] == SECRET

    # An item changed between fetching and rotating: the body is stale.
    stale_item(None)
    assert code(alice.call("post", f"vaults/{vault_id}/rotate/", before)) == (409, "items_changed")
    assert alice.rotate(vault_id).status_code == 200
    assert reader.item(second)["secret"] == {"password": "changed meanwhile"}


def test_items_written_for_an_old_key_version_are_refused_after_a_rotation(team):
    alice, editor, _reader, vault_id, _item_id = team
    stale = editor.item_body(vault_id, {"name": "neu"}, {"password": "p"})
    assert alice.rotate(vault_id).status_code == 200
    response = editor.call("post", f"vaults/{vault_id}/items/", stale)
    assert code(response) == (409, "key_version_mismatch")
    assert response.json()["key_version"] == 2
    assert editor.create_item(vault_id, {"name": "neu"}, {"password": "p"})


# ============================================================================== new keys, lost keys


def test_new_keys_wait_for_the_vault_keys_again(team):
    """A reset makes every membership pending - and marks the vaults the old
    keys could open."""
    alice, _editor, reader, vault_id, item_id = team
    reader.user.set_password("Login-1")
    reader.user.save()
    response = reader.call("post", "keys/reset/", {"password": "Login-1"})
    assert response.json() == {"reset": True, "vaults_lost": [], "vaults_pending": [vault_id]}
    again = Client(reader.user, "neues Hauptpasswort").setup()
    vault = again.vaults()[vault_id]
    assert (vault["has_key"], vault["role"], vault["rotation_required"]) == (False, "reader", True)
    assert code(again.call("get", f"items/{item_id}/")) == (403, "membership_pending")
    # Alice's client knew the old keys: it does not seal to the new ones unasked.
    with pytest.raises(Refused, match=r"keys of user .* changed"):
        alice.grant(vault_id, reader.user)
    alice.pinned.pop(reader.user.pk)  # the fingerprint was compared with the colleague
    assert alice.grant(vault_id, reader.user).status_code == 200
    assert again.item(item_id)["secret"] == SECRET


def test_a_grant_of_someone_whose_keys_are_gone_cannot_be_verified(team):
    alice, editor, _reader, vault_id, _item_id = team
    alice.call("patch", f"vaults/{vault_id}/members/{editor.user.pk}/", {"role": "manager"})
    carol = h.client()
    assert editor.add_member(vault_id, carol.user, "reader").status_code == 201
    assert carol.vault_key(vault_id) == alice.vault_key(vault_id)
    editor.user.set_password("Login-1")
    editor.user.save()
    editor.call("post", "keys/reset/", {"password": "Login-1"})
    assert carol.vaults()[vault_id]["key"]["granted_by"]["keys"] is None
    with pytest.raises(Refused, match="cannot be verified"):
        carol.vault_key(vault_id)
    # A rotation signs everyone's key anew.
    assert alice.rotate(vault_id).status_code == 200
    assert carol.vault_key(vault_id) == alice.vault_key(vault_id)


def test_resetting_the_only_keyholder_loses_the_vault_and_says_so_first():
    alice, bob = h.client(), h.client()
    vault_id = alice.create_vault("Technik")
    alice.create_item(vault_id, META, SECRET)
    alice.add_member(vault_id, bob.user, "editor", with_key=False)
    alice.user.set_password("Login-1")
    alice.user.save()
    response = alice.call("post", "keys/reset/", {"password": "Login-1"})
    assert code(response) == (409, "sole_keyholder")
    assert response.json()["vaults"] == [vault_id]
    assert Vault.objects.using(h.DB).filter(pk=vault_id).exists()

    response = alice.call("post", "keys/reset/", {"password": "Login-1", "confirm_lost_vaults": True})
    assert response.json() == {"reset": True, "vaults_lost": [vault_id], "vaults_pending": []}
    assert not Vault.objects.using(h.DB).filter(pk=vault_id).exists()
    entry = VaultAudit.objects.using(h.DB).filter(action=Action.VAULT_LOST).get()
    assert (str(entry.vault_id), entry.detail) == (vault_id, {"items": 1})


# ============================================================================== the directory


def test_the_directory_is_for_who_shares():
    alice = h.client(h.USE, h.SHARE)
    reader = h.client(h.USE)
    waiting = h.member()
    customer = f.make_user()
    h.member(is_active=False)
    assert code(reader.call("get", "users/")) == (403, "permission_required")

    directory = alice.directory()
    # Superusers hold every permission (the seeded one of the test database too).
    superusers = set(User.objects.using(h.DB).filter(is_superuser=True).values_list("pk", flat=True))
    assert set(directory) - superusers == {alice.user.pk, reader.user.pk, waiting.pk}
    assert customer.pk not in directory
    assert directory[waiting.pk] == {"user_id": waiting.pk, "username": waiting.username, "name": "",
                                     "enrolled": False, "keys": None}
    assert alice.trust(reader.user.pk, directory[reader.user.pk]["keys"])["fingerprint"] == reader.keys.fingerprint
    # A manager of a vault needs it too, with or without the permission.
    vault_id = h.shared_vault(alice, (reader, "manager"))
    assert reader.call("get", "users/").status_code == 200
    assert vault_id in reader.vaults()


# ============================================================================== administration


@pytest.fixture
def admin():
    return Client(h.member(h.ADMIN), "the administrator has no vault")


def test_the_administrator_sees_members_never_contents(team, admin):
    alice, editor, reader, vault_id, item_id = team
    response = admin.call("get", "admin/vaults/")
    assert response.status_code == 200
    (vault,) = response.json()["vaults"]
    assert (vault["id"], vault["items"], vault["keyholders"], vault["single_keyholder"], vault["orphaned"]) == \
        (vault_id, 1, 3, False, False)
    assert [(entry["user_id"], entry["role"], entry["has_key"]) for entry in vault["member_list"]] == [
        (alice.user.pk, "manager", True), (editor.user.pk, "editor", True), (reader.user.pk, "reader", True)]
    # No name, no key, no ciphertext - of any kind.
    assert "pgv1." not in response.content.decode()
    assert "name" not in vault and not any("keys" in entry for entry in vault["member_list"])
    # And no way in: no keys, no session, no membership.
    for method, path in (("get", "vaults/"), ("get", f"vaults/{vault_id}/"), ("get", f"vaults/{vault_id}/items/"),
                         ("get", f"items/{item_id}/"), ("post", "lookup/")):
        assert admin.call(method, path).status_code == 403, path


def test_the_administration_needs_its_permission(team):
    alice, _editor, reader, vault_id, _item_id = team
    for method, path in (
            ("get", "admin/vaults/"), ("delete", f"admin/vaults/{vault_id}/"),
            ("patch", f"admin/vaults/{vault_id}/members/{reader.user.pk}/"),
            ("delete", f"admin/vaults/{vault_id}/members/{reader.user.pk}/"),
            ("post", f"admin/users/{reader.user.pk}/reset/"), ("delete", f"admin/users/{reader.user.pk}/sessions/"),
            ("get", "admin/audit/"), ("get", "admin/audit/verify/")):
        response = alice.call(method, path, {"role": "manager"})
        assert code(response) == (403, "permission_required"), path
        assert response.json()["missing_permissions"] == [h.ADMIN]
    assert VaultMember.objects.using(h.DB).filter(vault_id=vault_id).count() == 3


def test_the_administrator_takes_access_away(team, admin):
    alice, _editor, reader, vault_id, item_id = team
    response = admin.call("delete", f"admin/vaults/{vault_id}/members/{reader.user.pk}/")
    assert response.json() == {"removed": True, "rotation_required": True}
    assert code(reader.call("get", f"items/{item_id}/")) == (404, "not_found")
    entry = VaultAudit.objects.using(h.DB).filter(action=Action.MEMBER_REMOVED).get()
    assert (entry.user_id, entry.detail["by_admin"]) == (admin.user.pk, True)
    # Personal vaults are nobody else's business.
    personal = alice.personal_vault()
    assert admin.call("delete", f"admin/vaults/{personal}/members/{alice.user.pk}/").status_code == 404
    assert admin.call("delete", f"admin/vaults/{personal}/").status_code == 404


def test_the_administrator_never_gives_access(team, admin):
    """Roles of existing members, yes - a new member or a key, never."""
    alice, editor, _reader, vault_id, _item_id = team
    assert admin.call("post", f"admin/vaults/{vault_id}/members/", {"user_id": admin.user.pk, "role": "manager"}).status_code == 404
    response = admin.call("patch", f"admin/vaults/{vault_id}/members/{admin.user.pk}/", {"role": "manager"})
    assert response.status_code == 404
    grant = alice.grant_body(vault_id, 1, alice.vault_key(vault_id), editor.user.pk, alice.directory()[editor.user.pk]["keys"])
    response = admin.call("patch", f"admin/vaults/{vault_id}/members/{editor.user.pk}/", grant)
    assert code(response) == (400, "invalid_format")  # a role, nothing else
    # The only manager is gone: an existing member takes over.
    response = admin.call("patch", f"admin/vaults/{vault_id}/members/{editor.user.pk}/", {"role": "manager"})
    assert response.json()["role"] == "manager"
    assert code(admin.call("patch", f"admin/vaults/{vault_id}/members/{alice.user.pk}/", {"role": "reader"})) == (200, None)
    assert code(admin.call("patch", f"admin/vaults/{vault_id}/members/{editor.user.pk}/", {"role": "reader"})) == \
        (409, "last_manager")


def test_the_administrator_deletes_only_what_nobody_can_open(team, admin):
    _alice, _editor, _reader, vault_id, _item_id = team
    assert code(admin.call("delete", f"admin/vaults/{vault_id}/")) == (409, "not_orphaned")
    VaultMember.objects.using(h.DB).filter(vault_id=vault_id).update(wrapped_key="")
    overview = admin.ok("get", "admin/vaults/")["vaults"][0]
    assert (overview["keyholders"], overview["orphaned"]) == (0, True)
    assert admin.call("delete", f"admin/vaults/{vault_id}/").json() == {"deleted": True}
    entry = VaultAudit.objects.using(h.DB).filter(action=Action.VAULT_DELETED).get()
    assert entry.detail == {"items": 1, "members": 3, "by_admin": True}


def test_one_keyholder_is_flagged(admin):
    alice = h.client()
    alice.create_vault("Nur ich")
    assert admin.ok("get", "admin/vaults/")["vaults"][0]["single_keyholder"] is True
