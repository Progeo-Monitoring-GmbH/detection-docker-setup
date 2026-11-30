"""run_scan(): one search run of the detector over the devices of a project -
load each device's series, detect, save (store.py). The scan row records the
parameters, the status and the counts.

Load (rules-4):
- Memory: a device's history is read and detected month by month
  (pipeline.scan_windows: each month with its lead and post days; an event
  seen from both sides of a boundary is kept once, pipeline.dedupe), the
  rows of a window as float32 arrays (store.load_device_series) - the peak
  memory no longer grows with the length of the history. The windows are
  calendar months whatever the scan's start: a month gives the same events
  in an incremental scan as in a full one.
- Incremental: without a start a device is scanned from the end of the last
  successful scan that covered it (stats "device_to"), minus chunk_post_days
  - the events of those last days are judged again with the data come since.
  `full` scans the whole history; so does a device whose last scan ran
  another DETECTOR_VERSION (its old events are scored anew).
- Outdoor climate: read from Open-Meteo (helper/outdoor_climate.py) only
  around the events found - [onset - 3 days, onset + 7 days], the window of
  the climate features, merged per location - after the detection; then the
  climate features are added (pipeline.add_climate). Stored, or in a dry run
  kept in memory only.
- Throttling: `pause` seconds between the devices (the command's --pause,
  also between the projects of --all). Regular runs belong on a dedicated
  celery queue with concurrency 1 (e.g. a worker started with
  `-Q measure_events -c 1`), so a scan never competes with the measurement
  intake - no beat entry is set up for it."""

import time
from collections.abc import Callable
from datetime import date, datetime, timedelta

import numpy as np
from django.db import DEFAULT_DB_ALIAS
from django.db.models import Q
from django.utils import timezone

from progeo.helper.basics import ilog, wlog
from progeo.helper.outdoor_climate import (
    OutdoorClimateError,
    day_runs,
    ensure_outdoor_climate,
    missing_outdoor_climate,
)
from progeo.helper.project_dbs import release_connection
from progeo.v1.models import ProgeoDevice, ProgeoLocation, ProgeoMeasureEventScan, ProgeoMeasurePoint, ProgeoRainEvent

from .params import CLASSES, DEFAULT_PARAMS, DETECTOR_VERSION, floor_for_pulldown
from .pipeline import add_climate, dedupe, detect, scan_windows
from .store import (
    TAG,
    data_span,
    events_db,
    is_pair_device,
    load_climate,
    load_device_climate,
    load_device_series,
    save_events,
)

SAVE_STATS = ("created", "updated", "deleted", "kept_reviewed")
# Done scans looked at for a device's incremental start (the newest that covered it wins).
RECENT_SCANS = 50


class ScanError(ValueError):
    """Unknown project or device - nothing was scanned."""


def _naive(value):
    return timezone.make_naive(value) if timezone.is_aware(value) else value


def _in_period(at, start, end):
    return (start is None or at >= start) and (end is None or at <= end)


def _widen(span: dict, first: datetime | None, last: datetime | None) -> None:
    if first is not None and (span["from"] is None or first < span["from"]):
        span["from"] = first
    if last is not None and (span["to"] is None or last > span["to"]):
        span["to"] = last


def _iso(value: datetime | None) -> str | None:
    return value.isoformat() if value else None


def rain_starts_of(db: str, device) -> list[datetime]:
    """Starts of the rain events at the device's location (naive)."""
    if device.location_id is None:
        return []
    starts = ProgeoRainEvent.objects.using(db).filter(location_id=device.location_id) \
        .order_by("start").values_list("start", flat=True)
    return [_naive(start) for start in starts]


# ProgeoDevice.pull_resistance code -> pulldown in ohm (helper/device_provisioning.py, readingUnit.ts).
PULLDOWN_OHM = {
    ProgeoDevice.Resistance.DEFAULT_100K: 100_000,
    ProgeoDevice.Resistance.RES_10K: 10_000,
    ProgeoDevice.Resistance.RES_1k: 1_000,
    ProgeoDevice.Resistance.RES_100: 100,
}


def noise_floor_of(device, params: dict) -> float:
    """The device's noise floor (rules-5): params noise_floor at 100 kOhm, for another pulldown
    params.floor_for_pulldown (an assumption, see there); pulldown off: the 100 kOhm one."""
    return floor_for_pulldown(PULLDOWN_OHM.get(device.pull_resistance), float(params["noise_floor"]))


