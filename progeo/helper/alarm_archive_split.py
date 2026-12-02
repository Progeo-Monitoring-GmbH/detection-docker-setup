"""An alarm never spans archived and real measurements.

Archiving (ProgeoMeasurement.archived - test data before the installation,
faulty data) hides the alarms of those measurements from customers
(alarm_viewset.visible_alarms, by the alarm's trigger measurement). An alarm
that started on test data and ran on into the real data - the leak was there
from the start, the evaluation simply prolonged it - was hidden as a whole
(project 4161: the Terrace's alarms of 11/10, active until 11/30, test phase
archived up to 11/11).

So after archiving or unarchiving, every alarm of the devices concerned is
split where its measurements change between archived and real: one alarm per
stretch, each starting at its own first measurement (its trigger measurement,
so visible_alarms judges it by its own data), with its own development
history (max_values) and its own over-threshold sensors (sensor_max_values,
evaluated again from its measurements). An earlier stretch ends at its last
measurement (normalized; never acknowledged: resolved), the last one keeps
the alarm's end and state. The alarm row stays the first stretch;
acknowledgements are kept on every stretch. No notification is sent.

The evaluation keeps them apart afterwards: creator.create_progeo_alarm_safe
and alarm_check never prolong an alarm with a measurement of the other kind,
cleanup_alarms merges only alarms of the same kind.
"""

import datetime

from django.utils import timezone


def same_archive_state(alarm, measurement) -> bool:
    """Whether `measurement` may prolong `alarm`: both archived or both not."""
    own = getattr(alarm, "measurement", None)
    if own is None or measurement is None:
        return True
    return bool(own.archived) == bool(measurement.archived)


def _moment(value):
    """A max_values "ts" (ISO-8601 or datetime) as a naive datetime - None if unreadable."""
    if isinstance(value, str):
        try:
            value = datetime.datetime.fromisoformat(value)
        except ValueError:
            return None
    if not isinstance(value, datetime.datetime):
        return None
    return timezone.make_naive(value) if timezone.is_aware(value) else value


def _runs(rows):
    """[(pk, last_fetched, archived)] in time order -> the stretches of equal
    `archived`: [[row, ...], ...]."""
    runs = []
    for row in rows:
        if runs and runs[-1][-1][2] == row[2]:
            runs[-1].append(row)
        else:
            runs.append([row])
    return runs


def _over_threshold_pairs(db: str, alarm, measurement_ids) -> list:
    """The over-threshold sensors of these measurements (highest value each),
    as the evaluation records them (sensor_max_values)."""
    from progeo.helper.alarm_thresholds import (
        evaluate_sensor_thresholds,
        load_sensor_thresholds,
    )
    from progeo.helper.sensor_mapping import load_maps
    from progeo.v1.creator import merge_sensor_max_values
    from progeo.v1.models import ProgeoMeasurement

    device = alarm.measurement.device
    location = device.location if device else None
    if device is None or location is None:
        return []
    device.set_sensor_map(load_maps(db, [(device.pk, device.first_sensor_order)])[device.pk])
    thresholds = load_sensor_thresholds(db, [location.pk]).get(location.pk, {})
    pairs = []
    for measurement in ProgeoMeasurement.objects.using(db).filter(pk__in=measurement_ids).iterator():
        measurement.device = device
        over = evaluate_sensor_thresholds(measurement, location.alarm_threshold, thresholds)
        pairs = merge_sensor_max_values(pairs, [
            {"sensor_id": device.sensor_order_of(idx, measurement.last_fetched), "max_value": float(value)}
            for idx, value in over
        ])
    return pairs


def _peak(max_values, sensor_max_values):
    """(max_value, sensor_id) of a stretch: its history's peak, else its sensors'."""
    best = None
    for entry in max_values:
        if isinstance(entry.get("value"), (int, float)) and (best is None or entry["value"] > best[0]):
            best = (float(entry["value"]), entry.get("sensor_id"))
    for entry in sensor_max_values:
        if best is None and isinstance(entry.get("max_value"), (int, float)):
            best = (float(entry["max_value"]), entry.get("sensor_id"))
    return best or (None, None)


