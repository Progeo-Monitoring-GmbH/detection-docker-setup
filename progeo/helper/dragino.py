"""Dragino PS-NB sensors (NB-IoT, voltage/current input - the dm sensors read
through helper_resistance): the telemetry payload the IMEI endpoint stores
(POST /v1/device/sample/imei/), the sensors taken over from the old system
and the import of its packet log dragino.txt (patch_live --patch
dragino_import).

The old system's receiver (legacyPro dragino/dragino.php) logs every packet
of the 1NCE platform to dragino.txt and forwards the sensors of a project
(and a few without one) to the IMEI endpoint."""

import json
import math
import re
from collections import Counter, defaultdict
from datetime import UTC, datetime, timedelta

from django.db import DEFAULT_DB_ALIAS, transaction
from django.utils import timezone

from progeo.helper import heatmap_cache
from progeo.helper.basics import elog, ilog

DRAGINO_LOG_URL = "https://data-progeo.net/dragino/dragino.txt"
DRAGINO_HARDWARE = "Dragino PS-NB"

# The Dragino sensors taken over from the old system (its table_dragino,
# media/setup/migration/bad_dragino.php.json of 2026-12): IMEI -> project.
# None: no project - filed under a location named after the IMEI in the
# "unknown" database, like the four the old receiver forwarded so far.
# Left out: the 29 IMEIs 865260083... / 865260084... of that table - no
# project, input always 0 V, only sent while being commissioned (2026-07/08).
DRAGINO_DEVICES = {
    "860631079035490": 7010,
    "860631079035599": 7010,
    "860631079044047": 7010,
    "860631079046190": 7010,
    "860631079046315": 7010,
    "860631079046356": 7010,
    "863663069840222": 7010,
    "863663069840404": 7010,
    "863663069883305": 7010,
    # No project yet (forwarded by the old receiver since 2026-07).
    "860631079044187": None,
    "863663069826155": None,
    "863663069840008": None,
    "863663069840180": None,
}

# Before this the sensor's clock was not set (it sends "1970/01/01 00:00:00").
_CLOCK_SET_SINCE = datetime(2020, 1, 1, tzinfo=UTC)

# A stored receive time this far off the platform's is corrected (the first
# forwarding of 2026-07-03 stored months of packets with its own time).
_RECEIVED_TOLERANCE = timedelta(hours=1)
_TIME_TOLERANCE = timedelta(seconds=1)

# Separator of the log's requests: dashed lines, optionally in markdown fences.
_BLOCK_SEPARATOR = re.compile(r"\s*`{0,3}\s*-{10,}\s*`{0,3}\s*", re.MULTILINE)


# ---------------------------------------------------------------------------- payload

def series_time(value):
    """A Dragino timestamp ("2026/12/01 21:40:19") as an aware datetime. The
    sensor's clock runs in UTC - the platform's "received" matches it to the
    second all year, in summer and winter time. None if missing, unparsable
    or the clock was not set."""
    from progeo.v1.legacy.executor import parse_sample_timestamp

    parsed = parse_sample_timestamp(value, tz=UTC)
    if parsed is None or parsed < _CLOCK_SET_SINCE:
        return None
    return parsed


def _float_or_none(value):
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def imei_measurement(raw_values, project_id, packet_id=None):
    """(device id, measurement data) of an IMEI telemetry payload - the dict
    under payload.value ({"1": [idc, vdc, time], ..., "IMEI", "battery"}) or
    a plain list of samples. data is what save_measurement_from_legacy_data
    stores as raw_data: the payload ("raw"), one resistance row per series
    value ("resistance_rows", newest first; helper_resistance), their VDC
    resistances ("samples"), the battery voltage and the platform's message
    id ("packet_id", which deduplicates the log import)."""
    from progeo.v1.legacy.helper_resistance import calc_resistances

    samples, resistance_rows = [], []
    if isinstance(raw_values, dict):
        series_keys = [key for key in raw_values if str(key).isdigit()]
        for key in sorted(series_keys, key=int):
            row = raw_values.get(key)
            if not isinstance(row, (list, tuple)) or len(row) < 2:
                continue
            idc_intput, vdc_intput = _float_or_none(row[0]), _float_or_none(row[1])
            stamp = row[2] if len(row) > 2 else None
            ts = series_time(stamp if stamp is not None else raw_values.get("time"))
            result = calc_resistances(vdc_intput=vdc_intput, idc_intput=idc_intput)
            sample_value = result.get("r_vdc_ohm")
            if sample_value is not None and math.isfinite(float(sample_value)):
                samples.append(round(float(sample_value), 2))
            resistance_rows.append({"index": key, "timestamp": ts, **result})
    elif isinstance(raw_values, list):
        for value in raw_values:
            number = _float_or_none(value)
            if number is None:
                elog(f"Missmatch for value: {value}", tag="[IMEI]")
                continue
            samples.append(number)

    battery_v = None
    if isinstance(raw_values, dict) and raw_values.get("IMEI"):
        device_id = str(raw_values.get("IMEI"))
    else:
        device_id = str(project_id) if project_id is not None else "legacy-field-unknown"
    if isinstance(raw_values, dict):
        # Battery voltage in V, e.g. 'battery': 3.651.
        battery_v = _float_or_none(raw_values.get("battery"))
        if battery_v is not None and not math.isfinite(battery_v):
            battery_v = None

    data = {
        "project_id": project_id,
        "raw": raw_values,
        "resistance_rows": resistance_rows,
        "samples": samples,
        "battery_v": battery_v,
    }
    if packet_id:
        data["packet_id"] = str(packet_id)
    return device_id, data


