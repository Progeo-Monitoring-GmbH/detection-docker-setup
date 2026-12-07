"""helper/encryption.py: the key of each kind of stored secret. What is
stored was encrypted with exactly these derivations - a box that changes its
namespace or its setting could no longer read it."""

import base64
import hashlib

import pytest
from cryptography.fernet import Fernet, InvalidToken

from progeo.flasher import crypto as flasher_crypto
from progeo.helper import config_secrets, device_commands, two_factor

SECRET_KEY = "secret-key-of-the-encryption-test"
OWN_KEY = "own-key-of-the-encryption-test"

BOXES = [
    (two_factor.BOX, "progeo-2fa", "TWO_FACTOR_ENCRYPTION_KEY"),
    (device_commands.BOX, "progeo-device-command", "DEVICE_COMMAND_ENCRYPTION_KEY"),
    (flasher_crypto.BOX, "progeo-flasher", "FLASHER_ENCRYPTION_KEY"),
    (config_secrets.BOX, "progeo-interface", "INTERFACE_ENCRYPTION_KEY"),
]


def derived(namespace, secret):
    """The derivation the stored data was written with, spelled out."""
    return Fernet(base64.urlsafe_b64encode(hashlib.sha256(f"{namespace}:{secret}".encode()).digest()))


@pytest.mark.parametrize(("box", "namespace", "setting"), BOXES)
def test_a_box_keeps_its_key_derivation(box, namespace, setting, settings):
    settings.SECRET_KEY = SECRET_KEY
    setattr(settings, setting, "")
    # Without a key of its own: SECRET_KEY under the box's namespace ...
    assert derived(namespace, SECRET_KEY).decrypt(box.fernet().encrypt(b"payload")) == b"payload"

    # ... with one, that key - and what SECRET_KEY encrypted is no longer read.
    setattr(settings, setting, OWN_KEY)
    assert derived(namespace, OWN_KEY).decrypt(box.fernet().encrypt(b"payload")) == b"payload"
    with pytest.raises(InvalidToken):
        derived(namespace, SECRET_KEY).decrypt(box.fernet().encrypt(b"payload"))


def test_every_kind_has_a_key_of_its_own(settings):
    settings.SECRET_KEY = SECRET_KEY
    for _box, _namespace, setting in BOXES:
        setattr(settings, setting, "")
    token = two_factor.BOX.fernet().encrypt(b"payload")

    for box in (device_commands.BOX, flasher_crypto.BOX, config_secrets.BOX):
        with pytest.raises(InvalidToken):
            box.fernet().decrypt(token)


def test_the_given_keys_win_over_the_settings(settings):
    """rotate_encryption_keys: the keys from before the rotation."""
    settings.SECRET_KEY = SECRET_KEY
    settings.TWO_FACTOR_ENCRYPTION_KEY = OWN_KEY
    box = two_factor.BOX

    assert box.key_secret() == OWN_KEY
    assert box.key_secret("", "old-secret-key") == "old-secret-key"
    assert box.key_secret("old-own-key", "old-secret-key") == "old-own-key"
