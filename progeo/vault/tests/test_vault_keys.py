"""The gates of the password manager and a user's keys (progeo/vault/views.py,
keys.py; docs/specs/password_manager.md): who gets in at all, what the server
accepts as keys, unlocking with the master password - its throttle and the
session it opens -, changing and resetting it."""

import hashlib
import os

import pytest
from django.test import override_settings
from rest_framework.test import APIClient
from rest_framework_simplejwt.tokens import AccessToken

from progeo.tests import factories as f
from progeo.vault import keys, policy, protocol
from progeo.vault.models import Vault, VaultAudit, VaultKeyset, VaultMember, VaultSession
from progeo.vault.protocol import b64u
from progeo.vault.tests import helpers as h
from progeo.vault.tests.reference_client import Client, Keys

pytestmark = pytest.mark.django_db

STATUS = "/v1/vault/status/"
Action = VaultAudit.Action


def actions(**filters):
    return list(VaultAudit.objects.using(h.DB).filter(**filters).order_by("id").values_list("action", flat=True))


@pytest.fixture
def clock(monkeypatch):
    """The seconds the vault counts in (common.now), movable."""
    class Clock:
        now = 1_800_000_000

        def forward(self, seconds):
            self.now += seconds

    moved = Clock()
    for module in (keys, __import__("progeo.vault.audit", fromlist=["audit"])):
        monkeypatch.setattr(module, "now", lambda: moved.now)
    return moved


# ============================================================================== the gates


def test_without_a_login_401():
    response = APIClient().get(STATUS)
    assert response.status_code == 401
    assert response.json()["code"] == "not_authenticated"


def test_a_session_cookie_is_no_login(client):
    """Only header logins: nothing in the vault can be driven by another site
    through the browser's cookie."""
    client.force_login(h.member())
    assert client.get(STATUS).status_code == 401


def test_a_real_jwt_login_gets_in():
    user = h.member()
    api = APIClient()
    api.credentials(HTTP_AUTHORIZATION=f"Bearer {AccessToken.for_user(user)}")
    response = api.get(STATUS)
    assert response.status_code == 200
    assert response.json()["enrolled"] is False


def test_a_deactivated_user_is_out():
    user = h.member()
    token = AccessToken.for_user(user)
    user.is_active = False
    user.save()
    api = APIClient()
    api.credentials(HTTP_AUTHORIZATION=f"Bearer {token}")
    assert api.get(STATUS).status_code == 401


def test_without_the_permission_403_names_it():
    api = APIClient()
    api.force_authenticate(user=f.make_user())
    response = api.get(STATUS)
    assert response.status_code == 403
    assert response.json()["code"] == "permission_required"
    assert response.json()["missing_permissions"] == [h.USE]


def test_staff_need_the_permission_too():
    """Being staff opens no vault - the permission is held or it is not."""
    api = APIClient()
    api.force_authenticate(user=f.make_user(staff=True))
    assert api.get(STATUS).status_code == 403
    assert Client(f.make_user(staff=True), h.MASTER_PASSWORD).enroll().status_code == 403


def test_a_login_as_another_user_never_gets_into_a_vault():
    """Staff impersonating a user ("log in as"): not even the status."""
    superuser = f.make_user(is_superuser=True)
    alice = h.client()
    token = AccessToken.for_user(alice.user)
    token["impersonator_id"] = superuser.pk
    api = APIClient()
    api.credentials(HTTP_AUTHORIZATION=f"Bearer {token}", HTTP_X_VAULT_SESSION=alice.session)
    for method, path in (("get", STATUS), ("get", "/v1/vault/vaults/"), ("post", "/v1/vault/keys/unlock/"),
                         ("post", "/v1/vault/keys/reset/")):
        response = getattr(api, method)(path, format="json")
        assert response.status_code == 403, path
        assert response.json()["code"] == "impersonation"
    assert Action.DENIED in actions(user_id=alice.user.pk)


def test_without_a_second_factor_the_status_says_so_and_nothing_else_works():
    user = h.member(two_factor=False)
    client = Client(user, h.MASTER_PASSWORD)
    status = client.ok("get", "status/")
    assert status["two_factor_enabled"] is False and status["policy"]["two_factor_required"] is True
    response = client.enroll()
    assert response.status_code == 403
    assert response.json()["code"] == "two_factor_required"
    assert not VaultKeyset.objects.using(h.DB).exists()


