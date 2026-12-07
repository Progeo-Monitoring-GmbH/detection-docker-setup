"""Encryption of the LUA Flasher's secrets: router credentials, device
profiles (they hold WiFi passwords and the device's upload token) and router
backups. The pattern of helper/device_commands.py - Fernet with a key derived
from FLASHER_ENCRYPTION_KEY, else SECRET_KEY - with one difference: a value
that cannot be decrypted is never read as "empty". decrypt_* raise
Unreadable; the views answer 500 (the app would take "no password" for the
truth and lock itself out) and nothing overwrites the stored value.

Stored as "fernet:<token>" - manage.py rotate_encryption_keys re-encrypts
them after a key rotation (scripts/rotate_secrets.sh)."""

import json

from progeo.helper.encryption import SecretBox

PREFIX = "fernet:"


class Unreadable(Exception):
    """A stored value the current key cannot decrypt (key changed without
    rotate_encryption_keys?). Its message never holds the value."""


#: The flasher's key. Changing it without rotate_encryption_keys makes every stored credential unreadable.
BOX = SecretBox("progeo-flasher", "FLASHER_ENCRYPTION_KEY")


def encrypt_bytes(data: bytes) -> str:
    return PREFIX + BOX.fernet().encrypt(data).decode()


def decrypt_bytes(stored) -> bytes:
    from cryptography.fernet import InvalidToken

    if not isinstance(stored, str) or not stored.startswith(PREFIX):
        raise Unreadable("not an encrypted value")
    try:
        return BOX.fernet().decrypt(stored[len(PREFIX):].encode())
    except (InvalidToken, ValueError):
        raise Unreadable("cannot be decrypted with the current key") from None


def encrypt_json(data) -> str:
    return encrypt_bytes(json.dumps(data, sort_keys=True, ensure_ascii=False).encode())


def decrypt_json(stored):
    try:
        return json.loads(decrypt_bytes(stored))
    except ValueError:
        raise Unreadable("decrypted, but no JSON") from None
