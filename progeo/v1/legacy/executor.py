
import contextlib
import json
import os
from dataclasses import dataclass
from datetime import datetime

from django.conf import settings
from django.db import DEFAULT_DB_ALIAS, IntegrityError, transaction
from django.db.models.signals import post_delete
from django.dispatch import receiver
from django.utils import timezone
from rest_framework.parsers import BaseParser

from progeo.helper.alarm_evaluation import evaluate_measurement_instantly
from progeo.helper.basics import elog, ilog, wlog
from progeo.helper.device_overview import rs485_parent_hash
from progeo.helper.safe_cache import cache_delete, cache_get, cache_set
from progeo.v1.legacy import live_events
from progeo.v1.legacy.helper_resistance import MAX_JSON_SAFE_RESISTANCE_OHM
from progeo.v1.models import ProgeoDevice, ProgeoLocation, ProgeoMeasurement
from progeo.v1.viewsets.setup_viewset import _get_controller_account


@dataclass
class DataMeasurement:
    project_id: int
    m_headerlines: int
    m_filetype: int
    m_points: int
    m_type: int
    m_stv: int
    m_date: int
    start: int
    voltage: float
    m_i: float
    m_u: float
    m_aux: float
    m_temp: float
    m_hum: float
    m_pres: float
    mbyte: int
    alert: int
    faul: int
    error: int
    status: int
    rbyte: int
    abyte: int
    bbyte: int
    mac345: int

    samples: list[int]
    # The controller's length check: True/False, None when nothing to check.
    length_check: bool | None = None
    # ATOM DTU bridge status (legacy/atom_bridge.py ModemStatus): battery
    # voltage, provider and CSQ, which the Y string carries unusable as
    # m_u/m_aux/m_temp. None for every other controller.
    modem: object | None = None

    def get_relevant_info(self):
        m_i = _to_12bit(self.m_i)
        m_u = _to_12bit(self.m_u)
        m_aux = _to_12bit(self.m_aux)
        m_temp = _to_12bit(self.m_temp)
        m_hum = _to_12bit(self.m_hum)
        m_pres = _to_12bit(self.m_pres)
        voltage = _to_12bit(self.voltage)
        data = {
            "project_id": self.project_id,
            "date": self.m_date,
            "pressure": m_pres,
            "voltage": voltage,
            "m_i_raw": m_i,
            "m_u_raw": m_u,
            "m_aux_raw": m_aux,
            "m_temp_raw": m_temp,
            "m_hum_raw": m_hum,
            "m_pres_raw": m_pres,
            "voltage_raw": voltage,
            "filetype": self.m_filetype,
            "status": self.status,
            "samples": self.samples,
            "length_check": self.length_check,
            "start_index": self.start,
            "end_index": self.m_points,
            "points": self.m_points - self.start,
            "m_i": norm_current(m_i),           # mA
            "m_u": norm_voltage(m_u),           # V
            "m_aux": norm_voltage(m_aux),       # V
            "m_temp": norm_temperature(m_temp), # °C
            "m_hum": norm_humidity(m_hum)       # %
        }
        if self.error != 0:
            data["error"] = self.error
        if self.alert != 0:
            data["alert"] = self.alert

        return data


def _to_12bit(value):
    try:
        return int(value) & 0x0FFF
    except (ValueError, TypeError):
        return 0


def norm_current(value):
    return round(value * 0.0141 - 6.3634, 2)

def norm_voltage(value):
    return round(value * 0.0053 - 0.1015, 2)

def norm_temperature(value):
    return round(value * -0.0428 + 150.3, 1)

def norm_humidity(value):
    return round(value * -0.3409 + 1392.3, 1)


def parse_sample_timestamp(timestamp_value, tz=None):
    """A sample timestamp as aware datetime; a naive one is read in `tz`
    (default: the current time zone)."""
    if not timestamp_value:
        return None

    parsed = None

    if isinstance(timestamp_value, datetime):
        parsed = timestamp_value
    elif isinstance(timestamp_value, str):
        text = timestamp_value.strip()
        if not text:
            return None

        formats = [
            "%Y/%m/%d %H:%M:%S",
            "%Y-%m-%d %H:%M:%S",
            "%Y-%m-%dT%H:%M:%S",
            "%Y-%m-%dT%H:%M:%S.%f",
        ]
        for fmt in formats:
            try:
                parsed = datetime.strptime(text, fmt)
                break
            except ValueError:
                continue

        if parsed is None:
            try:
                parsed = datetime.fromisoformat(text)
            except ValueError:
                return None
    else:
        return None

    if timezone.is_naive(parsed):
        return timezone.make_aware(parsed, tz or timezone.get_current_timezone())
    return parsed

def is_imei(value):
    if not isinstance(value, str):
        return False
    text = value.strip()
    return len(text) == 15 and text.isdigit()


def _legacy_measurement_datetime(measurement):
    """The measurement's local device time, in Django's configured timezone mode."""
    m_date = getattr(measurement, "m_date", None)
    if not isinstance(m_date, int) or m_date <= 0:
        return None
    try:
        local_time = datetime.fromtimestamp(m_date)
    except (OverflowError, OSError, ValueError):
        return None
    if settings.USE_TZ:
        return timezone.make_aware(local_time, timezone.get_default_timezone())
    return local_time

