"""Import of the Dragino NB-IoT packets into the portal - for every project,
driven by the registry (helper/dragino_registry.py), not by IMEIs in code.

Every packet (from the log, helper/dragino_log.py, or the IMEI endpoint)
goes by its IMEI:

- registered (valid at the packet's time): to the device of its measuring
  point (registry "device", created on first contact in the location's
  database). Each datalog value "1".."8" is a measurement of its own, at its
  own time (UTC, the sensor's clock), once per device and time. The
  converted values (helper/dragino_convert.py) go to the existing fields -
  temperature, battery_v (the packet's newest value), resistance_idc (dm) -
  everything else to raw_data["dragino"]: IMEI, packet id, IDC (wetness,
  mA), VDC, signal (CSQ), ICCID.
- not registered: kept unconverted as before (one measurement per packet on
  a device of its own, a placeholder in the "unknown" database for a new
  IMEI - helper/dragino.py import_dragino_sensor), so nothing is lost and
  the staff list of unassigned sensors shows it.

reprocess() converts what a sensor stored before it was registered (the
unconverted packets of its placeholder or earlier device) to its measuring
point, and removes the old rows - after registering or reassigning it.

The values stored of an io point sensor are checked for wetness right
away (helper/dragino_alarms.py evaluate_wetness) - the hourly alarm
evaluation leaves these sensors out.
"""
from __future__ import annotations

from collections import Counter, defaultdict
from datetime import UTC, datetime

from django.db import DEFAULT_DB_ALIAS, transaction

from progeo.helper import dragino_alarms
from progeo.helper import dragino_registry as registry
from progeo.helper.basics import elog, ilog, wlog
from progeo.helper.dragino import DRAGINO_HARDWARE, import_dragino_sensor, series_time
from progeo.helper.dragino_convert import convert
from progeo.helper.dragino_log import Packet, packet_of

# The sensors send about every 12 h: what the offline detection expects.
DATA_INTERVAL_SECONDS = 12 * 3600


# ---------------------------------------------------------------------------- packets

def datalog(value):
    """[(index, idc, vdc, measured)] of a packet value, oldest first: the
    datalog "1".."8" ("1" newest), else the current reading at "time".
    Values without a set clock are left out."""
    rows = []
    for key, row in value.items():
        if not str(key).isdigit() or not isinstance(row, (list, tuple)) or len(row) < 2:
            continue
        measured = series_time(row[2] if len(row) > 2 else value.get("time"))
        if measured is not None:
            rows.append((int(key), row[0], row[1], measured))
    if not rows and ("vdc_input" in value or "idc_input" in value):
        measured = series_time(value.get("time"))
        if measured is not None:
            rows.append((0, value.get("idc_input"), value.get("vdc_input"), measured))
    return sorted(rows, key=lambda row: (row[3], -row[0]))


def packet_time(packet):
    """When a packet was sent: the platform's receive time, else the sensor's."""
    return packet.received or series_time(packet.value.get("time"))


def _number(value):
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def _route(packets, sensors):
    """({device key: [(entry, packet)]}, {imei: [packet]} unregistered,
    Counter of packets outside their IMEI's validity)."""
    assigned, unassigned, outside = defaultdict(list), defaultdict(list), Counter()
    for packet in packets:
        entries = [entry for entry in sensors.values() if entry["imei"] == packet.imei]
        if not entries:
            unassigned[packet.imei].append(packet)
            continue
        when = packet_time(packet)
        entry = next((entry for entry in entries if registry.valid_at(entry, when)), None)
        if entry is None:
            outside[packet.imei] += 1
            continue
        assigned[entry["device"]].append((entry, packet))
    return assigned, unassigned, outside


# ---------------------------------------------------------------------------- devices

def _location(entry):
    from progeo.v1.models import ProgeoLocation

    return ProgeoLocation.objects.using(DEFAULT_DB_ALIAS).filter(pk=entry["location_id"]).first()


def _database(location):
    from progeo.helper.project_dbs import location_db, register_project_db, split_enabled

    database = location_db(location)
    if split_enabled() and database != DEFAULT_DB_ALIAS:
        register_project_db(database)
    return database


def _device_type(entry):
    from progeo.v1.models import ProgeoDevice

    if entry["sensor_type"] == registry.IO_POINT:
        return ProgeoDevice.DeviceType.SMARTEX_IO
    return ProgeoDevice.DeviceType.IMEI


