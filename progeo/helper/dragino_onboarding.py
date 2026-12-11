"""Onboarding of a project's Dragino sensors from the production's list
"Nummerierung Smartex IO Punktsensoren-<project>.xlsx" (or its CSV export):
columns Sensorbezeichnung, IMEI, PW, ICCID, Widerstand Spannungsteiler, SW.

preview() says per row what registering it would do - new, changed,
unchanged, conflict or invalid - and apply() registers the new and changed
rows, creates their devices and moves what they sent before
(dragino_ingest.reprocess). The PW column (device password) is never read:
it is not in any result, log or stored value.

The measuring point is the number in the label ("smartex io 9 (neu)" -> 9).
Two rows on one measuring point (a replaced sensor: "io 9 (alt)" and
"io 9 (neu)") are a conflict until the swap is registered
(dragino_registry.replace) - then both IMEIs share the device and the rows
are fine.
"""
from __future__ import annotations

import re
from collections import Counter, defaultdict

from progeo.helper import dragino_registry as registry
from progeo.helper.table_file import TableError, is_scientific, read_rows

# Header names (lower case, no spaces) -> field. PW is not listed: never read.
COLUMNS = {
    "sensorbezeichnung": "label", "bezeichnung": "label", "sensor": "label", "label": "label",
    "imei": "imei",
    "iccid": "iccid",
    "widerstandspannungsteiler": "divider", "widerstand": "divider", "r_teiler": "divider", "rteiler": "divider",
    "sw": "firmware", "fw": "firmware", "firmware": "firmware",
}
HEADER_ROWS = 10  # a title above the header is allowed
FIELDS = ("label", "iccid", "firmware", "divider_ohm", "divider_real_ohm", "measure_point", "sensor_type")
_DIVIDER = re.compile(r"^\s*(\d+(?:[.,]\d+)?)\s*(?:\(\s*real\s*(\d+(?:[.,]\d+)?)\s*\))?\s*$", re.IGNORECASE)

NEW, CHANGED, UNCHANGED, CONFLICT, INVALID = "new", "changed", "unchanged", "conflict", "invalid"


def parse_divider(text):
    """(nominal, real) Ohm of "10000 (Real 9950)" / "10000"; (None, None)
    for "-" or nothing."""
    match = _DIVIDER.match(str(text or ""))
    if not match:
        return None, None
    nominal = float(match.group(1).replace(",", "."))
    real = float(match.group(2).replace(",", ".")) if match.group(2) else None
    return nominal, real


def point_of(label):
    """The measuring point in a label: its only number, else None."""
    numbers = re.findall(r"\d+", label or "")
    return int(numbers[0]) if len(numbers) == 1 else None


def _header(rows):
    """(index of the header row, {column: field}) - the first of the top rows
    with an IMEI column."""
    for index, row in enumerate(rows[:HEADER_ROWS]):
        names = [re.sub(r"\s+", "", cell or "").lower() for cell in row]
        columns = {column: COLUMNS[name] for column, name in enumerate(names) if name in COLUMNS}
        if "imei" in columns.values():
            return index, columns
    raise registry.RegistryError("no IMEI column in the first rows (Sensorbezeichnung, IMEI, ICCID, "
                                 "Widerstand Spannungsteiler, SW)")


def _digits(text, name):
    if is_scientific(text):
        raise registry.RegistryError(f"{name} {text}: stored as a number in Excel, the last digits are lost - "
                                     "format the column as text")
    return re.sub(r"[^\dF]", "", str(text or "").upper())


def parse_rows(rows, location_id, sensor_type=registry.IO_POINT):
    """[{row, entry | error}] of the list's rows that have an IMEI."""
    start, columns = _header(rows)
    parsed = []
    for number, row in enumerate(rows[start + 1:], start=start + 2):
        values = {field: (row[column] if column < len(row) else "").strip() for column, field in columns.items()}
        if not re.sub(r"\D", "", values.get("imei", "")):
            continue
        item = {"row": number, "label": values.get("label") or None, "imei": values.get("imei")}
        try:
            nominal, real = parse_divider(values.get("divider"))
            item["entry"] = registry.normalize({
                "imei": _digits(values["imei"], "IMEI"),
                "iccid": _digits(values.get("iccid"), "ICCID") or None,
                "label": values.get("label"),
                "firmware": values.get("firmware"),
                "divider_ohm": nominal,
                "divider_real_ohm": real if real != nominal else None,
                "measure_point": point_of(values.get("label")),
                "sensor_type": sensor_type,
                "location_id": location_id,
            })
        except registry.RegistryError as exc:
            item["error"] = str(exc)
        parsed.append(item)
    return parsed


def _measure_points(location):
    from progeo.helper import dragino_ingest as ingest
    from progeo.v1.models import ProgeoMeasurePoint

    return set(ProgeoMeasurePoint.objects.using(ingest._database(location))
               .filter(location_id=location.pk).values_list("sensor_order", flat=True))


def _merged(stored, entry):
    return registry.normalize({**(stored or {}), **{key: value for key, value in entry.items() if value is not None}})


