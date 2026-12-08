"""The cryptography of the password manager (progeo/vault/protocol.py and
the reference client, tests/reference_client.py;
docs/specs/password_manager.md "Kryptographie"): the properties the design
rests on - and fixed vectors (vectors.json) that hold the protocol in place
for every other client."""

import json
import os
import uuid
from pathlib import Path

import pytest
from cryptography.exceptions import InvalidTag
from django.test import override_settings

from progeo.vault import policy, protocol
from progeo.vault.common import VaultError
from progeo.vault.protocol import b64u, b64u_bytes
from progeo.vault.tests import reference_client as rc

SUITES = [policy.SUITE_HYBRID, policy.SUITE_X25519]
VECTORS = json.loads(Path(__file__).with_name("vectors.json").read_text(encoding="utf-8"))
# The same values, made by the browser client (frontend/src/main/vault/browserVectors.spec.ts):
# what the browser writes, the backend's reference client has to open - and the other way round
# in the frontend's vaultCrypto.spec.ts.
BROWSER_VECTORS = json.loads(Path(__file__).with_name("browser_vectors.json").read_text(encoding="utf-8"))
ALL_VECTORS = pytest.mark.parametrize("vectors", [VECTORS, BROWSER_VECTORS], ids=["reference", "browser"])
KDF = {"alg": "argon2id", "memory_kib": 19456, "iterations": 2, "parallelism": 1, "salt": b64u(b"0123456789abcdef")}


def refused(function, *args):
    with pytest.raises(VaultError) as error:
        function(*args)
    return error.value.code


# ============================================================================== formats


def test_base64url_has_one_spelling():
    for data in (b"a", b"ab", b"abc", os.urandom(32), os.urandom(33)):
        text = b64u(data)
        assert "=" not in text and b64u_bytes(text) == data
    assert (b64u(b"a"), b64u(b"ab")) == ("YQ", "YWI")
    # Padding, the other alphabet, spare bits ("YR", "YWJ"), whitespace, nothing:
    # one value has one spelling.
    for wrong in ("YQ==", "YWI=", "a+b/", "YR", "YWJ", "YQ ", " YQ", "YQ\n", "", None, 5, b"YQ"):
        with pytest.raises(ValueError):
            b64u_bytes(wrong)


def test_an_encrypted_value_has_exactly_one_shape():
    key = os.urandom(32)
    value = rc.encrypt(key, b"secret", b"aad")
    assert protocol.encrypted(value, "f", 100) == value
    version, alg, nonce, ciphertext = value.split(".")
    assert (version, alg, len(b64u_bytes(nonce)), len(b64u_bytes(ciphertext))) == ("pgv1", "a256gcm", 12, 6 + 16)
    for wrong in (f"{version}.{alg}.{nonce}", f"{version}.{alg}.{nonce}.{ciphertext}.x", f"pgv2.{alg}.{nonce}.{ciphertext}",
                  f"{version}.chacha.{nonce}.{ciphertext}", f"{version}.{alg}.{nonce[:-2]}.{ciphertext}",
                  f"{version}.{alg}.{nonce}.{b64u(b'x' * 15)}", f"{version}.{alg}.{nonce}.{ciphertext}=",
                  f" {value}", value.encode(), None, 1, ["pgv1"]):
        assert refused(protocol.encrypted, wrong, "f", 100) == "invalid_format"
    assert refused(protocol.encrypted, value, "f", 5) == "invalid_format"  # larger than the field allows


def test_nonces_are_never_reused():
    key = os.urandom(32)
    nonces = {rc.encrypt(key, b"same", b"aad").split(".")[2] for _ in range(500)}
    assert len(nonces) == 500


def test_ids_are_random_uuids():
    good = str(uuid.uuid4())
    assert str(protocol.uuid_of(good, "id")) == good
    for wrong in (good.upper(), good.replace("-", ""), str(uuid.uuid1()), str(uuid.UUID(int=0)), "x", None, 1):
        assert refused(protocol.uuid_of, wrong, "id") == "invalid_format"


