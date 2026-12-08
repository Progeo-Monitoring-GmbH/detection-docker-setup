"""A complete client of the password manager, in Python - the tests' side of
the zero-knowledge protocol (docs/specs/password_manager.md, "Kryptographie")
and the model for the browser's.

Everything secret happens here, as it has to in a real client: the master
password and the keys derived from it, the private keys, the vault and item
keys, every plaintext. The server only ever gets what `Client.api` sends.

A client does not trust the server:
- it refuses key-derivation parameters below the policy's minimum (a server
  that hands out weak ones wants to guess the master password);
- it checks that the private keys it decrypted belong to the public keys the
  server shows;
- it accepts a vault key only with a valid signature of who granted it, made
  with keys whose fingerprint it has seen before (`pinned`, trust on first
  use - a real client lets users compare fingerprints out of band);
- every ciphertext is bound to its place (protocol.aad): a value the server
  moved, mixed up or rolled back does not decrypt.
"""

import functools
import hashlib
import hmac
import json
import os
import unicodedata
import uuid
from urllib.parse import urlsplit

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives import hashes, hpke
from cryptography.hazmat.primitives.asymmetric import ed25519, mlkem, x25519
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.argon2 import Argon2id
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from rest_framework.test import APIClient

from progeo.vault import policy, protocol
from progeo.vault.protocol import b64u, b64u_bytes

BASE = "/v1/vault/"
MLKEM_PUBLIC = 1184
MLKEM_SEED = 64


class Refused(Exception):
    """The client does not go on: what the server sent cannot be trusted."""


# ---------------------------------------------------------------------------- primitives

@functools.lru_cache(maxsize=256)
def _argon2id(password: bytes, salt: bytes, memory_kib: int, iterations: int, parallelism: int) -> bytes:
    return Argon2id(salt=salt, length=32, iterations=iterations, lanes=parallelism, memory_cost=memory_kib).derive(password)


def master_key(password: str, kdf: dict) -> bytes:
    """Argon2id of the master password (NFKC, UTF-8) - refused below the
    policy's minimum, whatever the server says."""
    memory, iterations, parallelism = policy.kdf_minimum()
    if kdf.get("alg") != policy.KDF_ARGON2ID or kdf["memory_kib"] < memory or kdf["iterations"] < iterations \
            or kdf["parallelism"] < parallelism:
        raise Refused("key derivation below the minimum")
    return _argon2id(unicodedata.normalize("NFKC", password).encode(), b64u_bytes(kdf["salt"]),
                     kdf["memory_kib"], kdf["iterations"], kdf["parallelism"])


def subkey(key: bytes, info: bytes) -> bytes:
    return HKDF(hashes.SHA256(), 32, None, info).derive(key)


def encrypt(key: bytes, plaintext: bytes, aad: bytes) -> str:
    nonce = os.urandom(protocol.NONCE_BYTES)
    return ".".join((protocol.VERSION, protocol.SYM_ALG, b64u(nonce), b64u(AESGCM(key).encrypt(nonce, plaintext, aad))))


def decrypt(key: bytes, value: str, aad: bytes) -> bytes:
    """InvalidTag for a wrong key, a changed ciphertext or another place (aad)."""
    version, alg, nonce, ciphertext = value.split(".")
    if version != protocol.VERSION or alg != protocol.SYM_ALG:
        raise Refused("unknown format")
    return AESGCM(key).decrypt(b64u_bytes(nonce), b64u_bytes(ciphertext), aad)


def _hpke_suite(suite):
    kem = {policy.SUITE_HYBRID: hpke.KEM.MLKEM768_X25519, policy.SUITE_X25519: hpke.KEM.X25519}[suite]
    return hpke.Suite(kem, hpke.KDF.HKDF_SHA256, hpke.AEAD.AES_256_GCM)


def _enc_public(suite, raw: bytes):
    if suite == policy.SUITE_X25519:
        return x25519.X25519PublicKey.from_public_bytes(raw)
    return hpke.MLKEM768X25519PublicKey(
        mlkem.MLKEM768PublicKey.from_public_bytes(raw[:MLKEM_PUBLIC]),
        x25519.X25519PublicKey.from_public_bytes(raw[MLKEM_PUBLIC:]),
    )


def seal(suite, enc_public: str, key: bytes, info: bytes) -> str:
    """A vault key for one recipient (HPKE, base mode)."""
    sealed = _hpke_suite(suite).encrypt(key, _enc_public(suite, b64u_bytes(enc_public)), info=info)
    return ".".join((protocol.VERSION, suite, b64u(sealed)))