# Controllers without a climate sensor send an empty 12-bit field (raw 0 / 14),
# which norm_temperature / norm_humidity turn into fake values (~150 degC,
# ~1390 %). Only physically possible readings are stored; the raw value stays
# in raw_data for audit. Each field is judged on its own.
PLAUSIBLE_TEMPERATURE = (-40.0, 85.0)  # degC
PLAUSIBLE_HUMIDITY = (0.0, 100.0)  # % rH


def plausible_climate(value, bounds):
    """`value` when it lies within `bounds` (inclusive), else None."""
    if value is None:
        return None
    try:
        value = float(value)
    except (TypeError, ValueError):
        return None
    return value if bounds[0] <= value <= bounds[1] else None


def legacy_measurement_fields(measurement):
    """ProgeoMeasurement fields of a parsed legacy measurement, without
    device and timestamps - shared by the ingestion and the migration's
    import of the gprs<project>.txt files (helper/legacy_files.py)."""
    data = measurement.get_relevant_info()
    potentials = ProgeoMeasurement()
    potentials.set_potentials(data.get("samples"))
    modem = getattr(measurement, "modem", None)
    fields = {
        "project_id": data.get("project_id"),
        "humidity": plausible_climate(data.get("m_hum"), PLAUSIBLE_HUMIDITY),
        "temperature": plausible_climate(data.get("m_temp"), PLAUSIBLE_TEMPERATURE),
        "eigenpotenzial": potentials.eigenpotenzial,
        "wirkpotenzial": potentials.wirkpotenzial,
        "raw_data": {
            "status": data.get("status"),
            "error": data.get("error", 0),
            "alert": data.get("alert", 0),
            "filetype": data.get("filetype"),
            "length_check": data.get("length_check"),
            # Persist raw 12-bit fields for audit/debug and exact downstream reuse. REMOVE LATER
            "m_i": data.get("m_i_raw"),
            "m_u": data.get("m_u_raw"),
            "m_aux": data.get("m_aux_raw"),
            "m_temp": data.get("m_temp_raw"),
            "m_hum": data.get("m_hum_raw"),
            "m_pres": data.get("m_pres_raw"),
            "voltage_raw": data.get("voltage_raw"),
        },
    }
    if modem is not None:
        fields["battery_v"] = modem.battery_v
        fields["raw_data"]["modem"] = modem.as_raw()
    return fields


def get_device_type(measurement, device_id) -> ProgeoDevice.DeviceType:
    if is_imei(device_id):
        return ProgeoDevice.DeviceType.IMEI
    elif isinstance(measurement, DataMeasurement):
        return ProgeoDevice.DeviceType.SMARTBOX
    elif isinstance(measurement, dict):
        return ProgeoDevice.DeviceType.LEGACY

PROJECT_ID_MAX = 2**31 - 1


def _as_project_id(device_id):
    """The device id as a ProgeoLocation.project_id, or None if it isn't a
    number that fits the integer column."""
    try:
        value = int(str(device_id).strip())
    except (TypeError, ValueError):
        return None
    return value if 0 <= value <= PROJECT_ID_MAX else None


def _get_or_create_location(db_name, account, project_id, name, project_type=None):
    """The location for project_id (or, without one, the account's location
    for name), created if there is none.

    project_id is the project's natural key (like patch_live treats it): the
    location may belong to another account than the ingesting one (the
    controller account) - scoping the lookup by account created a second,
    unnamed duplicate of every project whose location had been moved to its
    customer's account (see merge_duplicate_locations). The account's own
    location wins, else the oldest (duplicates may exist); project_type only
    applies to a newly created location.
    """
    locations = ProgeoLocation.objects.using(db_name)
    if project_id is not None:
        location = (
            locations.filter(project_id=project_id, account=account).order_by("pk").first()
            or locations.filter(project_id=project_id).order_by("pk").first()
        )
        lookup = {"project_id": project_id}
    else:
        lookup = {"project_id": None, "name": name}
        location = locations.filter(account=account, **lookup).order_by("pk").first()
    if location is None:
        extra = {"project_type": project_type} if project_type is not None else {}
        location = ProgeoLocation.objects.using(db_name).create(account=account, **lookup, **extra)
    return location


# Device lookups are cached (pk only) so the ingestion hot path - several
# measurements per second - inserts straight away instead of querying the
# device each time. The full lookup/backfill below only runs on a cache miss.
DEVICE_CACHE_TIMEOUT = 60 * 60


def _device_cache_key(db_name, raw_hash):
    return f"progeo:device:{db_name}:raw_hash:{raw_hash}"


@receiver(post_delete, sender=ProgeoDevice)
def _forget_deleted_device(sender, instance, using, **kwargs):
    cache_delete(_device_cache_key(using, instance.raw_hash))


def _next_sensor_name(project_id, db_name):
    """The project's next free "<project_id>_S<n>" - the hardware name of a
    new numbered sensor (smartex io)."""
    taken = set(
        ProgeoDevice.objects.using(db_name)
        .filter(hardware__startswith=f"{project_id}_S")
        .values_list("hardware", flat=True)
    )
    number = 1
    while f"{project_id}_S{number}" in taken:
        number += 1
    return f"{project_id}_S{number}"


# ---------------------------------------------------------------------------- database of a measurement

