"""Encryption of the secrets in SystemConfig rows (helper/interface_config.py):
SMTP and Esendex passwords, messenger tokens and the white-label owners' SMTP
logins. The pattern of flasher/crypto.py - Fernet with a key derived from
INTERFACE_ENCRYPTION_KEY, else SECRET_KEY.

Stored as "fernet:<token>". A value without the prefix is a plain one from
before the encryption: it is still read as it is, and the next save (or
manage.py encrypt_interface_secrets) encrypts it. A value the current key
cannot decrypt raises Unreadable - never read as "no password", never
overwritten by a read. manage.py rotate_encryption_keys re-encrypts them after
a key rotation (scripts/rotate_secrets.sh)."""

import base64
import hashlib

from django.conf import settings

PREFIX = "fernet:"


class Unreadable(Exception):
    """A stored secret the current key cannot decrypt (key changed without
    rotate_encryption_keys?). Its message never holds the value."""


def key_secret(interface_key=None, secret_key=None):
    """The secret the key is derived from: INTERFACE_ENCRYPTION_KEY, else
    SECRET_KEY (the settings', or the given ones - rotate_encryption_keys)."""
    if interface_key is None and secret_key is None:
        interface_key, secret_key = getattr(settings, "INTERFACE_ENCRYPTION_KEY", ""), settings.SECRET_KEY
    return interface_key or secret_key


def fernet_for(secret):
    from cryptography.fernet import Fernet

    return Fernet(base64.urlsafe_b64encode(hashlib.sha256(f"progeo-interface:{secret}".encode()).digest()))


def _fernet():
    return fernet_for(key_secret())


def is_encrypted(value) -> bool:
    return isinstance(value, str) and value.startswith(PREFIX)


def encrypt(value) -> str:
    """The stored form of a secret: "" stays "" (nothing to hide, and "no
    password" stays recognisable), an encrypted value stays as it is."""
    if value in (None, ""):
        return ""
    if is_encrypted(value):
        return value
    return PREFIX + _fernet().encrypt(str(value).encode()).decode()


def decrypt(stored) -> str:
    """The plain secret of a stored value; a plain (old) value as it is."""
    from cryptography.fernet import InvalidToken

    if stored in (None, ""):
        return ""
    if not is_encrypted(stored):
        return str(stored)
    try:
        return _fernet().decrypt(stored[len(PREFIX):].encode()).decode()
    except (InvalidToken, ValueError):
        raise Unreadable("cannot be decrypted with the current key") from None
