"""run_scan(): one search run of the detector over the devices of a project -
load each device's series, detect, save (store.py). The scan row records the
parameters, the status and the counts.

Load (rules-4):
- Memory: a device's history is read and detected month by month
  (pipeline.scan_windows: each month with its lead and post days; an event
  seen from both sides of a boundary is kept once, pipeline.dedupe), the
  rows of a window as float32 arrays (store.SeriesWindows: the rows the
  windows share are read once, by binary COPY) - the peak memory no longer
  grows with the length of the history. The windows are
  calendar months whatever the scan's start: a month gives the same events
  in an incremental scan as in a full one.
- Speed: the windows go through a pipeline (_pipelined) - one thread reads
  the rows (and grids them, pipeline.d_grid), one prepares them (the
  corrupt-data flags, pipeline.prepare), this one detects; so a scan uses up to three threads
  (about two cores' worth: the database waits and numpy releases the GIL).
- Incremental: without a start a device is scanned from the end of the last
  successful scan that covered it (stats "device_to"), minus chunk_post_days
  - the events of those last days are judged again with the data come since.
  `full` scans the whole history; so does a device whose last scan ran
  another DETECTOR_VERSION (its old events are scored anew).
- Outdoor climate: read from Open-Meteo (helper/outdoor_climate.py) only
  around the events found - [onset - 3 days, onset + 7 days], the window of
  the climate features, merged per location - after the detection; then the
  climate features are added (pipeline.add_climate). Stored; a dry run never
  asks Open-Meteo, it uses the stored rows only. Without an API key
  (settings.OPEN_METEO_API_KEY) nothing is asked at all.
- Throttling: `pause` seconds between the devices (the command's --pause,
  also between the projects of --all). Regular runs belong on a dedicated
  celery queue with concurrency 1 (e.g. a worker started with
  `-Q measure_events -c 1`), so a scan never competes with the measurement
  intake - no beat entry is set up for it."""

import re
import time
from collections import deque
from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta

import numpy as np
from django.db import DEFAULT_DB_ALIAS, connections
from django.db.models import Q
from django.utils import timezone

from progeo.helper.basics import ilog, wlog
from progeo.helper.outdoor_climate import (
    OutdoorClimateError,
    day_runs,
    ensure_outdoor_climate,
)
from progeo.helper.project_dbs import release_connection
from progeo.v1.models import ProgeoDevice, ProgeoLocation, ProgeoMeasureEventScan, ProgeoMeasurePoint, ProgeoRainEvent

from .params import CLASSES, DEFAULT_PARAMS, DETECTOR_VERSION, floor_for_pulldown
from .pipeline import add_climate, d_grid, dedupe, detect, join_corrupt, prepare, scan_windows
from .store import (
    TAG,
    SeriesWindows,
    data_span,
    events_db,
    is_pair_device,
    load_climate,
    load_device_climate,
    save_events,
)

SAVE_STATS = ("created", "updated", "deleted", "kept_reviewed", "matched_manual")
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


def noise_floor_of(device, params: dict) -> float:
    """The device's noise floor (rules-5): params noise_floor at 100 kOhm, for another pulldown
    params.floor_for_pulldown (square root, at least noise_floor_min); pulldown off: the 100 kOhm one."""
    from progeo.helper.device_provisioning import _PULLDOWN_OHM  # pull_resistance code -> ohm

    return floor_for_pulldown(_PULLDOWN_OHM.get(device.pull_resistance), float(params["noise_floor"]),
                              float(params["noise_floor_min"]))


# A point the Auto-Repair placed on a measuring line is named "<MPLE>-<POS>" (auto_repair.mark_name).
MPLE_NAME = re.compile(r"^\s*(\d+)-(\d+)\s*$")


def line_of(name: str | None) -> int | None:
    """The measuring line (MPLE) of a point named "<MPLE>-<POS>" - else None."""
    match = MPLE_NAME.match(name or "")
    return int(match.group(1)) if match else None