# With PROJECT_DB_SPLIT a device's measurements go to the database the device
# lives in - cached briefly per raw_hash (the hot path), so a project that
# just got its database (activate_project_database) is picked up within it.
INGEST_DB_CACHE_TIMEOUT = 60


def _ingest_db_cache_key(raw_hash):
    return f"progeo:ingest-db:{raw_hash}"


def forget_ingest_db(raw_hash):
    cache_delete(_ingest_db_cache_key(raw_hash))


def ingest_db(project_id, raw_hash=None, account=None, project_type=None):
    """Database a measurement of the device (raw_hash, default: the project
    id) is written to - "default" while PROJECT_DB_SPLIT is off.

    With the split on: a known device keeps its database (its location may
    differ from the payload's project) - looked up in its project's database,
    "default", then every project database (locate_device). A new device
    goes to the database of its location (looked up or created in "default",
    where locations live): the project's database, or "default" while the
    project has none - its first device triggers activate_project_database."""
    from progeo.helper.project_dbs import locate_device, location_db, split_enabled

    if not split_enabled():
        return DEFAULT_DB_ALIAS
    raw_hash = raw_hash or str(project_id)
    key = _ingest_db_cache_key(raw_hash)
    cached = cache_get(key)
    if cached:
        return cached

    location_project_id = _as_project_id(project_id)
    project_location = None
    if location_project_id is not None:
        # Runs on most transmissions (the cache outlives few send intervals):
        # location_db only needs the project number, not the wide row.
        project_location = (
            ProgeoLocation.objects.using(DEFAULT_DB_ALIAS).filter(project_id=location_project_id)
            .only("pk", "project_id").order_by("pk").first()
        )
    candidates = [location_db(project_location)] if project_location else []
    candidates = list(dict.fromkeys([*candidates, DEFAULT_DB_ALIAS]))
    db_name = next(
        (db for db in candidates if ProgeoDevice.objects.using(db).filter(raw_hash=raw_hash).exists()), None
    ) or locate_device(raw_hash)
    parent_hash = rs485_parent_hash(raw_hash)
    if db_name is None and parent_hash:
        # A new RS485 sensor goes where its M5 is (get_or_create_device).
        db_name = locate_device(parent_hash)
    if db_name is None:
        # New device: the database of the location it will be filed under.
        location = project_location or _get_or_create_location(
            DEFAULT_DB_ALIAS, account or _get_controller_account(), location_project_id,
            name=raw_hash, project_type=project_type,
        )
        db_name = location_db(location)
    cache_set(key, db_name, INGEST_DB_CACHE_TIMEOUT)
    return db_name


def get_device_id(project_id, raw_hash=None, numbered_sensor=False, device_type=None,
                  account=None, project_type=None, db_name="default"):
    """Cached pk of get_or_create_device(...), keyed by raw_hash (default:
    the project id)."""
    if not raw_hash and project_id in (None, ""):
        raise ValueError("A device needs a project_id or a raw_hash")
    raw_hash = raw_hash or str(project_id)
    key = _device_cache_key(db_name, raw_hash)
    device_id = cache_get(key)
    if device_id is not None:
        return device_id

    device_id = get_or_create_device(project_id, raw_hash=raw_hash, numbered_sensor=numbered_sensor,
                                     device_type=device_type, account=account, project_type=project_type,
                                     db_name=db_name).pk

    def _remember():
        cache_set(key, device_id, DEVICE_CACHE_TIMEOUT)

    # Only cache committed devices: a rolled-back create must not leave a
    # dangling pk behind.
    transaction.on_commit(_remember, using=db_name)
    return device_id


def _mirror_location_now(location, db_name):
    """Copy a location (and its parents - the FK needs them) into the project
    database the device is about to be written to. The save signal mirrors it
    only on commit, which an outer transaction delays past the device insert."""
    from psycopg2 import sql

    from progeo.helper.project_db_copy import transfer_rows

    ids, current = [], location
    while current is not None and current.pk not in ids:
        ids.append(current.pk)
        current = current.parent_location
    # One transaction: the parent FK is checked at its end, the order doesn't matter.
    transfer_rows(ProgeoLocation, sql.SQL("id = ANY(%s)"), [ids], db_name, upsert=True)


def _rs485_fields(devices, raw_hash):
    """A new RS485 sensor "<M5 hash>-RS<n>" of a known M5: the M5's location
    (not the first one with the payload's project number - after a merge the
    firmware still sends the old one) and its interval as the send interval
    (the M5's config.py sets PLATFORM_RS485_INTERVAL_SEC = PLATFORM_INTERVAL_SEC).
    Nothing for other devices or an unknown M5 (the project's location, as
    before)."""
    parent_hash = rs485_parent_hash(raw_hash)
    parent = devices.filter(raw_hash=parent_hash).only("location_id", "data_interval").first() \
        if parent_hash else None
    if parent is None:
        return {}
    fields = {"data_interval": parent.data_interval}
    if parent.location_id is not None:
        fields["location_id"] = parent.location_id
    return fields