def content_key(raw):
    """The time of a payload's newest value (series "1"), else its send time;
    None for a sensor without clock. Matches a log packet to a measurement
    stored without message id (the first forwarding) - not unique: a sensor
    may resend a stale series value for weeks."""
    if not isinstance(raw, dict):
        return None
    row = raw.get("1")
    if isinstance(row, (list, tuple)) and len(row) > 2 and series_time(row[2]):
        return f"series:{str(row[2]).strip()}"
    if series_time(raw.get("time")):
        return f"time:{str(raw['time']).strip()}"
    return None


# ---------------------------------------------------------------------------- log

def fetch_dragino_log(url=DRAGINO_LOG_URL, timeout=30) -> str:
    """The receiver's packet log (dragino.txt)."""
    from progeo.v1.legacy.executor import _fetch_text_with_ssl_fallback

    return _fetch_text_with_ssl_fallback(url, timeout=timeout)


def extract_trailing_json(block):
    """The JSON object a log block ends with (its request body), or None."""
    decoder = json.JSONDecoder()
    candidate = None
    for index, char in enumerate(block):
        if char != "{":
            continue
        try:
            value, consumed = decoder.raw_decode(block[index:])
        except ValueError:
            continue
        if isinstance(value, dict) and block[index + consumed:].strip() == "":
            candidate = value
    return candidate


def extract_imei(payload):
    """The IMEI of a request body (top level or payload.value), "" if none."""
    direct = payload.get("IMEI")
    if direct is not None:
        return str(direct).strip()
    nested = ((payload.get("payload") or {}).get("value") or {}).get("IMEI")
    return str(nested).strip() if nested is not None else ""


def log_blocks(text):
    """The request bodies of a dragino.txt that carry an IMEI: [(imei, body)]."""
    blocks = []
    for block in _BLOCK_SEPARATOR.split(text or ""):
        if not block.strip():
            continue
        body = extract_trailing_json(block)
        if body and extract_imei(body):
            blocks.append((extract_imei(body), body))
    return blocks


def received_at(packet):
    """The platform's receive time of a packet (ms epoch "received"), aware."""
    try:
        return datetime.fromtimestamp(int(packet.get("received")) / 1000, UTC)
    except (TypeError, ValueError, OverflowError, OSError):
        return None


def log_packets(text):
    """The telemetry packets of a dragino.txt by IMEI: {imei: [packet]} in log
    order, each platform message id once (some requests were logged twice)."""
    packets, seen = defaultdict(list), set()
    for imei, body in log_blocks(text):
        value = (body.get("payload") or {}).get("value") if isinstance(body.get("payload"), dict) else None
        if not isinstance(value, dict):
            continue
        message_id = body.get("id")
        if message_id and message_id in seen:
            continue
        seen.add(message_id)
        packets[imei].append(body)
    return packets


# ---------------------------------------------------------------------------- import

def _aware(value):
    """A stored datetime as aware one: naive values are local (USE_TZ off)."""
    if value is None or timezone.is_aware(value):
        return value
    return timezone.make_aware(value, timezone.get_default_timezone())


def _differs(stored, wanted, tolerance):
    stored = _aware(stored)
    return stored is None or abs(stored - wanted) > tolerance


def sensor_databases(imeis):
    """{imei: database} of the sensors that exist - one pass over the
    databases for all of them (locate_device searches all ~1000 per hash)."""
    from progeo.helper.project_dbs import (
        UNKNOWN_PROJECT,
        existing_project_aliases,
        project_key_from_alias,
        register_project_db,
        release_connection,
        split_enabled,
    )
    from progeo.v1.models import ProgeoDevice

    aliases = [DEFAULT_DB_ALIAS]
    if split_enabled():
        aliases += sorted(existing_project_aliases(), key=lambda alias: project_key_from_alias(alias) != UNKNOWN_PROJECT)
    remaining, found = set(imeis), {}
    for alias in aliases:
        if not remaining:
            break
        database = alias if alias == DEFAULT_DB_ALIAS else register_project_db(alias)
        try:
            for imei in ProgeoDevice.objects.using(database).filter(raw_hash__in=remaining).values_list(
                    "raw_hash", flat=True):
                found.setdefault(imei, database)
        finally:
            release_connection(database)
        remaining -= set(found)
    return found


