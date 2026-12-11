"""Master data of the Dragino NB-IoT sensors (smartex io point sensors,
dm-Dragino): which measuring point an IMEI's packets belong to and how they
are converted. Every sensor of every project is listed here - nothing about
a project is in the code.

Kept as one JSON document in SystemConfig "dragino_sensors" ("default"; no
table of its own): {"sensors": {imei: entry}}. An entry:

    imei, iccid, label ("smartex io 3"), sensor_type (SENSOR_TYPES),
    location_id (ProgeoLocation in "default"), measure_point (sensor_order or
    None), divider_ohm / divider_real_ohm (series resistor of the KTY81
    divider, nominal and measured: "10000 (Real 9950)"), supply_v (the
    divider's supply, not measured: 12 V), wet_threshold_ma (wetness alarm
    above this IDC; None: settings.DRAGINO_WET_THRESHOLD_MA), firmware, device, valid_from /
    valid_until (ISO datetimes or None)

`device` is the raw_hash of the ProgeoDevice that stands for the measuring
point - the IMEI itself, unless the sensor replaced another one: then both
IMEIs name the same device, so the history stays with the measuring point
(replace()). valid_from / valid_until limit an IMEI to its time there.

Written by staff (API, manage.py dragino), read by the import
(helper/dragino_ingest.py) and the IMEI endpoint.
"""
from __future__ import annotations

import re
from datetime import UTC, datetime

from django.db import DEFAULT_DB_ALIAS, transaction

KEY = "dragino_sensors"
IO_POINT = "io_point"
DM_DRAGINO = "dm_dragino"
SENSOR_TYPES = (IO_POINT, DM_DRAGINO)
DEFAULT_DIVIDER_OHM = 10_000
DEFAULT_SUPPLY_V = 12.0

_IMEI = re.compile(r"^\d{15}$")
_ICCID = re.compile(r"^\d{18,22}F?$")


class RegistryError(ValueError):
    pass


# ---------------------------------------------------------------------------- storage

def _row(lock=False):
    from progeo.v1.models import SystemConfig

    rows = SystemConfig.objects.using(DEFAULT_DB_ALIAS)
    if lock:
        rows = rows.select_for_update()
    return rows.filter(key=KEY).first()


def load() -> dict[str, dict]:
    """{imei: entry} of every registered sensor."""
    row = _row()
    sensors = (row.value or {}).get("sensors") if row else None
    return dict(sensors) if isinstance(sensors, dict) else {}


def _store(update):
    """Apply `update(sensors) -> result` to the stored sensors under a row
    lock (staff and the import may write at once) and save them."""
    from progeo.v1.models import SystemConfig

    with transaction.atomic(using=DEFAULT_DB_ALIAS):
        row = _row(lock=True)
        if row is None:
            row = SystemConfig.objects.using(DEFAULT_DB_ALIAS).create(key=KEY, value={"sensors": {}})
        sensors = dict((row.value or {}).get("sensors") or {})
        result = update(sensors)
        row.value = {**(row.value or {}), "sensors": sensors}
        row.save(using=DEFAULT_DB_ALIAS)
    return result


# ---------------------------------------------------------------------------- entries

def _text(value):
    text = "" if value is None else str(value).strip()
    return text or None


def _number(value, name, low=None, high=None):
    if value in (None, ""):
        return None
    try:
        number = float(str(value).replace(",", "."))
    except ValueError:
        raise RegistryError(f"{name}: not a number ({value!r})") from None
    if (low is not None and number < low) or (high is not None and number > high):
        raise RegistryError(f"{name}: {number:g} out of range")
    return number


def parse_time(value):
    """An aware datetime of an ISO date/datetime (dates and naive times are
    UTC), None for an empty value."""
    if value in (None, ""):
        return None
    if isinstance(value, datetime):
        parsed = value
    else:
        try:
            parsed = datetime.fromisoformat(str(value).strip())
        except ValueError:
            raise RegistryError(f"not a date: {value!r}") from None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=UTC)


def _iso(value):
    parsed = parse_time(value)
    return parsed.isoformat() if parsed else None