@override_settings(VAULT_REQUIRE_2FA=False)
def test_the_second_factor_can_be_switched_off():
    assert Client(h.member(two_factor=False), h.MASTER_PASSWORD).enroll().status_code == 201


def test_answers_are_never_cached():
    alice = h.client()
    for response in (alice.call("get", "status/"), alice.call("get", "vaults/"), alice.call("get", "keys/kdf/")):
        assert response["Cache-Control"] == "no-store"
    assert APIClient().get(STATUS)["Cache-Control"] == "no-store"


def test_only_json_bodies():
    alice = h.client()
    response = alice.api.post("/v1/vault/keys/unlock/", {"auth_key": "x"}, format="multipart")
    assert response.status_code == 415


# ============================================================================== enrolling


@pytest.mark.parametrize("suite", [policy.SUITE_HYBRID, policy.SUITE_X25519])
def test_enrolling_stores_public_keys_and_ciphertext(suite):
    client = Client(h.member(), h.MASTER_PASSWORD, suite=suite)
    response = client.enroll()
    assert response.status_code == 201
    keyset = VaultKeyset.objects.using(h.DB).get(user=client.user)
    assert keyset.suite == suite
    assert keyset.fingerprint == client.keys.fingerprint == response.json()["fingerprint"]
    assert keyset.enc_public_key == client.keys.enc_public
    assert keyset.protected_private_keys.startswith("pgv1.a256gcm.")
    personal = Vault.objects.using(h.DB).get(owner=client.user)
    assert personal.kind == Vault.Kind.PERSONAL
    assert VaultMember.objects.using(h.DB).get(vault=personal).role == VaultMember.Role.MANAGER
    assert client.ok("get", "status/")["enrolled"] is True
    assert actions(user_id=client.user.pk) == [Action.KEYS_ENROLLED, Action.VAULT_CREATED]


def test_enrolling_twice_is_refused():
    client = h.client()
    first = VaultKeyset.objects.using(h.DB).get(user=client.user).fingerprint
    response = Client(client.user, "another password").enroll()
    assert response.status_code == 409
    assert response.json()["code"] == "already_enrolled"
    assert VaultKeyset.objects.using(h.DB).get(user=client.user).fingerprint == first


@pytest.mark.parametrize("weaker", [
    {"memory_kib": 19455},              # below the minimum
    {"memory_kib": 8192},
    {"iterations": 1},
    {"parallelism": 0},
    {"alg": "pbkdf2-sha256"},
    {"alg": "argon2i"},
])
def test_a_weak_key_derivation_is_refused(weaker):
    client = Client(h.member(), h.MASTER_PASSWORD)
    body = client.enroll_body()
    body["kdf"].update(weaker)
    response = client.call("post", "keys/enroll/", body)
    assert response.status_code == 400
    assert response.json()["code"] == "weak_kdf"
    assert response.json()["policy"]["minimum"]["memory_kib"] == 19456
    assert not VaultKeyset.objects.using(h.DB).exists()


@pytest.mark.parametrize("broken", [
    {"memory_kib": 2 * 1024 * 1024},    # no browser computes that: a lock-out
    {"iterations": 1000},
    {"parallelism": 64},
    {"memory_kib": "65536"},
    {"iterations": True},
    {"salt": b64u(b"short")},
    {"salt": "not base64!"},
    {"salt": None},
])
def test_key_derivation_parameters_out_of_range_are_refused(broken):
    client = Client(h.member(), h.MASTER_PASSWORD)
    body = client.enroll_body()
    body["kdf"].update(broken)
    response = client.call("post", "keys/enroll/", body)
    assert response.status_code == 400
    assert response.json()["code"] == "invalid_format"


@override_settings(VAULT_KDF_MIN_MEMORY_KIB=65536, VAULT_KDF_MIN_ITERATIONS=3)
def test_the_minimum_follows_the_settings():
    client = Client(h.member(), h.MASTER_PASSWORD)
    body = client.enroll_body()
    body["kdf"].update(memory_kib=19456, iterations=2)
    assert client.call("post", "keys/enroll/", body).json()["code"] == "weak_kdf"


