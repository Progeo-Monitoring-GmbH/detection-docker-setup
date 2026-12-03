"""Shared by the LUA Flasher's routers and profiles: the error the views turn
into the app's answers, its texts in German and English, times as the app
sends them, the audit log."""

import re
from datetime import datetime
from typing import NamedTuple

from django.conf import settings
from django.db import DEFAULT_DB_ALIAS
from django.utils import timezone

from progeo.flasher.models import FlasherAudit

DB = DEFAULT_DB_ALIAS

# Serial number of a Teltonika router (10 digits on the label) - a little
# lenient, a queued job of the app must not fail on a longer one.
SERIAL = re.compile(r"^[0-9]{6,20}$")


# ---------------------------------------------------------------------------- language

# The languages of the app and the portal. The project runs with USE_I18N off,
# so the texts carry both languages and the answer picks one per request.
GERMAN = "de"
ENGLISH = "en"


class Text(NamedTuple):
    """A text shown to the user, in both languages."""

    de: str
    en: str


def t(de, en):
    return Text(de, en)


def language(request):
    """German or English from the Accept-Language header (the app and the
    portal send their language): the best ranked of the two wins. No header
    keeps German (the default so far); a header that names neither, e.g. "nl",
    gets English."""
    header = request.headers.get("Accept-Language", "") if request is not None else ""
    ranked = []
    for order, part in enumerate(header.split(",")):
        tag, _, params = part.partition(";")
        primary = tag.strip().lower().split("-")[0]
        if not primary or primary == "*":
            continue
        name, _, value = params.strip().partition("=")
        try:
            quality = float(value) if name.strip().lower() == "q" else 1.0
        except ValueError:
            quality = 0.0
        if quality > 0:
            ranked.append((-quality, order, primary))
    for _, _, primary in sorted(ranked):
        if primary in (GERMAN, ENGLISH):
            return primary
    return ENGLISH if ranked else GERMAN


def say(text, lang):
    """The text in the language; a plain str stays as it is."""
    if isinstance(text, Text):
        return text.en if lang == ENGLISH else text.de
    return text


# ---------------------------------------------------------------------------- errors

class FlasherError(Exception):
    """An answer other than success. The text is shown to the user by the app
    and the portal ({"reason": ...}), in their language - it never holds a
    secret."""

    def __init__(self, status, reason, **extra):
        super().__init__(say(reason, GERMAN))
        self.status = status
        self.reason = reason
        self.extra = extra

    def body(self, lang=GERMAN):
        return {"reason": say(self.reason, lang), **self.extra}


def bad_request(reason):
    return FlasherError(400, reason)


NOT_FOUND = Text("Nicht gefunden.", "Not found.")
DATA = Text("Daten", "Data")


def not_found(reason=NOT_FOUND):
    return FlasherError(404, reason)


def check_serial(serial):
    if not isinstance(serial, str) or not SERIAL.match(serial):
        raise bad_request(t("Ungültige Seriennummer (Ziffern vom Geräteaufkleber erwartet).",
                            "Invalid serial number (digits from the device label expected)."))
    return serial


def json_object(data, what=DATA):
    if not isinstance(data, dict):
        raise bad_request(t(f"{what.de}: JSON-Objekt erwartet.", f"{what.en}: JSON object expected."))
    return data


# ---------------------------------------------------------------------------- times

def parse_time(value, field):
    """An ISO time of the app ("2026-11-25T16:41:40+01:00") as Django stores
    it (USE_TZ off: naive local time). A "+" sent unencoded in a query string
    arrives as a space - taken back."""
    if not isinstance(value, str) or not value.strip():
        raise bad_request(t(f"{field}: ISO-Zeit erwartet.", f"{field}: ISO time expected."))
    text = value.strip()
    text = re.sub(r" (\d{2}:?\d{2})$", r"+\1", text)
    try:
        parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        raise bad_request(t(f"{field}: ISO-Zeit erwartet.", f"{field}: ISO time expected.")) from None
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