def _classify(items, location, stored, notes):
    """Sets status / changes / reason of the parsed rows."""
    rows_of_imei = defaultdict(list)
    for item in items:
        if "entry" in item:
            rows_of_imei[item["entry"]["imei"]].append(item["row"])
    taken = {}  # measure point -> device of the active registered sensor there
    for entry in stored.values():
        if entry["location_id"] == location.pk and entry.get("measure_point") is not None \
                and registry.valid_at(entry, None):
            taken[entry["measure_point"]] = entry
    devices_on_point = defaultdict(dict)  # point -> {device key: [items]}
    for item in items:
        entry = item.get("entry")
        if entry and entry["measure_point"] is not None:
            device = (stored.get(entry["imei"]) or {}).get("device") or entry["imei"]
            devices_on_point[entry["measure_point"]].setdefault(device, []).append(item)

    for item in items:
        entry = item.get("entry")
        if entry is None:
            item["status"] = INVALID
            continue
        imei, point, current = entry["imei"], entry["measure_point"], stored.get(entry["imei"])
        device = (current or {}).get("device") or imei
        others = [row for row in rows_of_imei[imei] if row != item["row"]]
        if others:
            item.update(status=INVALID, error=f"IMEI also in row {others[0]}")
            continue
        if current and current["location_id"] != location.pk:
            item.update(status=CONFLICT, reason=f"registered at location {current['location_id']}")
            continue
        if point is not None and len(devices_on_point[point]) > 1:
            others = sorted((other for key, found in devices_on_point[point].items() if key != device
                             for other in found), key=lambda other: other["row"])
            item.update(status=CONFLICT, reason=f"measuring point {point} also in row {others[0]['row']} - "
                                                "register the swap")
            if len(others) == 1:  # a swap of two sensors
                item["swap_with"] = others[0]["entry"]["imei"]
            continue
        holder = taken.get(point)
        if holder and holder["device"] != device:
            item.update(status=CONFLICT, reason=f"measuring point {point} belongs to {holder['imei']}")
            continue
        merged = _merged(current, entry)
        item["entry"] = merged
        if current is None:
            item["status"] = NEW
        else:
            changes = [field for field in FIELDS if merged.get(field) != current.get(field)]
            item.update(status=CHANGED if changes else UNCHANGED, changes=changes)
        if point is not None and point not in notes["measure_points"]:
            item["note"] = f"no measuring point {point} at the location yet"


def preview(data: bytes, filename, location_id, sensor_type=registry.IO_POINT):
    """What registering the list would do (writes nothing)."""
    from progeo.helper import dragino_ingest as ingest
    from progeo.v1.models import ProgeoLocation

    try:
        location_id = int(location_id)
    except (TypeError, ValueError):
        raise registry.RegistryError(f"location {location_id!r}: a number expected") from None
    location = ProgeoLocation.objects.using("default").filter(pk=location_id).first()
    if location is None:
        raise registry.RegistryError(f"location {location_id} does not exist")
    if sensor_type not in registry.SENSOR_TYPES:
        raise registry.RegistryError(f"sensor type {sensor_type!r}: one of {', '.join(registry.SENSOR_TYPES)}")
    try:
        table = read_rows(data, filename or "")
    except TableError as exc:
        raise registry.RegistryError(str(exc)) from None
    items = parse_rows(table, location_id, sensor_type)
    if not items:
        raise registry.RegistryError("no row with an IMEI")
    _classify(items, location, registry.load(), {"measure_points": _measure_points(location)})
    sent = {row["imei"]: row["packets"] for row in ingest.unassigned_sensors()}
    rows = []
    for item in items:
        entry = item.get("entry") or {}
        rows.append({
            "row": item["row"],
            "imei": entry.get("imei") or item["imei"],
            "label": entry.get("label") or item["label"],
            **{field: entry.get(field) for field in ("iccid", "firmware", "divider_ohm", "divider_real_ohm",
                                                     "measure_point")},
            "status": item["status"],
            "changes": item.get("changes", []),
            "reason": item.get("error") or item.get("reason"),
            "note": item.get("note"),
            "unassigned_packets": sent.get(entry.get("imei"), 0),
            "swap_with": item.get("swap_with"),
            # What replace() needs if this row is the new sensor of a swap.
            "sensor_type": entry.get("sensor_type"),
            "_entry": entry if item["status"] in (NEW, CHANGED) else None,
        })
    return {
        "location": {"id": location.pk, "name": location.name, "project_id": location.project_id},
        "sensor_type": sensor_type,
        "rows": rows,
        "counts": dict(Counter(row["status"] for row in rows)),
    }


def public(result):
    """The preview without the entries kept for apply()."""
    return {**result, "rows": [{key: value for key, value in row.items() if not key.startswith("_")}
                               for row in result["rows"]]}


def apply(result):
    """Register the new and changed rows of a preview, create/update their
    devices and move what they sent before. Returns {registered, devices,
    reprocess}. A replaced sensor's row ("io 9 (alt)") leaves the device
    alone: it shows the sensor there now."""
    from progeo.helper import dragino_ingest as ingest

    stored = [registry.register(row["_entry"]) for row in result["rows"] if row.get("_entry")]
    devices = {entry["imei"]: ingest.sync_device(entry, apply=True)[2]
               for entry in stored if registry.valid_at(entry, None)}
    moved = ingest.reprocess([entry["imei"] for entry in stored], apply=True) if stored else []
    return {"registered": [entry["imei"] for entry in stored], "devices": devices, "reprocess": moved}
