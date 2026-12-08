"""The wire formats of the password manager (docs/specs/password_manager.md,
section "Kryptographie"): what an encrypted value, a key and a signature
look like, the exact bytes that are signed, and the labels that separate
one use of a key from another.

The server only checks the shape of what a client sends and verifies
signatures over public data - it has no key to decrypt anything. The
clients (and the reference client of the tests, tests/reference_client.py)
build their values from the same functions and labels.

- encrypted value:  "pgv1.a256gcm.<nonce>.<ciphertext>"   AES-256-GCM, 12-byte nonce
- sealed vault key: "pgv1.<suite>.<encapsulation + ciphertext>"   HPKE base mode
- keys, signatures, salts, tags: base64url without padding

Everything else is refused - a plaintext password in a field of an
encrypted value never reaches the database."""

import base64
import binascii
import hashlib
import re
import uuid

from progeo.vault import policy
from progeo.vault.common import bad_request

VERSION = "pgv1"
SYM_ALG = "a256gcm"
NONCE_BYTES = 12
TAG_BYTES = 16
KEY_BYTES = 32
SIGNATURE_BYTES = 64          # Ed25519
SIG_PUBLIC_KEY_BYTES = 32     # Ed25519
LOOKUP_TAG_BYTES = 32         # HMAC-SHA256

# Domain separation: one label per use of a key or a signature.
LABEL = "progeo-vault/v1"
INFO_AUTH = f"{LABEL}/auth".encode()            # HKDF: master key -> what the server checks
INFO_KEK = f"{LABEL}/kek".encode()              # HKDF: master key -> wraps the private keys
INFO_LOOKUP = f"{LABEL}/lookup".encode()        # HKDF: vault key -> key of the lookup tags

_B64 = re.compile(r"[A-Za-z0-9_-]+")


# ---------------------------------------------------------------------------- base64url

def b64u(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def b64u_bytes(text) -> bytes:
    """The bytes of a canonical base64url text without padding - ValueError otherwise."""
    if not isinstance(text, str) or not _B64.fullmatch(text):  # fullmatch: "$" would let a trailing newline pass
        raise ValueError("not base64url")
    try:
        data = base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))
    except (binascii.Error, ValueError):
        raise ValueError("not base64url") from None
    if b64u(data) != text:
        raise ValueError("not canonical")  # one value, one spelling
    return data


def _sized(text, field, sizes) -> bytes:
    """`text` as bytes of one of the allowed lengths (an int, or (min, max))."""
    try:
        data = b64u_bytes(text)
    except ValueError:
        raise bad_request("invalid_format", f"{field}: base64url without padding expected.") from None
    low, high = (sizes, sizes) if isinstance(sizes, int) else sizes
    if not low <= len(data) <= high:
        raise bad_request("invalid_format", f"{field}: wrong length.")
    return data


# ---------------------------------------------------------------------------- what a client sends

def encrypted(value, field, max_plain) -> str:
    """An AES-256-GCM value as sent: version, algorithm, nonce and a
    ciphertext of at least the tag. Anything else - plaintext above all - is
    a 400."""
    parts = value.split(".") if isinstance(value, str) else ()
    if len(parts) != 4 or parts[0] != VERSION or parts[1] != SYM_ALG:
        raise bad_request("invalid_format", f"{field}: encrypted value expected ({VERSION}.{SYM_ALG}.<nonce>.<ciphertext>).")
    _sized(parts[2], field, NONCE_BYTES)
    _sized(parts[3], field, (TAG_BYTES, max_plain + TAG_BYTES))
    return value


def wrapped_item_key(value, field="wrapped_item_key") -> str:
    """An item's key encrypted with the vault key: exactly one 32-byte key."""
    parts = encrypted(value, field, KEY_BYTES).split(".")
    _sized(parts[3], field, KEY_BYTES + TAG_BYTES)
    return value


def suite(value) -> str:
    if value not in policy.allowed_suites():
        raise bad_request("unsupported_suite", "suite: not supported.", suites=list(policy.allowed_suites()))
    return value


def sealed_key(value, field, suite_name) -> str:
    """A vault key sealed to a public key of `suite_name` (HPKE): exactly the
    bytes that suite produces for a 32-byte key."""
    parts = value.split(".") if isinstance(value, str) else ()
    if len(parts) != 3 or parts[0] != VERSION or parts[1] != suite_name:
        raise bad_request("invalid_format", f"{field}: key sealed with the recipient's suite expected.")
    _sized(parts[2], field, policy.KEM_SUITES[suite_name].sealed_key)
    return value


def enc_public_key(value, suite_name) -> str:
    _sized(value, "enc_public_key", policy.KEM_SUITES[suite_name].public_key)
    return value


def sig_public_key(value) -> str:
    _sized(value, "sig_public_key", SIG_PUBLIC_KEY_BYTES)
    return value


def signature(value, field) -> str:
    _sized(value, field, SIGNATURE_BYTES)
    return value


def auth_key(value, field="auth_key") -> bytes:
    """The key a client derives from the master password for the server to
    check (HKDF with INFO_AUTH) - 32 bytes, never the password."""
    return _sized(value, field, KEY_BYTES)


