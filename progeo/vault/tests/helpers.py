"""Builders for the password manager's tests: users who may use it, and
their clients (reference_client.py)."""

from django.utils import timezone

from progeo.tests import factories as f
from progeo.v1.models import TwoFactorDevice
from progeo.vault import policy
from progeo.vault.common import ADMIN, SHARE, USE
from progeo.vault.tests.reference_client import Client

DB = f.DB
MASTER_PASSWORD = "Tresor-Hauptpasswort-Äpfel-4711"

__all__ = ["ADMIN", "DB", "MASTER_PASSWORD", "SHARE", "USE", "Client", "client", "member", "shared_vault"]


def member(*perms, two_factor=True, **fields):
    """A user with the module's permission(s) - module_vault_enabled unless
    others are given - and a confirmed second factor."""
    user = f.make_user(perms=perms or (USE,), **fields)
    if two_factor:
        TwoFactorDevice.objects.using(DB).create(user=user, secret="unused", confirmed_at=timezone.now())
    return user


def client(*perms, password=MASTER_PASSWORD, suite=policy.SUITE_HYBRID, **fields) -> Client:
    """A user's client, enrolled and unlocked. Default: may use and share."""
    return Client(member(*(perms or (USE, SHARE)), **fields), password, suite=suite).setup()


def shared_vault(manager: Client, *members, name="Technik"):
    """A shared vault of `manager` with (client, role) members holding the key."""
    vault_id = manager.create_vault(name)
    for other, role in members:
        response = manager.add_member(vault_id, other.user, role)
        assert response.status_code == 201, response.content
    return vault_id
