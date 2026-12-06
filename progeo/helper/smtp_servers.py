"""Which SMTP server sends a mail: the main config ("smtp", the Schnittstelle
page's SMTP card) or one of the white-label owners' logins ("smtp_owners",
helper/interface_config.py) - plus the reachability check ("ping") the
Schnittstelle page runs for every server.

Routing (SystemConfig "smtp_routing"):
    default   the server of every mail nothing else picks: "" = the main config
    projects  {project number: owner} - mails about a location with that
              project_id (send_mail's `location`)
    users     {user pk: owner} - mails whose recipients are all users of the
              same owner (login links, invites: no location)
A location's project wins over the recipients. An owner whose config is
gone or incomplete (no server / sender) falls back to the main config.
"""
from __future__ import annotations

import re
import socket
import time
from concurrent.futures import ThreadPoolExecutor
from email.utils import formataddr, parseaddr
from typing import Any

from progeo.helper import interface_config

ROUTING_KEY = "smtp_routing"
MAIN = ""
OWNER_KEY = re.compile(r"^[a-z0-9][a-z0-9_-]{0,31}$")
PING_TIMEOUT = 3.0
# Implicit TLS: the greeting comes inside TLS - a TCP connect is the check.
SMTPS_PORTS = {465}


def valid_owner_key(owner: str) -> bool:
    return bool(OWNER_KEY.match(str(owner or "")))


def _stored_routing() -> dict:
    stored = interface_config._stored(ROUTING_KEY) or {}
    return {
        "default": str(stored.get("default") or MAIN),
        "projects": {str(k): str(v) for k, v in (stored.get("projects") or {}).items() if v},
        "users": {str(k): str(v) for k, v in (stored.get("users") or {}).items() if v},
    }


def routing() -> dict[str, Any]:
    """The routing: {"default": key, "projects": {nr: owner}, "users": {pk: owner}}."""
    return _stored_routing()


class RoutingError(ValueError):
    """An assignment to a server that doesn't exist."""


def set_routing(default: str | None = None, projects: dict | None = None, users: dict | None = None,
                replace: bool = False) -> dict[str, Any]:
    """Change the routing. `projects`/`users`: {key: owner} - an empty owner
    (None/"") removes the assignment; with `replace` they replace the stored
    ones. Raises RoutingError for an owner without config."""
    from django.db import transaction

    from progeo.v1.models import SystemConfig

    known = set(interface_config.owner_smtp_configs())

    def _check(owner):
        if owner and owner not in known:
            raise RoutingError(f"no SMTP server {owner!r}")

    with transaction.atomic():
        SystemConfig.objects.get_or_create(key=ROUTING_KEY, defaults={"value": {}})
        row = SystemConfig.objects.select_for_update().get(key=ROUTING_KEY)
        current = _stored_routing()
        if default is not None:
            _check(default)
            current["default"] = str(default)
        for name, changes in (("projects", projects), ("users", users)):
            if changes is None:
                continue
            target = {} if replace else current[name]
            for key, owner in changes.items():
                owner = str(owner or "")
                _check(owner)
                if owner:
                    target[str(key)] = owner
                else:
                    target.pop(str(key), None)
            current[name] = target
        row.value = current
        row.save(update_fields=["value"])
    return current


def forget_owner(owner: str) -> None:
    """Drop every assignment to `owner` (its config was deleted)."""
    current = _stored_routing()
    set_routing(
        default=MAIN if current["default"] == owner else None,
        projects={k: None for k, v in current["projects"].items() if v == owner},
        users={k: None for k, v in current["users"].items() if v == owner},
    )


def _usable(cfg: dict | None) -> bool:
    return bool(cfg and cfg.get("server") and cfg.get("sender"))


def _recipients_owner(recipients, users: dict) -> str | None:
    """The owner all `recipients` are assigned to as users - None when one of
    them is no user, unassigned, or they differ."""
    addresses = {str(r).strip().lower() for r in recipients or [] if r}
    if not addresses or not users:
        return None
    from functools import reduce
    from operator import or_

    from django.contrib.auth.models import User
    from django.db.models import Q

    by_address: dict[str, set[str]] = {}
    matches = User.objects.filter(reduce(or_, (Q(email__iexact=address) for address in addresses)))
    for pk, email in matches.values_list("pk", "email"):
        by_address.setdefault(email.strip().lower(), set()).add(users.get(str(pk)) or "")
    if set(by_address) != addresses:
        return None  # a recipient is no user
    owners = set().union(*by_address.values())
    if len(owners) != 1:
        return None
    return owners.pop() or None


def config_for(location=None, recipients=None) -> tuple[str, dict[str, Any]]:
    """(server key, SMTP config) for a mail - see the module docstring. The
    config has the main config's fields (sender = the full From header)."""
    current = _stored_routing()
    key = None
    project = getattr(location, "project_id", None)
    if project is not None:
        key = current["projects"].get(str(project))
    if key is None:
        key = _recipients_owner(recipients, current["users"])
    if key is None:
        key = current["default"]
    if key:
        cfg = interface_config.get_owner_smtp_config(key)
        if _usable(cfg):
            sender = cfg["sender"]
            if cfg.get("sender_name") and "<" not in sender:
                sender = formataddr((cfg["sender_name"], sender))
            return key, {**cfg, "sender": sender}
        from progeo.helper.basics import wlog

        wlog(f"SMTP server {key!r} is missing or incomplete - the main config sends", tag="[MAIL]")
    return MAIN, interface_config.get_smtp_config()