def test_the_auth_key_is_a_key_not_a_password():
    """32 bytes derived in the client - a client that sends the password
    itself (or anything shorter, longer, padded) is refused."""
    client = Client(h.member(), h.MASTER_PASSWORD)
    for wrong in (h.MASTER_PASSWORD, b64u(b"k" * 16), b64u(b"k" * 33), b64u(b"k" * 32) + "=", "", None, 12345):
        response = client.call("post", "keys/enroll/", client.enroll_body(auth_key=wrong))
        assert response.status_code == 400, wrong
        assert response.json()["code"] == "invalid_format"
    assert not VaultKeyset.objects.using(h.DB).exists()


def test_the_verifier_is_not_the_auth_key():
    """What the database holds does not unlock: a salted hash of the auth key."""
    client = Client(h.member(), h.MASTER_PASSWORD)
    body = client.enroll_body()
    assert client.call("post", "keys/enroll/", body).status_code == 201
    keyset = VaultKeyset.objects.using(h.DB).get(user=client.user)
    auth_key = protocol.b64u_bytes(body["auth_key"])
    assert body["auth_key"] not in (keyset.auth_verifier, keyset.auth_salt)
    assert keyset.auth_verifier == hashlib.sha256(bytes.fromhex(keyset.auth_salt) + auth_key).hexdigest()
    # The hash itself, sent as the key, is wrong.
    response = client.call("post", "keys/unlock/", {"auth_key": b64u(bytes.fromhex(keyset.auth_verifier))})
    assert response.json()["code"] == "unlock_failed"


def test_private_keys_must_come_encrypted():
    client = Client(h.member(), h.MASTER_PASSWORD)
    body = client.enroll_body()
    for plain in (client.keys.serialize().decode(), b64u(client.keys.serialize()), "pgv1.a256gcm.AAAA.BBBB",
                  "pgv1.none." + b64u(b"n" * 12) + "." + b64u(b"c" * 64), {"sig": "..."}, ""):
        response = client.call("post", "keys/enroll/", {**body, "protected_private_keys": plain})
        assert response.status_code == 400
        assert response.json()["code"] == "invalid_format"
    assert not VaultKeyset.objects.using(h.DB).exists()


def test_the_signing_key_must_vouch_for_the_encryption_key():
    client = Client(h.member(), h.MASTER_PASSWORD)
    body = client.enroll_body()
    stranger = Keys.generate(client.suite)
    forged = stranger.sign(protocol.key_binding_message(client.user.pk, client.suite, body["enc_public_key"]))
    response = client.call("post", "keys/enroll/", {**body, "key_signature": forged})
    assert response.status_code == 400
    assert response.json()["code"] == "invalid_signature"
    # ... and an encryption key swapped after signing.
    response = client.call("post", "keys/enroll/", {**body, "enc_public_key": stranger.enc_public})
    assert response.json()["code"] == "invalid_signature"
    assert not VaultKeyset.objects.using(h.DB).exists()


def test_nobody_enrolls_with_another_users_keys():
    """The key signature names the user: Bob cannot register Alice's public
    keys as his (and get keys sealed that Alice's private key opens)."""
    alice, bob = Client(h.member(), h.MASTER_PASSWORD), Client(h.member(), h.MASTER_PASSWORD)
    response = bob.call("post", "keys/enroll/", alice.enroll_body())
    assert response.status_code == 400
    assert response.json()["code"] == "invalid_signature"


def test_unknown_suites_and_wrong_key_sizes_are_refused():
    client = Client(h.member(), h.MASTER_PASSWORD)
    body = client.enroll_body()
    assert client.call("post", "keys/enroll/", {**body, "suite": "rsa-2048"}).json()["code"] == "unsupported_suite"
    assert client.call("post", "keys/enroll/", {**body, "suite": None}).json()["code"] == "unsupported_suite"
    for field, value in (("enc_public_key", b64u(os.urandom(32))), ("sig_public_key", b64u(os.urandom(31))),
                         ("key_signature", b64u(os.urandom(63)))):
        response = client.call("post", "keys/enroll/", {**body, field: value})
        assert response.status_code == 400, field
        assert response.json()["code"] == "invalid_format"