# ============================================================================== the master password


def test_the_key_derivation_is_argon2id_over_the_normalised_password():
    key = rc.master_key("Tresor-Äpfel", KDF)
    assert len(key) == 32
    assert key == rc.master_key("Tresor-Äpfel", KDF)
    # "Ä" typed as one character or as A + combining dots: the same password.
    assert key == rc.master_key("Tresor-Äpfel", KDF)
    assert key != rc.master_key("Tresor-Äpfel ", KDF)
    assert key != rc.master_key("Tresor-Äpfel", {**KDF, "salt": b64u(b"another salt 123")})
    assert key != rc.master_key("Tresor-Äpfel", {**KDF, "iterations": 3})


def test_one_master_key_many_separate_keys():
    """What the server checks tells nothing about the key that decrypts."""
    master = rc.master_key("Tresor-Äpfel", KDF)
    auth, kek = rc.subkey(master, protocol.INFO_AUTH), rc.subkey(master, protocol.INFO_KEK)
    assert len({master, auth, kek, rc.subkey(master, protocol.INFO_LOOKUP)}) == 4
    value = rc.encrypt(kek, b"private keys", b"aad")
    for other in (auth, master):
        with pytest.raises(InvalidTag):
            rc.decrypt(other, value, b"aad")


@pytest.mark.parametrize("weaker", [{"memory_kib": 1024}, {"iterations": 1}, {"parallelism": 0}, {"alg": "pbkdf2"}])
def test_a_client_refuses_a_weak_derivation_whoever_asks(weaker):
    """A server handing out weak parameters wants an auth key it can guess the
    password from - the client derives nothing with them."""
    with pytest.raises(rc.Refused):
        rc.master_key("Tresor-Äpfel", {**KDF, **weaker})


def test_the_server_refuses_a_weak_derivation_too():
    assert protocol.kdf(dict(KDF)) == KDF
    assert refused(protocol.kdf, {**KDF, "memory_kib": 19455}) == "weak_kdf"
    assert refused(protocol.kdf, {**KDF, "alg": "scrypt"}) == "weak_kdf"
    with override_settings(VAULT_KDF_MIN_MEMORY_KIB=1, VAULT_KDF_MIN_ITERATIONS=0):
        # No setting gets below a real floor.
        assert policy.kdf_minimum() == (8, 1, 1)


def test_the_recommendation_is_never_below_the_minimum():
    assert policy.kdf_recommended() == {"alg": "argon2id", "memory_kib": 65536, "iterations": 3, "parallelism": 4}
    with override_settings(VAULT_KDF_MIN_MEMORY_KIB=131072, VAULT_KDF_MIN_ITERATIONS=5):
        assert policy.kdf_recommended()["memory_kib"] == 131072 and policy.kdf_recommended()["iterations"] == 5


# ============================================================================== bound to its place


def test_a_ciphertext_only_decrypts_where_it_belongs():
    key = os.urandom(32)
    vault_id, item_id, other = str(uuid.uuid4()), str(uuid.uuid4()), str(uuid.uuid4())
    places = {
        "private keys": protocol.aad("private-keys", "u7"),
        "another user's private keys": protocol.aad("private-keys", "u8"),
        "vault name": protocol.aad("vault-name", vault_id, "kv1"),
        "vault name, next key": protocol.aad("vault-name", vault_id, "kv2"),
        "item key": protocol.aad("item-key", vault_id, item_id, "kv1"),
        "item key, other vault": protocol.aad("item-key", other, item_id, "kv1"),
        "item key, other item": protocol.aad("item-key", vault_id, other, "kv1"),
        "meta": protocol.aad("item-meta", item_id, "v1"),
        "meta, next version": protocol.aad("item-meta", item_id, "v2"),
        "meta, other item": protocol.aad("item-meta", other, "v1"),
        "secret": protocol.aad("item-secret", item_id, "v1"),
    }
    assert len(set(places.values())) == len(places)
    for name, aad in places.items():
        value = rc.encrypt(key, b"content", aad)
        assert rc.decrypt(key, value, aad) == b"content"
        for other_name, other_aad in places.items():
            if other_name != name:
                with pytest.raises(InvalidTag):
                    rc.decrypt(key, value, other_aad)