def positions_of(db: str, device, sensors: int) -> np.ndarray:
    """x/y of the device's measure points in pair-index order (sensors x 2),
    NaN where a pair has no sensor or its sensor no point."""
    points = {}
    for order, x, y in ProgeoMeasurePoint.objects.using(db).filter(device_id=device.pk) \
            .order_by("pk").values_list("sensor_order", "x", "y"):
        points.setdefault(order, (x, y))
    positions = np.full((sensors, 2), np.nan)
    for index in range(sensors):
        point = points.get(device.sensor_order_of(index))
        if point is not None:
            positions[index] = point
    return positions


def event_days(events, params: dict) -> set[date]:
    """The days of the climate windows of `events`: [onset - window_before_cells,
    onset + window_after_cells] (3 days before to 7 days after)."""
    step = timedelta(minutes=params["step_min"])
    before, after = params["window_before_cells"] * step, params["window_after_cells"] * step
    days = set()
    for event in events:
        first, last = (event.onset_at - before).date(), (event.onset_at + after).date()
        days.update(first + timedelta(days=n) for n in range((last - first).days + 1))
    return days


class OutdoorClimate:
    """The outdoor climate of the scanned locations: per location the days
    already made sure of in this scan, so each is read at most once. A
    dry run writes nothing - it fetches the missing hours into memory only
    and hands them to store.load_climate (`extra`). A location Open-Meteo
    failed for is logged and left without outdoor data for the rest of the
    scan (its devices are still scanned)."""

    def __init__(self, db: str, dry_run: bool):
        self.db, self.dry_run = db, dry_run
        self.locations = {}  # location id -> location (from "default")
        self.covered = {}  # location id -> days made sure of
        self.fetched = {}  # location id -> rows (dry run)
        self.failed = set()
        self.rows = 0

    def prepare(self, device, days: set[date]) -> list[dict] | None:
        """Make sure of the outdoor climate of the device's location on `days`
        (event_days: only around the events) - each run of close days
        (outdoor_climate.day_runs) is one range; returns the dry run's rows
        for load_climate(extra=)."""
        location_id = device.location_id
        if location_id is None or not days or location_id in self.failed:
            return self.fetched.get(location_id)
        if location_id not in self.locations:
            self.locations[location_id] = ProgeoLocation.objects.using(DEFAULT_DB_ALIAS) \
                .only("pk", "latitude", "longitude").filter(pk=location_id).first()
        location = self.locations[location_id]
        covered = self.covered.setdefault(location_id, set())
        if location is None or days <= covered:
            return self.fetched.get(location_id)
        try:
            for first, last in day_runs(sorted(days - covered)):
                if self.dry_run:
                    rows = missing_outdoor_climate(self.db, location, first, last)
                    self.fetched.setdefault(location_id, []).extend(rows)
                    self.rows += len(rows)
                else:
                    self.rows += ensure_outdoor_climate(self.db, location, first, last)
        except OutdoorClimateError as error:
            wlog(f"location {location_id}: no outdoor climate ({error}) - scanned without it", tag=TAG)
            self.failed.add(location_id)
            return self.fetched.get(location_id)
        covered.update(days)
        return self.fetched.get(location_id)

    def stats(self) -> dict:
        return {"locations": len(self.covered), "rows": self.rows, "failed": sorted(self.failed),
                "stored": not self.dry_run}


def project_devices(db: str, project_id: int, device_id: int | None = None):
    """The devices of the project (by their location) in `db`, one if `device_id`."""
    if not ProgeoLocation.objects.using(DEFAULT_DB_ALIAS).filter(project_id=project_id).exists():
        raise ScanError(f"unknown project {project_id}")
    devices = ProgeoDevice.objects.using(db).filter(location__project_id=project_id).order_by("pk")
    if device_id is not None:
        devices = devices.filter(pk=device_id)
        if not devices.exists():
            raise ScanError(f"device {device_id} is not in project {project_id}")
    return list(devices)


