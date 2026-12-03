"""Encryption of the LUA Flasher's secrets: router credentials, device
profiles (they hold WiFi passwords and the device's upload token) and router
backups. The pattern of helper/device_commands.py - Fernet with a key derived
from FLASHER_ENCRYPTION_KEY, else SECRET_KEY - with one difference: a value
that cannot be decrypted is never read as "empty". decrypt_* raise
Unreadable; the views answer 500 (the app would take "no password" for the
truth and lock itself out) and nothing overwrites the stored value.

Stored as "fernet:<token>" - manage.py rotate_encryption_keys re-encrypts
them after a key rotation (scripts/rotate_secrets.sh)."""

import base64
import hashlib
import json

from django.conf import settings

PREFIX = "fernet:"


class Unreadable(Exception):
    """A stored value the current key cannot decrypt (key changed without
    rotate_encryption_keys?). Its message never holds the value."""


def key_secret(flasher_key=None, secret_key=None):
    """The secret the key is derived from: FLASHER_ENCRYPTION_KEY, else
    SECRET_KEY (the settings', or the given ones - rotate_encryption_keys).
    Changing it without rotate_encryption_keys makes every stored credential
    unreadable."""
    if flasher_key is None and secret_key is None:
        flasher_key, secret_key = getattr(settings, "FLASHER_ENCRYPTION_KEY", ""), settings.SECRET_KEY
    return flasher_key or secret_key


def fernet_for(secret):
    from cryptography.fernet import Fernet

    return Fernet(base64.urlsafe_b64encode(hashlib.sha256(f"progeo-flasher:{secret}".encode()).digest()))


def _fernet():
    return fernet_for(key_secret())


def encrypt_bytes(data: bytes) -> str:
    return PREFIX + _fernet().encrypt(data).decode()


def decrypt_bytes(stored) -> bytes:
    from cryptography.fernet import InvalidToken

    if not isinstance(stored, str) or not stored.startswith(PREFIX):
        raise Unreadable("not an encrypted value")
    try:
        return _fernet().decrypt(stored[len(PREFIX):].encode())
    except (InvalidToken, ValueError):
        raise Unreadable("cannot be decrypted with the current key") from None


def encrypt_json(data) -> str:
    return encrypt_bytes(json.dumps(data, sort_keys=True, ensure_ascii=False).encode())


def decrypt_json(stored):
    try:
        return json.loads(decrypt_bytes(stored))
    except ValueError:
        raise Unreadable("decrypted, but no JSON") from None