@override_settings(VAULT_KEM_SUITES=(policy.SUITE_HYBRID,))
def test_a_suite_switched_off_takes_no_new_keys():
    response = Client(h.member(), h.MASTER_PASSWORD, suite=policy.SUITE_X25519).enroll()
    assert response.status_code == 400
    assert response.json() == {"success": False, "code": "unsupported_suite", "reason": "suite: not supported.",
                               "suites": [policy.SUITE_HYBRID]}


def test_a_broken_personal_vault_enrolls_nothing():
    """All or nothing: no keyset without its vault."""
    client = Client(h.member(), h.MASTER_PASSWORD)
    body = client.enroll_body()
    body["personal_vault"]["grant_signature"] = b64u(os.urandom(64))
    response = client.call("post", "keys/enroll/", body)
    assert response.status_code == 400
    assert response.json()["code"] == "invalid_signature"
    assert not VaultKeyset.objects.using(h.DB).exists()
    assert not Vault.objects.using(h.DB).exists()
    assert actions() == []


# ============================================================================== unlocking


def test_the_right_master_password_unlocks():
    client = Client(h.member(), h.MASTER_PASSWORD)
    client.enroll()
    enrolled = client.keys
    client.keys = None
    response = client.unlock()
    assert response.status_code == 200
    # The private keys came back out of the ciphertext - the same ones.
    assert client.keys.serialize() == enrolled.serialize()
    assert client.ok("get", "status/")["unlocked"] is True
    assert client.call("get", "vaults/").status_code == 200
    assert actions(user_id=client.user.pk)[-1] == Action.UNLOCKED


def test_the_session_token_is_stored_as_its_hash_only():
    client = h.client()
    session = VaultSession.objects.using(h.DB).get(user=client.user)
    assert session.token_hash == hashlib.sha256(client.session.encode()).hexdigest()
    assert client.session not in str(VaultSession.objects.using(h.DB).values())
    assert len(client.session) >= 43  # 256 random bits


def test_a_wrong_master_password_is_refused_counted_and_logged():
    client = Client(h.member(), h.MASTER_PASSWORD)
    client.enroll()
    response = client.unlock("not the master password")
    assert response.status_code == 403
    assert response.json()["code"] == "unlock_failed"
    assert "protected_private_keys" not in response.json() and "session" not in response.json()
    assert VaultKeyset.objects.using(h.DB).get(user=client.user).failed_unlocks == 1
    assert not VaultSession.objects.using(h.DB).exists()
    assert actions(user_id=client.user.pk)[-1] == Action.UNLOCK_FAILED


def test_the_right_password_resets_the_count():
    client = Client(h.member(), h.MASTER_PASSWORD)
    client.enroll()
    client.unlock("wrong")
    client.unlock("wrong again")
    assert client.unlock().status_code == 200
    assert VaultKeyset.objects.using(h.DB).get(user=client.user).failed_unlocks == 0


def test_after_the_free_tries_every_further_one_has_to_wait(clock):
    client = Client(h.member(), h.MASTER_PASSWORD)
    client.enroll()
    for _ in range(3):
        assert client.unlock("wrong").status_code == 403
    # Now waiting: even the right password is refused, unchecked and uncounted.
    response = client.unlock()
    assert response.status_code == 429
    assert response.json()["code"] == "unlock_throttled"
    assert response["Retry-After"] == "2" and response.json()["retry_after"] == 2
    assert VaultKeyset.objects.using(h.DB).get(user=client.user).failed_unlocks == 3
    clock.forward(2)
    assert client.unlock("wrong").status_code == 403
    # The wait doubles.
    clock.forward(2)
    assert client.unlock().status_code == 429
    clock.forward(2)
    assert client.unlock().status_code == 200


def test_too_many_wrong_passwords_lock_the_keyset(clock):
    client = Client(h.member(), h.MASTER_PASSWORD)
    client.enroll()
    for _ in range(10):
        clock.forward(301)  # past any wait
        assert client.unlock("wrong").status_code == 403
    keyset = VaultKeyset.objects.using(h.DB).get(user=client.user)
    assert keyset.locked_until == clock.now + 15 * 60
    assert actions(user_id=client.user.pk)[-1] == Action.UNLOCK_LOCKED
    clock.forward(15 * 60 - 1)
    response = client.unlock()
    assert response.status_code == 429 and response.json()["retry_after"] == 1
    clock.forward(1)
    assert client.unlock().status_code == 200
    assert VaultKeyset.objects.using(h.DB).get(user=client.user).locked_until == 0