def _new_sensor_db(project_id):
    """Database a new sensor goes to, as the IMEI endpoint files it
    (ingest_db): its project's location's, without project "unknown"."""
    from progeo.helper.project_dbs import location_db, project_alias, split_enabled
    from progeo.v1.models import ProgeoLocation

    if not split_enabled():
        return DEFAULT_DB_ALIAS
    location = ProgeoLocation.objects.using(DEFAULT_DB_ALIAS).filter(project_id=project_id).order_by("pk").first() \
        if project_id is not None else None
    return location_db(location) if location else project_alias(None)


def _device(imei, project_id, database, apply):
    """(database, device or None, existed) of a sensor (`database`: where it
    is, None for a new one); created with its location when `apply`."""
    from progeo.v1.legacy.executor import get_or_create_device
    from progeo.v1.models import ProgeoDevice

    if database is not None:
        return database, ProgeoDevice.objects.using(database).filter(raw_hash=imei).first(), True
    database = _new_sensor_db(project_id)
    if not apply:
        return database, None, False
    device = get_or_create_device(project_id, raw_hash=imei, device_type=ProgeoDevice.DeviceType.IMEI,
                                  db_name=database)
    return database, device, False


def _new_measurement(device_id, project_id, packet):
    """Unsaved ProgeoMeasurement of a log packet - built like the IMEI
    endpoint builds it, with the platform's receive time as last_fetched."""
    from progeo.v1.legacy.helper_resistance import MAX_JSON_SAFE_RESISTANCE_OHM
    from progeo.v1.models import ProgeoMeasurement

    _, data = imei_measurement(packet["payload"]["value"], project_id, packet_id=packet.get("id"))
    data["samples"] = ProgeoMeasurement.normalize_samples(data["samples"])
    newest = data["resistance_rows"][0] if data["resistance_rows"] else None
    received = received_at(packet) or (newest or {}).get("timestamp")
    if received is None:
        return None
    return ProgeoMeasurement(
        device_id=device_id,
        project_id=project_id,
        battery_v=data.get("battery_v"),
        raw_data=data,
        last_fetched=received,
        last_updated=newest.get("timestamp") if newest else None,
        resistance_idc=newest.get("r_idc_ohm", MAX_JSON_SAFE_RESISTANCE_OHM) if newest else None,
    )


def _corrections(stored, matched):
    """The stored measurements whose times are off: last_updated from the
    newest value's time (read as UTC - it was stored as local time), and
    last_fetched from the receive time of the log packet it matches
    (`matched`: pk -> packet) where it is more than _RECEIVED_TOLERANCE off.
    [(measurement, changed fields)], updated in place."""
    corrected = []
    for measurement in stored:
        raw = (measurement.raw_data or {}).get("raw")
        row = raw.get("1") if isinstance(raw, dict) else None
        changed = []
        newest = series_time(row[2]) if isinstance(row, (list, tuple)) and len(row) > 2 else None
        if newest is not None and _differs(measurement.last_updated, newest, _TIME_TOLERANCE):
            measurement.last_updated = newest
            changed.append("last_updated")
        received = received_at(matched[measurement.pk]) if measurement.pk in matched else None
        if received is not None and _differs(measurement.last_fetched, received, _RECEIVED_TOLERANCE):
            measurement.last_fetched = received
            changed.append("last_fetched")
        if changed:
            corrected.append((measurement, changed))
    return corrected


def _match(stored, packets):
    """Pair the log packets with the stored measurements: by message id, the
    ones stored without id one to one by content_key (oldest first).
    Returns ({measurement pk: packet}, unmatched packets)."""
    by_id = {m.raw_data["packet_id"]: m for m in stored if (m.raw_data or {}).get("packet_id")}
    by_content = defaultdict(list)
    without_id = [m for m in stored if not (m.raw_data or {}).get("packet_id")]
    for measurement in sorted(without_id, key=lambda m: (_aware(m.last_fetched) is None, _aware(m.last_fetched) or 0,
                                                          m.pk)):
        key = content_key((measurement.raw_data or {}).get("raw"))
        if key:
            by_content[key].append(measurement)
    matched, unmatched = {}, []
    for packet in packets:
        hit = by_id.pop(packet.get("id"), None)
        if hit is None:
            candidates = by_content.get(content_key(packet["payload"]["value"]))
            hit = candidates.pop(0) if candidates else None
        if hit is None:
            unmatched.append(packet)
        else:
            matched[hit.pk] = packet
    return matched, unmatched