def envelope_from(key: str, cfg: dict) -> str | None:
    """Return-Path of a mail of an owner's server: its login (bounces to the
    owner's mailbox), else its sender. None for the main config
    (emailhelper.envelope_sender decides)."""
    if not key:
        return None
    username = str(cfg.get("username") or "")
    return username if "@" in username else parseaddr(str(cfg.get("sender") or ""))[1]


# -- the Schnittstelle page ----------------------------------------------------

def _masked(cfg: dict) -> dict:
    return {**cfg, "password": "********" if cfg.get("password") else ""}


def servers() -> list[dict[str, Any]]:
    """Every SMTP server for the page: the main config first, then the owners
    (passwords masked), each with how many projects/users are assigned."""
    current = _stored_routing()
    counts: dict[str, dict[str, int]] = {}
    for name in ("projects", "users"):
        for owner in current[name].values():
            counts.setdefault(owner, {"projects": 0, "users": 0})[name] += 1
    main = interface_config.get_smtp_config()
    result = [{
        "key": MAIN, "label": "Main SMTP server", "main": True,
        **{field: main.get(field) for field in ("sender", "reply_to", "server", "port", "username")},
        "password": "********" if main.get("password") else "",
        "default": current["default"] == MAIN, "projects": 0, "users": 0,
    }]
    for owner, cfg in sorted(interface_config.owner_smtp_configs().items()):
        result.append({
            "key": owner, "label": owner, "main": False, **_masked(cfg),
            "default": current["default"] == owner,
            **counts.get(owner, {"projects": 0, "users": 0}),
        })
    return result


def ping(server: str, port, timeout: float = PING_TIMEOUT) -> dict[str, Any]:
    """Can the server be reached? A TCP connect to server:port and - except
    on an SMTPS port - its "220" greeting. Never logs in, never sends."""
    server = str(server or "").strip()
    if not server:
        return {"ok": False, "ms": None, "error": "No server configured."}
    try:
        port = int(port or 587)
    except (TypeError, ValueError):
        return {"ok": False, "ms": None, "error": f"Invalid port {port!r}."}
    start = time.monotonic()
    try:
        with socket.create_connection((server, port), timeout=timeout) as sock:
            if port not in SMTPS_PORTS:
                sock.settimeout(timeout)
                greeting = sock.recv(512)
                if not greeting.startswith(b"220"):
                    return {"ok": False, "ms": round((time.monotonic() - start) * 1000),
                            "error": "Reachable, but no SMTP greeting (220)."}
                sock.sendall(b"QUIT\r\n")
    except OSError as exc:
        return {"ok": False, "ms": None, "error": str(exc) or exc.__class__.__name__}
    return {"ok": True, "ms": round((time.monotonic() - start) * 1000), "error": None}


def ping_servers() -> dict[str, dict[str, Any]]:
    """ping() of every configured server, by server key - each host:port once,
    in parallel."""
    targets = {item["key"]: (str(item.get("server") or "").strip(), item.get("port")) for item in servers()}
    unique = sorted({target for target in targets.values() if target[0]}, key=str)
    with ThreadPoolExecutor(max_workers=min(8, len(unique) or 1)) as pool:
        results = dict(zip(unique, pool.map(lambda target: ping(*target), unique), strict=True))
    return {key: results.get(target) or ping(*target) for key, target in targets.items()}


def assignments() -> dict[str, Any]:
    """The routing with what it points at, for the page: the projects' locations
    and the users' addresses."""
    from django.contrib.auth.models import User

    from progeo.v1.models import ProgeoLocation

    current = _stored_routing()
    numbers = [int(nr) for nr in current["projects"] if nr.lstrip("-").isdigit()]
    locations: dict[str, list[dict]] = {}
    for pk, nr, name in ProgeoLocation.objects.filter(project_id__in=numbers).values_list("pk", "project_id", "name"):
        locations.setdefault(str(nr), []).append({"id": pk, "name": name or ""})
    pks = [int(pk) for pk in current["users"] if pk.isdigit()]
    users = {str(u["pk"]): u for u in User.objects.filter(pk__in=pks).values("pk", "email", "first_name", "last_name")}
    return {
        "default": current["default"],
        "projects": [
            {"project_id": nr, "server": owner, "locations": locations.get(nr, [])}
            for nr, owner in sorted(current["projects"].items(), key=lambda item: (len(item[0]), item[0]))
        ],
        "users": [
            {"user_id": pk, "server": owner, "email": (users.get(pk) or {}).get("email") or "",
             "name": " ".join(filter(None, [(users.get(pk) or {}).get("first_name"),
                                            (users.get(pk) or {}).get("last_name")])),
             "exists": pk in users}
            for pk, owner in sorted(current["users"].items(), key=lambda item: int(item[0]) if item[0].isdigit() else 0)
        ],
    }
