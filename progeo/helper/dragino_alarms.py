"""Alarms of the Dragino NB-IoT sensors (helper/dragino_ingest.py). The
limits come from ten months of real data (settings DRAGINO_*):

- wetness: an io point sensor's IDC above its threshold (registry
  wet_threshold_ma, else DRAGINO_WET_THRESHOLD_MA) raises a ProgeoAlarm at
  its measuring point - the same alarm and escalation (alarm case, mails,
  SMS) as any other; a dry value ends it. The import evaluates the values it
  stores (evaluate_wetness). The hourly alarm evaluation leaves these devices
  out (evaluates_own_alarms): their wetness is no resistance pair, it would
  end every wetness alarm at the next row. The dm-Dragino keeps the
  resistance alarms of the evaluation.
- silent: the sensors send every 12 h and often miss one or two. Shown
  offline after DRAGINO_SILENT_HINT_HOURS (device overview, staff page), an
  offline case with mails after DRAGINO_SILENT_ALARM_HOURS
  (notification_cases.detect_offline) - instead of after two intervals.
- battery low: below DRAGINO_BATTERY_LOW_V - on the staff page, in the
  device overview and in the daily staff mail (health_report).
"""
from __future__ import annotations

from datetime import UTC, datetime, timedelta

from django.conf import settings

from progeo.helper import dragino_registry as registry
from progeo.helper.basics import ilog
from progeo.helper.dragino import DRAGINO_HARDWARE

HEALTH_KEY = "dragino_health"
BATTERY_LOW, SILENT = "battery_low", "silent"


# ---------------------------------------------------------------------------- limits

def is_dragino(hardware) -> bool:
    return (hardware or "").strip().lower() == DRAGINO_HARDWARE.lower()


def evaluates_own_alarms(device) -> bool:
    """A Dragino point sensor: its import raises and ends its alarms."""
    from progeo.v1.models import ProgeoDevice

    return (device is not None and is_dragino(getattr(device, "hardware", None))
            and getattr(device, "type", None) == ProgeoDevice.DeviceType.SMARTEX_IO)


def silent_hint_after(hardware) -> timedelta | None:
    """How long a Dragino may be silent and still count as online (None:
    not a Dragino - the send interval decides)."""
    return timedelta(hours=settings.DRAGINO_SILENT_HINT_HOURS) if is_dragino(hardware) else None


def silent_alarm_after(hardware) -> timedelta | None:
    """How long a Dragino may be silent before its offline case opens."""
    return timedelta(hours=settings.DRAGINO_SILENT_ALARM_HOURS) if is_dragino(hardware) else None


def battery_low(hardware, volt) -> bool:
    return is_dragino(hardware) and volt is not None and volt < settings.DRAGINO_BATTERY_LOW_V


def wet_threshold(entry) -> float:
    return entry.get("wet_threshold_ma") or settings.DRAGINO_WET_THRESHOLD_MA


# ---------------------------------------------------------------------------- wetness

def evaluate_wetness(entry, device, location, database, measurements, notify=True) -> dict:
    """Raise/prolong the wetness alarm of the measuring point for every
    stored value above the threshold, end it at a dry one - in time order.
    A new alarm notifies like any other (old ones are too old to mail:
    notify_alarm). Returns {"wet_alarms": new alarms, "normalized": ended}."""
    from progeo.helper.alarm_evaluation import normalize_active_alarms
    from progeo.helper.notifications import queue_alarm_notification
    from progeo.v1.creator import create_progeo_alarm_safe

    result = {"wet_alarms": 0, "normalized": 0}
    if entry["sensor_type"] != registry.IO_POINT or device is None:
        return result
    threshold = wet_threshold(entry)
    point = entry.get("measure_point") or device.first_sensor_order or 1
    for measurement in sorted(measurements, key=lambda m: m.last_fetched):
        idc = ((measurement.raw_data or {}).get("dragino") or {}).get("idc_ma")
        if idc is None or measurement.pk is None:
            continue
        measurement.device = device
        # As the alarm code reads them back from the database (it compares).
        measurement.last_fetched = _db_time(measurement.last_fetched)
        measurement.last_updated = _db_time(measurement.last_updated)
        if idc > threshold:
            alarm, created = create_progeo_alarm_safe(
                measurement=measurement, sensor_id=point, max_value=float(idc), threshold=threshold,
                sensor_max_values=[{"sensor_id": point, "max_value": float(idc)}],
                triggered_at=measurement.last_fetched, db=database,
            )
            if created:
                result["wet_alarms"] += 1
                ilog(f"dragino {entry['imei']}: wet ({idc} mA > {threshold} mA) at {measurement.last_fetched}, "
                     f"alarm {alarm.pk}", tag="[DRAGINO]")
                if notify:
                    queue_alarm_notification(alarm, location, database)
        else:
            result["normalized"] += normalize_active_alarms(database, device, measurement.last_fetched)
    return result