def _device_fields(entry, location):
    """The device's fields the registry decides (the measuring point's)."""
    return {
        "location_id": location.pk,
        "project_id": location.project_id,
        "type": _device_type(entry),
        "hardware": DRAGINO_HARDWARE,
        "mac": entry.get("label") or None,  # the custom name shown everywhere
        "version": entry.get("firmware") or None,
        "data_interval": DATA_INTERVAL_SECONDS,
    }


def sync_device(entry, apply=False):
    """(database, device, changes) of the entry's measuring point: the device
    created, or its fields set to the registry's, and the measure point
    (registry measure_point) linked to it. Read only unless `apply`
    (device then None for one still to create)."""
    from progeo.v1.models import ProgeoDevice, ProgeoMeasurePoint

    location = _location(entry)
    if location is None:
        raise registry.RegistryError(f"{entry['imei']}: location {entry['location_id']} does not exist")
    database = _database(location)
    fields = _device_fields(entry, location)
    device = ProgeoDevice.objects.using(database).filter(raw_hash=entry["device"]).first()
    if device is None:
        changes = ["created"]
        if apply:
            device = ProgeoDevice.objects.using(database).create(raw_hash=entry["device"], **fields)
    else:
        changes = [name for name, value in fields.items() if getattr(device, name) != value]
        if apply and changes:
            ProgeoDevice.objects.using(database).filter(pk=device.pk).update(**{name: fields[name] for name in changes})
            for name in changes:
                setattr(device, name, fields[name])
    if apply and device is not None and entry.get("measure_point") is not None:
        linked = (ProgeoMeasurePoint.objects.using(database)
                  .filter(location_id=location.pk, sensor_order=entry["measure_point"])
                  .exclude(device_id=device.pk).update(device_id=device.pk))
        if linked:
            changes.append("measure point")
    return database, device, changes


# ---------------------------------------------------------------------------- measurements

def _measurements(entry, packet, device_id, project_id):
    """Unsaved ProgeoMeasurements of a packet's datalog (one per value)."""
    from progeo.v1.legacy.executor import PLAUSIBLE_TEMPERATURE, plausible_climate
    from progeo.v1.models import ProgeoMeasurement

    rows = datalog(packet.value)
    newest = max(rows, key=lambda row: row[3]) if rows else None
    measurements = []
    for index, idc, vdc, measured in rows:
        values = convert(idc, vdc, entry)
        info = {
            "imei": packet.imei,
            "packet_id": packet.id,
            "index": index,
            "idc_ma": _number(idc),
            "vdc_v": _number(vdc),
            "sensor_type": entry["sensor_type"],
            **{key: value for key, value in values.items() if key != "temperature"},
        }
        battery_v = None
        if newest is not None and (index, measured) == (newest[0], newest[3]):
            battery_v = _number(packet.value.get("battery"))
            info.update({
                "battery_v": battery_v,
                "signal": _number(packet.value.get("signal")),
                "iccid": packet.iccid,
                "received": packet.received.isoformat() if packet.received else None,
                "data_dragino": packet.data_dragino,
            })
        raw_data = {"dragino": info}
        resistance_idc = None
        if entry["sensor_type"] == registry.DM_DRAGINO:
            # The format the leak views read (as the IMEI endpoint stored it).
            raw_data["samples"] = ProgeoMeasurement.normalize_samples(
                [values["r_vdc_ohm"]] if values.get("r_vdc_ohm") is not None else [])
            raw_data["resistance_rows"] = [{"index": str(index), "timestamp": measured.isoformat(),
                                            **{k: values.get(k) for k in ("vdc_intput", "idc_intput",
                                                                          "r_idc_ohm", "r_vdc_ohm")}}]
            resistance_idc = values.get("r_idc_ohm")
        measurements.append(ProgeoMeasurement(
            device_id=device_id,
            project_id=project_id,
            temperature=plausible_climate(values.get("temperature"), PLAUSIBLE_TEMPERATURE),
            battery_v=battery_v,
            resistance_idc=resistance_idc,
            raw_data=raw_data,
            last_fetched=measured,
            last_updated=measured,
        ))
    return measurements


