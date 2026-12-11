"""Checks for the parallel run of the new Dragino import (docs/dragino.md)
next to Andreas' old script, before the old one is switched off:

compare_old_table: the old script's table (table_dragino, exported by
bad_dragino.php: one row per IMEI with its newest packet, project and
measuring point "mpkt") next to the portal - the same assignment, the same
packet stored, the same values. The table keeps only the newest packet per
IMEI: each run compares one packet per sensor; repeated over the days of
the parallel run they add up.

log_report: straight from the log (dragino.txt / dragino_old.txt) - per
IMEI the gaps between its packets, the times nothing arrived from any IMEI
(the receiver was down: a gap of every sensor at once, like 16.-19.03.2026)
and, for the registered sensors, whether every value of the log is in the
portal.
"""
from __future__ import annotations

import json
from collections import Counter, defaultdict
from datetime import UTC, datetime, timedelta
from itertools import pairwise
from pathlib import Path

from progeo.helper import dragino_registry as registry
from progeo.helper.dragino_log import packet_of

TOLERANCE_V = 0.02  # the table has the current reading, the portal the datalog value taken with it
TOLERANCE_MA = 0.01

OK, DIFFERS, MISSING, NOT_IMPORTED, NOT_REGISTERED, ONLY_OLD, OUTSIDE = (
    "ok", "differs", "missing", "not imported yet", "not registered", "unassigned in both", "outside validity")


# ---------------------------------------------------------------------------- reading

def read_source(source: str) -> bytes:
    """The bytes of a file path or an http(s) URL."""
    if source.startswith(("http://", "https://")):
        from progeo.helper.dragino_log import _open

        status, body, _total = _open(source)
        if status != 200:
            raise registry.RegistryError(f"{source}: HTTP {status}")
        return body
    return Path(source).read_bytes()