def test_the_lock_is_the_users_own(clock):
    """Wrong passwords for one keyset do not slow down anyone else."""
    alice, bob = Client(h.member(), h.MASTER_PASSWORD), Client(h.member(), h.MASTER_PASSWORD)
    alice.enroll(), bob.enroll()
    for _ in range(4):
        alice.unlock("wrong")
    assert bob.unlock().status_code == 200


def test_the_key_derivation_is_only_the_users_own():
    alice = h.client()
    stranger = Client(h.member(), h.MASTER_PASSWORD)
    response = stranger.call("get", "keys/kdf/")
    assert response.status_code == 404
    assert response.json()["code"] == "not_enrolled"
    assert stranger.call("post", "keys/unlock/", {"auth_key": alice.auth_key()}).status_code == 404


def test_one_users_auth_key_does_not_unlock_another():
    alice, bob = h.client(), h.client(password="Bobs Hauptpasswort")
    response = bob.call("post", "keys/unlock/", {"auth_key": alice.auth_key()}, session=False)
    assert response.status_code == 403


# ============================================================================== the unlocked session

LOCKED_ENDPOINTS = [
    ("get", "vaults/"), ("post", "vaults/"), ("get", "users/"), ("post", "lookup/"), ("post", "keys/password/"),
    ("get", "activity/"),
    ("get", "vaults/{vault}/"), ("patch", "vaults/{vault}/"), ("delete", "vaults/{vault}/"),
    ("post", "vaults/{vault}/members/"), ("patch", "vaults/{vault}/members/1/"), ("delete", "vaults/{vault}/members/1/"),
    ("post", "vaults/{vault}/rotate/"), ("get", "vaults/{vault}/audit/"),
    ("get", "vaults/{vault}/items/"), ("post", "vaults/{vault}/items/"),
    ("get", "items/{item}/"), ("put", "items/{item}/"), ("delete", "items/{item}/"),
]


def test_a_login_alone_opens_nothing():
    """Without the session of an unlock every endpoint with vault data
    refuses - a stolen login is not enough."""
    alice = h.client()
    vault = alice.personal_vault()
    item = alice.create_item(vault, {"name": "x"}, {"password": "y"})
    token = alice.session
    for session in (None, "", "A" * 43, token[:-1] + ("A" if token[-1] != "A" else "B"), token * 4):
        alice.session = session
        for method, path in LOCKED_ENDPOINTS:
            response = alice.call(method, path.format(vault=vault, item=item), {})
            assert response.status_code == 403, (method, path)
            assert response.json()["code"] == "vault_locked", (method, path)
    alice.session = token
    assert alice.item(item)["secret"] == {"password": "y"}


def test_a_session_is_the_users_own():
    alice, bob = h.client(), h.client()
    bob.session = alice.session
    response = bob.call("get", "vaults/")
    assert response.status_code == 403
    assert response.json()["code"] == "vault_locked"


def test_an_idle_session_locks_itself(clock):
    alice = h.client()
    clock.forward(15 * 60 - 1)
    assert alice.call("get", "vaults/").status_code == 200
    # Used: the idle time starts again.
    clock.forward(15 * 60 - 1)
    assert alice.call("get", "vaults/").status_code == 200
    clock.forward(15 * 60)
    assert alice.call("get", "vaults/").json()["code"] == "vault_locked"
    assert not VaultSession.objects.using(h.DB).exists()
    assert alice.ok("get", "status/")["unlocked"] is False


def test_a_session_ends_after_its_lifetime_however_busy(clock):
    alice = h.client()
    for _ in range(8 * 6 - 1):
        clock.forward(10 * 60)
        assert alice.call("get", "vaults/").status_code == 200
    clock.forward(10 * 60)
    assert alice.call("get", "vaults/").json()["code"] == "vault_locked"


@override_settings(VAULT_SESSION_IDLE_SECONDS=60, VAULT_SESSION_MAX_SECONDS=120)
def test_the_session_times_follow_the_settings(clock):
    alice = h.client()
    assert alice.ok("get", "status/")["policy"]["session"] == {"idle_seconds": 60, "max_seconds": 120}
    clock.forward(60)
    assert alice.call("get", "vaults/").status_code == 403


