"""Zero knowledge, proven (docs/specs/password_manager.md "Sicherheitsmodell"):

1. The server never gets a secret: not on the wire, not in the database, not
   in a log, an audit entry or an error report - checked over a whole life of
   a shared vault.
2. A client does not have to trust the server: keys it swapped, ciphertexts
   it moved, parameters it weakened are caught by the client.
3. No route of the module is without its gates, and none hands key material
   of one user to another."""

import base64
import json
import logging
import os
import re
from pathlib import Path

import pytest
from cryptography.exceptions import InvalidTag
from django.apps import apps
from django.conf import settings
from django.db import connection
from rest_framework.test import APIClient

from progeo.router import ProjectRouter
from progeo.sentry import _before_send
from progeo.tests import factories as f
from progeo.vault import audit, protocol, urls, views
from progeo.vault.models import Vault, VaultAudit, VaultItem, VaultKeyset, VaultMember, VaultSession
from progeo.vault.protocol import b64u
from progeo.vault.tests import helpers as h
from progeo.vault.tests.reference_client import Client, Keys, Refused, seal

pytestmark = pytest.mark.django_db

ALICE_MASTER = "Alices-Hauptpasswort-Zitronenfalter-91"
BOB_MASTER = "Bobs-Hauptpasswort-Nebelkrähe-37"
NEW_MASTER = "Alices-neues-Hauptpasswort-Eisvogel-55"
VAULT_NAME = "Geheimprojekt-Staudamm-Süd"
META = {"name": "Leitstand-Fernwartung-XK9", "username": "wartung.q7@progeo.example",
        "urls": ["https://leitstand-xk9.example.com/login"]}
SECRET = {"password": "Zugang-Leitstand-7hG!kP2#vQ", "notes": "Tresorraum-Code-663311", "totp": "KRSXG5CTMVRXEZLU"}
PERSONAL_META = {"name": "Privates-Bankkonto-ZZ", "urls": ["https://bank-zz.example.org"]}
PERSONAL_SECRET = {"password": "Bank-Passwort-9xY$wL4"}
CHANGED_SECRET = {"password": "Neuer-Zugang-Leitstand-3nB&tR8", "notes": "Tresorraum-Code-774422"}

PLAINTEXTS = [
    ALICE_MASTER, BOB_MASTER, NEW_MASTER, VAULT_NAME,
    META["name"], META["username"], "leitstand-xk9", SECRET["password"], SECRET["notes"], SECRET["totp"],
    PERSONAL_META["name"], "bank-zz", PERSONAL_SECRET["password"], CHANGED_SECRET["password"], CHANGED_SECRET["notes"],
]


def spellings(data: bytes) -> list:
    """A key as it could show up in text: base64url, base64, hex."""
    return [b64u(data), base64.b64encode(data).decode(), data.hex()]


class Recorder:
    """Everything the clients send and get - the server's whole view of them."""

    def __init__(self, monkeypatch):
        self.sent, self.received = [], []
        original = Client.call

        def call(client, method, path, data=None, session=True):
            self.sent.append(json.dumps([method, path, data], ensure_ascii=False))
            response = original(client, method, path, data, session)
            self.received.append(response.content.decode())
            return response

        monkeypatch.setattr(Client, "call", call)


