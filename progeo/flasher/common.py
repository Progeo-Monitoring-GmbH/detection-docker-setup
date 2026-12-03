"""Shared by the LUA Flasher's routers and profiles: the error the views turn
into the app's answers, times as the app sends them, the audit log."""

import re
from datetime import datetime

from django.conf import settings
from django.db import DEFAULT_DB_ALIAS
from django.utils import timezone

from progeo.flasher.models import FlasherAudit

DB = DEFAULT_DB_ALIAS

# Serial number of a Teltonika router (10 digits on the label) - a little
# lenient, a queued job of the app must not fail on a longer one.
SERIAL = re.compile(r"^[0-9]{6,20}$")


class FlasherError(Exception):
    """An answer other than success. The text is shown to the user by the app
    ({"reason": ...}) - it never holds a secret."""

    def __init__(self, status, reason, **extra):
        super().__init__(reason)
        self.status = status
        self.reason = reason
        self.extra = extra

    def body(self):
        return {"reason": self.reason, **self.extra}


def bad_request(reason):
    return FlasherError(400, reason)


def not_found(reason="Nicht gefunden."):
    return FlasherError(404, reason)


def check_serial(serial):
    if not isinstance(serial, str) or not SERIAL.match(serial):
        raise bad_request("Ungültige Seriennummer (Ziffern vom Geräteaufkleber erwartet).")
    return serial


def json_object(data, what="Daten"):
    if not isinstance(data, dict):
        raise bad_request(f"{what}: JSON-Objekt erwartet.")
    return data


# ---------------------------------------------------------------------------- times

def parse_time(value, field):
    """An ISO time of the app ("2026-11-25T16:41:40+01:00") as Django stores
    it (USE_TZ off: naive local time). A "+" sent unencoded in a query string
    arrives as a space - taken back."""
    if not isinstance(value, str) or not value.strip():
        raise bad_request(f"{field}: ISO-Zeit erwartet.")
    text = value.strip()
    text = re.sub(r" (\d{2}:?\d{2})$", r"+\1", text)
    try:
        parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        raise bad_request(f"{field}: ISO-Zeit erwartet.") from None
    if settings.USE_TZ:
        return parsed if timezone.is_aware(parsed) else timezone.make_aware(parsed)
    return timezone.make_naive(parsed) if timezone.is_aware(parsed) else parsed


def iso(value):
    """A stored time for the app: ISO with offset."""
    if value is None:
        return None
    if timezone.is_naive(value):
        value = timezone.make_aware(value)
    return timezone.localtime(value).isoformat(timespec="seconds")


# ---------------------------------------------------------------------------- audit

def audit(user, action, serial=None, profile_id=None, **detail):
    """One entry of the audit log - the subject and `detail` (version numbers,
    field names, counts), never a value."""
    known = user if getattr(user, "is_authenticated", False) else None
    FlasherAudit.objects.using(DB).create(
        user=known, username=getattr(known, "username", "") or "", action=action,
        serial=serial, profile_id=profile_id, detail=detail,
    )
