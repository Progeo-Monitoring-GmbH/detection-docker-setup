"""The audit log of the password manager: who unlocked, shared, changed or
fetched what - VaultAudit, written in the transaction of what it records
(no change without its entry).

Tamper evidence in three layers:
- the model and its manager refuse to change or delete an entry;
- the table itself does (a trigger, migration 0002) - also for raw SQL;
- every entry carries an HMAC over its content and the hash of the entry
  before it. Whoever rewrites the table without the key (VAULT_AUDIT_KEY,
  else SECRET_KEY) breaks the chain - `manage.py vault_audit_verify` and
  GET admin/audit/verify/ find the first broken entry. A cut-off tail is the
  one thing a chain cannot show: verify() returns the head, to compare with
  a copy noted outside this server.

An entry never holds a value: `detail` only takes numbers, flags and short
codes (_checked) - not even an encrypted value."""

import hashlib
import hmac
import json
import re
import uuid
from typing import NamedTuple

from django.conf import settings
from django.db import connections, transaction

from progeo.vault.common import DB, now
from progeo.vault.models import VaultAudit

GENESIS = "0" * 64
# pg_advisory_xact_lock: one writer of the chain at a time.
_LOCK_ID = 0x70676176  # "pgav"
_CODE = re.compile(r"[A-Za-z0-9_.:\-]{0,64}")


def chain_key(secret=None) -> bytes:
    """The HMAC key of the chain, from VAULT_AUDIT_KEY (else SECRET_KEY)."""
    secret = secret or getattr(settings, "VAULT_AUDIT_KEY", "") or settings.SECRET_KEY
    return hashlib.sha256(f"progeo-vault-audit:{secret}".encode()).digest()


def key_id(key: bytes) -> str:
    """Names the key an entry was hashed with - after a change of the key the
    older entries verify with the old one (verify(old_secrets=...))."""
    return hashlib.sha256(b"progeo-vault-audit-key-id:" + key).hexdigest()[:16]


def _checked(value):
    """A detail value: a number, a flag, a short code or a list of them.
    Anything else is a programming error - the log must not be able to hold
    what a client sent."""
    if value is None or isinstance(value, bool | int):
        return value
    if isinstance(value, str) and _CODE.fullmatch(value):
        return value
    if isinstance(value, list | tuple) and all(
            item is None or isinstance(item, bool | int) or (isinstance(item, str) and _CODE.fullmatch(item))
            for item in value):
        return list(value)
    raise ValueError("audit detail takes only numbers, flags and short codes")


def _hash(key, prev_hash, fields) -> str:
    payload = json.dumps({"prev": prev_hash, **fields}, sort_keys=True, separators=(",", ":"), ensure_ascii=True)
    return hmac.new(key, payload.encode(), hashlib.sha256).hexdigest()


def _fields(entry) -> dict:
    """What an entry's hash covers - everything but its id and the hashes."""
    return {
        "ts": entry.ts,
        "user_id": entry.user_id,
        "username": entry.username,
        "action": entry.action,
        "vault_id": str(entry.vault_id) if entry.vault_id else None,
        "item_id": str(entry.item_id) if entry.item_id else None,
        "target_user_id": entry.target_user_id,
        "detail": entry.detail,
        "ip": entry.ip,
    }


def record(action, request=None, user=None, vault_id=None, item_id=None, target_user_id=None, **detail):
    """Append one entry. `user` defaults to the request's; `detail` only
    numbers, flags and short codes."""
    from progeo.helper.login_throttle import client_ip

    if user is None and request is not None:
        user = getattr(request, "user", None)
    known = user if getattr(user, "is_authenticated", False) else None
    key = chain_key()
    entry = VaultAudit(
        user_id=getattr(known, "pk", None),
        username=(getattr(known, "username", "") or "")[:150],
        action=action,
        # As UUIDs: hashed in the spelling they are read back in.
        vault_id=uuid.UUID(str(vault_id)) if vault_id else None,
        item_id=uuid.UUID(str(item_id)) if item_id else None,
        target_user_id=target_user_id,
        detail={name: _checked(value) for name, value in detail.items()},
        ip=(client_ip(request) if request is not None else "")[:64],
        ts=now(),
        key_id=key_id(key),
    )
    with transaction.atomic(using=DB):
        connection = connections[DB]
        if connection.vendor == "postgresql":
            with connection.cursor() as cursor:
                cursor.execute("SELECT pg_advisory_xact_lock(%s)", [_LOCK_ID])
        last = VaultAudit.objects.using(DB).order_by("-id").values_list("entry_hash", flat=True).first()
        entry.prev_hash = last or GENESIS
        entry.entry_hash = _hash(key, entry.prev_hash, _fields(entry))
        entry.save(using=DB)
    return entry


class Verification(NamedTuple):
    ok: bool
    entries: int
    #: Id of the first entry that does not verify, and why.
    broken_at: int | None
    reason: str
    #: Hash of the last entry - compare it with a copy kept elsewhere.
    head: str


def verify(old_secrets=()) -> Verification:
    """Walk the whole chain. `old_secrets`: earlier values of VAULT_AUDIT_KEY
    / SECRET_KEY, for the entries written before a key change."""
    keys = {}
    for secret in (None, *old_secrets):
        key = chain_key(secret)
        keys[key_id(key)] = key
    previous = GENESIS
    count = 0
    for entry in VaultAudit.objects.using(DB).order_by("id").iterator(chunk_size=2000):
        count += 1
        if entry.prev_hash != previous:
            return Verification(False, count, entry.pk, "not chained to the entry before (removed or reordered)", previous)
        key = keys.get(entry.key_id)
        if key is None:
            return Verification(False, count, entry.pk, "hashed with a key that is not known (key changed?)", previous)
        if not hmac.compare_digest(_hash(key, entry.prev_hash, _fields(entry)), entry.entry_hash):
            return Verification(False, count, entry.pk, "content does not match its hash (changed)", previous)
        previous = entry.entry_hash
    return Verification(True, count, None, "", previous)


def as_json(entry) -> dict:
    return {
        "id": entry.pk,
        "time": entry.ts,
        "user_id": entry.user_id,
        "username": entry.username,
        "action": entry.action,
        "vault_id": str(entry.vault_id) if entry.vault_id else None,
        "item_id": str(entry.item_id) if entry.item_id else None,
        "target_user_id": entry.target_user_id,
        "detail": entry.detail,
        "ip": entry.ip,
    }