def life_of_a_vault():
    """Two users, a shared and a personal vault, items read, found, changed,
    the key rotated, a master password changed. Returns the clients and every
    key the clients held on the way."""
    alice, bob = h.client(password=ALICE_MASTER), h.client(password=BOB_MASTER)
    keys, private = [], []
    for client in (alice, bob):
        stored = json.loads(client.keys.serialize())
        # The private keys as the client stores them (base64url), and raw.
        private += [stored["enc"], stored["sig"]]
        keys += [protocol.b64u_bytes(stored["enc"]), protocol.b64u_bytes(stored["sig"])]
    vault = alice.create_vault(VAULT_NAME)
    item = alice.create_item(vault, META, SECRET)
    personal = alice.personal_vault()
    alice.create_item(personal, PERSONAL_META, PERSONAL_SECRET)
    assert alice.add_member(vault, bob.user, "editor").status_code == 201
    keys += [alice.vault_key(vault), alice.vault_key(personal)]
    assert bob.vault_name(vault) == VAULT_NAME
    assert bob.item(item)["secret"] == SECRET
    assert [found["id"] for found in bob.lookup("https://leitstand-xk9.example.com/")] == [item]
    assert bob.update_item(item, META, CHANGED_SECRET).status_code == 200
    assert alice.rotate(vault).status_code == 200
    keys.append(alice.vault_key(vault))
    assert alice.item(item)["secret"] == CHANGED_SECRET
    assert alice.change_password(NEW_MASTER).status_code == 200
    assert Client(alice.user, NEW_MASTER).unlock().status_code == 200
    assert bob.unlock("ein falsches Passwort").status_code == 403
    return alice, bob, [*private, *(text for key in keys for text in spellings(key))]


def database_dump() -> str:
    """Every row of every table of the module, as the database holds it."""
    rows = []
    with connection.cursor() as cursor:
        for model in apps.get_app_config("vault").get_models():
            cursor.execute(f'SELECT row_to_json(t)::text FROM "{model._meta.db_table}" t')
            rows += [row[0] for row in cursor.fetchall()]
    return "\n".join(rows)


# ============================================================================== 1. the server never gets a secret


def test_no_secret_ever_reaches_the_server(monkeypatch, caplog):
    caplog.set_level(logging.DEBUG)
    wire = Recorder(monkeypatch)
    alice, bob, keys = life_of_a_vault()

    sent, received, stored = "\n".join(wire.sent), "\n".join(wire.received), database_dump()
    # The dump is the real thing: ciphertexts, sealed keys, audit entries.
    assert stored.count("pgv1.a256gcm.") > 5 and "item_secret_read" in stored and len(wire.sent) > 30
    for secret in [*PLAINTEXTS, *keys]:
        assert secret not in sent, f"sent to the server: {secret[:12]}..."
        assert secret not in received, f"in an answer of the server: {secret[:12]}..."
        assert secret not in stored, f"in the database: {secret[:12]}..."
        assert secret not in caplog.text, f"in a log: {secret[:12]}..."
    # What does go over the wire - the auth key, the session token - is not
    # kept: the database holds hashes, the logs nothing.
    for client in (alice, bob):
        assert client.session in received
        assert client.session not in stored and client.session not in caplog.text
    for line in wire.sent:
        for auth_key in re.findall(r'"(?:new_)?auth_key": "([^"]+)"', line):
            assert auth_key not in stored and auth_key not in caplog.text


def test_the_audit_log_cannot_hold_a_value():
    """Numbers, flags, short codes - a detail that could be a password, an
    address or a ciphertext is a programming error, caught before it is written."""
    audit.record(VaultAudit.Action.ITEM_UPDATED, version=3, held_key=True, role="editor", codes=["a", "b"])
    for value in (SECRET["password"], "two words", "https://leitstand-xk9.example.com/login", "x" * 65,
                  "pgv1.a256gcm.AAAA.BBBB" + "C" * 60, {"password": "x"}, ["ok", "not ok!"], 1.5, b"bytes", "new\nline"):
        with pytest.raises(ValueError):
            audit.record(VaultAudit.Action.ITEM_UPDATED, detail_value=value)
    assert VaultAudit.objects.using(h.DB).count() == 1


def test_an_error_never_repeats_what_was_sent():
    client = Client(h.member(), ALICE_MASTER)
    for field in ("auth_key", "protected_private_keys", "enc_public_key", "key_signature"):
        response = client.call("post", "keys/enroll/", client.enroll_body(**{field: ALICE_MASTER}))
        assert response.status_code == 400
        assert ALICE_MASTER not in response.content.decode()
    alice = h.client()
    vault = alice.personal_vault()
    for field in ("meta", "secret", "wrapped_item_key", "id"):
        body = {**alice.item_body(vault, META, SECRET), field: SECRET["password"]}
        response = alice.call("post", f"vaults/{vault}/items/", body)
        assert response.status_code == 400
        assert SECRET["password"] not in response.content.decode()
    response = alice.call("post", "keys/unlock/", {"auth_key": ALICE_MASTER})
    assert response.status_code == 400 and ALICE_MASTER not in response.content.decode()