def normalize(entry: dict) -> dict:
    """A checked copy of an entry (RegistryError if it is not usable)."""
    imei = _text(entry.get("imei")) or ""
    if not _IMEI.match(imei):
        raise RegistryError(f"IMEI {imei!r}: 15 digits expected")
    iccid = _text(entry.get("iccid"))
    if iccid and not _ICCID.match(iccid):
        raise RegistryError(f"ICCID {iccid!r}: 18-22 digits expected")
    sensor_type = _text(entry.get("sensor_type")) or IO_POINT
    if sensor_type not in SENSOR_TYPES:
        raise RegistryError(f"sensor type {sensor_type!r}: one of {', '.join(SENSOR_TYPES)}")
    try:
        location_id = int(entry["location_id"]) if entry.get("location_id") not in (None, "") else None
    except (TypeError, ValueError):
        raise RegistryError(f"location {entry.get('location_id')!r}: a number expected") from None
    if location_id is None:
        raise RegistryError(f"{imei}: no location")
    point = entry.get("measure_point")
    try:
        measure_point = int(point) if point not in (None, "") else None
    except (TypeError, ValueError):
        raise RegistryError(f"measure point {point!r}: a number expected") from None
    device = _text(entry.get("device")) or imei
    valid_from, valid_until = _iso(entry.get("valid_from")), _iso(entry.get("valid_until"))
    if valid_from and valid_until and parse_time(valid_from) >= parse_time(valid_until):
        raise RegistryError(f"{imei}: valid_until before valid_from")
    divider = _number(entry.get("divider_ohm"), "divider", 1, 10_000_000)
    return {
        "imei": imei,
        "iccid": iccid,
        "label": _text(entry.get("label")),
        "sensor_type": sensor_type,
        "location_id": location_id,
        "measure_point": measure_point,
        "divider_ohm": divider if divider is not None or sensor_type != IO_POINT else DEFAULT_DIVIDER_OHM,
        "divider_real_ohm": _number(entry.get("divider_real_ohm"), "real divider", 1, 10_000_000),
        "supply_v": _number(entry.get("supply_v"), "supply voltage", 1, 60),
        "wet_threshold_ma": _number(entry.get("wet_threshold_ma"), "wetness threshold", 0.001, 100),
        "firmware": _text(entry.get("firmware")),
        "device": device,
        "valid_from": valid_from,
        "valid_until": valid_until,
    }


def register(entry: dict) -> dict:
    """Add or update one sensor (fields missing in `entry` keep their
    stored values). Returns the stored entry."""
    def update(sensors):
        imei = _text(entry.get("imei")) or ""
        merged = normalize({**sensors.get(imei, {}), **{k: v for k, v in entry.items() if v is not None}})
        sensors[merged["imei"]] = merged
        return merged

    return _store(update)


def remove(imei: str) -> bool:
    return _store(lambda sensors: sensors.pop(str(imei), None) is not None)


def replace(old_imei: str, new_imei: str, since, **new_fields) -> tuple[dict, dict]:
    """The sensor `new_imei` replaces `old_imei` at its measuring point from
    `since` on: old valid until then, new valid from then, both on the same
    device (the old one's, or the new one's if the old one was never
    registered - it gets the new one's location, label and conversion).
    If neither is registered yet (a swap in a production list),
    `new_fields` must say where: location_id and the rest of the entry."""
    since = parse_time(since)
    if since is None:
        raise RegistryError("replace: a date is needed")
    if str(old_imei) == str(new_imei):
        raise RegistryError("replace: the new IMEI is the old one")

    def update(sensors):
        old, new = sensors.get(str(old_imei)), sensors.get(str(new_imei))
        if old is None and new is None and new_fields.get("location_id") in (None, ""):
            raise RegistryError(f"neither {old_imei} nor {new_imei} is registered")
        base = old or new or new_fields
        device = (old or {}).get("device") or (new or {}).get("device") or str(new_imei)
        common = {key: base.get(key) for key in ("label", "sensor_type", "location_id", "measure_point",
                                                 "divider_ohm", "divider_real_ohm", "supply_v", "wet_threshold_ma")}
        old_entry = normalize({**common, **(old or {}), "imei": old_imei, "device": device,
                               "valid_until": since})
        new_entry = normalize({**common, **(new or {}), **{k: v for k, v in new_fields.items() if v is not None},
                               "imei": new_imei, "device": device, "valid_from": since})
        sensors[old_entry["imei"]], sensors[new_entry["imei"]] = old_entry, new_entry
        return old_entry, new_entry

    return _store(update)


def valid_at(entry: dict, when) -> bool:
    """Whether the entry is the sensor's assignment at `when` (None: now)."""
    when = when or datetime.now(UTC)
    start, end = parse_time(entry.get("valid_from")), parse_time(entry.get("valid_until"))
    return (start is None or when >= start) and (end is None or when < end)