def device(value, field="device") -> bytes | None:
    """The random id a browser keeps to be known again at its next unlock
    (activity.py) - 32 bytes; None when the client names none."""
    if value is None:
        return None
    return _sized(value, field, KEY_BYTES)


def lookup_tags(value, limit, field="lookup_tags") -> list:
    """Tags a client derived from hosts (HMAC with a key of the vault key) -
    unique, in the order sent."""
    if value is None:
        return []
    if not isinstance(value, list) or len(value) > limit:
        raise bad_request("invalid_format", f"{field}: a list of at most {limit} tags expected.")
    for tag in value:
        _sized(tag, field, LOOKUP_TAG_BYTES)
    return list(dict.fromkeys(value))


def uuid_of(value, field) -> uuid.UUID:
    """An id chosen by the client (it is part of what the ciphertext is bound
    to): a random UUID, version 4."""
    try:
        parsed = uuid.UUID(value) if isinstance(value, str) else None
    except ValueError:
        parsed = None
    if parsed is None or parsed.version != 4 or str(parsed) != value:
        raise bad_request("invalid_format", f"{field}: UUID (version 4, lower case) expected.")
    return parsed


def kdf(value) -> dict:
    """The key derivation of a master password as stored: Argon2id within the
    policy's bounds and a random salt."""
    if not isinstance(value, dict) or value.get("alg") != policy.KDF_ARGON2ID:
        raise bad_request("weak_kdf", "kdf: Argon2id expected.", policy=policy.public()["kdf"])
    memory, iterations, parallelism = (value.get(name) for name in ("memory_kib", "iterations", "parallelism"))
    if not all(isinstance(number, int) and not isinstance(number, bool) for number in (memory, iterations, parallelism)):
        raise bad_request("invalid_format", "kdf: memory_kib, iterations and parallelism expected (integers).")
    min_memory, min_iterations, min_parallelism = policy.kdf_minimum()
    if memory < min_memory or iterations < min_iterations or parallelism < min_parallelism:
        raise bad_request("weak_kdf", "kdf: below the minimum of the policy.", policy=policy.public()["kdf"])
    if memory > policy.KDF_MAX_MEMORY_KIB or iterations > policy.KDF_MAX_ITERATIONS \
            or parallelism > policy.KDF_MAX_PARALLELISM:
        raise bad_request("invalid_format", "kdf: parameters out of range.")
    _sized(value.get("salt"), "kdf.salt", policy.KDF_SALT_BYTES)
    return {"alg": policy.KDF_ARGON2ID, "memory_kib": memory, "iterations": iterations,
            "parallelism": parallelism, "salt": value["salt"]}


# ---------------------------------------------------------------------------- what is bound to what

def fingerprint(suite_name, sig_public, enc_public) -> str:
    """The identity of a user's keys: SHA-256 over the suite and both public
    keys, hex. Users compare it out of band; a wrapped key and a grant name
    the fingerprint they were made for."""
    digest = hashlib.sha256()
    for part in (LABEL, "fingerprint", suite_name, sig_public, enc_public):
        digest.update(part.encode() + b"\n")
    return digest.hexdigest()


def key_binding_message(user_id, suite_name, enc_public) -> bytes:
    """Signed with the user's signing key: this encryption key is mine."""
    return "\n".join((LABEL, "key-binding", str(int(user_id)), suite_name, enc_public)).encode()


def grant_message(vault_id, key_version, granter_id, recipient_id, recipient_fingerprint, wrapped_key) -> bytes:
    """Signed by who hands a vault key to a member: this key of this vault, in
    this version, sealed by me for exactly this user's keys. The server
    cannot make one - it holds no signing key - so it cannot slip a key of
    its own to a member."""
    return "\n".join((
        LABEL, "grant", str(vault_id), str(int(key_version)), str(int(granter_id)), str(int(recipient_id)),
        recipient_fingerprint, hashlib.sha256(wrapped_key.encode()).hexdigest(),
    )).encode()


def hpke_info(vault_id, key_version, recipient_id) -> bytes:
    """HPKE `info` of a sealed vault key - it opens only as this vault's key
    of this version for this user."""
    return "|".join((LABEL, "vault-key", str(vault_id), f"kv{int(key_version)}", f"u{int(recipient_id)}")).encode()


def aad(kind, *parts) -> bytes:
    """Additional data of an encrypted value: where it belongs. A ciphertext
    moved to another field, item, vault or version does not decrypt.

    private-keys   | u<user id>
    vault-name     | <vault id> | kv<key version>
    item-key       | <vault id> | <item id> | kv<key version>
    item-meta      | <item id>  | v<item version>
    item-secret    | <item id>  | v<item version>
    """
    return "|".join((LABEL, kind, *(str(part) for part in parts))).encode()


def verify_signature(sig_public, message: bytes, signature_text) -> bool:
    """An Ed25519 signature over public data - all the server ever verifies."""
    from cryptography.exceptions import InvalidSignature
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

    try:
        Ed25519PublicKey.from_public_bytes(b64u_bytes(sig_public)).verify(b64u_bytes(signature_text), message)
    except (InvalidSignature, ValueError):
        return False
    return True
