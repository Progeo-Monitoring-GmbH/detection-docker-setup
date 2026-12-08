"""The password manager's policy: what the server accepts from a client and
how long an unlocked vault stays open. Read from the settings on every call
(tests override them); the defaults are the ones of progeo/settings.py.

The server cannot run the client's cryptography - it is zero knowledge - but
it refuses what would weaken it: a key derivation below the minimum, a suite
it does not know, a key of the wrong size."""

from typing import NamedTuple

from django.conf import settings

# ---------------------------------------------------------------------------- suites


class KemSuite(NamedTuple):
    """An HPKE suite (RFC 9180, base mode) a user's encryption key belongs to."""

    #: Bytes of the public key as the client sends it.
    public_key: int
    #: Bytes of a sealed 32-byte vault key: the KEM's encapsulation, the key, the AEAD tag.
    sealed_key: int


# Hybrid post-quantum first: ML-KEM-768 + X25519 (the public key is the
# ML-KEM key followed by the X25519 key). A wrapped vault key stays stored
# for years - "harvest now, decrypt later" is its threat. X25519 alone is the
# fallback for clients without ML-KEM.
SUITE_HYBRID = "mlkem768x25519-hkdf-sha256-aes256gcm"
SUITE_X25519 = "x25519-hkdf-sha256-aes256gcm"
KEM_SUITES = {
    SUITE_HYBRID: KemSuite(public_key=1184 + 32, sealed_key=1088 + 32 + 32 + 16),
    SUITE_X25519: KemSuite(public_key=32, sealed_key=32 + 32 + 16),
}


def allowed_suites():
    """The suites new keys may use (VAULT_KEM_SUITES), strongest first."""
    names = getattr(settings, "VAULT_KEM_SUITES", None) or tuple(KEM_SUITES)
    return tuple(name for name in names if name in KEM_SUITES)


# ---------------------------------------------------------------------------- key derivation

KDF_ARGON2ID = "argon2id"

# Upper bounds: parameters are handed back to the user's own clients - a
# value no browser can compute would lock the user out of the vault.
KDF_MAX_MEMORY_KIB = 1024 * 1024
KDF_MAX_ITERATIONS = 20
KDF_MAX_PARALLELISM = 16
KDF_SALT_BYTES = (16, 64)


def kdf_minimum():
    """(memory KiB, iterations, parallelism) a client must at least use - the
    floor of OWASP's Argon2id recommendation (19 MiB, 2 passes)."""
    return (
        max(8, int(getattr(settings, "VAULT_KDF_MIN_MEMORY_KIB", 19456))),
        max(1, int(getattr(settings, "VAULT_KDF_MIN_ITERATIONS", 2))),
        1,
    )


def kdf_recommended():
    """What clients are told to use for a new master password (RFC 9106's
    second recommendation: 64 MiB, 3 passes, 4 lanes) - never below the minimum."""
    memory, iterations, parallelism = kdf_minimum()
    return {
        "alg": KDF_ARGON2ID,
        "memory_kib": max(memory, 65536),
        "iterations": max(iterations, 3),
        "parallelism": max(parallelism, 4),
    }


# ---------------------------------------------------------------------------- unlocking


def require_two_factor():
    """The vault only for users with a confirmed second factor (helper/two_factor.py)."""
    return bool(getattr(settings, "VAULT_REQUIRE_2FA", True))


def session_idle_seconds():
    return max(30, int(getattr(settings, "VAULT_SESSION_IDLE_SECONDS", 15 * 60)))


def session_max_seconds():
    return max(session_idle_seconds(), int(getattr(settings, "VAULT_SESSION_MAX_SECONDS", 8 * 3600)))


def unlock_free_failures():
    return max(0, int(getattr(settings, "VAULT_UNLOCK_FREE_FAILURES", 3)))


def unlock_max_failures():
    return max(1, int(getattr(settings, "VAULT_UNLOCK_MAX_FAILURES", 10)))


def unlock_lock_seconds():
    return max(1, int(getattr(settings, "VAULT_UNLOCK_LOCK_SECONDS", 15 * 60)))


def unlock_backoff_seconds(failures):
    """Seconds to wait after the last of `failures` wrong master passwords:
    the first ones are free, then 2, 4, 8, ... up to 300."""
    free = unlock_free_failures()
    if failures < free:
        return 0
    return min(300, 2 * 2 ** min(failures - free, 30))


# ---------------------------------------------------------------------------- alarms


def bulk_read_items():
    """This many different secrets fetched by one user within
    bulk_read_seconds() raise an alarm (activity.py) - a person fills in one
    login at a time, a thief takes the vault. 0: no such alarm."""
    return max(0, int(getattr(settings, "VAULT_BULK_READ_ITEMS", 20)))


def bulk_read_seconds():
    return max(1, int(getattr(settings, "VAULT_BULK_READ_SECONDS", 10 * 60)))


def alarm_locks():
    """An alarm ends the user's unlocked sessions: whoever goes on needs the
    master password - a stolen session is worth nothing from then on."""
    return bool(getattr(settings, "VAULT_ALARM_LOCKS", True))


# ---------------------------------------------------------------------------- sizes

#: Plaintext bytes an encrypted field may hold (the ciphertext adds a 16-byte tag).
MAX_NAME_BYTES = 1024
MAX_META_BYTES = 16 * 1024
MAX_SECRET_BYTES = 64 * 1024
MAX_PRIVATE_KEYS_BYTES = 16 * 1024
#: Hosts an item can be found by (lookup tags).
MAX_TAGS_PER_ITEM = 24
#: Tags of one lookup: the page's host and its parent domains, per vault.
MAX_TAGS_PER_LOOKUP = 256


def max_items_per_vault():
    return max(1, int(getattr(settings, "VAULT_MAX_ITEMS_PER_VAULT", 5000)))


def public():
    """The policy as clients get it (GET status/)."""
    memory, iterations, parallelism = kdf_minimum()
    return {
        "suites": list(allowed_suites()),
        "kdf": {
            "minimum": {"alg": KDF_ARGON2ID, "memory_kib": memory, "iterations": iterations,
                        "parallelism": parallelism},
            "recommended": kdf_recommended(),
        },
        "session": {"idle_seconds": session_idle_seconds(), "max_seconds": session_max_seconds()},
        "two_factor_required": require_two_factor(),
        "limits": {"tags_per_item": MAX_TAGS_PER_ITEM, "tags_per_lookup": MAX_TAGS_PER_LOOKUP,
                   "items_per_vault": max_items_per_vault()},
    }
