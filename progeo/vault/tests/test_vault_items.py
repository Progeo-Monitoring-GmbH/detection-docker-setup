"""The credentials of a vault (progeo/vault/items.py,
docs/specs/password_manager.md "Einträge"): storing, reading, changing them
- and finding them for a login form in the browser (POST lookup/) without
the server learning the address."""

import os
import uuid

import pytest
from django.test import override_settings

from progeo.vault import policy
from progeo.vault.models import VaultAudit, VaultItem, VaultItemTag, VaultMember
from progeo.vault.protocol import b64u
from progeo.vault.tests import helpers as h
from progeo.vault.tests.reference_client import lookup_tag

pytestmark = pytest.mark.django_db

Action = VaultAudit.Action
META = {"name": "Kundenportal", "username": "technik@progeo.example", "urls": ["https://portal.example.com/login"]}
SECRET = {"password": "Portal-Passwort-geheim-0815", "notes": "PIN 2468", "totp": "JBSWY3DPEHPK3PXP"}


def code(response):
    return response.status_code, response.json().get("code")


@pytest.fixture
def alice():
    return h.client()


@pytest.fixture
def vault(alice):
    return alice.personal_vault()


# ============================================================================== storing and reading


def test_an_item_comes_back_as_it_went_in(alice, vault):
    item_id = alice.create_item(vault, META, SECRET)
    assert alice.item(item_id) == {"id": item_id, "vault_id": vault, "version": 1, "meta": META, "secret": SECRET}
    assert alice.items(vault) == [{"id": item_id, "vault_id": vault, "version": 1, "meta": META}]
    item = VaultItem.objects.using(h.DB).get(pk=item_id)
    assert (item.created_by_id, item.updated_by_id, item.key_version) == (alice.user.pk, alice.user.pk, 1)


def test_the_list_never_carries_a_secret(alice, vault):
    """The list is for names and addresses; a password is fetched one at a time."""
    item_id = alice.create_item(vault, META, SECRET)
    stored = VaultItem.objects.using(h.DB).get(pk=item_id)
    for response in (alice.call("get", f"vaults/{vault}/items/"),
                     alice.call("post", "lookup/", {"tags": [lookup_tag(alice.vault_key(vault), "portal.example.com")]})):
        (listed,) = response.json()["items"]
        assert "secret" not in listed
        assert stored.secret not in response.content.decode()
        assert listed["meta"] == stored.meta


def test_every_fetched_secret_is_an_audit_entry(alice, vault):
    """Who fetched which password when - the list and the lookup are none."""
    item_id = alice.create_item(vault, META, SECRET)
    alice.items(vault)
    alice.lookup("https://portal.example.com/")
    assert not VaultAudit.objects.using(h.DB).filter(action=Action.ITEM_SECRET_READ).exists()
    alice.item(item_id)
    alice.item(item_id)
    entries = VaultAudit.objects.using(h.DB).filter(action=Action.ITEM_SECRET_READ)
    assert [(entry.user_id, str(entry.item_id), str(entry.vault_id), entry.detail) for entry in entries] == \
        [(alice.user.pk, item_id, vault, {"version": 1})] * 2


def test_changing_an_item(alice, vault):
    item_id = alice.create_item(vault, META, SECRET)
    changed = {**SECRET, "password": "Neues-Portal-Passwort"}
    response = alice.update_item(item_id, {**META, "urls": ["https://neu.example.org"]}, changed)
    assert response.status_code == 200
    assert response.json()["version"] == 2
    assert alice.item(item_id)["secret"] == changed
    # Found under the new address only.
    assert alice.lookup("https://portal.example.com/") == []
    assert [item["id"] for item in alice.lookup("https://neu.example.org/")] == [item_id]
    assert list(VaultAudit.objects.using(h.DB).filter(item_id=item_id).values_list("action", flat=True)) == [
        Action.ITEM_CREATED, Action.ITEM_SECRET_READ, Action.ITEM_UPDATED, Action.ITEM_SECRET_READ]


def test_a_change_names_the_next_version_or_is_a_conflict(alice, vault):
    """Two clients, one item: the second change does not overwrite the first."""
    item_id = alice.create_item(vault, META, SECRET)
    other_device = h.Client(alice.user, h.MASTER_PASSWORD)
    other_device.unlock()
    stale = other_device.item_body(vault, META, {"password": "from the other device"}, item_id=item_id, version=2)
    assert alice.update_item(item_id, META, {"password": "first"}).status_code == 200

    response = other_device.call("put", f"items/{item_id}/", stale)
    assert code(response) == (409, "version_conflict")
    assert response.json()["version"] == 2
    for version in (1, 2, 4, None, "3"):
        body = alice.item_body(vault, META, SECRET, item_id=item_id, version=3)
        assert code(alice.call("put", f"items/{item_id}/", {**body, "version": version})) == (409, "version_conflict")
    assert alice.item(item_id)["secret"] == {"password": "first"}
    assert alice.item(item_id)["version"] == 2


