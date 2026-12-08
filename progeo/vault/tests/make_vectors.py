"""Writes vectors.json: fixed values of the password manager's protocol,
made with the reference client. Every other client - the browser's first of
all - has to reproduce what is deterministic (key derivation, fingerprints,
signatures, lookup tags) and to open what is not (encrypted values, sealed
keys). test_vault_protocol.py holds the reference client to them, so the
protocol cannot change unnoticed.

    python -m progeo.vault.tests.make_vectors

Only when the protocol changes on purpose (then: a new version label). The
keys in the file are test data - they protect nothing."""

import json
import os
from pathlib import Path

from progeo.vault import policy, protocol
from progeo.vault.protocol import b64u
from progeo.vault.tests import reference_client as rc

PATH = Path(__file__).with_name("vectors.json")
USER_ID = 4711
GRANTER_ID = 4712
VAULT_ID = "7d0b5a2e-3c1f-4e6a-9b8d-2f4a6c8e0b1d"
ITEM_ID = "1c9e7a5b-8d2f-4b3a-a6c4-e0f2b4d6a8c1"
PASSWORD = "Tresor-Hauptpasswort-Äpfel-4711"
META = {"name": "Kundenportal", "username": "technik@progeo.example", "urls": ["https://portal.example.com/login"]}
SECRET = {"password": "Portal-Passwort-geheim-0815", "notes": "PIN 2468"}


def build():
    kdf = {"alg": policy.KDF_ARGON2ID, "memory_kib": 19456, "iterations": 2, "parallelism": 1,
           "salt": b64u(os.urandom(16))}
    master = rc.master_key(PASSWORD, kdf)
    kek = rc.subkey(master, protocol.INFO_KEK)
    vault_key, item_key = os.urandom(32), os.urandom(32)
    info = protocol.hpke_info(VAULT_ID, 1, USER_ID)
    users = {}
    for suite in policy.KEM_SUITES:
        keys, granter = rc.Keys.generate(suite), rc.Keys.generate(suite)
        sealed = rc.seal(suite, keys.enc_public, vault_key, info)
        message = protocol.grant_message(VAULT_ID, 1, GRANTER_ID, USER_ID, keys.fingerprint, sealed)
        users[suite] = {
            "private_keys": keys.serialize().decode(),
            "enc_public_key": keys.enc_public,
            "sig_public_key": keys.sig_public,
            "fingerprint": keys.fingerprint,
            "key_binding_message": protocol.key_binding_message(USER_ID, suite, keys.enc_public).decode(),
            "key_signature": keys.sign(protocol.key_binding_message(USER_ID, suite, keys.enc_public)),
            "protected_private_keys": rc.encrypt(kek, keys.serialize(), protocol.aad("private-keys", f"u{USER_ID}")),
            "sealed_vault_key": sealed,
            "granter_sig_public_key": granter.sig_public,
            "grant_message": message.decode(),
            "grant_signature": granter.sign(message),
        }
    return {
        "protocol": protocol.LABEL,
        "user_id": USER_ID,
        "granter_id": GRANTER_ID,
        "kdf": {
            "password": PASSWORD, "params": kdf, "master_key": b64u(master),
            "auth_key": b64u(rc.subkey(master, protocol.INFO_AUTH)), "kek": b64u(kek),
        },
        "users": users,
        "vault": {
            "id": VAULT_ID, "key_version": 1, "key": b64u(vault_key), "hpke_info": info.decode(),
            "name": "Technik",
            "name_encrypted": rc.encrypt(vault_key, b"Technik", protocol.aad("vault-name", VAULT_ID, "kv1")),
            "lookup_key": b64u(rc.subkey(vault_key, protocol.INFO_LOOKUP)),
        },
        "item": {
            "id": ITEM_ID, "version": 1, "key": b64u(item_key),
            "wrapped_item_key": rc.encrypt(vault_key, item_key, protocol.aad("item-key", VAULT_ID, ITEM_ID, "kv1")),
            "meta": META,
            "meta_encrypted": rc.encrypt(item_key, json.dumps(META).encode(), protocol.aad("item-meta", ITEM_ID, "v1")),
            "secret": SECRET,
            "secret_encrypted": rc.encrypt(item_key, json.dumps(SECRET).encode(),
                                           protocol.aad("item-secret", ITEM_ID, "v1")),
            "lookup_host": "portal.example.com",
            "lookup_tag": rc.lookup_tag(vault_key, "portal.example.com"),
        },
    }


if __name__ == "__main__":
    PATH.write_text(json.dumps(build(), indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"written: {PATH}")  # noqa: T201 - a script run by hand