def incremental_start(db: str, project_id: int, device, params: dict | None = None) -> datetime | None:
    """Where a scan of `device` without start begins: the end of the data the
    newest successful scan of the chain covering it read (its stats
    "device_to"), minus chunk_post_days. The chain: the scans without --from
    and --to (full or incremental, stats "chain") - their coverage of a
    device is gapless from its first data on. A scan of an explicit period
    never moves the cursor: after a full scan up to June and one from
    October on, the next incremental scan goes on from June. None - the
    whole history - without such a scan, or when that scan ran another
    DETECTOR_VERSION (its events are scored anew). Dry runs leave no scan
    row; failed and running scans do not count."""
    params = dict(DEFAULT_PARAMS, **(params or {}))
    scans = ProgeoMeasureEventScan.objects.using(db) \
        .filter(project_id=project_id, status=ProgeoMeasureEventScan.Status.DONE, stats__chain=True) \
        .filter(Q(device__isnull=True) | Q(device_id=device.pk)) \
        .order_by("-finished_at", "-pk").only("detector_version", "stats")[:RECENT_SCANS]
    for scan in scans:
        covered = (scan.stats or {}).get("device_to") or {}
        if str(device.pk) not in covered:
            continue  # the device had no data then, or was not in the project yet
        if scan.detector_version != DETECTOR_VERSION:
            return None
        last = covered[str(device.pk)]
        return None if last is None else datetime.fromisoformat(last) - timedelta(days=params["chunk_post_days"])
    return None


def scan_device(db: str, device, start: datetime | None, end: datetime | None, params: dict,
                include_archived: bool, outdoor: OutdoorClimate):
    """(events, span) of one device in [start, end] (None: open): detected
    window by window (pipeline.scan_windows), the events of a window's core
    only, each event once (pipeline.dedupe), with the climate features
    (outdoor climate only around the events). span: {"from", "to"} of the
    data inside the period; events [] and span None without data."""
    first, last = data_span(db, device, start, end, include_archived)
    if first is None:
        return [], None
    rain = rain_starts_of(db, device)
    positions = None  # read once per device (wider if a later window measures more pairs)
    events = []
    for window in scan_windows(first, last, params):
        ts, ep, wp = load_device_series(db, device, window.load_from, window.load_to,
                                        include_archived=include_archived, lead_days=0)
        if not len(ts):
            continue
        if positions is None or len(positions) < ep.shape[1]:
            positions = positions_of(db, device, max(ep.shape[1], int(device.sensor_count or 0)))
        found = detect(ts, ep, wp, params=params, rain_starts=rain, positions=positions[:ep.shape[1]],
                       noise_floor=noise_floor_of(device, params))
        # Events just across the core's edges too: dedupe keeps one of those seen by both windows.
        found = dedupe(events, [event for event in found
                                if window.holds(event.onset_at, params) and _in_period(event.onset_at, start, end)],
                       params)
        if found:
            # The climate only now, only around the events: Open-Meteo is asked for those days.
            extra = outdoor.prepare(device, event_days(found, params))
            climate_ts, temp, rh, dew = load_climate(db, device, window.load_from, window.load_to, extra=extra)
            device_ts, _, _, device_dew = load_device_climate(db, device, window.load_from, window.load_to,
                                                              include_archived=include_archived)
            add_climate(found, ts, ep, wp, params, temp=temp, rh=rh, climate_ts=climate_ts, dew=dew,
                        device_climate=(device_ts, device_dew))
        events += found
        del ts, ep, wp  # before the next window is read
    events.sort(key=lambda event: (event.onset_at, event.pair_indices))
    return events, {"from": first, "to": last}