def test_error_reports_carry_no_body_and_no_local_variables():
    """Sentry (progeo/sentry.py): an exception in a vault request reports the
    stack, not the request's keys and ciphertexts."""
    event = {
        "request": {"url": "https://portal.example.com/v1/vault/keys/unlock/", "data": {"auth_key": "the-auth-key"}},
        "exception": {"values": [{"stacktrace": {"frames": [{"vars": {"auth_key": "the-auth-key"}}]}}]},
        "threads": {"values": [{"stacktrace": {"frames": [{"vars": {"token": "the-session-token"}}]}}]},
    }
    cleaned = json.dumps(_before_send(event, {}))
    assert "the-auth-key" not in cleaned and "the-session-token" not in cleaned
    assert "/v1/vault/keys/unlock/" in cleaned


def test_no_admin_page_shows_key_material():
    from django.contrib import admin

    sensitive = {"protected_private_keys", "auth_verifier", "auth_salt", "kdf_salt", "wrapped_key", "grant_signature",
                 "wrapped_item_key", "meta", "secret", "token_hash", "name", "enc_public_key", "device_hash", "decoy"}
    registered = [model_admin for model, model_admin in admin.site._registry.items() if model._meta.app_label == "vault"]
    assert len(registered) == 4
    request = type("Request", (), {"user": f.make_user(is_superuser=True, staff=True)})()
    for model_admin in registered:
        shown = set(model_admin.list_display) | set(model_admin.fields or ()) | set(model_admin.search_fields)
        for inline in model_admin.inlines:
            shown |= set(inline.fields)
        assert not shown & sensitive, model_admin
        # Read-only: the admin changes no key, no member, no audit entry.
        assert not model_admin.has_add_permission(request)
        assert not model_admin.has_change_permission(request)
        assert not model_admin.has_delete_permission(request)
    # Sessions and items are not in the admin at all.
    assert not {VaultSession, VaultItem} & set(admin.site._registry)
    assert VaultAudit in admin.site._registry and "detail" not in admin.site._registry[VaultAudit].list_display


def test_nobody_gets_another_users_private_material():
    """Public keys are public; the encrypted private keys, the key derivation
    and the verifier are the user's own."""
    alice, bob = h.client(), h.client()
    vault = h.shared_vault(alice, (bob, "manager"))
    keyset = VaultKeyset.objects.using(h.DB).get(user=alice.user)
    answers = "".join(bob.call("get", path).content.decode() for path in (
        "status/", "users/", "vaults/", f"vaults/{vault}/", f"vaults/{vault}/items/", f"vaults/{vault}/audit/", "keys/kdf/"))
    assert alice.keys.fingerprint in answers  # the public part is there
    for private in (keyset.protected_private_keys, keyset.kdf_salt, keyset.auth_verifier, keyset.auth_salt,
                    VaultMember.objects.using(h.DB).get(vault_id=vault, user=alice.user).wrapped_key):
        assert private not in answers


# ============================================================================== 2. the client does not trust the server


@pytest.fixture
def shared():
    """Alice (manager) and Bob (reader) in a vault with one item."""
    alice, bob = h.client(), h.client()
    vault = h.shared_vault(alice, (bob, "reader"))
    item = alice.create_item(vault, META, SECRET)
    return alice, bob, vault, item


def bobs_row(vault, bob):
    return VaultMember.objects.using(h.DB).filter(vault_id=vault, user=bob.user)


def test_a_key_the_server_slipped_in_is_refused(shared):
    """The server seals a key of its own to Bob - what he would then encrypt
    with it, the server could read. Without the granter's signature on
    exactly that key Bob's client does not use it."""
    _alice, bob, vault, _item = shared
    servers_key = os.urandom(32)
    slipped = seal(bob.keys.suite, bob.keys.enc_public, servers_key, protocol.hpke_info(vault, 1, bob.user.pk))
    bobs_row(vault, bob).update(wrapped_key=slipped)
    with pytest.raises(Refused, match="signature does not verify"):
        bob.vault_key(vault)