def load_old_table(data: bytes) -> list[dict]:
    """The rows of the old table's export (a JSON list, or {"data": [...]})."""
    try:
        rows = json.loads(data.decode("utf-8-sig"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise registry.RegistryError(f"old table: not JSON ({exc})") from None
    if isinstance(rows, dict):
        rows = rows.get("data") or rows.get("rows") or []
    if not isinstance(rows, list):
        raise registry.RegistryError("old table: a list of rows expected")
    return [row for row in rows if isinstance(row, dict) and row.get("imei")]


def _number(value):
    try:
        return None if value in (None, "", "NULL") else float(value)
    except (TypeError, ValueError):
        return None


def _db_time(value):
    from progeo.helper.dragino_alarms import _db_time as convert

    return convert(value)


def _iso(value):
    return value.astimezone(UTC).isoformat() if value else None


# ---------------------------------------------------------------------------- old table

def _entry_at(sensors, imei, when):
    entries = [entry for entry in sensors.values() if entry["imei"] == imei]
    return next((entry for entry in entries if registry.valid_at(entry, when)), entries[0] if entries else None)


def _stored(entry, measured):
    """The portal's measurement of the measuring point at `measured`, or None."""
    from progeo.helper import dragino_ingest as ingest
    from progeo.v1.models import ProgeoDevice, ProgeoMeasurement

    location = ingest._location(entry)
    if location is None:
        return None
    database = ingest._database(location)
    device = ProgeoDevice.objects.using(database).filter(raw_hash=entry["device"]).first()
    if device is None:
        return None
    return ProgeoMeasurement.objects.using(database).filter(device=device, last_fetched=_db_time(measured)).first()


def _compare_values(row, packet, stored):
    """[difference] between the old row and the portal's measurement."""
    info = (stored.raw_data or {}).get("dragino") or {}
    differences = []
    checks = (
        ("vdc", _number(row.get("vdc_input")), info.get("vdc_v"), TOLERANCE_V),
        ("idc", _number(row.get("idc_input")), info.get("idc_ma"), TOLERANCE_MA),
        ("battery", _number(row.get("battery")), stored.battery_v, 0.0005),
        ("signal", _number(row.get("signal")), info.get("signal"), 0),
    )
    for name, old, new, tolerance in checks:
        if old is None and new is None:
            continue
        if old is None or new is None or abs(old - new) > tolerance:
            differences.append(f"{name} {old} -> {new}")
    if info.get("packet_id") not in (None, packet.id):
        differences.append(f"packet {packet.id} -> {info.get('packet_id')}")
    return differences


def compare_old_table(rows, sensors=None, last_import=None) -> dict:
    """Per row of the old table: whether the portal assigns the IMEI the same
    way and stored its packet with the same values. `last_import`: the
    import's last run (packets received later are not imported yet).
    Returns {"rows": [...], "counts": {status: n}, "time_offset_hours": [...]}."""
    from progeo.helper import dragino_ingest as ingest

    sensors = registry.load() if sensors is None else sensors
    last_import = registry.parse_time(last_import) if last_import else None
    result, offsets = [], Counter()
    for row in rows:
        imei = str(row["imei"])
        try:
            body = json.loads(row.get("raw_json") or "{}")
        except json.JSONDecodeError:
            body = {}
        packet = packet_of(body) if isinstance(body, dict) else None
        values = ingest.datalog(packet.value) if packet else []
        measured = values[-1][3] if values else None
        received = ingest.packet_time(packet) if packet else None
        entry = _entry_at(sensors, imei, received)
        old_project = str(row.get("project_id")) if row.get("project_id") not in (None, "") else None
        old_point = int(row["mpkt"]) if str(row.get("mpkt") or "").isdigit() else None
        item = {
            "imei": imei, "old_project": old_project, "old_point": old_point,
            "label": entry.get("label") if entry else None, "project": None,
            "point": entry.get("measure_point") if entry else None,
            "packet": packet.id if packet else None, "measured": _iso(measured), "notes": [],
        }
        # The old script reads the sensor's UTC clock as local time: its "ts" is early.
        old_ts = _number(row.get("ts"))
        if old_ts is not None and measured is not None:
            sensor_time = series_time_of(packet) or measured
            offset = round((sensor_time.timestamp() - old_ts) / 3600, 1) + 0.0  # no "-0.0"
            offsets[offset] += 1
            if offset:
                item["notes"].append(f"old time {offset:+g} h off")
        if entry is None:
            item["status"] = NOT_REGISTERED if old_project else ONLY_OLD
            result.append(item)
            continue
        if received is not None and not registry.valid_at(entry, received):
            item["status"] = OUTSIDE  # e.g. a replaced sensor still sending
            result.append(item)
            continue
        location = ingest._location(entry)
        item["project"] = str(location.project_id) if location and location.project_id is not None else None
        if old_project and (old_project, old_point) != (item["project"], item["point"]):
            item["notes"].append(f"assigned {old_project}/{old_point} old, {item['project']}/{item['point']} new")
        stored = _stored(entry, measured) if measured else None
        if stored is None:
            item["status"] = NOT_IMPORTED if last_import is None or (received and received > last_import) \
                else MISSING
        else:
            item["temperature"] = stored.temperature
            differences = _compare_values(row, packet, stored)
            item["notes"] += differences
            item["status"] = DIFFERS if differences or any(note.startswith("assigned") for note in item["notes"]) \
                else OK
        result.append(item)
    return {
        "rows": sorted(result, key=lambda item: (item["status"] != DIFFERS, item["status"], item["imei"])),
        "counts": dict(Counter(item["status"] for item in result)),
        "time_offset_hours": dict(offsets),
    }


def series_time_of(packet):
    """The sensor's own time of a packet ("time"), aware UTC."""
    from progeo.helper.dragino import series_time

    return series_time(packet.value.get("time")) if packet else None


# ---------------------------------------------------------------------------- log

def _gaps(times, hours):
    limit = timedelta(hours=hours)
    return [(start, end) for start, end in pairwise(times) if end - start > limit]


def _stored_times(entry):
    """Epoch seconds of every stored value of the entry's measuring point."""
    from progeo.helper import dragino_ingest as ingest
    from progeo.v1.models import ProgeoDevice, ProgeoMeasurement

    location = ingest._location(entry)
    if location is None:
        return set()
    database = ingest._database(location)
    device = ProgeoDevice.objects.using(database).filter(raw_hash=entry["device"]).first()
    if device is None:
        return set()
    return {int(ingest._aware(value).timestamp()) for value in
            ProgeoMeasurement.objects.using(database).filter(device=device).values_list("last_fetched", flat=True)}


def log_report(packets, gap_hours=24, sensors=None) -> dict:
    """Per IMEI: packets, first/last, gaps over `gap_hours`; the receiver
    outages (no packet from any IMEI for `gap_hours`); for registered
    sensors the log's values missing in the portal."""
    from progeo.helper import dragino_ingest as ingest

    sensors = registry.load() if sensors is None else sensors
    unique = {packet.id or f"{packet.imei}@{ingest.packet_time(packet)}": packet for packet in packets}
    by_imei = defaultdict(list)
    for packet in unique.values():
        when = ingest.packet_time(packet)
        if when is not None:
            by_imei[packet.imei].append((when, packet))
    every = sorted(when for items in by_imei.values() for when, _ in items)
    outages = [{"from": _iso(start), "to": _iso(end), "hours": round((end - start).total_seconds() / 3600, 1)}
               for start, end in _gaps(every, gap_hours)]
    stored_by_device = {}
    imeis = []
    for imei, items in sorted(by_imei.items()):
        items.sort(key=lambda item: item[0])
        times = [when for when, _ in items]
        gaps = _gaps(times, gap_hours)
        report = {
            "imei": imei, "packets": len(items), "first": _iso(times[0]), "last": _iso(times[-1]),
            "gaps": len(gaps),
            "longest_gap_hours": round(max(((end - start).total_seconds() for start, end in gaps), default=0)
                                       / 3600, 1),
            "registered": any(entry["imei"] == imei for entry in sensors.values()),
        }
        if report["registered"]:
            expected, outside = set(), 0
            for when, packet in items:
                entry = _entry_at(sensors, imei, when)
                if entry is None or not registry.valid_at(entry, when):
                    outside += 1
                    continue
                if entry["device"] not in stored_by_device:
                    stored_by_device[entry["device"]] = _stored_times(entry)
                expected |= {(entry["device"], int(value[3].timestamp())) for value in ingest.datalog(packet.value)}
            missing = sorted(second for device, second in expected if second not in stored_by_device[device])
            report.update({
                "values": len(expected), "missing_in_portal": len(missing), "outside_validity": outside,
                "first_missing": [_iso(datetime.fromtimestamp(second, UTC)) for second in missing[:3]],
            })
        imeis.append(report)
    return {"packets": len(unique), "imeis": imeis, "receiver_outages": outages, "gap_hours": gap_hours}


# ---------------------------------------------------------------------------- text

def format_compare(report) -> list[str]:
    lines = [f"{'IMEI':16} {'status':18} {'old':10} {'new':10} {'label':20} notes"]
    for item in report["rows"]:
        old = f"{item['old_project'] or '-'}/{item['old_point'] or '-'}"
        new = f"{item['project'] or '-'}/{item['point'] or '-'}"
        lines.append(f"{item['imei']:16} {item['status']:18} {old:10} {new:10} {(item['label'] or '-')[:20]:20} "
                     f"{'; '.join(item['notes'])}")
    lines.append(f"counts: {report['counts']}  old time offset (h): {report['time_offset_hours']}")
    return lines


def format_log_report(report) -> list[str]:
    lines = [f"{report['packets']} packets; gaps over {report['gap_hours']} h",
             f"{'IMEI':16} {'packets':>7} {'first':11} {'last':11} {'gaps':>4} {'longest':>7}  portal"]
    for item in report["imeis"]:
        portal = (f"{item['values'] - item['missing_in_portal']}/{item['values']} values"
                  + (f", missing from {item['first_missing'][0][:16]}" if item["missing_in_portal"] else "")
                  if item["registered"] else "not registered")
        lines.append(f"{item['imei']:16} {item['packets']:>7} {item['first'][:10]:11} {item['last'][:10]:11} "
                     f"{item['gaps']:>4} {item['longest_gap_hours']:>6}h  {portal}")
    lines.append("receiver outages (no packet from any sensor):")
    lines += [f"  {outage['from'][:16]} -> {outage['to'][:16]} ({outage['hours']} h)"
              for outage in report["receiver_outages"]] or ["  none"]
    return lines