def run_scan(project_id: int, device_id: int | None = None, start: datetime | None = None,
             end: datetime | None = None, include_archived: bool = False, dry_run: bool = False,
             user=None, progress: Callable | None = None, full: bool = False, pause: float = 0.0,
             params: dict | None = None) -> dict:
    """Detect and save the events of the project's pair devices (or of one) in
    [start, end] (None: open), one device after the other. Without `start` a
    device is scanned incrementally (incremental_start) unless `full`.
    dry_run: nothing is written (scan_id None). pause: seconds between the
    devices. params: overrides of DEFAULT_PARAMS (stored in the scan row).
    progress(device, events, span): called per scanned device with its
    detected events in the period and its data span ({"from", "to"}:
    first/last last_fetched loaded inside the period).
    Returns {"scan_id", "devices", "skipped", "events": {class: n}, "seconds",
    "span": {"from", "to"}, "outdoor_climate": {"locations", "rows", "failed",
    "stored"}, "incremental": {device id: start or None}} (span: datetimes,
    the overall span of the project; outdoor_climate: hours read from
    Open-Meteo - stored, or in a dry run only used). Climate: the outdoor one
    (Open-Meteo) as main source, the device's own sensor as second
    (store.load_climate / load_device_climate). The scan row stores per device
    the end of the data read (stats "device_to", for the next incremental
    scan); without start/end it stores the overall span as its period."""
    began = time.monotonic()
    db = events_db(project_id)
    params = dict(DEFAULT_PARAMS, **(params or {}))
    scan = None
    try:
        devices = project_devices(db, project_id, device_id)
        if not dry_run:
            if user is not None:
                from progeo.helper.project_db_signals import ensure_users_in

                # A user created moments ago is not mirrored into the project database yet.
                ensure_users_in(db, [user.pk])
            scan = ProgeoMeasureEventScan.objects.using(db).create(
                project_id=project_id, device_id=device_id, period_from=start, period_to=end,
                detector_version=DETECTOR_VERSION, params=params, status=ProgeoMeasureEventScan.Status.RUNNING,
                created_by_id=getattr(user, "pk", None),
            )
        counts = dict.fromkeys(CLASSES, 0)
        saved = dict.fromkeys(SAVE_STATS, 0)
        scanned = skipped = 0
        span = {"from": None, "to": None}
        device_from, device_to, incremental = {}, {}, {}
        outdoor = OutdoorClimate(db, dry_run)
        pair_devices = [device for device in devices if is_pair_device(device)]
        skipped += len(devices) - len(pair_devices)
        for number, device in enumerate(pair_devices):
            if pause and number:
                time.sleep(pause)
            device_start = start
            if start is None and not full:
                device_start = incremental_start(db, project_id, device, params)
                incremental[device.pk] = device_start
            detected, device_span = scan_device(db, device, device_start, end, params, include_archived, outdoor)
            if device_span is None:
                skipped += 1
                continue
            _widen(span, device_span["from"], device_span["to"])
            device_from[str(device.pk)] = _iso(device_start)  # None: from the device's first data on
            device_to[str(device.pk)] = _iso(device_span["to"])
            in_period = [event for event in detected if _in_period(event.onset_at, device_start, end)]
            for event in in_period:
                counts[event.predicted] += 1
            scanned += 1
            if progress is not None:
                progress(device, in_period, device_span)
            if scan is not None:
                for key, value in save_events(db, scan, device, detected, device_start, end).items():
                    saved[key] += value

        result = {"scan_id": scan.pk if scan else None, "devices": scanned, "skipped": skipped,
                  "events": counts, "seconds": round(time.monotonic() - began, 1), "span": span,
                  "outdoor_climate": outdoor.stats(), "incremental": incremental}
        if scan is not None:
            if start is None:
                scan.period_from = span["from"]
            if end is None:
                scan.period_to = span["to"]
            scan.status = ProgeoMeasureEventScan.Status.DONE
            scan.stats = {**{key: value for key, value in result.items() if key not in ("scan_id", "span", "incremental")},
                          "span": {"from": _iso(span["from"]), "to": _iso(span["to"])}, "saved": saved,
                          "device_from": device_from, "device_to": device_to,
                          # without --from/--to the coverage is gapless: the next incremental scan goes on here
                          "chain": start is None and end is None,
                          "incremental": {str(pk): _iso(value) for pk, value in incremental.items()}}
            scan.finished_at = timezone.now()
            scan.save(update_fields=["status", "stats", "finished_at", "period_from", "period_to"])
        ilog(f"project {project_id}: {scanned} devices, {sum(counts.values())} events"
             f"{' (dry run)' if dry_run else ''} in {result['seconds']}s", tag=TAG)
        return result
    except BaseException:  # also Ctrl+C: the scan is marked failed, then re-raised
        if scan is not None:
            scan.status = ProgeoMeasureEventScan.Status.FAILED
            scan.finished_at = timezone.now()
            scan.save(update_fields=["status", "finished_at"])
        raise
    finally:
        release_connection(db)
