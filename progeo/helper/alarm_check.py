"""Check existing alarms against the latest measurements (normalize/prolong)."""

import datetime

from django.db import transaction
from django.utils import timezone

BULK_BATCH_SIZE = 500

# A database that got an active alarm (new or reopened, post_save of
# ProgeoAlarm in v1/models/alarms.py) - visited by the next check_existing_alarms
# run, which otherwise only visits the databases that still had active
# alarms (and all of them once an hour, tasks.FULL_SWEEP_SECONDS).
_FLAG_KEY = "check-existing-alarms:active-alarm:{}"


def flag_active_alarm(db: str):
    from django.core.cache import cache

    try:
        cache.set(_FLAG_KEY.format(db), 1, None)
    except Exception as exc:  # noqa: BLE001 - never break saving an alarm, the hourly sweep finds it
        from progeo.helper.basics import wlog

        wlog(f"active alarm of {db} not flagged: {exc!r}", tag="[ALARM]")


def pop_flagged_alarm_databases(db_names) -> set:
    """The flagged ones of `db_names`, flags cleared. Cache unavailable:
    all of them - visiting too many is safe, missing one is not."""
    from django.core.cache import cache

    keys = {_FLAG_KEY.format(name): name for name in db_names}
    try:
        found = cache.get_many(list(keys))
        if found:
            cache.delete_many(list(found))
    except Exception as exc:  # noqa: BLE001 - cache (Redis) unavailable: visiting too many is safe
        from progeo.helper.basics import wlog

        wlog(f"alarm flags not readable, visiting all databases: {exc!r}", tag="[ALARM]")
        return set(db_names)
    return {keys[key] for key in found}


def check_existing_alarms_db(db: str, silence_hours: int = 24) -> tuple[int, int]:
    """Check all unnormalized alarms of one database against the latest measurements."""
    from progeo.helper.alarm_thresholds import (
        evaluate_sensor_thresholds,
        load_sensor_thresholds,
    )
    from progeo.v1.legacy.geobase.imports import is_geobase_device
    from progeo.v1.models import ProgeoAlarm, ProgeoMeasurement

    alarms = list(
        ProgeoAlarm.objects.using(db)
        .filter(normalized_at__isnull=True)
        .select_related("measurement__device__location")
        .order_by("-triggered_at")
    )
    if not alarms:
        return 0, 0
    location_ids = {
        alarm.measurement.device.location_id
        for alarm in alarms if alarm.measurement.device and alarm.measurement.device.location_id
    }
    sensor_thresholds = load_sensor_thresholds(db, location_ids)
    # Each alarm has its own device instance: their sensor maps read once, shared.
    from progeo.helper.sensor_mapping import load_maps

    devices = {alarm.measurement.device_id: alarm.measurement.device for alarm in alarms if alarm.measurement.device}
    maps = load_maps(db, list(devices.values()))
    for alarm in alarms:
        if alarm.measurement.device is not None:
            alarm.measurement.device.set_sensor_map(maps[alarm.measurement.device_id])

    # Fetch the newest measurement per involved device in ONE query, so the
    # per-alarm check below never triggers an N+1 lookup.
    device_ids = {alarm.measurement.device_id for alarm in alarms}
    latest_by_device = {
        measurement.device_id: measurement
        for measurement in (
            ProgeoMeasurement.objects.using(db)
            .filter(device_id__in=device_ids)
            # pk is chronological, so -pk picks the newest measurement without
            # sorting on the unindexed last_fetched column.
            .order_by("device_id", "-pk")
            .distinct("device_id")
        )
    }

    now = timezone.now()
    silence_cutoff = now - datetime.timedelta(hours=silence_hours)

    # Changed alarms are collected and written with one bulk_update per kind
    # instead of an UPDATE per alarm (N+1).
    prolonged_alarms = []
    normalized_alarms = []

    checked = 0
    for alarm in alarms:
        device = alarm.measurement.device
        if device is None or is_geobase_device(device):
            # GeobaseWEB (krefeld): the status rows open and close these
            # alarms themselves - there are no values to check them against.
            continue

        latest = latest_by_device.get(device.id)
        if latest is None:
            continue
        checked += 1

        latest_at = latest.last_fetched or latest.last_updated
        if latest_at is None:
            continue

        location = device.location
        threshold = location.alarm_threshold if location else None
        over_threshold = []
        if location:
            over_threshold = evaluate_sensor_thresholds(latest, threshold, sensor_thresholds.get(location.pk, {}))

        still_exceeding = len(over_threshold) > 0
        silent = latest_at < silence_cutoff

        from progeo.helper.alarm_archive_split import same_archive_state

        if not same_archive_state(alarm, latest):
            # The device's data changed between archived and real: the alarm
            # ends with its own data - the evaluation starts a new one for the
            # other (alarm_archive_split).
            alarm.normalized_at = alarm.still_active_at or alarm.triggered_at or latest_at
            if alarm.status == ProgeoAlarm.Status.NEU:
                alarm.status = ProgeoAlarm.Status.GELOEST
            normalized_alarms.append(alarm)
            continue

        if alarm.triggered_at is None:
            # Backfill the trigger time for alarms that were created without
            # one (fall back to the measurement's own timestamps).
            alarm.triggered_at = (
                alarm.measurement.last_updated
                or alarm.measurement.last_fetched
                or latest_at
            )

        if still_exceeding and not silent:
            alarm.still_active_at = latest_at
            # Keep tracking the alarm's development while it stays active.
            peak_idx, peak_value = max(over_threshold, key=lambda pair: pair[1])
            max_value = float(peak_value)
            sensor_id = device.sensor_order_of(peak_idx, latest.last_fetched)  # matches sensor_order
            if max_value is not None:
                # Runs every 15 minutes, so the same timestamp can be appended more
                # than once; only record an entry when it is genuinely new.
                existing_ts = {str(e.get("ts")) for e in (alarm.max_values or [])}
                entry_ts = latest_at.isoformat() if hasattr(latest_at, "isoformat") else latest_at
                if str(entry_ts) not in existing_ts:
                    alarm.max_values = [*(alarm.max_values or []), {
                        "ts": entry_ts,
                        "value": max_value,
                        "sensor_id": sensor_id,
                    }]
            # Refresh the strongest sensor + the full set of over-threshold pairs.
            sensor_pairs = [
                {"sensor_id": device.sensor_order_of(idx, latest.last_fetched), "max_value": float(value)}
                for idx, value in over_threshold
            ]
            from progeo.v1.creator import merge_sensor_max_values
            merged_pairs = merge_sensor_max_values(alarm.sensor_max_values, sensor_pairs)
            if merged_pairs != list(alarm.sensor_max_values or []):
                alarm.sensor_max_values = merged_pairs
            prolonged_alarms.append(alarm)
            continue

        # Normalize: the alarm no longer reflects an active over-threshold state.
        alarm.normalized_at = latest_at
        if alarm.status == ProgeoAlarm.Status.NEU:
            # Nobody ever acknowledged it - it resolved on its own.
            alarm.status = ProgeoAlarm.Status.GELOEST
        normalized_alarms.append(alarm)

    with transaction.atomic(using=db):
        ProgeoAlarm.objects.using(db).bulk_update(
            prolonged_alarms,
            ["still_active_at", "triggered_at", "max_values", "sensor_max_values"],
            batch_size=BULK_BATCH_SIZE,
        )
        ProgeoAlarm.objects.using(db).bulk_update(
            normalized_alarms,
            ["still_active_at", "normalized_at", "triggered_at", "status"],
            batch_size=BULK_BATCH_SIZE,
        )

    return checked, len(normalized_alarms)
