"""run_scan(): one search run of the detector over the devices of a project -
load each device's series, detect, save (store.py). The scan row records the
parameters, the status and the counts. Before a location's first device the
outdoor climate it is missing for the devices' period is read from
Open-Meteo (helper/outdoor_climate.py) - stored, or in a dry run kept in
memory only."""

import time
from collections.abc import Callable
from datetime import datetime, timedelta

import numpy as np
from django.db import DEFAULT_DB_ALIAS
from django.utils import timezone

from progeo.helper.basics import ilog, wlog
from progeo.helper.outdoor_climate import OutdoorClimateError, ensure_outdoor_climate, missing_outdoor_climate
from progeo.helper.project_dbs import release_connection
from progeo.v1.models import ProgeoDevice, ProgeoLocation, ProgeoMeasureEventScan, ProgeoMeasurePoint, ProgeoRainEvent

from .params import CLASSES, DEFAULT_PARAMS, DETECTOR_VERSION
from .pipeline import detect
from .store import TAG, events_db, is_pair_device, load_climate, load_device_climate, load_device_series, save_events

SAVE_STATS = ("created", "updated", "deleted", "kept_reviewed")


class ScanError(ValueError):
    """Unknown project or device - nothing was scanned."""


def _naive(value):
    return timezone.make_naive(value) if timezone.is_aware(value) else value


def _in_period(at, start, end):
    return (start is None or at >= start) and (end is None or at <= end)


def _span_of(ts: np.ndarray, start: datetime | None) -> tuple[datetime | None, datetime | None]:
    """First and last time of the series inside the requested window - the
    baseline lead before `start` left out (the end is cut at loading)."""
    if start is not None:
        ts = ts[ts >= np.datetime64(start, "us")]
    if not len(ts):
        return None, None
    return ts[0].astype("datetime64[us]").item(), ts[-1].astype("datetime64[us]").item()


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

    def prepare(self, device, ts: np.ndarray) -> list[dict] | None:
        """Make sure of the outdoor climate of the device's location over the
        days of `ts`; returns the dry run's rows for load_climate(extra=)."""
        location_id = device.location_id
        if location_id is None or not len(ts) or location_id in self.failed:
            return self.fetched.get(location_id)
        if location_id not in self.locations:
            self.locations[location_id] = ProgeoLocation.objects.using(DEFAULT_DB_ALIAS) \
                .only("pk", "latitude", "longitude").filter(pk=location_id).first()
        location = self.locations[location_id]
        first, last = ts[0].astype("datetime64[D]").item(), ts[-1].astype("datetime64[D]").item()
        covered = self.covered.setdefault(location_id, set())
        days = {first + timedelta(days=n) for n in range((last - first).days + 1)}
        if location is None or days <= covered:
            return self.fetched.get(location_id)
        todo = sorted(days - covered)
        try:
            if self.dry_run:
                rows = missing_outdoor_climate(self.db, location, todo[0], todo[-1])
                self.fetched.setdefault(location_id, []).extend(rows)
                self.rows += len(rows)
            else:
                self.rows += ensure_outdoor_climate(self.db, location, todo[0], todo[-1])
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


def run_scan(project_id: int, device_id: int | None = None, start: datetime | None = None,
             end: datetime | None = None, include_archived: bool = False, dry_run: bool = False,
             user=None, progress: Callable | None = None) -> dict:
    """Detect and save the events of the project's pair devices (or of one) in
    [start, end] (None: open), one device after the other. dry_run: nothing
    is written (scan_id None). progress(device, events, span): called per scanned
    device with its detected events in the period and its data span
    ({"from", "to"}: first/last last_fetched loaded inside the period).
    Returns {"scan_id", "devices", "skipped", "events": {class: n}, "seconds",
    "span": {"from", "to"}, "outdoor_climate": {"locations", "rows", "failed",
    "stored"}} (span: datetimes, the overall span of the project;
    outdoor_climate: hours read from Open-Meteo - stored, or in a dry run
    only used). Climate: the outdoor one (Open-Meteo) as main source, the
    device's own sensor as second (store.load_climate / load_device_climate).
    Without start/end the scan row stores that span as its period."""
    began = time.monotonic()
    db = events_db(project_id)
    params = dict(DEFAULT_PARAMS)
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
        outdoor = OutdoorClimate(db, dry_run)
        for device in devices:
            if not is_pair_device(device):
                skipped += 1
                continue
            ts, ep, wp = load_device_series(db, device, start, end, include_archived=include_archived)
            first, last = _span_of(ts, start)
            if first is None:
                skipped += 1
                continue
            _widen(span, first, last)
            extra = outdoor.prepare(device, ts)
            climate_ts, temp, rh, dew = load_climate(db, device, start, end, extra=extra)
            device_ts, _, _, device_dew = load_device_climate(db, device, start, end,
                                                              include_archived=include_archived)
            detected = detect(ts, ep, wp, params=params, rain_starts=rain_starts_of(db, device),
                              positions=positions_of(db, device, ep.shape[1]),
                              temp=temp, rh=rh, climate_ts=climate_ts, dew=dew,
                              device_climate=(device_ts, device_dew))
            in_period = [event for event in detected if _in_period(event.onset_at, start, end)]
            for event in in_period:
                counts[event.predicted] += 1
            scanned += 1
            if progress is not None:
                progress(device, in_period, {"from": first, "to": last})
            if scan is not None:
                for key, value in save_events(db, scan, device, detected, start, end).items():
                    saved[key] += value

        result = {"scan_id": scan.pk if scan else None, "devices": scanned, "skipped": skipped,
                  "events": counts, "seconds": round(time.monotonic() - began, 1), "span": span,
                  "outdoor_climate": outdoor.stats()}
        if scan is not None:
            if start is None:
                scan.period_from = span["from"]
            if end is None:
                scan.period_to = span["to"]
            scan.status = ProgeoMeasureEventScan.Status.DONE
            scan.stats = {**{key: value for key, value in result.items() if key not in ("scan_id", "span")},
                          "span": {"from": _iso(span["from"]), "to": _iso(span["to"])}, "saved": saved}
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