def _db_time(value):
    """`value` in the database's convention: naive local time unless USE_TZ
    (production runs without; the import's times are aware UTC)."""
    from django.utils import timezone

    if value is None or settings.USE_TZ or timezone.is_naive(value):
        return value
    return timezone.make_naive(value, timezone.get_default_timezone())


# ---------------------------------------------------------------------------- status

def _aware(value):
    from django.utils import timezone

    if value is None or timezone.is_aware(value):
        return value
    return timezone.make_aware(value, timezone.get_default_timezone())


def sensor_status(entries):
    """({device key: {device_id, last_seen, battery_v, signal}}, {location id:
    location}) of the entries' measuring points - one query per database."""
    from collections import defaultdict

    from django.db.models import Max

    from progeo.helper import dragino_ingest as ingest
    from progeo.v1.models import ProgeoDevice, ProgeoLocation, ProgeoMeasurement

    locations = {location.pk: location for location in ProgeoLocation.objects.using("default")
                 .filter(pk__in={entry["location_id"] for entry in entries})}
    keys_by_db = defaultdict(set)
    for entry in entries:
        location = locations.get(entry["location_id"])
        if location is not None:
            keys_by_db[ingest._database(location)].add(entry["device"])
    status = {}
    for database, keys in keys_by_db.items():
        devices = (ProgeoDevice.objects.using(database).filter(raw_hash__in=keys)
                   .annotate(last=Max("progeomeasurement__last_fetched")))
        for device in devices:
            latest = (ProgeoMeasurement.objects.using(database).filter(device=device, battery_v__isnull=False)
                      .order_by("-last_fetched").values_list("battery_v", "raw_data").first())
            info = ((latest[1] or {}).get("dragino") or {}) if latest else {}
            status[device.raw_hash] = {
                "device_id": device.pk,
                "last_seen": _aware(device.last).isoformat() if device.last else None,
                "battery_v": latest[0] if latest else None,
                "signal": info.get("signal"),
            }
    return status, locations


def warnings_of(status, now=None) -> list[str]:
    """BATTERY_LOW / SILENT of a measuring point's status (sensor_status). A
    sensor that never sent is not silent - it is not installed yet."""
    now = now or datetime.now(UTC)
    found = []
    if battery_low(DRAGINO_HARDWARE, status.get("battery_v")):
        found.append(BATTERY_LOW)
    last_seen = registry.parse_time(status.get("last_seen"))
    if last_seen is not None and now - last_seen > silent_hint_after(DRAGINO_HARDWARE):
        found.append(SILENT)
    return found


def health_report(now=None, send=True) -> dict:
    """The active sensors with a warning; the staff (NOTIFY_STAFF_ADDRESS)
    get a mail when one is new since the last report - each warning once,
    not every day. Only while the import runs (otherwise every sensor
    would be silent)."""
    from progeo.helper.emailhelper import portal_url, send_template_mail
    from progeo.helper.notification_cases import fmt
    from progeo.v1.models import SystemConfig

    if not settings.DRAGINO_IMPORT_ENABLED:
        return {"skipped": "import off"}
    now = now or datetime.now(UTC)
    entries = [entry for entry in registry.load().values() if registry.valid_at(entry, now)]
    status, locations = sensor_status(entries)
    rows = []
    for entry in entries:
        info = status.get(entry["device"], {})
        found = warnings_of(info, now)
        if not found:
            continue
        location = locations.get(entry["location_id"])
        rows.append({
            "imei": entry["imei"], "label": entry.get("label") or entry["imei"], "warnings": found,
            "project": f"{location.project_id or location.pk} · {location.name}" if location else
            f"#{entry['location_id']}",
            "battery_text": f"{info['battery_v']:.2f} V" if info.get("battery_v") is not None else "-",
            "last_seen_text": fmt(info.get("last_seen")),
        })
    keys = sorted(f"{row['imei']}:{warning}" for row in rows for warning in row["warnings"])
    row = SystemConfig.objects.using("default").filter(key=HEALTH_KEY).first()
    before = set((row.value or {}).get("warnings") or []) if row else set()
    new = sorted(set(keys) - before)
    SystemConfig.objects.using("default").update_or_create(
        key=HEALTH_KEY, defaults={"value": {"warnings": keys, "checked_at": now.isoformat()}})
    mailed = False
    if send and new and settings.NOTIFY_STAFF_ADDRESS:
        mailed = bool(send_template_mail(
            [settings.NOTIFY_STAFF_ADDRESS], "dragino_health",
            {"rows": rows, "new": len(new), "battery_low_v": settings.DRAGINO_BATTERY_LOW_V,
             "silent_hours": settings.DRAGINO_SILENT_HINT_HOURS, "staff_url": portal_url("/staff/dragino/")},
            category="system",
        ))
    return {"warnings": len(keys), "new": new, "mailed": mailed}