def _span(times):
    times = [time for time in times if time is not None]
    return f"{min(times):%Y-%m-%d} .. {max(times):%Y-%m-%d}" if times else "-"


def import_dragino_sensor(imei, project_id, packets, database=None, apply=False):
    """Create the sensor (type imei, hardware DRAGINO_HARDWARE) and store the
    log packets it has no measurement of yet; correct the times of the ones
    it has. `database`: where the sensor is (sensor_databases), None for a
    new one. No alarm evaluation: old values must not raise alarms now.
    Read only unless `apply`. Returns the sensor's report."""
    from progeo.helper.project_db_partitions import ensure_year_partition, is_partitioned
    from progeo.helper.project_dbs import release_connection, split_enabled
    from progeo.v1.models import ProgeoDevice, ProgeoMeasurement

    database, device, existed = _device(imei, project_id, database, apply)
    try:
        stored = list(ProgeoMeasurement.objects.using(database).filter(device=device)
                      .only("pk", "raw_data", "last_fetched", "last_updated")) if device else []
        matched, unmatched = _match(stored, packets)
        new, unusable = [], 0
        for packet in unmatched:
            measurement = _new_measurement(device.pk if device else None, project_id, packet)
            if measurement is None:
                unusable += 1
            else:
                new.append(measurement)
        corrected = _corrections(stored, matched)

        report = {
            "imei": imei, "project_id": project_id, "database": database,
            "device": device.pk if device else None, "created": not existed,
            "packets": len(packets), "stored": len(stored), "new": len(new), "unusable": unusable,
            "corrected": len(corrected),
            "corrected_fields": dict(Counter(field for _, fields in corrected for field in fields)),
        }
        state = (f"device #{device.pk}" if existed else
                 f"device #{device.pk} created" if device else "device to create")
        ilog(f"{imei} (project {project_id or '-'}, {database}): {state}, {len(packets)} packets in the log, "
             f"{len(stored)} measurements stored, {len(new)} to import ({_span(m.last_fetched for m in new)}), "
             f"{len(corrected)} with corrected times {report['corrected_fields'] or ''}"
             f"{f', {unusable} without time skipped' if unusable else ''}", tag="[DRAGINO]")

        if apply and device is not None:
            years = {measurement.last_fetched.year for measurement in new}
            if split_enabled() and is_partitioned(database):
                for year in sorted(years):
                    ensure_year_partition(database, year)
            with transaction.atomic(using=database):
                if not (device.hardware or "").strip():
                    ProgeoDevice.objects.using(database).filter(pk=device.pk).update(hardware=DRAGINO_HARDWARE)
                ProgeoMeasurement.objects.using(database).bulk_create(new, batch_size=500)
                for field in ("last_updated", "last_fetched"):
                    rows = [measurement for measurement, fields in corrected if field in fields]
                    ProgeoMeasurement.objects.using(database).bulk_update(rows, [field], batch_size=500)
            if corrected:
                # Times moved in place (maybe within a day): cached heatmap frames are stale.
                heatmap_cache.forget_database(database)
        return report
    finally:
        release_connection(database)


def import_dragino_log(text, apply=False, devices=None):
    """Import the packets of a dragino.txt for the sensors in `devices`
    (default DRAGINO_DEVICES, IMEI -> project or None): see
    import_dragino_sensor. Read only unless `apply`."""
    devices = DRAGINO_DEVICES if devices is None else devices
    packets = log_packets(text)
    databases = sensor_databases(devices)
    reports = []
    for imei, project_id in devices.items():
        try:
            reports.append(import_dragino_sensor(imei, project_id, packets.get(imei, []),
                                                 database=databases.get(imei), apply=apply))
        except Exception as exc:  # noqa: BLE001 - one sensor must not stop the others
            elog(f"{imei}: not imported: {exc!r}", tag="[DRAGINO]")
            reports.append({"imei": imei, "error": repr(exc)})
    others = {imei: len(rows) for imei, rows in packets.items() if imei not in devices}
    done = [report for report in reports if "error" not in report]
    ilog(f"{len(devices)} Dragino sensors: {sum(r['created'] for r in done)} "
         f"{'created' if apply else 'to create'}, {sum(r['new'] for r in done)} measurements "
         f"{'imported' if apply else 'to import'}, {sum(r['corrected'] for r in done)} "
         f"{'corrected' if apply else 'to correct'}{'' if apply else ' (dry run, use --apply)'}; "
         f"{len(others)} other IMEIs in the log left out ({sum(others.values())} packets)", tag="[DRAGINO]")
    return {"sensors": reports, "left_out": others}