def _device_points(db: str, device) -> dict:
    """{sensor_order: (own, plan id, nx, ny, nx_end, ny_end, name)} of the device's measure
    points - the location's points, the device's own (device set) before those of no device
    (most points: the location's only device), the first of a number."""
    points = {}
    if not device.location_id:
        return points
    for point in (ProgeoMeasurePoint.objects.using(db)
                  .filter(Q(device_id=device.pk) | Q(device_id__isnull=True), location_id=device.location_id)
                  .order_by("pk").only("device_id", "lageplan_id", "sensor_order", "nx", "ny", "nx_end", "ny_end",
                                       "name")):
        own = point.device_id == device.pk
        known = points.get(point.sensor_order)
        if known is not None and (known[0] or not own):
            continue
        points[point.sensor_order] = (own, point.lageplan_id, point.nx, point.ny, point.nx_end, point.ny_end,
                                      point.name)
    return points


@dataclass
class PlanPoint:
    x: float
    y: float
    # A dm band's end (None: a point sensor).
    x_end: float | None
    y_end: float | None
    name: str | None

    @property
    def middle(self) -> tuple[float, float]:
        if self.x_end is None or self.y_end is None:
            return self.x, self.y
        return (self.x + self.x_end) / 2, (self.y + self.y_end) / 2


@dataclass
class PlanLayout:
    """The device's measure points on one plan - the one holding most of them (another plan's
    coordinates don't compare). x/y are image pixels (the plan's alignment, plan_meters.plan_pixel:
    true to scale), or nx/ny as they are when the image is unknown (scaled False: the plan's
    aspect may be off). meters_per_pixel: the plan's calibration (None: not calibrated)."""
    points: dict  # sensor_order -> PlanPoint
    names: dict  # sensor_order -> name, every plan
    scaled: bool
    meters_per_pixel: float | None


def plan_layout(db: str, device) -> PlanLayout:
    """The device's measure points (_device_points) on its plan - PlanLayout."""
    from progeo.helper.cad_import import main_lageplan
    from progeo.helper.plan_meters import image_size, is_calibrated, plan_pixel
    from progeo.v1.models import ProgeoLageplan

    raw = _device_points(db, device)
    names = {order: point[6] for order, point in raw.items() if point[6]}
    if not raw:
        return PlanLayout({}, names, False, None)
    main = None
    if any(point[1] is None for point in raw.values()):
        main = main_lageplan(device.location, db)
    plan_of = {order: point[1] if point[1] is not None else (main.pk if main else None)
               for order, point in raw.items()}
    counts = {}
    for plan_id in plan_of.values():
        counts[plan_id] = counts.get(plan_id, 0) + 1
    chosen = max(counts, key=lambda plan_id: (counts[plan_id], plan_id is not None, plan_id or 0))
    plan = ProgeoLageplan.objects.using(db).filter(pk=chosen).first() if chosen is not None else None
    size = image_size(plan) if plan is not None else None

    def place(nx, ny):
        return plan_pixel(nx, ny, plan, *size) if size else (nx, ny)

    points = {}
    for order, (_, _, nx, ny, nx_end, ny_end, name) in raw.items():
        if plan_of[order] != chosen or nx is None or ny is None:
            continue
        x, y = place(nx, ny)
        x_end = y_end = None
        if nx_end is not None and ny_end is not None:
            x_end, y_end = place(nx_end, ny_end)
        points[order] = PlanPoint(float(x), float(y), x_end, y_end, name)
    calibrated = size is not None and is_calibrated(plan)
    return PlanLayout(points, names, size is not None, float(plan.meters_per_pixel) if calibrated else None)