def test_the_frontend_may_send_the_session_token_and_no_other_site():
    """The browser asks first (CORS preflight) whether a page may send the
    X-Vault-Session header: yes for the frontend's origin, no for any other."""
    def preflight(origin):
        return APIClient().options(
            "/v1/vault/vaults/", HTTP_ORIGIN=origin, HTTP_ACCESS_CONTROL_REQUEST_METHOD="GET",
            HTTP_ACCESS_CONTROL_REQUEST_HEADERS="authorization,x-vault-session")

    with override_settings(CORS_ALLOWED_ORIGINS=["https://app.example"], CORS_ALLOWED_ORIGIN_REGEXES=[]):
        allowed = preflight("https://app.example")
        assert allowed["Access-Control-Allow-Origin"] == "https://app.example"
        assert "x-vault-session" in allowed["Access-Control-Allow-Headers"].lower()
        assert "Access-Control-Allow-Origin" not in preflight("https://evil.example")


def test_locking_ends_the_session():
    alice = h.client()
    token = alice.session
    assert alice.lock().json() == {"locked": True, "sessions": 1}
    alice.session = token
    assert alice.call("get", "vaults/").json()["code"] == "vault_locked"
    assert actions(user_id=alice.user.pk)[-1] == Action.LOCKED


def test_locking_everywhere_ends_every_session_of_the_user():
    alice = h.client()
    second = Client(alice.user, h.MASTER_PASSWORD)
    second.unlock()
    bob = h.client()
    assert alice.lock(everywhere=True).json()["sessions"] == 2
    assert second.call("get", "vaults/").json()["code"] == "vault_locked"
    assert bob.call("get", "vaults/").status_code == 200


def test_deactivating_a_user_ends_their_sessions():
    alice = h.client()
    alice.user.is_active = False
    alice.user.save()
    assert not VaultSession.objects.using(h.DB).filter(user=alice.user).exists()


def test_an_administrator_can_lock_a_users_vault_everywhere():
    alice = h.client()
    admin = Client(h.member(h.USE, h.ADMIN), "admin")
    assert admin.ok("delete", f"admin/users/{alice.user.pk}/sessions/") == {"revoked": 1}
    assert alice.call("get", "vaults/").json()["code"] == "vault_locked"
    assert alice.call("delete", f"admin/users/{alice.user.pk}/sessions/").status_code == 403


# ============================================================================== a new master password


def test_changing_the_master_password():
    alice = h.client()
    other_device = Client(alice.user, h.MASTER_PASSWORD)
    other_device.unlock()
    fingerprint = alice.keys.fingerprint
    old_salt = VaultKeyset.objects.using(h.DB).get(user=alice.user).kdf_salt

    response = alice.change_password("Ein ganz neues Hauptpasswort 2027")
    assert response.status_code == 200
    assert response.json() == {"changed": True, "sessions_ended": 1}
    # This session goes on, every other one is over.
    assert alice.call("get", "vaults/").status_code == 200
    assert other_device.call("get", "vaults/").json()["code"] == "vault_locked"
    # The old password is wrong now, the new one opens the same keys.
    assert other_device.unlock(h.MASTER_PASSWORD).status_code == 403
    again = Client(alice.user, "Ein ganz neues Hauptpasswort 2027")
    assert again.unlock().status_code == 200
    assert again.keys.fingerprint == fingerprint
    keyset = VaultKeyset.objects.using(h.DB).get(user=alice.user)
    assert keyset.kdf_salt != old_salt and keyset.password_changed_at is not None
    assert actions(user_id=alice.user.pk).count(Action.PASSWORD_CHANGED) == 1


def test_changing_needs_the_current_master_password_again():
    """An unlocked session left open is not enough to take the vault over."""
    alice = h.client()
    kdf = alice.new_kdf()
    new_auth, kek = alice._from_password("neu", kdf)
    body = {"auth_key": b64u(os.urandom(32)), "kdf": kdf, "new_auth_key": b64u(new_auth),
            "protected_private_keys": alice._protect(kek)}
    response = alice.call("post", "keys/password/", body)
    assert response.status_code == 403
    assert response.json()["code"] == "unlock_failed"
    assert VaultKeyset.objects.using(h.DB).get(user=alice.user).failed_unlocks == 1
    assert Client(alice.user, h.MASTER_PASSWORD).unlock().status_code == 200


