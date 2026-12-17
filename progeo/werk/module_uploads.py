"""Measurements a display measuring module uploads itself
(docs/specs/messmodul_lcd349.md): POST /v1/werk/messmodule/<modul>/messungen
with "Authorization: Bearer <token>" - the token the module got when it was
flashed (werk/module_configs.py). Directly over Wi-Fi, or through a phone at
the module's own measuring page (origin http://192.168.4.1 - CORS for this
path only, cors_allowed below).

The body, one measurement per POST (serverJson() in the module's main.cpp):
  {"id": "567BD8-000042", "dev": "567BD8", "fw": "2.3.0", "ts": "2026-12-17T11:07:54Z" | null,
   "src": "web", "r": 56276 | null, "rs": "ok" | "offen" | "kurzschluss", "rb": "22k" | "2k2",
   "u": 921, "vb": 4142, "pass": true}

The module sends a measurement until it gets a 2xx, the next one only after
it. So once the token, the module and the ID fit, the answer is always a
2xx: a repeat is "new": false, a value that does not fit is left empty (the
body is kept as sent) - a 4xx there would block the module's queue for good.
A repeat with another body keeps the first one and is logged.
"""

import re

from django.conf import settings
from django.db import IntegrityError, transaction
from django.utils import timezone

from progeo.helper.basics import elog
from progeo.werk.common import DB, MAX_INT, ManuSensorError, parse_time
from progeo.werk.models import ModuleMeasurement, ModuleUploadToken
from progeo.werk.module_configs import hash_token
from progeo.werk.modules import register

# The origin of the module's own measuring page (its access point, src/wifi_portal.cpp).
MODULE_PAGE_ORIGIN = "http://192.168.4.1"
UPLOAD_PATH = re.compile(r"^/v1/werk/messmodule/[A-Za-z0-9-]{1,24}/messungen/?$")
MAX_BODY_BYTES = 4096
STATUSES = ("ok", "offen", "kurzschluss")
RANGES = ("22k", "2k2")


def cors_allowed(sender, request, **kwargs):
    """corsheaders' check_request_enabled: the module's page may POST here (and only here)."""
    return request.headers.get("Origin") == MODULE_PAGE_ORIGIN and bool(UPLOAD_PATH.match(request.path))


def _bearer(request):
    header = request.headers.get("Authorization", "")
    kind, _, token = header.partition(" ")
    return token.strip() if kind.lower() == "bearer" and token.strip() else None


def authenticate(request, device_id):
    """The module's active token - 401 without/unknown, 403 for another module."""
    token = _bearer(request)
    if token is None:
        raise ManuSensorError(401, "token_fehlt", "Authorization: Bearer <Token> fehlt.")
    row = ModuleUploadToken.objects.using(DB).filter(token_hash=hash_token(token), revoked_at__isnull=True).first()
    if row is None:
        raise ManuSensorError(401, "token_ungueltig", "Token unbekannt oder widerrufen - Modul neu flashen.")
    if row.device_id != device_id:
        raise ManuSensorError(403, "token_falsches_modul", "Das Token gehört zu einem anderen Messmodul.")
    return row


def _int(value, minimum=0, maximum=MAX_INT):
    if isinstance(value, bool) or not isinstance(value, int) or not minimum <= value <= maximum:
        return None
    return value


def _choice(value, choices):
    return value if value in choices else ""


def _short(value, length):
    return value.strip()[:length] if isinstance(value, str) else ""


def _measured_at(value):
    moment = parse_time(value)
    if moment is None:
        return None
    return moment if settings.USE_TZ else timezone.make_naive(moment, timezone.get_default_timezone())


def store(request, device_id, body):
    """(answer, status) of one upload."""
    token = authenticate(request, device_id)
    if not isinstance(body, dict):
        raise ManuSensorError(400, "ungueltig", "JSON-Objekt erwartet.")
    mess_id = body.get("id")
    if body.get("dev") != device_id:
        raise ManuSensorError(422, "ungueltig", "dev passt nicht zum Messmodul der Adresse.", "dev")
    if not isinstance(mess_id, str) or not re.fullmatch(rf"{re.escape(device_id)}-\d{{1,12}}", mess_id):
        raise ManuSensorError(422, "ungueltig", f"id: \"{device_id}-<Nummer>\" erwartet.", "id")

    existing = ModuleMeasurement.objects.using(DB).filter(mess_id=mess_id).first()
    if existing is not None:
        return _repeat(existing, body), 200
    measured_at = _measured_at(body.get("ts"))
    values = {
        "measured_at": measured_at,
        "source": _short(body.get("src"), 16),
        "r_ohm": _int(body.get("r")),
        "r_status": _choice(body.get("rs"), STATUSES),
        "r_range": _choice(body.get("rb"), RANGES),
        "u_mv": _int(body.get("u"), -MAX_INT),
        "battery_mv": _int(body.get("vb")),
        "passed": body.get("pass") if isinstance(body.get("pass"), bool) else None,
        "firmware": _short(body.get("fw"), 32),
    }
    module = register(device_id, firmware=values["firmware"] or None, battery_mv=values["battery_mv"],
                      seen_at=measured_at or timezone.now())
    try:
        with transaction.atomic(using=DB):
            ModuleMeasurement.objects.using(DB).create(
                mess_id=mess_id, device=module, token=token, payload=body, **values)
    except IntegrityError:
        # The same measurement at the same moment (phone and module).
        return _repeat(ModuleMeasurement.objects.using(DB).get(mess_id=mess_id), body), 200
    ModuleUploadToken.objects.using(DB).filter(pk=token.pk).update(last_used_at=timezone.now())
    return {"stored": True, "new": True, "id": mess_id}, 201


def _repeat(existing, body):
    if existing.payload != body:
        # IDs only - no values in the log.
        elog(f"Module upload {existing.mess_id} sent again with another body - the first one is kept",
             tag="[WERK]")
    return {"stored": True, "new": False, "id": existing.mess_id}