def test_a_grant_cannot_be_put_into_someone_elses_name(shared):
    _alice, bob, vault, _item = shared
    mallory = h.client()
    keyset = VaultKeyset.objects.using(h.DB).get(user=mallory.user)
    bobs_row(vault, bob).update(granted_by=mallory.user, granted_by_fingerprint=keyset.fingerprint)
    with pytest.raises(Refused, match="signature does not verify"):
        bob.vault_key(vault)


def test_an_old_vault_key_cannot_be_passed_off_as_the_new_one(shared):
    alice, bob, vault, _item = shared
    old = bobs_row(vault, bob).get()
    assert alice.rotate(vault).status_code == 200
    bobs_row(vault, bob).update(wrapped_key=old.wrapped_key, grant_signature=old.grant_signature)
    with pytest.raises(Refused, match="signature does not verify"):
        bob.vault_key(vault)


def test_swapped_public_keys_are_noticed(shared):
    """The server shows Alice other keys for Bob - its own - so that she
    seals the next vault key to them. Her client knows Bob's fingerprint."""
    alice, bob, _vault, _item = shared
    servers = Keys.generate(bob.keys.suite)
    keyset = VaultKeyset.objects.using(h.DB).filter(user=bob.user)
    other_vault = alice.create_vault("Vertrieb")

    # Bob's public keys replaced, the binding signature left: not consistent.
    keyset.update(enc_public_key=servers.enc_public)
    with pytest.raises(Refused, match="not consistent"):
        alice.add_member(other_vault, bob.user, "reader")
    # Replaced completely and consistently - a full set of keys in Bob's name.
    keyset.update(
        enc_public_key=servers.enc_public, sig_public_key=servers.sig_public, fingerprint=servers.fingerprint,
        key_signature=servers.sign(protocol.key_binding_message(bob.user.pk, servers.suite, servers.enc_public)))
    with pytest.raises(Refused, match=r"keys of user .* changed"):
        alice.add_member(other_vault, bob.user, "reader")
    assert not VaultMember.objects.using(h.DB).filter(vault_id=other_vault, user=bob.user).exists()


def test_weakened_key_derivation_parameters_are_refused_before_anything_is_sent(monkeypatch):
    """The server asks for a cheap derivation to guess the master password
    from the auth key: the client derives nothing."""
    alice = Client(h.member(), ALICE_MASTER)
    alice.enroll()
    VaultKeyset.objects.using(h.DB).filter(user=alice.user).update(kdf_memory_kib=64, kdf_iterations=1)
    wire = Recorder(monkeypatch)
    with pytest.raises(Refused, match="below the minimum"):
        alice.unlock()
    assert [json.loads(line)[1] for line in wire.sent] == ["keys/kdf/"]


def test_private_keys_that_are_not_ones_own_are_refused():
    alice, bob = h.client(password=ALICE_MASTER), h.client(password=BOB_MASTER)
    alices = VaultKeyset.objects.using(h.DB).filter(user=alice.user)
    bobs = VaultKeyset.objects.using(h.DB).get(user=bob.user)
    original = alices.get().protected_private_keys
    # Someone else's encrypted keys: they do not open with Alice's password.
    alices.update(protected_private_keys=bobs.protected_private_keys)
    with pytest.raises(Refused, match="do not decrypt"):
        Client(alice.user, ALICE_MASTER).unlock()
    # Her own keys, but other public keys shown to the world in her name.
    alices.update(protected_private_keys=original, enc_public_key=bobs.enc_public_key)
    with pytest.raises(Refused, match="other public keys"):
        Client(alice.user, ALICE_MASTER).unlock()