def get_or_create_device(project_id, raw_hash=None, numbered_sensor=False, device_type=None,
                         account=None, project_type=None, db_name="default"):
    """The device a measurement belongs to, created on first contact.
    Uncached - the ingestion path goes through get_device_id.

    Identified by raw_hash: the device's own id (IMEI, LoRaWAN devEui, ...),
    defaulting to the project id - the identity of a legacy device.
    numbered_sensor: the device is one of several sensors of the project and
    is named "<project_id>_S<n>" in hardware (see _next_sensor_name).
    project_id/hardware/type are backfilled on existing devices that lack
    them, and a device without a location is filed under project_id's.

    account: owner of a newly created location (default: controller account).
    project_type: project type of a newly created location.
    """
    raw_hash = raw_hash or str(project_id)
    devices = ProgeoDevice.objects.using(db_name)
    location_project_id = _as_project_id(project_id)

    device = devices.filter(raw_hash=raw_hash).first()
    if device is None:
        device = devices.create(raw_hash=raw_hash, project_id=location_project_id, type=device_type,
                                **_rs485_fields(devices, raw_hash))

    backfill = {"project_id": location_project_id, "type": device_type}
    changed = [field for field, value in backfill.items() if value is not None and getattr(device, field) is None]
    for field in changed:
        setattr(device, field, backfill[field])
    if numbered_sensor and not device.hardware:
        device.hardware = _next_sensor_name(project_id, db_name)
        changed.append("hardware")

    if device.location_id is None:
        # project_id is a 32-bit integer column: IMEI-style ids (15 digits)
        # don't fit, so those locations are keyed by the raw_hash instead.
        from progeo.helper.project_dbs import split_enabled

        # Locations live in "default" with the split on (mirrored into the project database on save).
        location_db_name = DEFAULT_DB_ALIAS if split_enabled() else db_name
        device.location = _get_or_create_location(location_db_name, account or _get_controller_account(), location_project_id,
                                                  name=device.raw_hash, project_type=project_type)
        if location_db_name != db_name:
            _mirror_location_now(device.location, db_name)
        changed.append("location")

    if changed:
        device.save(using=db_name, update_fields=changed)
    return device


def save_measurement_from_legacy_data(measurement, project_id, raw_hash=None, numbered_sensor=False,
                                      device_type=None, battery_V: int | None = None,
                                      last_battery_percentage: int | None = None, account=None, project_type=None):
    """Store a legacy/IMEI/smartex io measurement for its device (see
    get_or_create_device for project_id/raw_hash/numbered_sensor/account/
    project_type). device_type defaults to get_device_type. The device is
    resolved through the cache (get_device_id), so a known device costs no
    query here."""
    device_type = device_type or get_device_type(measurement, raw_hash)
    try:
        return _store_legacy_measurement(measurement, project_id, raw_hash, numbered_sensor, device_type,
                                         battery_V, last_battery_percentage, account, project_type)
    except IntegrityError:
        from progeo.helper.project_dbs import existing_project_aliases, split_enabled

        if not split_enabled():
            raise
        # The project was just moved into its own database
        # (activate_project_database): the cached database / device id point
        # to rows that are gone - look both up again and store it there.
        identity = raw_hash or str(project_id)
        stale_db = ingest_db(project_id, raw_hash, account, project_type)
        forget_ingest_db(identity)
        _forget_device(stale_db, identity)
        existing_project_aliases(refresh=True)
        wlog(f"device {identity}: database changed while storing, retrying", tag="[LEGACY]")
        return _store_legacy_measurement(measurement, project_id, raw_hash, numbered_sensor, device_type,
                                         battery_V, last_battery_percentage, account, project_type)


def _forget_device(db_name, raw_hash):
    cache_delete(_device_cache_key(db_name, raw_hash))


def _store_legacy_measurement(measurement, project_id, raw_hash, numbered_sensor, device_type,
                              battery_V, last_battery_percentage, account, project_type):
    db_name = ingest_db(project_id, raw_hash, account, project_type)
    device_id = get_device_id(
        project_id,
        raw_hash=raw_hash,
        numbered_sensor=numbered_sensor,
        device_type=device_type,
        account=account,
        project_type=project_type,
        db_name=db_name,
    )

    # Own transaction: the device FK is checked when it ends (deferred), so a
    # device gone from this database raises here - and only this is rolled back.
    with transaction.atomic(using=db_name):
        if isinstance(measurement, DataMeasurement):
            # One INSERT: stamped with its own datetime (m_date epoch, so imports
            # can be deduplicated by project_id + datetime) before it is written -
            # create() and then save() wrote every legacy measurement twice
            # (~9,000 an hour: double WAL, a dead row each for autovacuum).
            fields = legacy_measurement_fields(measurement)
            parsed_datetime = _legacy_measurement_datetime(measurement)
            if parsed_datetime is not None:
                fields["last_updated"] = parsed_datetime
            measure = ProgeoMeasurement.objects.using(db_name).create(device_id=device_id, **fields)
        elif isinstance(measurement, dict):
            data = measurement
            if battery_V is not None:
                data["battery_V"] = battery_V
            if last_battery_percentage is not None:
                data["last_battery_percentage"] = last_battery_percentage

            # Interleaved pairs [eigen, wirk, ...] - stored as eigenpotenzial /
            # wirkpotenzial. Non-pair samples (IMEI resistances) stay in
            # raw_data["samples"].
            potentials = data.pop("potentials", None)
            if "samples" in data:
                data["samples"] = ProgeoMeasurement.normalize_samples(data["samples"])

            measure = ProgeoMeasurement.objects.using(db_name).create(
                device_id=device_id,
                project_id=data.get("project_id"),
                temperature=data.get("temperature"),
                humidity=data.get("humidity"),
                battery=data.get("battery"),
                battery_v=data.get("battery_v"),
                raw_data=data,
            )
            if potentials is not None:
                measure.set_potentials(potentials)
            resistance_rows = data.get("resistance_rows") or []
            if resistance_rows:
                sample = resistance_rows[0]
                timestamp = sample.get("timestamp")
                parsed_timestamp = parse_sample_timestamp(timestamp)
                if parsed_timestamp is not None:
                    measure.last_updated = parsed_timestamp
                measure.resistance_idc = sample.get("r_idc_ohm", MAX_JSON_SAFE_RESISTANCE_OHM)
            measure.save(using=db_name)

        else:
            raise TypeError("Measurement must be a DataMeasurement instance or a dict | measurement:", measurement)
    evaluate_measurement_instantly(measure, db_name)

    '''
    # To heavy load. Evaluate via cronjob
    alarm_threshold = 1500  #device.location.alarm_threshold if device and device.location else 150
    sensor_id, max_value = measure.evaluate(alarm_threshold=alarm_threshold)
    if sensor_id is not None and max_value is not None:
        create_progeo_alarm_safe(
            measurement=measure,
            sensor_id=sensor_id + 1,
            max_value=max_value,
            threshold=alarm_threshold,
            triggered_at=measure.last_updated,
            db=db_name
        )
    '''
    return measure