def _stored_times(database, device_id, times, replaced=()):
    """The measuring times (epoch seconds) of the device's stored measurements
    within the span of `times` - without the rows about to be `replaced`
    (pks): they are no duplicates, they are what is being converted."""
    from progeo.v1.models import ProgeoMeasurement

    if not times:
        return set()
    stored = (ProgeoMeasurement.objects.using(database)
              .filter(device_id=device_id, last_fetched__gte=min(times), last_fetched__lte=max(times))
              .exclude(pk__in=list(replaced))
              .values_list("last_fetched", flat=True))
    return {int(_aware(value).timestamp()) for value in stored}


def _aware(value):
    from django.utils import timezone

    if value is None or timezone.is_aware(value):
        return value
    return timezone.make_aware(value, timezone.get_default_timezone())


def _save(database, measurements):
    from progeo.helper.project_db_partitions import ensure_year_partition, is_partitioned
    from progeo.helper.project_dbs import split_enabled
    from progeo.v1.models import ProgeoMeasurement

    if not measurements:
        return
    if split_enabled() and is_partitioned(database):
        for year in sorted({measurement.last_fetched.year for measurement in measurements}):
            ensure_year_partition(database, year)
    ProgeoMeasurement.objects.using(database).bulk_create(measurements, batch_size=500)


def store_assigned(key, items, apply=False, old_rows=()):
    """Store the packets [(entry, packet)] of one measuring point (device
    `key`). old_rows: [(database, measurement pk)] of unconverted rows the
    packets were taken from (reprocess) - deleted once they are stored.
    Returns the measuring point's report."""
    from progeo.v1.models import ProgeoMeasurement

    # The measuring point as its newest sensor describes it.
    entry = max((entry for entry, _ in items),
                key=lambda e: registry.parse_time(e.get("valid_from")) or datetime.min.replace(tzinfo=UTC))
    database, device, changes = sync_device(entry, apply=apply)
    location = _location(entry)
    candidates = []
    for item_entry, packet in items:
        candidates += _measurements(item_entry, packet, device.pk if device else None, location.project_id)
    times = [measurement.last_fetched for measurement in candidates]
    replaced = [pk for row_db, pk in old_rows if row_db == database]
    seen = _stored_times(database, device.pk, times, replaced) if device else set()
    new = []
    for measurement in sorted(candidates, key=lambda m: m.last_fetched):
        second = int(measurement.last_fetched.timestamp())
        if second in seen:
            continue
        seen.add(second)
        new.append(measurement)
    report = {
        "device": key, "database": database, "location": location.pk, "label": entry.get("label"),
        "device_changes": changes, "packets": len(items), "values": len(candidates),
        "new": len(new), "duplicates": len(candidates) - len(new), "replaced_rows": len(old_rows),
    }
    if apply and device is not None:
        with transaction.atomic(using=database):
            _save(database, new)
            by_db = defaultdict(list)
            for row_db, pk in old_rows:
                by_db[row_db].append(pk)
            if by_db.get(database):
                ProgeoMeasurement.objects.using(database).filter(pk__in=by_db.pop(database)).delete()
        for row_db, pks in by_db.items():
            ProgeoMeasurement.objects.using(row_db).filter(pk__in=pks).delete()
        try:
            report.update(dragino_alarms.evaluate_wetness(entry, device, location, database, new))
        except Exception as exc:  # noqa: BLE001 - the values are stored; their alarm must not undo the import
            elog(f"dragino {key}: wetness alarm not evaluated: {exc!r}", tag="[DRAGINO]")
            report["alarm_error"] = repr(exc)
    return report


def store_unassigned(imei, packets, apply=False):
    """Packets of an IMEI not in the registry: kept unconverted on the IMEI's
    own device (placeholder), see import_dragino_sensor."""
    bodies = [{"payload": {"value": packet.value}, "id": packet.id,
               "received": str(int(packet.received.timestamp() * 1000)) if packet.received else None}
              for packet in packets]
    return import_dragino_sensor(imei, None, bodies, database=_existing_db(imei), apply=apply)


def _existing_db(raw_hash):
    """Database the device `raw_hash` is in, None if there is none."""
    from progeo.helper.project_dbs import locate_device, split_enabled
    from progeo.v1.models import ProgeoDevice

    if ProgeoDevice.objects.using(DEFAULT_DB_ALIAS).filter(raw_hash=raw_hash).exists():
        return DEFAULT_DB_ALIAS
    return locate_device(raw_hash) if split_enabled() else None