def test_ciphertexts_moved_between_items_do_not_decrypt(shared):
    alice, bob, vault, item = shared
    other = alice.create_item(vault, {"name": "Anderer Eintrag"}, {"password": "anderes Passwort"})
    first, second = VaultItem.objects.using(h.DB).get(pk=item), VaultItem.objects.using(h.DB).get(pk=other)

    # Another item's password under this item's name (with its key, so the key fits).
    VaultItem.objects.using(h.DB).filter(pk=item).update(
        secret=second.secret, wrapped_item_key=second.wrapped_item_key)
    with pytest.raises(InvalidTag):
        bob.item(item)
    # Meta and secret of one item exchanged.
    VaultItem.objects.using(h.DB).filter(pk=item).update(
        secret=first.meta, meta=first.secret, wrapped_item_key=first.wrapped_item_key)
    with pytest.raises(InvalidTag):
        bob.item(item)
    VaultItem.objects.using(h.DB).filter(pk=item).update(secret=first.secret, meta=first.meta)
    assert bob.item(item)["secret"] == SECRET


def test_an_item_moved_to_another_vault_does_not_decrypt(shared):
    alice, _bob, _vault, item = shared
    VaultItem.objects.using(h.DB).filter(pk=item).update(vault_id=alice.personal_vault())
    with pytest.raises(InvalidTag):
        alice.item(item)


def test_an_old_password_cannot_be_put_back_under_the_new_version(shared):
    """Rolling a changed password back to the old ciphertext is noticed: the
    ciphertext is bound to the item's version."""
    alice, bob, _vault, item = shared
    old = VaultItem.objects.using(h.DB).get(pk=item)
    assert alice.update_item(item, META, CHANGED_SECRET).status_code == 200
    VaultItem.objects.using(h.DB).filter(pk=item).update(
        secret=old.secret, meta=old.meta, wrapped_item_key=old.wrapped_item_key)
    with pytest.raises(InvalidTag):
        bob.item(item)


def test_a_vault_name_from_another_vault_does_not_decrypt():
    alice = h.client()
    one, two = alice.create_vault("Eins"), alice.create_vault("Zwei")
    Vault.objects.using(h.DB).filter(pk=one).update(name=Vault.objects.using(h.DB).get(pk=two).name)
    with pytest.raises(InvalidTag):
        alice.vault_name(one)


# ============================================================================== 3. no route without its gates

SAMPLES = {"vault_id": "7d0b5a2e-3c1f-4e6a-9b8d-2f4a6c8e0b1d", "item_id": "1c9e7a5b-8d2f-4b3a-a6c4-e0f2b4d6a8c1",
           "user_id": "1"}
METHODS = ("get", "post", "put", "patch", "delete")


def send(api, method, path):
    return api.get(path) if method == "get" else getattr(api, method)(path, {}, format="json")


def routes():
    """(method, path, view class) of everything under /v1/vault/."""
    found = []
    for pattern in urls.urlpatterns:
        path = re.sub(r"\(\?P<(\w+)>[^)]*\)", lambda match: SAMPLES[match.group(1)], pattern.pattern.regex.pattern)
        view = pattern.callback.view_class
        found += [(method, "/v1/vault/" + path.strip("^$"), view) for method in METHODS if hasattr(view, method)]
    return found


def test_every_route_is_a_vault_view():
    found = routes()
    assert len(found) == 33
    for _method, path, view in found:
        assert issubclass(view, views._VaultView), path
        # No session cookie, no form posts: header logins and JSON only.
        assert [cls.__name__ for cls in view.authentication_classes] == ["JWTAuthentication", "ExpiringTokenAuthentication"]
        assert [cls.__name__ for cls in view.parser_classes] == ["JSONParser"]
        if issubclass(view, views._AdminView):
            assert view.permission == h.ADMIN and path.startswith("/v1/vault/admin/")
        else:
            assert view.permission == h.USE and not path.startswith("/v1/vault/admin/")
    # Only these work on a locked vault - none of them hands out vault data.
    open_views = {view.__name__ for _m, _p, view in found if not view.unlocked and not issubclass(view, views._AdminView)}
    assert open_views == {"StatusView", "EnrollView", "KdfView", "UnlockView", "LockView", "ResetView"}
    assert {view.__name__ for _m, _p, view in found if not view.two_factor} == {"StatusView"}