class Keys:
    """A user's private keys: Ed25519 to sign, and the suite's key to open
    what was sealed to the user."""

    def __init__(self, suite, sig, enc):
        self.suite, self.sig, self.enc = suite, sig, enc

    @classmethod
    def generate(cls, suite):
        if suite == policy.SUITE_X25519:
            enc = (x25519.X25519PrivateKey.generate(),)
        else:
            enc = (mlkem.MLKEM768PrivateKey.generate(), x25519.X25519PrivateKey.generate())
        return cls(suite, ed25519.Ed25519PrivateKey.generate(), enc)

    @property
    def sig_public(self) -> str:
        return b64u(self.sig.public_key().public_bytes_raw())

    @property
    def enc_public(self) -> str:
        return b64u(b"".join(key.public_key().public_bytes_raw() for key in self.enc))

    @property
    def fingerprint(self) -> str:
        return protocol.fingerprint(self.suite, self.sig_public, self.enc_public)

    def sign(self, message: bytes) -> str:
        return b64u(self.sig.sign(message))

    def open(self, sealed: str, info: bytes) -> bytes:
        version, suite, data = sealed.split(".")
        if version != protocol.VERSION or suite != self.suite:
            raise Refused("sealed for another suite")
        private = self.enc[0] if self.suite == policy.SUITE_X25519 else hpke.MLKEM768X25519PrivateKey(*self.enc)
        return _hpke_suite(suite).decrypt(b64u_bytes(data), private, info=info)

    def serialize(self) -> bytes:
        return json.dumps({
            "suite": self.suite,
            "sig": b64u(self.sig.private_bytes_raw()),
            "enc": b64u(b"".join(key.private_bytes_raw() for key in self.enc)),
        }, sort_keys=True).encode()

    @classmethod
    def deserialize(cls, data: bytes):
        fields = json.loads(data)
        raw = b64u_bytes(fields["enc"])
        if fields["suite"] == policy.SUITE_X25519:
            enc = (x25519.X25519PrivateKey.from_private_bytes(raw),)
        else:
            enc = (mlkem.MLKEM768PrivateKey.from_seed_bytes(raw[:MLKEM_SEED]),
                   x25519.X25519PrivateKey.from_private_bytes(raw[MLKEM_SEED:]))
        return cls(fields["suite"], ed25519.Ed25519PrivateKey.from_private_bytes(b64u_bytes(fields["sig"])), enc)


# ---------------------------------------------------------------------------- hosts

def host_of(url: str) -> str:
    return (urlsplit(url if "//" in url else f"//{url}").hostname or "").lower().rstrip(".")


def hosts_above(host: str) -> list:
    """The host and its parent domains, down to two labels: an item saved for
    example.com is offered on login.example.com."""
    labels = host.split(".")
    return [".".join(labels[index:]) for index in range(max(1, len(labels) - 1))]


def lookup_tag(vault_key: bytes, host: str) -> str:
    return b64u(hmac.new(subkey(vault_key, protocol.INFO_LOOKUP), host.encode("idna"), hashlib.sha256).digest())


# ---------------------------------------------------------------------------- the client

