"""Shared by the password manager's modules: the error the views turn into
an answer, the permissions and the clock."""

import time

from django.db import DEFAULT_DB_ALIAS

DB = DEFAULT_DB_ALIAS

# Module permissions (progeo/v1/models/base.py). Held for real - staff are no
# exception (decorator.holds_permission), only superusers pass without.
USE = "module_vault_enabled"       # own vault, vaults shared with the user
SHARE = "module_vault_share"       # create shared vaults, see the user directory
ADMIN = "module_vault_admin"       # members of every vault, audit log - never contents


class VaultError(Exception):
    """An answer other than success: {"success": false, "code", "reason", ...}.
    `code` is what clients act on; the reason is for people and never holds a
    secret or anything a client sent."""

    def __init__(self, status, code, reason, **extra):
        super().__init__(f"{code}: {reason}")
        self.status = status
        self.code = code
        self.reason = reason
        self.extra = extra

    def body(self):
        return {"success": False, "code": self.code, "reason": self.reason, **self.extra}


def bad_request(code, reason, **extra):
    return VaultError(400, code, reason, **extra)


def forbidden(code, reason, **extra):
    return VaultError(403, code, reason, **extra)


def conflict(code, reason, **extra):
    return VaultError(409, code, reason, **extra)


def not_found():
    """Unknown - or not the user's: the answer does not tell which."""
    return VaultError(404, "not_found", "Not found.")


def json_object(data):
    if not isinstance(data, dict):
        raise bad_request("invalid_format", "JSON object expected.")
    return data


def now() -> int:
    """Seconds since the epoch - sessions and lockouts are counted in them,
    not in the servers' naive local times (USE_TZ off): an hour of daylight
    saving must not keep a vault open longer."""
    return int(time.time())
