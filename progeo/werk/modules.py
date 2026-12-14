"""The inventory of the measuring modules (MeasuringModule).

The module's ID is not made by us: the firmware takes the last 3 bytes of the
module's MAC ("A1B2C3", advertised as XIAO-R-A1B2C3). The backend registers a
module by itself the first time it hears of it (register: a site
measurement, a QR code, a reservation, a production entry with
"messmodul") - a measurement is never refused for an unknown module, it
just brings a new one into the inventory. Staff complete it on
/staff/messmodule/ (name, hardware, use, notes) or add one before its first use
(create), and retire it (no new QR codes; its measurements stay).

- GET   /v1/werk/messmodule/            (staff) module_rows()
- POST  /v1/werk/messmodule/            (staff) create()
- PATCH /v1/werk/messmodule/<modul>/    (staff) update()
"""

import re

from django.conf import settings
from django.db import IntegrityError, transaction
from django.db.models import Count, Max
from django.utils import timezone

from progeo.werk import live
from progeo.werk.common import DB, ManuSensorError, invalid, iso, json_object, text
from progeo.werk.models import MeasuringModule, ModuleLoginCode, ModuleReservation

# The name the module advertises: XIAO-R-<ID>.
NAME_PREFIX = "XIAO-R-"
# Hex as the firmware writes it (%02X x 3) - room for a longer one later.
_DEVICE_ID = re.compile(r"[0-9A-F]{4,16}")
USES = tuple(MeasuringModule.Use.values)


def normalize_device_id(value):
    """"xiao-r-a1b2c3" / "a1b2c3" -> "A1B2C3"; None if it is no module ID."""
    value = str(value or "").strip().upper()
    if value.startswith(NAME_PREFIX):
        value = value[len(NAME_PREFIX):]
    return value if _DEVICE_ID.fullmatch(value) else None


def device_id_or_422(value, field="modul"):
    device_id = normalize_device_id(value)
    if device_id is None:
        raise invalid(field, "Modul-ID: 4-16 Hex-Zeichen (z. B. A1B2C3 von XIAO-R-A1B2C3).")
    return device_id


def _as_stored(moment):
    """`moment` as the database hands its times out (naive local time with
    USE_TZ = False, the servers; aware in the tests) - comparable with them."""
    if settings.USE_TZ:
        return moment if timezone.is_aware(moment) else timezone.make_aware(moment)
    return timezone.make_naive(moment) if timezone.is_aware(moment) else moment


def register(device_id, *, user=None, firmware=None, battery_mv=None, seen_at=None):
    """The module `device_id` - created if it is new. With `seen_at` it was
    in use then: last seen, by whom, its firmware and battery are kept, as
    far as they are newer than what is known."""
    module = MeasuringModule.objects.using(DB).filter(device_id=device_id).first()
    if module is None:
        try:
            with transaction.atomic(using=DB):
                module = MeasuringModule.objects.using(DB).create(device_id=device_id)
        except IntegrityError:
            # Registered at the same moment by another request.
            module = MeasuringModule.objects.using(DB).get(device_id=device_id)
    if seen_at is None:
        return module
    seen_at = _as_stored(seen_at)
    fields = {}
    if module.first_seen_at is None or seen_at < module.first_seen_at:
        fields["first_seen_at"] = seen_at
    if module.last_seen_at is None or seen_at >= module.last_seen_at:
        fields["last_seen_at"] = seen_at
        if getattr(user, "pk", None):
            fields["last_user_id"] = user.pk
        if firmware:
            fields["firmware"] = str(firmware)[:32]
        if isinstance(battery_mv, int) and not isinstance(battery_mv, bool) and battery_mv >= 0:
            fields["battery_mv"] = battery_mv
    if fields:
        MeasuringModule.objects.using(DB).filter(pk=module.pk).update(**fields)
        for name, value in fields.items():
            setattr(module, name, value)
    return module


def is_retired(device_id):
    return MeasuringModule.objects.using(DB).filter(device_id=device_id, retired_at__isnull=False).exists()


# ---------------------------------------------------------------------------- staff page