def layout_of(db: str, device, sensors: int) -> tuple[np.ndarray, np.ndarray]:
    """(positions, lines) of the device's sensors in pair-index order. positions (sensors x 2):
    the point's place on its plan (plan_layout; a dm band: its middle), NaN where a pair has no
    sensor or its sensor no point there. lines: the measuring line (MPLE) of the point's name,
    -1 where unknown."""
    positions = np.full((sensors, 2), np.nan)
    lines = np.full(sensors, -1, dtype=np.int64)
    layout = plan_layout(db, device)
    if not layout.names and not layout.points:
        return positions, lines
    for index in range(sensors):
        order = device.sensor_order_of(index)
        line = line_of(layout.names.get(order))
        if line is not None:
            lines[index] = line
        point = layout.points.get(order)
        if point is not None:
            positions[index] = point.middle
    return positions, lines


def positions_of(db: str, device, sensors: int) -> np.ndarray:
    """The positions of layout_of."""
    return layout_of(db, device, sensors)[0]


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
    dry run neither writes nor asks Open-Meteo - it uses the rows already
    stored (store.load_climate). A location Open-Meteo
    failed for is logged and left without outdoor data for the rest of the
    scan (its devices are still scanned)."""

    def __init__(self, db: str, dry_run: bool):
        self.db, self.dry_run = db, dry_run
        self.locations = {}  # location id -> location (from "default")
        self.covered = {}  # location id -> days made sure of
        self.failed = set()
        self.rows = 0

    def prepare(self, device, days: set[date]) -> None:
        """Make sure of the outdoor climate of the device's location on `days`
        (event_days: only around the events) - each run of close days
        (outdoor_climate.day_runs) is one range. A dry run asks nothing."""
        location_id = device.location_id
        if self.dry_run or location_id is None or not days or location_id in self.failed:
            return
        if location_id not in self.locations:
            self.locations[location_id] = ProgeoLocation.objects.using(DEFAULT_DB_ALIAS) \
                .only("pk", "latitude", "longitude").filter(pk=location_id).first()
        location = self.locations[location_id]
        covered = self.covered.setdefault(location_id, set())
        if location is None or days <= covered:
            return
        try:
            for first, last in day_runs(sorted(days - covered)):
                self.rows += ensure_outdoor_climate(self.db, location, first, last)
        except OutdoorClimateError as error:
            wlog(f"location {location_id}: no outdoor climate ({error}) - scanned without it", tag=TAG)
            self.failed.add(location_id)
            return
        covered.update(days)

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


@dataclass
class WindowInput:
    """A window's rows (store.SeriesWindows) and what detect() computes from them first
    (pipeline.prepare: the D grid and the corrupt-data flags; None without rows)."""

    ts: np.ndarray
    ep: np.ndarray
    wp: np.ndarray
    grid: object = None
    quality: object = None


def _pipelined(db: str, windows: list, stages: tuple) -> Iterator[tuple]:
    """(window, result) of each of `windows`, result = the `stages` applied in turn (the first
    gets the window, each next the result before) - a pipeline: every stage runs in a worker
    thread of its own on the next windows while the caller detects on the current one (scan:
    reading the rows | preparing them, pipeline.prepare | detecting). Postgres sends the rows
    meanwhile and numpy mostly works without the GIL - reading and preparing were 2/3 of a
    scan. Each stage keeps the order of the windows, at most len(stages) windows are ahead of
    the caller (memory). The workers' connections are closed at the end. In this thread one
    after the other with a single window, or inside a transaction (the tests: their rows exist
    only in its connection, as project_dbs.map_databases)."""
    windows = list(windows)
    if len(windows) < 2 or connections[db].in_atomic_block:
        for window in windows:
            result = window
            for stage in stages:
                result = stage(result)
            yield window, result
        return
    pools = [ThreadPoolExecutor(max_workers=1, thread_name_prefix=f"measure-events-{number}")
             for number in range(len(stages))]

    def submit(window):
        """The futures of the window's stages - the last one's holds the result."""
        futures = [pools[0].submit(stages[0], window)]
        for pool, stage in zip(pools[1:], stages[1:], strict=True):
            futures.append(pool.submit(lambda before, stage=stage: stage(before.result()), futures[-1]))
        return futures

    pending = deque()
    try:
        for window in windows[:len(stages)]:
            pending.append(submit(window))
        for number, window in enumerate(windows):
            ready = pending.popleft()[-1].result()
            if number + len(stages) < len(windows):
                pending.append(submit(windows[number + len(stages)]))
            yield window, ready
            del ready
    finally:
        # an error or the caller stopping: what has not started yet is dropped, what runs is waited for
        for futures in pending:
            for future in reversed(futures):
                future.cancel()
        for pool in pools:
            pool.submit(connections.close_all).result()  # the worker thread's connections only
            pool.shutdown()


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
    floor = noise_floor_of(device, params)
    positions = lines = None  # read once per device (wider if a later window measures more pairs)
    events = []
    series = SeriesWindows(db, device, include_archived)  # the windows overlap: each row read once

    # the stages about equally long: the grid with the reading, the corrupt-data flags apart
    def read(window):
        rows = WindowInput(*series.load(window.load_from, window.load_to))
        if len(rows.ts):
            rows.grid = d_grid(rows.ts, rows.ep, rows.wp, params)
        return rows

    def prepared(rows):
        if len(rows.ts):
            rows.grid, rows.quality = prepare(rows.ts, rows.ep, rows.wp, params, floor, device.sensor_count,
                                              grid=rows.grid)
        return rows

    for window, rows in _pipelined(db, scan_windows(first, last, params), (read, prepared)):
        ts, ep, wp = rows.ts, rows.ep, rows.wp
        if not len(ts):
            continue
        if positions is None or len(positions) < ep.shape[1]:
            positions, lines = layout_of(db, device, max(ep.shape[1], int(device.sensor_count or 0)))
        # rules-6: a corrupt stretch going on at the core's start (or the period's) starts there -
        # each window reports its part, join_corrupt joins them
        clip = window.core_from if start is None else max(window.core_from, start)
        found = detect(ts, ep, wp, params=params, rain_starts=rain, positions=positions[:ep.shape[1]],
                       noise_floor=floor, pairs=device.sensor_count, clip_from=clip,
                       lines=lines[:ep.shape[1]], grid=rows.grid, quality=rows.quality)
        # Events just across the core's edges too: dedupe keeps one of those seen by both windows.
        found = [event for event in found
                 if window.holds(event.onset_at, params) and _in_period(event.onset_at, start, end)]
        found = dedupe(events, join_corrupt(events, found, params), params)
        if found:
            # The climate only now, only around the events: Open-Meteo is asked for those days.
            outdoor.prepare(device, event_days(found, params))
            climate_ts, temp, rh, dew = load_climate(db, device, window.load_from, window.load_to)
            device_ts, _, _, device_dew = load_device_climate(db, device, window.load_from, window.load_to,
                                                              include_archived=include_archived)
            add_climate(found, ts, ep, wp, params, temp=temp, rh=rh, climate_ts=climate_ts, dew=dew,
                        device_climate=(device_ts, device_dew), grid=rows.grid)
        events += found
        del rows, ts, ep, wp  # before the window after the next is read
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
    Open-Meteo and stored - none in a dry run or without an API key). Climate: the outdoor one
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
            scan = _create_scan(db, project_id, device_id, start, end, params, user)
        tally = _ScanTally()
        outdoor = OutdoorClimate(db, dry_run)
        pair_devices = [device for device in devices if is_pair_device(device)]
        tally.skipped += len(devices) - len(pair_devices)
        for number, device in enumerate(pair_devices):
            if pause and number:
                time.sleep(pause)
            device_start = start
            if start is None and not full:
                device_start = incremental_start(db, project_id, device, params)
                tally.incremental[device.pk] = device_start
            detected, device_span = scan_device(db, device, device_start, end, params, include_archived, outdoor)
            if device_span is None:
                tally.skipped += 1
                continue
            in_period = tally.add_device(device, detected, device_span, device_start, end)
            if progress is not None:
                progress(device, in_period, device_span)
            if scan is not None:
                tally.add_saved(save_events(db, scan, device, detected, device_start, end))

        result = tally.result(scan, round(time.monotonic() - began, 1), outdoor.stats())
        if scan is not None:
            _finish_scan(scan, result, tally, start, end)
        ilog(f"project {project_id}: {tally.scanned} devices, {sum(tally.counts.values())} events"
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


def _create_scan(db, project_id, device_id, start, end, params, user):
    """The scan row of run_scan, running."""
    if user is not None:
        from progeo.helper.project_db_signals import ensure_users_in

        # A user created moments ago is not mirrored into the project database yet.
        ensure_users_in(db, [user.pk])
    return ProgeoMeasureEventScan.objects.using(db).create(
        project_id=project_id, device_id=device_id, period_from=start, period_to=end,
        detector_version=DETECTOR_VERSION, params=params, status=ProgeoMeasureEventScan.Status.RUNNING,
        created_by_id=getattr(user, "pk", None),
    )


@dataclass
class _ScanTally:
    """What run_scan counts over the devices."""

    counts: dict = field(default_factory=lambda: dict.fromkeys(CLASSES, 0))  # events in the period per class
    saved: dict = field(default_factory=lambda: dict.fromkeys(SAVE_STATS, 0))  # save_events' stats summed
    scanned: int = 0
    skipped: int = 0
    span: dict = field(default_factory=lambda: {"from": None, "to": None})
    device_from: dict = field(default_factory=dict)  # str(device pk) -> iso start (None: its first data)
    device_to: dict = field(default_factory=dict)  # str(device pk) -> iso end of the data read
    incremental: dict = field(default_factory=dict)  # device pk -> incremental start

    def add_device(self, device, detected, device_span, device_start, end):
        """Count a scanned device; returns its `detected` events with onset in the period."""
        _widen(self.span, device_span["from"], device_span["to"])
        self.device_from[str(device.pk)] = _iso(device_start)  # None: from the device's first data on
        self.device_to[str(device.pk)] = _iso(device_span["to"])
        in_period = [event for event in detected if _in_period(event.onset_at, device_start, end)]
        for event in in_period:
            self.counts[event.predicted] += 1
        self.scanned += 1
        return in_period

    def add_saved(self, stats):
        for key, value in stats.items():
            self.saved[key] += value

    def result(self, scan, seconds, outdoor_stats):
        """run_scan's result."""
        return {"scan_id": scan.pk if scan else None, "devices": self.scanned, "skipped": self.skipped,
                "events": self.counts, "seconds": seconds, "span": self.span,
                "outdoor_climate": outdoor_stats, "incremental": self.incremental}


def _finish_scan(scan, result, tally, start, end):
    """The scan row done: its period (the overall span where open) and stats."""
    span, incremental = tally.span, tally.incremental
    if start is None:
        scan.period_from = span["from"]
    if end is None:
        scan.period_to = span["to"]
    scan.status = ProgeoMeasureEventScan.Status.DONE
    scan.stats = {**{key: value for key, value in result.items() if key not in ("scan_id", "span", "incremental")},
                  "span": {"from": _iso(span["from"]), "to": _iso(span["to"])}, "saved": tally.saved,
                  "device_from": tally.device_from, "device_to": tally.device_to,
                  # without --from/--to the coverage is gapless: the next incremental scan goes on here
                  "chain": start is None and end is None,
                  "incremental": {str(pk): _iso(value) for pk, value in incremental.items()}}
    scan.finished_at = timezone.now()
    scan.save(update_fields=["status", "stats", "finished_at", "period_from", "period_to"])