def ingest_packets(packets, apply=False, sensors=None):
    """Store packets (see the module doc). Read only unless `apply`. Returns
    {"assigned": [report per measuring point], "unassigned": [report per
    IMEI], "outside_validity": {imei: packets}, "errors": [...]}."""
    sensors = registry.load() if sensors is None else sensors
    # A message can be in both files (archive and current) - once.
    unique, seen = [], set()
    for packet in packets:
        if packet.id and packet.id in seen:
            continue
        seen.add(packet.id)
        unique.append(packet)
    assigned, unassigned, outside = _route(unique, sensors)
    result = {"assigned": [], "unassigned": [], "outside_validity": dict(outside), "errors": []}
    for key, items in assigned.items():
        try:
            result["assigned"].append(store_assigned(key, items, apply=apply))
        except Exception as exc:  # noqa: BLE001 - one measuring point must not stop the others
            elog(f"dragino {key}: not stored: {exc!r}", tag="[DRAGINO]")
            result["errors"].append({"device": key, "error": repr(exc)})
    for imei, imei_packets in unassigned.items():
        try:
            result["unassigned"].append(store_unassigned(imei, imei_packets, apply=apply))
        except Exception as exc:  # noqa: BLE001
            elog(f"dragino {imei} (unassigned): not stored: {exc!r}", tag="[DRAGINO]")
            result["errors"].append({"imei": imei, "error": repr(exc)})
    if outside:
        wlog(f"dragino: packets outside their sensor's validity, not stored: {dict(outside)}", tag="[DRAGINO]")
    return result


def ingest_body(body, apply=True):
    """One request body of the IMEI endpoint, if its IMEI is registered:
    the ingest result, else None (the endpoint stores it as before)."""
    packet = packet_of(body)
    if packet is None or packet.imei not in registry.load():
        return None
    if packet.received is None:
        packet.received = datetime.now(UTC)
    return ingest_packets([packet], apply=apply)


# ---------------------------------------------------------------------------- reprocess

def _unconverted(database, raw_hashes):
    """[(device, [(measurement pk, Packet)])] of the devices `raw_hashes` in
    `database`: their measurements stored before the registry (raw_data
    "raw" = the packet value, no "dragino")."""
    from progeo.v1.models import ProgeoDevice, ProgeoMeasurement

    found = []
    for device in ProgeoDevice.objects.using(database).filter(raw_hash__in=raw_hashes):
        rows = []
        for pk, raw_data, fetched in (ProgeoMeasurement.objects.using(database).filter(device=device)
                                      .values_list("pk", "raw_data", "last_fetched")):
            raw_data = raw_data or {}
            value = raw_data.get("raw")
            if "dragino" in raw_data or not isinstance(value, dict):
                continue
            imei = str(value.get("IMEI") or device.raw_hash)
            rows.append((pk, Packet(id=raw_data.get("packet_id"), imei=imei, value=value,
                                    received=_aware(fetched))))
        found.append((device, rows))
    return found


def reprocess(imeis, apply=False):
    """Move what registered sensors stored before (unconverted packets on
    their own or placeholder devices, in any database) to their measuring
    points, converted; delete the old rows, and placeholder devices left
    empty. Read only unless `apply`. Returns a report per measuring point."""
    from progeo.helper.dragino import sensor_databases
    from progeo.v1.models import ProgeoDevice, ProgeoMeasurement

    sensors = registry.load()
    keys = {sensors[imei]["device"] for imei in imeis if imei in sensors}
    unknown = [imei for imei in imeis if imei not in sensors]
    if unknown:
        raise registry.RegistryError(f"not registered: {', '.join(unknown)}")
    reports = []
    for key in sorted(keys):
        members = {imei: entry for imei, entry in sensors.items() if entry["device"] == key}
        hashes = set(members) | {key}
        locations = sensor_databases(hashes)
        items, old_rows, sources, skipped = [], [], [], 0
        for database in sorted(set(locations.values())):
            for device, rows in _unconverted(database, hashes):
                sources.append((database, device))
                for pk, packet in rows:
                    entry = members.get(packet.imei)
                    if entry is None or not registry.valid_at(entry, packet_time(packet)):
                        skipped += 1
                        continue
                    items.append((entry, packet))
                    old_rows.append((database, pk))
        report = store_assigned(key, items, apply=apply, old_rows=old_rows) if items else \
            {"device": key, "new": 0, "replaced_rows": 0}
        report["outside_validity"] = skipped
        removed = []
        if apply:
            target_db = _database(_location(next(iter(members.values()))))
            for database, device in sources:
                if (database, device.raw_hash) == (target_db, key):
                    continue
                if not ProgeoMeasurement.objects.using(database).filter(device=device).exists():
                    ProgeoDevice.objects.using(database).filter(pk=device.pk).delete()
                    removed.append(f"{device.raw_hash}@{database}")
            from progeo.helper import heatmap_cache

            heatmap_cache.forget_database(target_db)
        report["removed_devices"] = removed
        ilog(f"dragino reprocess {key}: {report}", tag="[DRAGINO]")
        reports.append(report)
    return reports