class Client:
    def __init__(self, user, password, suite=policy.SUITE_HYBRID, authenticate=True):
        self.user = user
        self.password = password
        self.suite = suite
        self.api = APIClient()
        if authenticate:
            self.api.force_authenticate(user=user)
        self.session = None
        self.keys = None
        #: The random id this client - a browser - is known again by (activity.py); None: it names none.
        self.device = b64u(os.urandom(32))
        self.kind = "portal"
        #: What the last unlock told about the ones before it.
        self.activity = None
        #: user id -> fingerprint of the keys this client has seen for them.
        self.pinned = {}

    # -- HTTP ------------------------------------------------------------------

    def call(self, method, path, data=None, session=True):
        headers = {"HTTP_X_VAULT_SESSION": self.session} if session and self.session else {}
        kwargs = {"format": "json"} if method != "get" else {}
        if data is not None:
            kwargs["data"] = data
        return getattr(self.api, method)(f"{BASE}{path}", **kwargs, **headers)

    def ok(self, method, path, data=None, status=(200, 201)):
        response = self.call(method, path, data)
        assert response.status_code in status, (response.status_code, response.content[:500])
        return response.json()

    # -- keys ------------------------------------------------------------------

    def new_kdf(self, **changes) -> dict:
        memory, iterations, parallelism = policy.kdf_minimum()
        return {"alg": policy.KDF_ARGON2ID, "memory_kib": memory, "iterations": iterations,
                "parallelism": parallelism, "salt": b64u(os.urandom(16)), **changes}

    def _from_password(self, password, kdf):
        key = master_key(password, kdf)
        return subkey(key, protocol.INFO_AUTH), subkey(key, protocol.INFO_KEK)

    def _protect(self, kek) -> str:
        return encrypt(kek, self.keys.serialize(), protocol.aad("private-keys", f"u{self.user.pk}"))

    def enroll_body(self, **changes) -> dict:
        """What POST keys/enroll/ takes - new keys, a new personal vault."""
        kdf = self.new_kdf()
        auth_key, kek = self._from_password(self.password, kdf)
        self.keys = Keys.generate(self.suite)
        return {
            "kdf": kdf,
            "auth_key": b64u(auth_key),
            "suite": self.suite,
            "enc_public_key": self.keys.enc_public,
            "sig_public_key": self.keys.sig_public,
            "key_signature": self.keys.sign(protocol.key_binding_message(self.user.pk, self.suite, self.keys.enc_public)),
            "protected_private_keys": self._protect(kek),
            "personal_vault": self.new_vault_body("Persönlich"),
            **self._browser(),
            **changes,
        }

    def _browser(self) -> dict:
        """What an enrollment and an unlock say about where they come from."""
        return {"device": self.device, "client": self.kind} if self.device else {}

    def enroll(self, **changes):
        return self.call("post", "keys/enroll/", self.enroll_body(**changes))

    def auth_key(self, password=None) -> str:
        kdf = self.ok("get", "keys/kdf/")["kdf"]
        return b64u(self._from_password(password or self.password, kdf)[0])

    def unlock(self, password=None):
        """Derive, prove, and take the private keys out of what comes back."""
        password = password or self.password
        kdf = self.ok("get", "keys/kdf/")["kdf"]
        auth_key, kek = self._from_password(password, kdf)
        response = self.call("post", "keys/unlock/", {"auth_key": b64u(auth_key), **self._browser()}, session=False)
        if response.status_code != 200:
            return response
        answer = response.json()
        try:
            keys = Keys.deserialize(decrypt(kek, answer["protected_private_keys"],
                                            protocol.aad("private-keys", f"u{self.user.pk}")))
        except InvalidTag:
            raise Refused("the private keys do not decrypt") from None
        if (keys.suite, keys.enc_public, keys.sig_public) != (
                answer["suite"], answer["enc_public_key"], answer["sig_public_key"]):
            raise Refused("the server shows other public keys than mine")
        self.keys, self.session, self.activity = keys, answer["session"], answer["activity"]
        self.pinned[self.user.pk] = keys.fingerprint
        return response

    def setup(self):
        """Enrolled and unlocked."""
        assert self.enroll().status_code == 201
        assert self.unlock().status_code == 200
        return self

    def lock(self, everywhere=False):
        response = self.call("post", "keys/lock/", {"all": everywhere})
        self.session = None
        return response

    def change_password(self, new_password, **changes):
        kdf = self.new_kdf()
        new_auth, kek = self._from_password(new_password, kdf)
        body = {"auth_key": self.auth_key(), "kdf": kdf, "new_auth_key": b64u(new_auth),
                "protected_private_keys": self._protect(kek), **changes}
        response = self.call("post", "keys/password/", body)
        if response.status_code == 200:
            self.password = new_password
        return response

    # -- others' keys ----------------------------------------------------------

    def trust(self, user_id, public_keys) -> dict:
        """The public keys of a user, if they are consistent and the ones this
        client knows for them (first use pins them)."""
        expected = protocol.fingerprint(public_keys["suite"], public_keys["sig_public_key"], public_keys["enc_public_key"])
        binding = protocol.key_binding_message(user_id, public_keys["suite"], public_keys["enc_public_key"])
        if expected != public_keys["fingerprint"] \
                or not protocol.verify_signature(public_keys["sig_public_key"], binding, public_keys["key_signature"]):
            raise Refused("public keys are not consistent")
        if self.pinned.setdefault(user_id, expected) != expected:
            raise Refused(f"the keys of user {user_id} changed - compare the fingerprint first")
        return public_keys

    def directory(self) -> dict:
        return {entry["user_id"]: entry for entry in self.ok("get", "users/")["users"]}

    # -- vaults ----------------------------------------------------------------

    def grant_body(self, vault_id, key_version, vault_key, user_id, public_keys) -> dict:
        """The vault key sealed to a user's keys, and my signature on it."""
        wrapped = seal(public_keys["suite"], public_keys["enc_public_key"], vault_key,
                       protocol.hpke_info(vault_id, key_version, user_id))
        message = protocol.grant_message(vault_id, key_version, self.user.pk, user_id, public_keys["fingerprint"], wrapped)
        return {"wrapped_key": wrapped, "grant_signature": self.keys.sign(message),
                "recipient_fingerprint": public_keys["fingerprint"]}

    def my_public_keys(self) -> dict:
        return {"suite": self.keys.suite, "enc_public_key": self.keys.enc_public, "fingerprint": self.keys.fingerprint}

    def new_vault_body(self, name, vault_id=None, vault_key=None) -> dict:
        vault_id = vault_id or str(uuid.uuid4())
        vault_key = vault_key or os.urandom(32)
        return {
            "id": vault_id,
            "name": encrypt(vault_key, name.encode(), protocol.aad("vault-name", vault_id, "kv1")),
            **self.grant_body(vault_id, 1, vault_key, self.user.pk, self.my_public_keys()),
        }

    def create_vault(self, name) -> str:
        return self.ok("post", "vaults/", self.new_vault_body(name))["id"]

    def vaults(self) -> dict:
        return {vault["id"]: vault for vault in self.ok("get", "vaults/")["vaults"]}

    def personal_vault(self) -> str:
        return next(vault_id for vault_id, vault in self.vaults().items() if vault["kind"] == "personal")

    def vault_key(self, vault_id, vault=None) -> bytes:
        """The vault's key: only from a grant whose signature verifies with the
        granter's trusted keys - never just because the server sent it."""
        vault = vault or self.vaults()[vault_id]
        key = vault["key"]
        if key is None:
            raise Refused("no key for this vault (pending)")
        granter = key["granted_by"]
        if granter["keys"] is None:
            raise Refused("the grant cannot be verified any more")
        public_keys = self.trust(granter["user_id"], granter["keys"])
        message = protocol.grant_message(vault_id, key["key_version"], granter["user_id"], self.user.pk,
                                         self.keys.fingerprint, key["wrapped_key"])
        if not protocol.verify_signature(public_keys["sig_public_key"], message, key["grant_signature"]):
            raise Refused("the grant's signature does not verify")
        try:
            return self.keys.open(key["wrapped_key"], protocol.hpke_info(vault_id, key["key_version"], self.user.pk))
        except InvalidTag:
            raise Refused("the vault key does not open") from None

    def vault_name(self, vault_id) -> str:
        vault = self.vaults()[vault_id]
        return decrypt(self.vault_key(vault_id, vault), vault["name"],
                       protocol.aad("vault-name", vault_id, f"kv{vault['key_version']}")).decode()

    def add_member(self, vault_id, other, role, with_key=True):
        body = {"user_id": other.pk, "role": role}
        if with_key:
            vault = self.vaults()[vault_id]
            public_keys = self.trust(other.pk, self.directory()[other.pk]["keys"])
            body.update(self.grant_body(vault_id, vault["key_version"], self.vault_key(vault_id, vault), other.pk, public_keys))
        return self.call("post", f"vaults/{vault_id}/members/", body)

    def grant(self, vault_id, other):
        """Hand the key to a pending member."""
        vault = self.vaults()[vault_id]
        public_keys = self.trust(other.pk, self.directory()[other.pk]["keys"])
        return self.call("patch", f"vaults/{vault_id}/members/{other.pk}/", self.grant_body(
            vault_id, vault["key_version"], self.vault_key(vault_id, vault), other.pk, public_keys))

    def rotate_body(self, vault_id, keep=None) -> dict:
        """A new vault key: every item's key under it, new tags, the key
        sealed for every member who keeps access (`keep`: user ids, default all
        who are enrolled)."""
        vault = self.ok("get", f"vaults/{vault_id}/")
        old_key = self.vault_key(vault_id, vault)
        version = vault["key_version"] + 1
        new_key = os.urandom(32)
        name = decrypt(old_key, vault["name"], protocol.aad("vault-name", vault_id, f"kv{vault['key_version']}"))
        members = []
        for member in vault["member_list"]:
            if member["keys"] is None or (keep is not None and member["user_id"] not in keep):
                continue
            public_keys = self.trust(member["user_id"], member["keys"])
            members.append({"user_id": member["user_id"],
                            **self.grant_body(vault_id, version, new_key, member["user_id"], public_keys)})
        items = []
        for item in self.ok("get", f"vaults/{vault_id}/items/")["items"]:
            item_key = decrypt(old_key, item["wrapped_item_key"],
                               protocol.aad("item-key", vault_id, item["id"], f"kv{item['key_version']}"))
            meta = json.loads(decrypt(item_key, item["meta"], protocol.aad("item-meta", item["id"], f"v{item['version']}")))
            items.append({
                "id": item["id"], "version": item["version"],
                "wrapped_item_key": encrypt(new_key, item_key, protocol.aad("item-key", vault_id, item["id"], f"kv{version}")),
                "lookup_tags": self._tags(new_key, meta),
            })
        return {"key_version": version, "name": encrypt(new_key, name, protocol.aad("vault-name", vault_id, f"kv{version}")),
                "members": members, "items": items}

    def rotate(self, vault_id, keep=None):
        return self.call("post", f"vaults/{vault_id}/rotate/", self.rotate_body(vault_id, keep))

    # -- items -----------------------------------------------------------------

    @staticmethod
    def _tags(vault_key, meta) -> list:
        hosts = dict.fromkeys(host_of(url) for url in meta.get("urls", ()))
        return [lookup_tag(vault_key, host) for host in hosts if host]

    def item_body(self, vault_id, meta, secret, item_id=None, version=1, vault_key=None, key_version=None) -> dict:
        if vault_key is None:
            vault = self.vaults()[vault_id]
            vault_key, key_version = self.vault_key(vault_id, vault), vault["key_version"]
        item_id = item_id or str(uuid.uuid4())
        item_key = os.urandom(32)
        return {
            "id": item_id,
            "key_version": key_version,
            "version": version,
            "wrapped_item_key": encrypt(vault_key, item_key, protocol.aad("item-key", vault_id, item_id, f"kv{key_version}")),
            "meta": encrypt(item_key, json.dumps(meta).encode(), protocol.aad("item-meta", item_id, f"v{version}")),
            "secret": encrypt(item_key, json.dumps(secret).encode(), protocol.aad("item-secret", item_id, f"v{version}")),
            "lookup_tags": self._tags(vault_key, meta),
        }

    def create_item(self, vault_id, meta, secret, decoy=False) -> str:
        body = self.item_body(vault_id, meta, secret)
        if decoy:
            body["decoy"] = True
        return self.ok("post", f"vaults/{vault_id}/items/", body)["id"]

    def _open_item(self, item, vault_key=None) -> dict:
        vault_key = vault_key or self.vault_key(item["vault_id"])
        item_key = decrypt(vault_key, item["wrapped_item_key"],
                           protocol.aad("item-key", item["vault_id"], item["id"], f"kv{item['key_version']}"))
        opened = {"id": item["id"], "vault_id": item["vault_id"], "version": item["version"],
                  "meta": json.loads(decrypt(item_key, item["meta"], protocol.aad("item-meta", item["id"], f"v{item['version']}")))}
        if "secret" in item:
            opened["secret"] = json.loads(decrypt(item_key, item["secret"],
                                                  protocol.aad("item-secret", item["id"], f"v{item['version']}")))
        return opened

    def items(self, vault_id) -> list:
        vault_key = self.vault_key(vault_id)
        return [self._open_item(item, vault_key) for item in self.ok("get", f"vaults/{vault_id}/items/")["items"]]

    def item(self, item_id) -> dict:
        return self._open_item(self.ok("get", f"items/{item_id}/"))

    def update_item(self, item_id, meta, secret):
        current = self.ok("get", f"items/{item_id}/")
        body = self.item_body(current["vault_id"], meta, secret, item_id=item_id, version=current["version"] + 1)
        return self.call("put", f"items/{item_id}/", body)

    def lookup(self, url) -> list:
        """The items for a page: ask with tags of the page's host under every
        vault key, decrypt what comes back and keep what really is for it."""
        host = host_of(url)
        keys = {}
        for vault_id, vault in self.vaults().items():
            if vault["has_key"]:
                keys[vault_id] = self.vault_key(vault_id, vault)
        tags = [lookup_tag(key, candidate) for key in keys.values() for candidate in hosts_above(host)]
        found = self.ok("post", "lookup/", {"tags": tags})["items"]
        opened = [self._open_item(item, keys[item["vault_id"]]) for item in found]
        return [item for item in opened
                if any(host_of(saved) in hosts_above(host) for saved in item["meta"].get("urls", ()))]