def test_deleting_an_item(alice, vault):
    item_id = alice.create_item(vault, META, SECRET)
    assert alice.call("delete", f"items/{item_id}/").json() == {"deleted": True}
    assert code(alice.call("get", f"items/{item_id}/")) == (404, "not_found")
    assert not VaultItemTag.objects.using(h.DB).exists()
    assert alice.lookup("https://portal.example.com/") == []
    entry = VaultAudit.objects.using(h.DB).filter(action=Action.ITEM_DELETED).get()
    assert (str(entry.item_id), entry.user_id) == (item_id, alice.user.pk)


# ============================================================================== what the server accepts


def test_an_item_id_is_a_random_uuid_used_once(alice, vault):
    item_id = alice.create_item(vault, META, SECRET)
    body = alice.item_body(vault, META, SECRET, item_id=item_id)
    assert code(alice.call("post", f"vaults/{vault}/items/", body)) == (409, "id_taken")
    # ... also for an item of someone else's vault: the id tells nothing.
    bob = h.client()
    body = bob.item_body(bob.personal_vault(), META, SECRET, item_id=item_id)
    assert code(bob.call("post", f"vaults/{bob.personal_vault()}/items/", body)) == (409, "id_taken")
    for wrong in ("1", str(uuid.uuid1()), str(uuid.uuid4()).upper(), uuid.uuid4().hex, None, 7):
        body = {**alice.item_body(vault, META, SECRET), "id": wrong}
        assert code(alice.call("post", f"vaults/{vault}/items/", body)) == (400, "invalid_format"), wrong
    assert VaultItem.objects.using(h.DB).count() == 1


@pytest.mark.parametrize("field", ["meta", "secret", "wrapped_item_key"])
@pytest.mark.parametrize("plain", [
    "Portal-Passwort-geheim-0815",
    '{"password": "Portal-Passwort-geheim-0815"}',
    "UG9ydGFsLVBhc3N3b3J0LWdlaGVpbS0wODE1",                       # base64 is no encryption
    "pgv1.a256gcm..",
    "pgv1.a256gcm." + b64u(os.urandom(12)) + "." + b64u(os.urandom(15)),   # shorter than a tag
    "pgv1.a256gcm." + b64u(os.urandom(8)) + "." + b64u(os.urandom(48)),    # no 96-bit nonce
    "pgv1.plain." + b64u(os.urandom(12)) + "." + b64u(os.urandom(48)),
    "pgv0.a256gcm." + b64u(os.urandom(12)) + "." + b64u(os.urandom(48)),
    "pgv1.a256gcm." + b64u(os.urandom(12)) + "." + b64u(os.urandom(48)) + "=",
    "pgv1.a256gcm." + b64u(os.urandom(12)) + "." + b64u(os.urandom(48)) + ".extra",
    {"password": "x"}, ["x"], None, "", 0,
])
def test_only_ciphertext_gets_into_an_item(alice, vault, field, plain):
    """Whatever is not an encrypted value of the protocol is refused - a
    client bug cannot put a password into the database in the clear."""
    body = {**alice.item_body(vault, META, SECRET), field: plain}
    assert code(alice.call("post", f"vaults/{vault}/items/", body)) == (400, "invalid_format")
    item_id = alice.create_item(vault, META, SECRET)
    body = {**alice.item_body(vault, META, SECRET, item_id=item_id, version=2), field: plain}
    assert code(alice.call("put", f"items/{item_id}/", body)) == (400, "invalid_format")
    assert alice.item(item_id)["secret"] == SECRET
    assert VaultItem.objects.using(h.DB).count() == 1


def test_an_item_key_is_exactly_one_key(alice, vault):
    body = alice.item_body(vault, META, SECRET)
    longer = "pgv1.a256gcm." + b64u(os.urandom(12)) + "." + b64u(os.urandom(64 + 16))
    assert code(alice.call("post", f"vaults/{vault}/items/", {**body, "wrapped_item_key": longer})) == \
        (400, "invalid_format")


def test_the_sizes_are_limited(alice, vault):
    big = {"notes": "x" * (policy.MAX_SECRET_BYTES + 1)}
    assert code(alice.call("post", f"vaults/{vault}/items/", alice.item_body(vault, META, big))) == (400, "invalid_format")
    big = {"name": "x" * (policy.MAX_META_BYTES + 1)}
    assert code(alice.call("post", f"vaults/{vault}/items/", alice.item_body(vault, big, SECRET))) == (400, "invalid_format")
    body = alice.item_body(vault, META, SECRET)
    body["lookup_tags"] = [b64u(os.urandom(32)) for _ in range(policy.MAX_TAGS_PER_ITEM + 1)]
    assert code(alice.call("post", f"vaults/{vault}/items/", body)) == (400, "invalid_format")
    for tags in (["portal.example.com"], [b64u(os.urandom(16))], "tag", [None], {"a": 1}):
        assert code(alice.call("post", f"vaults/{vault}/items/", {**body, "lookup_tags": tags})) == (400, "invalid_format")
    assert not VaultItem.objects.using(h.DB).exists()


