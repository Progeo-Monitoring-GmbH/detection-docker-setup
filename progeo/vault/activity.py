"""What tells a user that someone else uses their vault
(docs/specs/password_manager.md, "Aktivität und Alarme").

A master password that was read - by a key logger, over a shoulder - leaves
no trace. Its use does. Three things make that use visible:

- Known devices. A client keeps a random id and names it at every unlock
  (VaultDevice holds its hash). An unlock from a browser that never unlocked
  this vault before is mailed to the user, and so is a keyset locked after
  wrong master passwords, a new master password and a reset.
- The user's own activity (GET activity/): the unlocked sessions, and the
  audit entries about them - every unlock with where it came from, every
  wrong master password, every secret fetched. An unlock answers with the
  one before it and the wrong tries since.
- Alarms. Many different secrets fetched in a short time (a person fills in
  one login at a time, a thief takes the vault) and the secret of a decoy
  item: an audit entry, a mail to the user and to the administrators, and
  the user's unlocked sessions end - a stolen session is worth nothing from
  then on.

Limits: the device id lies next to the login in the browser's storage -
whoever copies the one has the other, and counts as the known browser.
What is noticed is the master password used from somewhere else."""

import hashlib
import re
from datetime import datetime
from typing import NamedTuple

from django.contrib.auth.models import User
from django.db.models import Q

from progeo.helper.basics import wlog
from progeo.vault import audit, policy, protocol
from progeo.vault.common import ADMIN, DB, now
from progeo.vault.models import Vault, VaultAudit, VaultDevice, VaultMember, VaultSession

Action = VaultAudit.Action

#: What a client may call itself - the portal's pages or the browser extension.
CLIENTS = ("portal", "extension")
#: Hex digits of a device's hash in an audit entry (detail takes short codes only).
SHORT = 16
#: The mail of every notice (templates/emails/vault_notice.html).
TEMPLATE = "vault_notice"
MAIL_CATEGORY = "vault"

_FAILED = (Action.UNLOCK_FAILED, Action.UNLOCK_LOCKED)


# ---------------------------------------------------------------------------- browsers

_BROWSERS = (("Edg", "Edge"), ("OPR", "Opera"), ("Firefox", "Firefox"), ("Chrome", "Chrome"), ("Version", "Safari"))
_SYSTEMS = (("Windows", "Windows"), ("Android", "Android"), ("iPhone", "iOS"), ("iPad", "iPadOS"),
            ("Mac OS X", "macOS"), ("Linux", "Linux"))


def describe_agent(user_agent: str) -> str:
    """"Firefox 133 · Windows" for a browser's User-Agent - what a person
    recognizes their browser by. Anything else is shown as it came, cut."""
    text = (user_agent or "").strip()
    system = next((name for mark, name in _SYSTEMS if mark in text), "")
    for mark, name in _BROWSERS:
        version = re.search(rf"\b{mark}/(\d+)", text)
        if version and (name != "Safari" or "Safari/" in text):
            return f"{name} {version.group(1)}" + (f" · {system}" if system else "")
    return text[:60]


# ---------------------------------------------------------------------------- devices

class Claim(NamedTuple):
    """The browser a request names itself as - nothing of it is proven."""

    #: SHA-256 of the device id, hex - None: the client named none.
    device_hash: str | None
    client: str

    @property
    def short(self) -> str | None:
        return self.device_hash[:SHORT] if self.device_hash else None

    def detail(self) -> dict:
        """For the audit entry of what this browser did."""
        return {"device": self.short, "client": self.client or None}


def claim(data) -> Claim:
    """The device and the kind of client in the body of an enrollment or an unlock."""
    raw = protocol.device(data.get("device"))
    client = data.get("client")
    return Claim(hashlib.sha256(raw).hexdigest() if raw else None, client if client in CLIENTS else "")


