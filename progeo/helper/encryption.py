"""The Fernet key of each kind of stored secret (2FA secrets, device command
payloads, flasher credentials, interface passwords): one SecretBox per kind.

A box derives its key from a setting of its own, else from SECRET_KEY, under
its namespace - so one secret gives every kind another key, and a kind can
get a key of its own later. Changing either without manage.py
rotate_encryption_keys (scripts/rotate_secrets.sh) makes what the box
encrypted unreadable.

The modules owning the data keep their stored form (prefix, what an
unreadable value means); this is only the key."""

import base64
import hashlib

from django.conf import settings


class SecretBox:
    __slots__ = ("namespace", "setting")

    def __init__(self, namespace, setting):
        #: Part of the key derivation - never change it for stored data.
        self.namespace = namespace
        #: The name of the setting with the kind's own key ("" / missing: SECRET_KEY).
        self.setting = setting

    def key_secret(self, own_key=None, secret_key=None):
        """The secret the key is derived from: the box's setting, else
        SECRET_KEY (the settings', or the given ones - rotate_encryption_keys)."""
        if own_key is None and secret_key is None:
            own_key, secret_key = getattr(settings, self.setting, ""), settings.SECRET_KEY
        return own_key or secret_key

    def fernet_for(self, secret):
        from cryptography.fernet import Fernet

        return Fernet(base64.urlsafe_b64encode(hashlib.sha256(f"{self.namespace}:{secret}".encode()).digest()))

    def fernet(self):
        """The Fernet of the current settings."""
        return self.fernet_for(self.key_secret())