def _normalize_legacy_payload_to_int_list(data):
    if data is None:
        return []

    # Legacy payload can be either one CSV string or an already split list.
    if isinstance(data, str):
        raw_items = data.split(",")
    elif isinstance(data, list):
        raw_items = []
        for item in data:
            if isinstance(item, str) and "," in item:
                raw_items.extend(item.split(","))
            else:
                raw_items.append(item)
    else:
        raw_items = [data]

    values = []
    for item in raw_items:
        text = str(item).strip()
        if not text:
            values.append(0)
            continue

        try:
            values.append(int(float(text)))
        except (TypeError, ValueError, OverflowError):
            values.append(0)
    return values


def _broadcast_legacy_location(project_id: int):
    """Live update for the map - sent with the next batch (live_events.py)."""
    live_events.queue(project_id)


# The controllers append up to two values after the declared pairs; script.php
# cuts them off. The last one is a length check (see length_check), the
# 4-point controllers put a 0 before it ("0, 95"). More is not that artifact.
KNOWN_SURPLUS_VALUES = 2


def _legacy_tokens(data):
    """The payload's values as sent (text), for the length check."""
    if isinstance(data, str):
        items = data.strip().rstrip(";").split(",")
    elif isinstance(data, list):
        items = []
        for item in data:
            items.extend(item.split(",") if isinstance(item, str) else [item])
    else:
        return []
    return [str(item).strip() for item in items]


# What the controllers' length counts beyond the values: nothing, the comma
# before it, or "Y=" and that comma (see length_check).
LENGTH_CHECK_OFFSETS = (0, 1, 3)


def length_check(tokens):
    """The controllers end a transmission with its own length: the last value
    is the number of characters of the string before it - verified on all
    393,715 lines of the legacy gprs<project>.txt files. The 4-point
    controllers put a 0 in between, so the length may also exclude that.
    Others (e.g. the 424-point controller of project 4091) count the comma
    in front of the length as well, i.e. one more. The controllers that POST
    their form body "Y=<values>,<length>" (/v1/device/sample/query/) count
    the "Y=" too, i.e. three more: every one of their transmissions failed
    the check (~5,000 warnings a day, LEGACY_SAMPLE_Y: 593 = 590 + 3).
    True if it matches, False if not (truncated or garbled transmission),
    None without a value to check."""
    if len(tokens) < 2:
        return None
    try:
        expected = int(tokens[-1])
    except ValueError:
        return False
    return any(expected - len(",".join(tokens[:-cut])) in LENGTH_CHECK_OFFSETS for cut in (1, 2))


def cut_to_points(values, m_points):
    """The pair values [eigen, wirk, ...] of the declared `m_points` sensors,
    like script.php's array_slice(.., m_headerlines, m_points * 2).
    Returns (values, issue): issue is None for the expected shape or the
    known trailing artifact, else a description that has to be looked at -
    more surplus values than the artifact (also cut), or fewer values than
    declared (kept, e.g. a measurement sent in chunks)."""
    if m_points <= 0:
        return values, None
    expected = 2 * m_points
    surplus = len(values) - expected
    if surplus > KNOWN_SURPLUS_VALUES:
        return values[:expected], f"{surplus} values after the {m_points} declared points (cut)"
    if surplus < 0:
        return values, f"{-surplus} values missing for the {m_points} declared points"
    return values[:expected], None


# Pairs of the last transmission per project, for transmissions without a
# length to check (see _complete_but_short).
_PAIRS_CACHE_KEY = "legacy_pairs:{}"
_PAIRS_CACHE_SECONDS = 30 * 24 * 3600