def seen(request, claimed: Claim):
    """The right master password came from this browser: (its VaultDevice,
    whether it is new for this user). A client that names no device is new
    every time - leaving the id out must not be the quiet way in."""
    from progeo.helper.login_throttle import client_ip

    if claimed.device_hash is None:
        return None, True
    current = now()
    ip = client_ip(request)[:64]
    user_agent = (request.headers.get("User-Agent") or "")[:255]
    device, new = VaultDevice.objects.using(DB).get_or_create(
        user_id=request.user.pk, device_hash=claimed.device_hash,
        defaults={"client": claimed.client, "user_agent": user_agent, "first_seen_at": current,
                  "last_seen_at": current, "first_ip": ip, "last_ip": ip},
    )
    if not new:
        VaultDevice.objects.using(DB).filter(pk=device.pk).update(
            client=claimed.client, user_agent=user_agent, last_seen_at=current, last_ip=ip)
    return device, new


def forget_devices(user_id, keep_id=None) -> int:
    """No browser counts as known any more (but `keep_id`): after a new
    master password and a reset, the next unlock from each is announced."""
    devices = VaultDevice.objects.using(DB).filter(user_id=user_id)
    if keep_id is not None:
        devices = devices.exclude(pk=keep_id)
    count, _ = devices.delete()
    return count


def _devices(user_id) -> dict:
    """The user's known devices by the short id the audit entries carry."""
    return {device.device_hash[:SHORT]: device for device in VaultDevice.objects.using(DB).filter(user_id=user_id)}


def _where(entry, devices, current_short) -> dict:
    """Where an audit entry came from, as the user recognizes it."""
    short = (entry.detail or {}).get("device")
    device = devices.get(short) if short else None
    return {
        "client": (entry.detail or {}).get("client") or (device.client if device else "") or None,
        "browser": (describe_agent(device.user_agent) or None) if device else None,
        "this_device": bool(short) and short == current_short,
    }


# ---------------------------------------------------------------------------- the user's own activity

def before_unlock(user_id, claimed: Claim) -> dict:
    """What the client shows right after an unlock: the unlock before this
    one and the wrong master passwords since - read before this unlock is
    written to the audit log."""
    own = VaultAudit.objects.using(DB).filter(user_id=user_id)
    last = own.filter(action=Action.UNLOCKED).order_by("-id").first()
    failed = own.filter(action__in=_FAILED)
    if last is not None:
        failed = failed.filter(pk__gt=last.pk)
    return {
        "last_unlock": None if last is None else {
            "time": last.ts, "ip": last.ip, **_where(last, _devices(user_id), claimed.short)},
        "failed_unlocks": failed.count(),
    }


def own_entries(user_id):
    """The audit entries about a user: what they did, and what was done to them."""
    return VaultAudit.objects.using(DB).filter(Q(user_id=user_id) | Q(target_user_id=user_id))


def entry_shaper(request):
    """audit.as_json plus where the entry came from - for the user's own entries."""
    devices = _devices(request.user.pk)
    current = _short_of(request.vault_session)

    def shape(entry):
        return {**audit.as_json(entry), **_where(entry, devices, current)}

    return shape


def _short_of(session) -> str | None:
    device = session.device if session is not None and session.device_id else None
    return device.device_hash[:SHORT] if device else None


def sessions(request) -> list:
    """The user's unlocked sessions that still count, the latest used first."""
    current = now()
    alive = (
        VaultSession.objects.using(DB)
        .filter(user_id=request.user.pk, expires_at__gt=current,
                last_used_at__gt=current - policy.session_idle_seconds())
        .select_related("device").order_by("-last_used_at", "-id")
    )
    return [{
        "id": session.pk,
        "created_at": session.created_at,
        "last_used_at": session.last_used_at,
        "expires_at": session.expires_at,
        "ip": session.ip,
        "client": (session.device.client if session.device_id else "") or None,
        "browser": describe_agent(session.user_agent) or None,
        "current": session.pk == request.vault_session.pk,
    } for session in alive]


# ---------------------------------------------------------------------------- alarms

class Alarm(NamedTuple):
    event: str
    vault: Vault | None
    context: dict


def _end_sessions(user_id) -> int:
    if not policy.alarm_locks():
        return 0
    count, _ = VaultSession.objects.using(DB).filter(user_id=user_id).delete()
    return count