def test_a_changed_ciphertext_does_not_decrypt():
    key = os.urandom(32)
    value = rc.encrypt(key, b"the password", b"aad")
    version, alg, nonce, ciphertext = value.split(".")
    raw = bytearray(b64u_bytes(ciphertext))
    for position in (0, len(raw) // 2, len(raw) - 1):
        changed = bytearray(raw)
        changed[position] ^= 1
        with pytest.raises(InvalidTag):
            rc.decrypt(key, ".".join((version, alg, nonce, b64u(bytes(changed)))), b"aad")
    with pytest.raises(InvalidTag):
        rc.decrypt(key, ".".join((version, alg, b64u(os.urandom(12)), ciphertext)), b"aad")
    with pytest.raises(InvalidTag):
        rc.decrypt(os.urandom(32), value, b"aad")


# ============================================================================== keys for others


@pytest.mark.parametrize("suite", SUITES)
def test_a_sealed_key_opens_for_its_recipient_only(suite):
    alice, bob = rc.Keys.generate(suite), rc.Keys.generate(suite)
    vault_id = str(uuid.uuid4())
    vault_key = os.urandom(32)
    info = protocol.hpke_info(vault_id, 1, 7)
    sealed = rc.seal(suite, alice.enc_public, vault_key, info)
    assert alice.open(sealed, info) == vault_key
    with pytest.raises(InvalidTag):
        bob.open(sealed, info)
    # ... and only as what it was sealed as: this vault, this version, this user.
    for other in (protocol.hpke_info(str(uuid.uuid4()), 1, 7), protocol.hpke_info(vault_id, 2, 7),
                  protocol.hpke_info(vault_id, 1, 8)):
        with pytest.raises(InvalidTag):
            alice.open(sealed, other)
    # Sealing twice gives two ciphertexts (a fresh encapsulation each time).
    assert rc.seal(suite, alice.enc_public, vault_key, info) != sealed


@pytest.mark.parametrize("suite", SUITES)
def test_keys_and_sealed_keys_have_the_sizes_the_server_checks(suite):
    keys = rc.Keys.generate(suite)
    sizes = policy.KEM_SUITES[suite]
    assert len(b64u_bytes(keys.enc_public)) == sizes.public_key
    assert len(b64u_bytes(keys.sig_public)) == protocol.SIG_PUBLIC_KEY_BYTES
    sealed = rc.seal(suite, keys.enc_public, os.urandom(32), b"info")
    assert len(b64u_bytes(sealed.split(".")[2])) == sizes.sealed_key
    assert protocol.sealed_key(sealed, "wrapped_key", suite) == sealed
    assert protocol.enc_public_key(keys.enc_public, suite) == keys.enc_public
    other = next(name for name in SUITES if name != suite)
    assert refused(protocol.sealed_key, sealed, "wrapped_key", other) == "invalid_format"
    assert refused(protocol.enc_public_key, keys.enc_public, other) == "invalid_format"


def test_the_first_choice_is_post_quantum_hybrid():
    """A sealed vault key lies on the server for years: ML-KEM-768 with
    X25519, each alone would have to be broken."""
    assert policy.allowed_suites()[0] == policy.SUITE_HYBRID == "mlkem768x25519-hkdf-sha256-aes256gcm"
    assert policy.KEM_SUITES[policy.SUITE_HYBRID].public_key == 1184 + 32
    with override_settings(VAULT_KEM_SUITES=("rot13", policy.SUITE_X25519)):
        assert policy.allowed_suites() == (policy.SUITE_X25519,)


@pytest.mark.parametrize("suite", SUITES)
def test_private_keys_survive_their_storage(suite):
    keys = rc.Keys.generate(suite)
    again = rc.Keys.deserialize(keys.serialize())
    assert (again.suite, again.enc_public, again.sig_public, again.fingerprint) == \
        (keys.suite, keys.enc_public, keys.sig_public, keys.fingerprint)
    sealed = rc.seal(suite, keys.enc_public, b"k" * 32, b"info")
    assert again.open(sealed, b"info") == b"k" * 32
    assert protocol.verify_signature(keys.sig_public, b"message", again.sign(b"message"))


def test_a_fingerprint_names_exactly_one_set_of_keys():
    alice, bob = rc.Keys.generate(policy.SUITE_HYBRID), rc.Keys.generate(policy.SUITE_HYBRID)
    fingerprint = protocol.fingerprint(alice.suite, alice.sig_public, alice.enc_public)
    assert fingerprint == alice.fingerprint and len(fingerprint) == 64
    assert len({fingerprint, bob.fingerprint,
                protocol.fingerprint(alice.suite, bob.sig_public, alice.enc_public),
                protocol.fingerprint(alice.suite, alice.sig_public, bob.enc_public),
                protocol.fingerprint(policy.SUITE_X25519, alice.sig_public, alice.enc_public)}) == 5


def test_a_grant_signature_covers_everything_about_the_grant():
    granter = rc.Keys.generate(policy.SUITE_X25519)
    vault_id = str(uuid.uuid4())
    grant = (vault_id, 1, 10, 20, "f" * 64, "pgv1.suite.sealed")
    signature = granter.sign(protocol.grant_message(*grant))
    assert protocol.verify_signature(granter.sig_public, protocol.grant_message(*grant), signature)
    changes = [(str(uuid.uuid4()), 1, 10, 20, "f" * 64, "pgv1.suite.sealed"), (vault_id, 2, 10, 20, "f" * 64, "pgv1.suite.sealed"),
               (vault_id, 1, 11, 20, "f" * 64, "pgv1.suite.sealed"), (vault_id, 1, 10, 21, "f" * 64, "pgv1.suite.sealed"),
               (vault_id, 1, 10, 20, "e" * 64, "pgv1.suite.sealed"), (vault_id, 1, 10, 20, "f" * 64, "pgv1.suite.other")]
    for changed in changes:
        assert not protocol.verify_signature(granter.sig_public, protocol.grant_message(*changed), signature)
    # A grant is no key binding and the other way round: the labels differ.
    assert not protocol.verify_signature(granter.sig_public, protocol.key_binding_message(10, "suite", "key"), signature)
    assert not protocol.verify_signature(rc.Keys.generate(policy.SUITE_X25519).sig_public,
                                         protocol.grant_message(*grant), signature)
    for garbage in ("", "AAAA", None, b64u(os.urandom(64))):
        assert not protocol.verify_signature(granter.sig_public, protocol.grant_message(*grant), garbage)
    assert not protocol.verify_signature("not a key", protocol.grant_message(*grant), signature)


# ============================================================================== hosts


def test_hosts_and_their_tags():
    assert rc.host_of("https://Portal.Example.com:8443/login?x=1") == "portal.example.com"
    assert rc.host_of("portal.example.com/login") == "portal.example.com"
    assert rc.host_of("https://user:pw@example.com.") == "example.com"
    assert rc.hosts_above("a.b.example.com") == ["a.b.example.com", "b.example.com", "example.com"]
    assert rc.hosts_above("example.com") == ["example.com"]
    assert rc.hosts_above("localhost") == ["localhost"]
    key, other = os.urandom(32), os.urandom(32)
    tag = rc.lookup_tag(key, "portal.example.com")
    assert tag == rc.lookup_tag(key, "portal.example.com") and len(b64u_bytes(tag)) == 32
    assert len({tag, rc.lookup_tag(key, "example.com"), rc.lookup_tag(other, "portal.example.com")}) == 3
    assert protocol.lookup_tags([tag, tag], 5) == [tag]


# ============================================================================== fixed vectors


@ALL_VECTORS
def test_vectors_key_derivation(vectors):
    kdf = vectors["kdf"]
    master = rc.master_key(kdf["password"], kdf["params"])
    assert b64u(master) == kdf["master_key"]
    assert b64u(rc.subkey(master, protocol.INFO_AUTH)) == kdf["auth_key"]
    assert b64u(rc.subkey(master, protocol.INFO_KEK)) == kdf["kek"]
    assert vectors["protocol"] == protocol.LABEL == "progeo-vault/v1"


@ALL_VECTORS
@pytest.mark.parametrize("suite", SUITES)
def test_vectors_keys_and_grants(vectors, suite):
    user, vault = vectors["users"][suite], vectors["vault"]
    user_id, granter_id = vectors["user_id"], vectors["granter_id"]
    kek = b64u_bytes(vectors["kdf"]["kek"])
    private = rc.decrypt(kek, user["protected_private_keys"], protocol.aad("private-keys", f"u{user_id}"))
    assert private.decode() == user["private_keys"]
    keys = rc.Keys.deserialize(private)
    assert (keys.enc_public, keys.sig_public, keys.fingerprint) == \
        (user["enc_public_key"], user["sig_public_key"], user["fingerprint"])
    # Ed25519 is deterministic: the same signature again.
    binding = protocol.key_binding_message(user_id, suite, user["enc_public_key"])
    assert binding.decode() == user["key_binding_message"]
    assert keys.sign(binding) == user["key_signature"]
    # The grant: signed by the granter, sealed for exactly this user.
    message = protocol.grant_message(vault["id"], vault["key_version"], granter_id, user_id, user["fingerprint"],
                                     user["sealed_vault_key"])
    assert message.decode() == user["grant_message"]
    assert protocol.verify_signature(user["granter_sig_public_key"], message, user["grant_signature"])
    info = protocol.hpke_info(vault["id"], vault["key_version"], user_id)
    assert info.decode() == vault["hpke_info"]
    assert b64u(keys.open(user["sealed_vault_key"], info)) == vault["key"]
    assert protocol.sealed_key(user["sealed_vault_key"], "wrapped_key", suite)


@ALL_VECTORS
def test_vectors_vault_and_item(vectors):
    vault, item = vectors["vault"], vectors["item"]
    vault_key = b64u_bytes(vault["key"])
    assert rc.decrypt(vault_key, vault["name_encrypted"], protocol.aad("vault-name", vault["id"], "kv1")).decode() == vault["name"]
    item_key = rc.decrypt(vault_key, item["wrapped_item_key"], protocol.aad("item-key", vault["id"], item["id"], "kv1"))
    assert b64u(item_key) == item["key"]
    assert json.loads(rc.decrypt(item_key, item["meta_encrypted"], protocol.aad("item-meta", item["id"], "v1"))) == item["meta"]
    assert json.loads(rc.decrypt(item_key, item["secret_encrypted"], protocol.aad("item-secret", item["id"], "v1"))) == \
        item["secret"]
    assert b64u(rc.subkey(vault_key, protocol.INFO_LOOKUP)) == vault["lookup_key"]
    assert rc.lookup_tag(vault_key, item["lookup_host"]) == item["lookup_tag"]
    for value, limit in ((vault["name_encrypted"], policy.MAX_NAME_BYTES), (item["meta_encrypted"], policy.MAX_META_BYTES),
                         (item["secret_encrypted"], policy.MAX_SECRET_BYTES)):
        assert protocol.encrypted(value, "f", limit) == value
    assert protocol.wrapped_item_key(item["wrapped_item_key"]) == item["wrapped_item_key"]