def module_row(module, counts=None, holders=None, codes=None):
    counts = counts or {}
    return {
        "modul": module.device_id,
        "name": module.name,
        "hardware": module.hardware,
        "einsatz": module.use,
        "notizen": module.notes,
        "firmware": module.firmware or None,
        "akku_mv": module.battery_mv,
        "zuerst_gesehen": iso(module.first_seen_at),
        "zuletzt_gesehen": iso(module.last_seen_at),
        "zuletzt_von": live.display_name(module.last_user),
        "messungen": counts.get(module.device_id, {}).get("count", 0),
        "letzte_messung": iso(counts.get(module.device_id, {}).get("last")),
        "verbunden_mit": (holders or {}).get(module.device_id),
        "qr_code_fuer": (codes or {}).get(module.device_id),
        "ausgemustert_am": iso(module.retired_at),
        "automatisch": module.created_by_id is None,
        "angelegt_am": iso(module.created_at),
    }


def module_rows():
    """Every module with its site measurements, who holds it and whose QR code it carries - 4 queries."""
    from progeo.werk.module_access import RESERVATION_TTL
    from progeo.werk.models import SiteMeasurement

    modules = list(MeasuringModule.objects.using(DB).select_related("last_user").order_by("device_id"))
    counts = {
        row["device_id"]: {"count": row["count"], "last": row["last"]}
        for row in SiteMeasurement.objects.using(DB).values("device_id").annotate(
            count=Count("pk"), last=Max("measured_at"))
    }
    since = timezone.now() - RESERVATION_TTL
    holders = {
        reservation.device_id: live.display_name(reservation.user)
        for reservation in ModuleReservation.objects.using(DB).select_related("user").filter(seen_at__gt=since)
    }
    codes = {
        code.device_id: live.display_name(code.user)
        for code in ModuleLoginCode.objects.using(DB).select_related("user").filter(revoked_at__isnull=True)
    }
    return {"module": [module_row(module, counts, holders, codes) for module in modules]}


def _apply(module, data):
    """The staff's fields of `data` on `module` (only those present)."""
    limits = {"name": ("name", 100), "hardware": ("hardware", 64), "notizen": ("notes", 2000)}
    for key, (field, length) in limits.items():
        if key in data:
            setattr(module, field, text(data.get(key), key, length) or "")
    if "einsatz" in data:
        use = data.get("einsatz") or ""
        if use and use not in USES:
            raise invalid("einsatz", "einsatz: \"werk\", \"baustelle\" oder leer.")
        module.use = use
    if "ausgemustert" in data:
        retired = data.get("ausgemustert")
        if not isinstance(retired, bool):
            raise invalid("ausgemustert", "ausgemustert: true oder false.")
        if retired and module.retired_at is None:
            module.retired_at = timezone.now()
        elif not retired:
            module.retired_at = None


def create(data, user):
    """A module added by staff before its first use - 409 if it is known."""
    json_object(data)
    device_id = device_id_or_422(data.get("modul"))
    if MeasuringModule.objects.using(DB).filter(device_id=device_id).exists():
        raise ManuSensorError(409, "modul_vorhanden", f"Messmodul {device_id} ist schon im Inventar.", "modul")
    module = MeasuringModule(device_id=device_id, created_by_id=user.pk)
    _apply(module, data)
    try:
        with transaction.atomic(using=DB):
            module.save(using=DB)
    except IntegrityError:
        raise ManuSensorError(409, "modul_vorhanden", f"Messmodul {device_id} ist schon im Inventar.",
                              "modul") from None
    return module_row(module)


def update(device_id, data):
    """Name, hardware, use, notes, retired - the module's row."""
    json_object(data)
    module = MeasuringModule.objects.using(DB).filter(device_id=device_id).first()
    if module is None:
        raise ManuSensorError(404, "modul_unbekannt", f"Messmodul {device_id} ist nicht im Inventar.", "modul")
    _apply(module, data)
    module.save(using=DB)
    return module_rows_by_id([device_id])[0]


def module_rows_by_id(device_ids):
    rows = module_rows()["module"]
    return [row for row in rows if row["modul"] in set(device_ids)]