def test_every_route_refuses_who_is_not_logged_in():
    anonymous = APIClient()
    for method, path, _view in routes():
        response = send(anonymous, method, path)
        assert response.status_code == 401, (method, path)
        assert response["Cache-Control"] == "no-store"


def test_every_route_refuses_who_lacks_the_permission():
    """Customers, and staff without the permission - on every route."""
    for user in (f.make_user(), f.make_user(staff=True)):
        api = APIClient()
        api.force_authenticate(user=user)
        for method, path, _view in routes():
            response = send(api, method, path)
            assert response.status_code == 403, (method, path)
            assert response.json()["code"] == "permission_required", (method, path)


def test_every_route_but_the_status_wants_the_second_factor():
    api = APIClient()
    api.force_authenticate(user=h.member(h.USE, h.SHARE, h.ADMIN, two_factor=False))
    for method, path, view in routes():
        response = send(api, method, path)
        if view is views.StatusView:
            assert response.status_code == 200
        else:
            assert (response.status_code, response.json()["code"]) == (403, "two_factor_required"), (method, path)


def test_the_user_permission_does_not_open_the_administration():
    alice = h.client(h.USE, h.SHARE)
    for method, path, view in routes():
        if issubclass(view, views._AdminView):
            response = alice.call(method, path.removeprefix("/v1/vault/"), {})
            assert (response.status_code, response.json()["code"]) == (403, "permission_required"), (method, path)


def test_the_module_is_off_unless_switched_on():
    """No /v1/vault/ routes unless VAULT_ENABLED - the switch in v1/urls.py -
    and off by default (progeo/settings.py)."""
    root = Path(__file__).resolve().parents[2]
    v1_urls = (root / "v1" / "urls.py").read_text(encoding="utf-8")
    assert "include('progeo.vault.urls')" in v1_urls.split("if settings.VAULT_ENABLED:")[1]
    assert "include('progeo.vault.urls')" not in v1_urls.split("if settings.VAULT_ENABLED:")[0]
    production = (root / "settings.py").read_text(encoding="utf-8")
    assert 'VAULT_ENABLED = parse_boolean(os.getenv("VAULT_ENABLED", "0"))' in production
    assert 'VAULT_REQUIRE_2FA = parse_boolean(os.getenv("VAULT_REQUIRE_2FA", "1"))' in production


def test_the_tests_run_the_production_policy():
    """What the suite proves holds for the servers' defaults."""
    import progeo.settings as production

    for name in ("VAULT_REQUIRE_2FA", "VAULT_SESSION_IDLE_SECONDS", "VAULT_SESSION_MAX_SECONDS",
                 "VAULT_UNLOCK_FREE_FAILURES", "VAULT_UNLOCK_MAX_FAILURES", "VAULT_UNLOCK_LOCK_SECONDS",
                 "VAULT_KDF_MIN_MEMORY_KIB", "VAULT_KDF_MIN_ITERATIONS", "VAULT_MAX_ITEMS_PER_VAULT"):
        if os.getenv(name) is None:  # the default, not what a local django.env sets
            assert getattr(settings, name) == getattr(production, name), name


def test_the_vault_lives_in_the_default_database_only():
    """Not copied into project databases, their template or the demo."""
    assert "vault" in ProjectRouter.DEFAULT_ONLY_APPS
    router = ProjectRouter()
    assert router.allow_migrate(settings.DEMO_DATABASE, "vault") is False
    assert router.allow_migrate("default", "vault") is None


def test_the_permissions_are_in_no_default_set():
    """Nobody gets the password manager by being created - it is granted."""
    from progeo.v1.models import DEFAULT_STAFF_PERMISSIONS, DEFAULT_USER_PERMISSIONS, MODULE_PERMISSION_CODES

    codes = {h.USE, h.SHARE, h.ADMIN}
    assert codes <= set(MODULE_PERMISSION_CODES)
    assert not codes & {code for code, _label in (*DEFAULT_USER_PERMISSIONS, *DEFAULT_STAFF_PERMISSIONS)}