# ---------------------------------------------------------------------------- status

def unassigned_sensors():
    """The Dragino devices whose IMEI is not in the registry, with what they
    sent: the placeholders of the "unknown" database (and "default")."""
    from django.db.models import Count, Max

    from progeo.helper.project_dbs import project_alias, register_project_db, release_connection, split_enabled
    from progeo.v1.models import ProgeoDevice, ProgeoMeasurement

    sensors = registry.load()
    databases = [DEFAULT_DB_ALIAS] + ([project_alias(None)] if split_enabled() else [])
    found = []
    for database in databases:
        if database != DEFAULT_DB_ALIAS:
            register_project_db(database)
        try:
            devices = (ProgeoDevice.objects.using(database)
                       .filter(hardware=DRAGINO_HARDWARE).exclude(raw_hash__in=list(sensors))
                       .annotate(packets=Count("progeomeasurement"), last=Max("progeomeasurement__last_fetched")))
            for device in devices:
                latest = (ProgeoMeasurement.objects.using(database).filter(device=device).order_by("-pk")
                          .values_list("battery_v", "raw_data").first())
                raw = (latest[1] or {}).get("raw") if latest else None
                found.append({
                    "imei": device.raw_hash, "database": database, "device_id": device.pk,
                    "location_id": device.location_id, "packets": device.packets,
                    "last_seen": _aware(device.last).isoformat() if device.last else None,
                    "battery_v": latest[0] if latest else None,
                    "signal": raw.get("signal") if isinstance(raw, dict) else None,
                })
        finally:
            if database != DEFAULT_DB_ALIAS:
                release_connection(database)
    return sorted(found, key=lambda row: row["last_seen"] or "", reverse=True)


# ---------------------------------------------------------------------------- sync

def sync(apply=False, sources=None):
    """Import the log: what was appended since the last run (default), or
    whole local files `sources` [(name, bytes)]. The read position is only
    saved (apply) when every measuring point was stored - otherwise the next
    run reads the same part again (duplicates are skipped). Returns the
    report: parsed entries by outcome, and the ingest result."""
    from progeo.helper import dragino_log as log

    state = log.load_state()
    if sources:
        parts, new_state = [(name, data, True) for name, data in sources], None
    else:
        parts, new_state = log.read_new(state)
    stats, packets = Counter(), []
    for name, data, final in parts:
        part_packets, part_stats, consumed = log.parse_log(data, final=final)
        packets += part_packets
        stats.update(part_stats)
        if new_state is not None and name == log.CURRENT:
            new_state[log.CURRENT]["offset"] += consumed
    result = ingest_packets(packets, apply=apply)
    report = {
        "entries": dict(stats),
        "packets": len(packets),
        "stored": sum(item["new"] for item in result["assigned"]),
        "unassigned_new": sum(item.get("new", 0) for item in result["unassigned"]),
        "unassigned_imeis": sorted(item["imei"] for item in result["unassigned"] if "imei" in item),
        "outside_validity": result["outside_validity"],
        "errors": result["errors"],
        "rotated": bool(new_state and new_state.get("rotated")),
    }
    if apply and new_state is not None and not result["errors"]:
        log.save_state({**new_state, "last_run": datetime.now(UTC).isoformat(), "last_report": report})
    ilog(f"dragino sync{'' if apply else ' (dry run)'}: {report}", tag="[DRAGINO]")
    return report