def test_a_new_master_password_needs_a_new_salt_and_a_strong_derivation():
    alice = h.client()
    keyset = VaultKeyset.objects.using(h.DB).get(user=alice.user)
    response = alice.change_password("neu", kdf=alice.new_kdf(salt=keyset.kdf_salt))
    assert response.status_code == 400
    response = alice.change_password("neu", kdf=alice.new_kdf(memory_kib=1024))
    assert response.json()["code"] == "weak_kdf"
    assert Client(alice.user, h.MASTER_PASSWORD).unlock().status_code == 200


# ============================================================================== reset


def login_password(client, password="Login-Passwort-2026!"):
    client.user.set_password(password)
    client.user.save()
    return password


def test_a_reset_needs_the_login_password():
    alice = h.client()
    login_password(alice)
    response = alice.call("post", "keys/reset/", {"password": "falsch"})
    assert response.status_code == 403
    assert response.json()["code"] == "wrong_password"
    assert alice.call("post", "keys/reset/", {}).status_code == 403
    assert VaultKeyset.objects.using(h.DB).filter(user=alice.user).exists()


def test_the_master_password_is_not_the_login_password():
    alice = h.client()
    login_password(alice)
    assert alice.call("post", "keys/reset/", {"password": h.MASTER_PASSWORD}).status_code == 403


def test_a_reset_throws_keys_personal_vault_and_sessions_away():
    alice = h.client()
    password = login_password(alice)
    personal = alice.personal_vault()
    alice.create_item(personal, {"name": "Bank"}, {"password": "geheim"})
    old_fingerprint = alice.keys.fingerprint

    response = alice.call("post", "keys/reset/", {"password": password}, session=False)
    assert response.status_code == 200
    assert response.json() == {"reset": True, "vaults_lost": [], "vaults_pending": []}
    assert not VaultKeyset.objects.using(h.DB).filter(user=alice.user).exists()
    assert not Vault.objects.using(h.DB).filter(pk=personal).exists()
    assert not VaultSession.objects.using(h.DB).filter(user=alice.user).exists()
    assert alice.call("get", "vaults/").json()["code"] == "vault_locked"
    assert actions(user_id=alice.user.pk)[-1] == Action.KEYS_RESET

    # A new start: new master password, new keys, an empty personal vault.
    again = Client(alice.user, "Neues Hauptpasswort").setup()
    assert again.keys.fingerprint != old_fingerprint
    assert again.items(again.personal_vault()) == []


def test_without_a_login_password_only_an_administrator_resets():
    alice = h.client()
    alice.user.set_unusable_password()
    alice.user.save()
    response = alice.call("post", "keys/reset/", {"password": ""})
    assert response.status_code == 403
    assert response.json()["code"] == "reauth_unavailable"

    admin = Client(h.member(h.USE, h.ADMIN), "admin")
    assert admin.call("post", f"admin/users/{alice.user.pk}/reset/", {}).status_code == 200
    assert not VaultKeyset.objects.using(h.DB).filter(user=alice.user).exists()
    entry = VaultAudit.objects.using(h.DB).filter(action=Action.KEYS_RESET).get()
    assert (entry.user_id, entry.target_user_id, entry.detail["by_admin"]) == (admin.user.pk, alice.user.pk, True)


def test_resetting_other_users_is_the_administrators():
    alice, bob = h.client(), h.client()
    assert bob.call("post", f"admin/users/{alice.user.pk}/reset/", {}).status_code == 403
    assert VaultKeyset.objects.using(h.DB).filter(user=alice.user).exists()


def test_the_status_tells_a_client_where_it_stands():
    client = Client(h.member(h.USE, h.SHARE), h.MASTER_PASSWORD)
    status = client.ok("get", "status/")
    assert (status["enrolled"], status["unlocked"], status["fingerprint"]) == (False, False, None)
    assert status["permissions"] == {"share": True, "admin": False}
    assert status["policy"]["suites"] == [policy.SUITE_HYBRID, policy.SUITE_X25519]
    assert status["policy"]["kdf"]["recommended"] == {"alg": "argon2id", "memory_kib": 65536, "iterations": 3,
                                                       "parallelism": 4}
    client.setup()
    status = client.ok("get", "status/")
    assert (status["enrolled"], status["unlocked"], status["fingerprint"]) == (True, True, client.keys.fingerprint)