@override_settings(VAULT_MAX_ITEMS_PER_VAULT=2)
def test_a_vault_holds_a_limited_number_of_items(alice, vault):
    alice.create_item(vault, META, SECRET)
    alice.create_item(vault, META, SECRET)
    assert code(alice.call("post", f"vaults/{vault}/items/", alice.item_body(vault, META, SECRET))) == (400, "vault_full")


def test_an_item_stays_in_its_vault(alice, vault):
    """PUT cannot move an item into a vault the user may not write to - an
    item's vault is fixed."""
    shared = alice.create_vault("Technik")
    item_id = alice.create_item(vault, META, SECRET)
    body = alice.item_body(shared, META, SECRET, item_id=item_id, version=2)
    assert alice.call("put", f"items/{item_id}/", {**body, "vault_id": shared}).status_code == 200
    assert str(VaultItem.objects.using(h.DB).get(pk=item_id).vault_id) == vault


# ============================================================================== for login forms


def test_the_items_for_a_page_are_found_by_its_host(alice, vault):
    shared = alice.create_vault("Technik")
    portal = alice.create_item(vault, META, SECRET)
    router = alice.create_item(shared, {"name": "Router", "urls": ["https://example.com"]}, {"password": "r"})
    alice.create_item(shared, {"name": "Anderes", "urls": ["https://other.example.org"]}, {"password": "o"})
    alice.create_item(vault, {"name": "Notiz ohne Adresse"}, {"password": "n"})

    # The page's own host, and what was saved for the domain above it.
    found = alice.lookup("https://portal.example.com/login?next=/")
    assert sorted(item["id"] for item in found) == sorted([portal, router])
    assert {item["meta"]["name"] for item in found} == {"Kundenportal", "Router"}
    assert [item["id"] for item in alice.lookup("https://example.com/")] == [router]
    # Not the other way round, and no look-alikes.
    for url in ("https://example.org", "https://portal.example.com.evil.test", "https://evilexample.com",
                "https://xportal.example.org"):
        assert alice.lookup(url) == [], url
    # The secret of the chosen one is fetched on its own.
    assert alice.item(portal)["secret"] == SECRET


def test_the_server_sees_tags_not_hosts(alice, vault):
    alice.create_item(vault, META, SECRET)
    (tag,) = VaultItemTag.objects.using(h.DB).values_list("tag", flat=True)
    assert tag == lookup_tag(alice.vault_key(vault), "portal.example.com")
    assert "portal" not in tag and len(tag) == 43
    # The same host under another vault's key is another tag: no cross-vault matching.
    assert tag != lookup_tag(alice.vault_key(alice.create_vault("Technik")), "portal.example.com")


def test_a_lookup_only_reaches_the_users_own_vaults(alice, vault):
    """Even with a tag that exists on someone else's item (it cannot be
    computed without their vault key - here it is copied from the database)."""
    bob = h.client()
    bobs = bob.create_item(bob.personal_vault(), META, SECRET)
    foreign_tag = VaultItemTag.objects.using(h.DB).get(item_id=bobs).tag
    assert alice.ok("post", "lookup/", {"tags": [foreign_tag]}) == {"items": []}
    # A pending member does not get there either.
    shared = bob.create_vault("Technik")
    shared_item = bob.create_item(shared, META, SECRET)
    bob.add_member(shared, alice.user, "reader")
    shared_tag = VaultItemTag.objects.using(h.DB).get(item_id=shared_item).tag
    assert [item["id"] for item in alice.ok("post", "lookup/", {"tags": [shared_tag]})["items"]] == [shared_item]
    VaultMember.objects.using(h.DB).filter(vault_id=shared, user=alice.user).update(wrapped_key="")
    assert alice.ok("post", "lookup/", {"tags": [shared_tag]}) == {"items": []}


def test_a_lookup_takes_tags_and_nothing_else(alice, vault):
    for tags in (["portal.example.com"], "portal.example.com", [b64u(os.urandom(31))], {"host": "x"}, [1]):
        assert code(alice.call("post", "lookup/", {"tags": tags})) == (400, "invalid_format")
    too_many = [b64u(os.urandom(32)) for _ in range(policy.MAX_TAGS_PER_LOOKUP + 1)]
    assert code(alice.call("post", "lookup/", {"tags": too_many})) == (400, "invalid_format")
    assert alice.ok("post", "lookup/", {"tags": []}) == {"items": []}
    assert alice.ok("post", "lookup/", {}) == {"items": []}
    assert code(alice.call("post", "lookup/", ["x"])) == (400, "invalid_format")


def test_an_item_with_several_addresses_is_listed_once(alice, vault):
    meta = {"name": "Zwei Adressen", "urls": ["https://a.example.com", "https://example.com", "https://a.example.com/x"]}
    item_id = alice.create_item(vault, meta, SECRET)
    assert VaultItemTag.objects.using(h.DB).filter(item_id=item_id).count() == 2
    assert [item["id"] for item in alice.lookup("https://a.example.com")] == [item_id]