def split_alarm(alarm, db: str) -> list:
    """Split one alarm at the changes between archived and real measurements
    of its window (module doc). Returns the alarms created (empty: nothing
    to split; a single stretch only moves the trigger measurement to it)."""
    from progeo.v1.creator import _alarm_start
    from progeo.v1.models import ProgeoAlarm, ProgeoMeasurement

    device_id = alarm.measurement.device_id if alarm.measurement_id else None
    start = _alarm_start(alarm)
    if device_id is None or start is None:
        return []
    end = alarm.normalized_at or timezone.now()
    rows = list(
        ProgeoMeasurement.objects.using(db)
        .filter(device_id=device_id, last_fetched__gte=start, last_fetched__lte=end)
        .order_by("last_fetched", "pk")
        .values_list("pk", "last_fetched", "archived")
    )
    runs = _runs(rows)
    if not runs:
        return []
    if len(runs) == 1:
        first_pk, _at, archived = runs[0][0]
        if bool(alarm.measurement.archived) != bool(archived):
            # Triggered just before its window's data (an older measurement):
            # judged by the data it ran on.
            alarm.measurement_id = first_pk
            alarm.save(using=db, update_fields=["measurement"])
        return []

    history = [(_moment(entry.get("ts")), entry) for entry in (alarm.max_values or [])]
    created = []
    original_status = alarm.status
    original_end = alarm.normalized_at
    original_still = alarm.still_active_at
    for index, run in enumerate(runs):
        first_at, last_at = run[0][1], run[-1][1]
        next_at = runs[index + 1][0][1] if index + 1 < len(runs) else None
        last = next_at is None
        # Each entry to the stretch it was recorded in (unreadable ones: the first).
        entries = [
            entry for moment, entry in history
            if (moment is None and index == 0)
            or (moment is not None and (index == 0 or moment >= first_at) and (last or moment < next_at))
        ]
        pairs = _over_threshold_pairs(db, alarm, [row[0] for row in run]) or list(alarm.sensor_max_values or [])
        max_value, sensor_id = _peak(entries, pairs)

        piece = alarm if index == 0 else ProgeoAlarm(
            threshold=alarm.threshold,
            evaluated_at=alarm.evaluated_at,
            evaluated_by_id=alarm.evaluated_by_id,
        )
        piece.measurement_id = run[0][0]
        piece.triggered_at = alarm.triggered_at if index == 0 else first_at
        piece.max_values = entries
        piece.sensor_max_values = pairs
        piece.max_value = max_value if max_value is not None else alarm.max_value
        piece.sensor_id = sensor_id if sensor_id is not None else alarm.sensor_id
        if last:
            piece.still_active_at = max(moment for moment in (original_still, last_at) if moment is not None)
            piece.normalized_at = original_end
            piece.status = original_status
        else:
            piece.still_active_at = last_at
            piece.normalized_at = last_at
            piece.status = (
                ProgeoAlarm.Status.GELOEST if original_status == ProgeoAlarm.Status.NEU else original_status
            )
        if index == 0:
            piece.save(using=db, update_fields=[
                "measurement", "triggered_at", "max_values", "sensor_max_values", "max_value",
                "sensor_id", "still_active_at", "normalized_at", "status",
            ])
        else:
            piece.save(using=db)
            created.append(piece)
    return created


def split_alarms_at_archive(db: str, device_ids, since=None, until=None) -> int:
    """Split the alarms of `device_ids` whose window overlaps [since, until]
    (None: open) - after (un)archiving measurements of that span. Returns
    the number of alarms created."""
    from django.db import transaction
    from django.db.models import Q

    from progeo.v1.models import ProgeoAlarm

    alarms = ProgeoAlarm.objects.using(db).filter(measurement__device_id__in=list(device_ids))
    if since is not None:
        alarms = alarms.filter(Q(normalized_at__isnull=True) | Q(normalized_at__gte=since))
    if until is not None:
        alarms = alarms.filter(Q(triggered_at__isnull=True) | Q(triggered_at__lte=until))
    created = 0
    with transaction.atomic(using=db):
        for alarm in alarms.select_related("measurement__device__location").order_by("pk"):
            created += len(split_alarm(alarm, db))
    return created