def secret_fetched(request, vault, item) -> Alarm | None:
    """A secret was just handed out and written to the audit log - in the
    same transaction: is this an alarm? Then it is an audit entry, the
    user's sessions end, and the caller mails it once the transaction is
    through (raise_alarm)."""
    user_id = request.user.pk
    seconds = policy.bulk_read_seconds()
    # Raised already: one alarm per stretch of time, not one per fetch.
    recent = VaultAudit.objects.using(DB).filter(user_id=user_id, ts__gt=now() - seconds)
    if item.decoy:
        if recent.filter(action=Action.ALERT_DECOY_READ, item_id=item.pk).exists():
            # ... which is also how its owner gets rid of a decoy: open it
            # (alarm), unlock again, delete it.
            return None
        ended = _end_sessions(user_id)
        audit.record(Action.ALERT_DECOY_READ, request, vault_id=vault.pk, item_id=item.pk, sessions_ended=ended)
        return Alarm("decoy_read", vault, {"locked": ended > 0})
    limit = policy.bulk_read_items()
    if not limit:
        return None
    if recent.filter(action=Action.ALERT_BULK_READ).exists():
        return None
    fetched = recent.filter(action=Action.ITEM_SECRET_READ).values("item_id").distinct().count()
    if fetched < limit:
        return None
    ended = _end_sessions(user_id)
    audit.record(Action.ALERT_BULK_READ, request, items=fetched, seconds=seconds, sessions_ended=ended)
    return Alarm("bulk_read", None, {"items": fetched, "minutes": max(1, round(seconds / 60)), "locked": ended > 0})


def raise_alarm(request, alarm: Alarm | None):
    """Mail an alarm: to the user it is about, the administrators of the
    password manager and - a decoy in a shared vault - that vault's managers."""
    if alarm is None:
        return
    wlog(f"user {request.user.pk}: alarm {alarm.event}", tag="[VAULT]")
    notify(request.user, alarm.event, request, vault=alarm.vault, administrators=True, **alarm.context)


# ---------------------------------------------------------------------------- mails

def _administrators():
    """Who holds module_vault_admin itself - not every superuser: an alarm is
    for those who look after the password manager."""
    holds = Q(user_permissions__codename=ADMIN) | Q(groups__permissions__codename=ADMIN)
    return User.objects.using(DB).filter(holds, is_active=True).distinct()


def _recipients(user, vault, administrators) -> list:
    people = [user]
    if administrators:
        people += list(_administrators())
        if vault is not None and vault.kind == Vault.Kind.SHARED:
            managers = VaultMember.objects.using(DB).filter(
                vault_id=vault.pk, role=VaultMember.Role.MANAGER, user__is_active=True).select_related("user")
            people += [member.user for member in managers]
    return list(dict.fromkeys(person.email.strip() for person in people if (person.email or "").strip()))


def notify(user, event, request=None, vault=None, administrators=False, **context):
    """Mail `event` about `user`'s vault - each recipient in their language,
    never with a value of the vault. A mail that cannot be made or sent
    never breaks what it tells about."""
    from progeo.helper import outbound
    from progeo.helper.emailhelper import portal_url
    from progeo.helper.login_throttle import client_ip
    from progeo.tasks import send_template_mail_task

    try:
        agent = request.headers.get("User-Agent") if request is not None else ""
        context = {
            "event": event,
            "account": user.email or user.username,
            "when": datetime.fromtimestamp(now()).strftime("%d.%m.%Y %H:%M"),
            "ip": client_ip(request) if request is not None else "",
            "browser": describe_agent(agent or ""),
            "vault_url": portal_url("/vault/"),
            **context,
        }
        for address in _recipients(user, vault, administrators):
            outbound.dispatch(send_template_mail_task, [address], TEMPLATE, context, MAIL_CATEGORY)
    except Exception as error:  # noqa: BLE001 - the vault goes on, whatever the mail does
        wlog(f"notice '{event}' for user {user.pk} not sent: {error!r}", tag="[VAULT]")