def _complete_but_short(project_id, pairs, checked):
    """A transmission with fewer values than its header declares: is it whole?
    Many controllers declare more points than they have and always send their
    own - the default 118 (5700: 32 sensors), or 16 more than they have
    (5802: 48 for 32) - and the firmware cannot be changed. Whole if its
    length matches; without a length, if it has no fewer pairs than the
    project's last transmission (a truncated one drops values). The first
    one of a project, with nothing to compare, counts as whole."""
    if checked is not None:
        return checked
    key = _PAIRS_CACHE_KEY.format(project_id)
    previous = cache_get(key)
    cache_set(key, pairs, _PAIRS_CACHE_SECONDS)
    return previous is None or pairs >= previous


def parse_legacy_data_measurement(data, broadcast=True, log=True):
    if isinstance(data, str):
        # Some controllers end with a comma instead of their length (5802,
        # 5846, ...): no value, and nothing to check - counted as a 0 it made
        # every transmission look odd and fail the length check.
        data = data.strip().rstrip(";").rstrip(",")
    values = _normalize_legacy_payload_to_int_list(data)
    if len(values) < 25:
        raise ValueError("Legacy data requires at least 25 indexed values")

    headerlines = values[2] if 25 <= values[2] <= len(values) else 25
    pair_values = values[headerlines:]
    samples, issue = cut_to_points(pair_values, values[4])
    # Values after the pairs (or an unpaired last value of a chunk) end in
    # the length check; they are dropped either way.
    checked = None
    if len(pair_values) > len(samples) or len(pair_values) % 2:
        checked = length_check(_legacy_tokens(data))
    # Controllers send more channels than are installed (5681: 32 for 28,
    # 5696: 192 for 188, 5725: 941 for 591) - like script.php, the surplus
    # is cut; with a matching length the transmission is whole, no warning.
    surplus = len(pair_values) > 2 * values[4] > 0
    short = 0 < len(pair_values) < 2 * values[4]
    whole = (surplus and checked) or (short and _complete_but_short(values[0], len(pair_values) // 2, checked))
    if issue and log and not whole:
        wlog(f"project {values[0]}: {issue}", tag="[LEGACY]")
    if checked is False and log:
        # Counts only: the values made up most of errors.jsonl (thousands a day).
        wlog(f"project {values[0]}: length check failed - transmission may be truncated "
             f"({len(pair_values)} values for {values[4]} points)", tag="[LEGACY]")
    measurement = DataMeasurement(
        project_id=values[0],
        m_headerlines=values[2],
        m_filetype=values[3],
        m_points=values[4],
        m_type=values[5],
        m_stv=values[6],
        m_date=values[7],
        start=values[8],
        m_i=_to_12bit(values[9]),
        m_u=_to_12bit(values[10]),
        m_aux=_to_12bit(values[11]),
        m_temp=_to_12bit(values[12]),
        m_hum=_to_12bit(values[13]),
        m_pres=_to_12bit(values[14]),
        voltage=_to_12bit(values[15]),
        mbyte=values[16],
        alert=values[17],
        faul=values[18],
        error=values[19],
        status=values[20],
        rbyte=values[21],
        abyte=values[22],
        bbyte=values[23],
        mac345=values[24],
        samples=samples,
        length_check=checked,
    )

    if broadcast:
        _broadcast_legacy_location(measurement.project_id)
    return measurement


def ingest_legacy_query(data, modem=None):
    """Parse one legacy controller payload (the "Y" CSV: project id first, at
    least 25 values) and store it as a measurement. Shared by
    POST /v1/device/sample/query/ and the controllers' GET /gprs_<project>.php
    (see legacy/gprs.py; `modem`: the ATOM DTU bridge's status of that
    request, atom_bridge.ModemStatus). The measurement is stored before the
    live broadcast, so a broken channel layer (Redis) never loses data.
    Raises ValueError/TypeError for unusable payloads."""
    measurement = parse_legacy_data_measurement(data, broadcast=False)
    measurement.modem = modem
    save_measurement_from_legacy_data(measurement=measurement, project_id=measurement.project_id)
    try:
        _broadcast_legacy_location(measurement.project_id)
    except Exception as exc:  # noqa: BLE001 - the measurement is stored, only the live update is lost
        elog(f"legacy broadcast for project {measurement.project_id} failed: {exc!r}", tag="[LEGACY]")
    return measurement


def _split_timestamp_and_payload(raw_line):
    text = (raw_line or "").strip()
    if not text or "," not in text:
        return None, ""
    timestamp_text, payload = text.split(",", 1)
    return timestamp_text.strip(), payload.strip()


def _build_parse_line(raw_line, prev_line):
    current = (raw_line or "").strip()
    if not current:
        return current

    current_timestamp, _ = _split_timestamp_and_payload(current)
    prev_timestamp, prev_payload = _split_timestamp_and_payload(prev_line)

    if current_timestamp and current_timestamp == prev_timestamp and prev_payload:
        needs_separator = not current.endswith((",", ";", "&"))
        current = f"{current}{',' if needs_separator else ''}{prev_payload}"

    if not current.endswith(";"):
        current = f"{current};"
    return current


def _parse_y_line(raw_line, prev_line, broadcast=True):
    """Parse a 'Y=' line (with the previous line for continuation merging)
    into a DataMeasurement, or None when it cannot be parsed. Bulk parsers
    pass ``broadcast=False`` and broadcast once themselves afterwards."""
    try:
        parse_line = _build_parse_line(raw_line, prev_line)
        y_part = parse_line.split("Y=", 1)[1]
        y_part = y_part.split("&", 1)[0].strip()
        y_part = y_part.split(";", 1)[0].strip()
        values = [entry.strip() for entry in y_part.split(",") if entry.strip()]
        return parse_legacy_data_measurement(values, broadcast=broadcast)
    except (TypeError, ValueError, IndexError):
        return None


def save_legacy_measurement_dedup(measurement, existing_datetimes=None) -> bool:
    """Save a legacy measurement only when no measurement exists for the same
    project_id + datetime (m_date). Returns True when created, False when the
    entry already exists (no duplicate is written).

    ``existing_datetimes``: an optional pre-loaded set of datetimes that are
    already stored for this project (see fetch_and_import_legacy_project). When
    given, the duplicate check is an in-memory lookup instead of one DB query
    per measurement.
    """
    # Where save_measurement_from_legacy_data writes it - with the split on the project's database.
    db_name = ingest_db(measurement.project_id)
    parsed_datetime = _legacy_measurement_datetime(measurement)
    if parsed_datetime is not None:
        if existing_datetimes is None:
            exists = ProgeoMeasurement.objects.using(db_name).filter(
                project_id=measurement.project_id,
                last_updated=parsed_datetime,
            ).exists()
        else:
            exists = parsed_datetime in existing_datetimes
        if exists:
            ilog(f"Duplicate measurement found for project_id={measurement.project_id} at {parsed_datetime}")
            return False
    save_measurement_from_legacy_data(
        measurement=measurement,
        project_id=measurement.project_id,
    )
    return True


def _fetch_text_with_ssl_fallback(url, timeout=30) -> str:
    """Download `url` and return its text; retries with an unverified SSL
    context for endpoints with incomplete cert chains (dev/local)."""
    import ssl
    from urllib.error import URLError
    from urllib.request import Request, urlopen

    request = Request(url, headers={"User-Agent": "progeo-legacy-fetch/1.0"})
    try:
        with urlopen(request, timeout=timeout) as response:
            return response.read().decode("utf-8", errors="replace")
    except URLError as exc:
        if not isinstance(exc.reason, ssl.SSLCertVerificationError):
            raise
    insecure_context = ssl._create_unverified_context()
    with urlopen(request, timeout=timeout, context=insecure_context) as response:
        return response.read().decode("utf-8", errors="replace")


LEGACY_FILE_URL_TEMPLATE = "https://data-progeo.net/gprs{project_id}.txt"


def fetch_and_import_legacy_project(project_id: int, dry_run: bool = False) -> dict:
    """Download the legacy file of one project, parse its 'Y=' lines and store
    each measurement - but only when no measurement exists for the same
    project_id + datetime (no duplicates).

    Deduplication is boundary-based instead of one DB query per measurement:
    the project's existing datetimes are loaded ONCE as a set, bounded to the
    file's own datetime range. If nothing exists in that range, no duplicate is
    possible at all and the file is imported without any per-measurement
    checks; otherwise measurements are checked against the set in memory. When
    the whole file turns out to be covered, the import is skipped entirely.
    """
    from urllib.error import HTTPError, URLError

    url = LEGACY_FILE_URL_TEMPLATE.format(project_id=project_id)
    report = {
        "project_id": project_id,
        "url": url,
        "fetched": False,
        "status_code": None,
        "bytes": 0,
        "lines": 0,
        "parsed": 0,
        "created": 0,
        "skipped_duplicates": 0,
        "skipped_file": False,
        "errors": [],
    }

    try:
        text = _fetch_text_with_ssl_fallback(url)
    except HTTPError as exc:
        report["status_code"] = exc.code
        report["errors"].append(f"HTTP {exc.code}")
        return report
    except (URLError, TimeoutError, OSError) as exc:
        report["errors"].append(str(exc))
        return report

    report["fetched"] = True
    report["bytes"] = len(text.encode("utf-8", errors="replace"))

    # Parse every Y= line first so we know the file's datetime boundaries.
    measurements = []
    previous_line = None
    for line_index, line in enumerate(text.splitlines(), start=1):
        report["lines"] += 1
        if "Y=" not in line:
            previous_line = line
            continue

        measurement = _parse_y_line(line, previous_line, broadcast=False)
        previous_line = line
        if measurement is None:
            report["errors"].append(f"parse error on line {line_index}")
            continue
        report["parsed"] += 1
        measurements.append(measurement)

    if dry_run:
        return report

    datetimes = [_legacy_measurement_datetime(m) for m in measurements]

    # Boundary check: only datetimes inside the file's own range can collide,
    # so load exactly those in one bounded query.
    existing_datetimes = set()
    valid_datetimes = [dt for dt in datetimes if dt is not None]
    if valid_datetimes:
        min_datetime, max_datetime = min(valid_datetimes), max(valid_datetimes)
        existing_datetimes = set(
            # The database the import writes into (ingest_db) - with the split on the project's.
            ProgeoMeasurement.objects.using(ingest_db(project_id))
            .filter(
                project_id=project_id,
                last_updated__gte=min_datetime,
                last_updated__lte=max_datetime,
            )
            .values_list("last_updated", flat=True)
        )

    # Nothing in the file's range exists yet -> no duplicate is possible at
    # all; import everything without any per-measurement checks.
    if not existing_datetimes:
        for measurement in measurements:
            try:
                save_measurement_from_legacy_data(
                    measurement=measurement,
                    project_id=project_id,
                )
                report["created"] += 1
            except Exception as exc:  # noqa: BLE001 - a failing measurement is reported, the import goes on
                report["errors"].append(f"save error: {exc}")
        _broadcast_legacy_location(project_id)
        return report

    # Otherwise dedupe with in-memory lookups against the boundary set.
    for measurement in measurements:
        try:
            if save_legacy_measurement_dedup(
                measurement,
                existing_datetimes=existing_datetimes,
            ):
                report["created"] += 1
            else:
                report["skipped_duplicates"] += 1
        except Exception as exc:  # noqa: BLE001 - a failing measurement is reported, the import goes on
            report["errors"].append(f"save error: {exc}")

    # Every measurement of the file already existed -> the whole file is done.
    if report["created"] == 0 and not report["errors"]:
        report["skipped_file"] = True

    _broadcast_legacy_location(project_id)
    return report


def fetch_legacy_data(target_dir=None, dry_run=True):
    if target_dir is None:
        target_dir = os.path.join(settings.MEDIA_ROOT, "legacy_fetch")

    report = {
        "target_dir": target_dir,
        "dry_run": dry_run,
        "files_total": 0,
        "files_with_y": 0,
        "file_read_errors": 0,
        "lines_total": 0,
        "y_lines_total": 0,
        "parsed_total": 0,
        "parse_errors": 0,
        "saved_total": 0,
        "save_errors": 0,
        "input_bytes": 0,
        "projects_found": set(),
        "error_examples": [],
    }

    if not os.path.isdir(target_dir):
        wlog(f"Legacy target directory does not exist: {target_dir}", tag="[LEGACY]")
        return report

    for root, _, files in os.walk(target_dir):
        for file_name in sorted(files):
            path = os.path.join(root, file_name)
            if not os.path.isfile(path):
                continue

            report["files_total"] += 1
            with contextlib.suppress(OSError):
                report["input_bytes"] += os.path.getsize(path)

            file_has_y = False
            previous_line = None

            try:
                with open(path, encoding="utf-8", errors="replace") as handle:
                    for line_index, line in enumerate(handle, start=1):
                        report["lines_total"] += 1
                        if "Y=" in line:
                            file_has_y = True
                            report["y_lines_total"] += 1

                            measurement = _parse_y_line(line, previous_line, broadcast=False)
                            if measurement is None:
                                report["parse_errors"] += 1
                                if len(report["error_examples"]) < 5:
                                    report["error_examples"].append(f"parse {path}:{line_index}")
                                previous_line = line
                                continue

                            report["parsed_total"] += 1
                            report["projects_found"].add(measurement.project_id)

                            if not dry_run:
                                try:
                                    save_measurement_from_legacy_data(
                                        measurement=measurement,
                                        project_id=measurement.project_id,
                                    )
                                    report["saved_total"] += 1
                                except Exception as exc:  # noqa: BLE001 - a failing measurement is reported, the import goes on
                                    report["save_errors"] += 1
                                    if len(report["error_examples"]) < 5:
                                        report["error_examples"].append(f"save {path}:{line_index} -> {exc}")

                        previous_line = line
            except OSError as exc:
                report["file_read_errors"] += 1
                if len(report["error_examples"]) < 5:
                    report["error_examples"].append(f"read {path} -> {exc}")

            if file_has_y:
                report["files_with_y"] += 1

    # One broadcast per project instead of one per parsed measurement.
    if not dry_run:
        for project_id in report["projects_found"]:
            _broadcast_legacy_location(project_id)

    projects_found_count = len(report["projects_found"])
    # One record, so the report stays together in the log (and in Loki).
    lines = [
        "LEGACY DATA IMPORT REPORT",
        "=" * 72,
        f"Mode               : {'DRY-RUN' if dry_run else 'WRITE'}",
        f"Target folder      : {report['target_dir']}",
        "-" * 72,
        f"Files total        : {report['files_total']}",
        f"Files with Y=      : {report['files_with_y']}",
        f"Read errors        : {report['file_read_errors']}",
        f"Total lines        : {report['lines_total']}",
        f"Y= lines           : {report['y_lines_total']}",
        "-" * 72,
        f"Parsed ok          : {report['parsed_total']}",
        f"Parse errors       : {report['parse_errors']}",
        f"Saved              : {report['saved_total']}",
        f"Save errors        : {report['save_errors']}",
        f"Projects found     : {projects_found_count}",
        f"Input data size    : {report['input_bytes']} bytes",
        "=" * 72,
    ]
    if report["error_examples"]:
        lines.append("Error samples:")
        lines.extend(f"  - {msg}" for msg in report["error_examples"])
    ilog("\n".join(lines), tag="[LEGACY]")

    report["projects_found"] = sorted(report["projects_found"])
    return report


class SafeLuaUploadParser(BaseParser):
    media_type = "*/*"

    def parse(self, stream, media_type=None, parser_context=None):
        raw = stream.read()
        text = raw.decode("utf-8", errors="replace")
        normalized_type = (media_type or "").split(";")[0].strip().lower()

        if normalized_type == "application/json":
            try:
                payload = json.loads(text)
            except ValueError:
                return {"content": text}
            if isinstance(payload, dict):
                return payload
            if isinstance(payload, str):
                return {"content": payload}
            return {"content": text}

        return {"content": text}



