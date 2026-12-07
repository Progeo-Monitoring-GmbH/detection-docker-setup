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

from progeo.helper.encryption import SecretBox

PREFIX = "fernet:"


class Unreadable(Exception):
    """A stored secret the current key cannot decrypt (key changed without
    rotate_encryption_keys?). Its message never holds the value."""


#: The key of the interface secrets (INTERFACE_ENCRYPTION_KEY, else SECRET_KEY).
BOX = SecretBox("progeo-interface", "INTERFACE_ENCRYPTION_KEY")


def is_encrypted(value) -> bool:
    return isinstance(value, str) and value.startswith(PREFIX)


def encrypt(value) -> str:
    """The stored form of a secret: "" stays "" (nothing to hide, and "no
    password" stays recognisable), an encrypted value stays as it is."""
    if value in (None, ""):
        return ""
    if is_encrypted(value):
        return value
    return PREFIX + BOX.fernet().encrypt(str(value).encode()).decode()


def decrypt(stored) -> str:
    """The plain secret of a stored value; a plain (old) value as it is."""
    from cryptography.fernet import InvalidToken

    if stored in (None, ""):
        return ""
    if not is_encrypted(stored):
        return str(stored)
    try:
        return BOX.fernet().decrypt(stored[len(PREFIX):].encode()).decode()
    except (InvalidToken, ValueError):
        raise Unreadable("cannot be decrypted with the current key") from None
