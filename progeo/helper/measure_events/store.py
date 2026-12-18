"""Loading the series of a device, saving detected events and their reviews,
and the index in "default" (ProgeoMeasureEventIndex) - the Django side of
the measure_events detector (the rest of this package is numpy only).

Scans, events and reviews live in the project database `db`; the index
lives in "default". There is no transaction across the two: the project rows
are written first (atomic on `db`), the index after - rebuild_index (command
rebuild_measure_event_index) repairs any drift."""

import io
import math
from collections import Counter
from collections.abc import Iterable
from datetime import datetime, timedelta

import numpy as np
from django.contrib.auth.models import User
from django.db import DEFAULT_DB_ALIAS, connections, router, transaction
from django.db.models import DateTimeField, Exists, F, Func, OuterRef, Q, Value
from django.utils import timezone

from progeo.helper import readiness_qa
from progeo.helper.basics import wlog
from progeo.helper.device_overview import device_model_of
from progeo.helper.project_dbs import (
    existing_project_aliases,
    map_databases,
    project_db_for,
    project_key_from_alias,
    register_project_db,
    release_connection,
    split_enabled,
)
from progeo.helper.times import naive
from progeo.v1.models import (
    EventOrigin,
    ProgeoDevice,
    ProgeoLocation,
    ProgeoMeasureEvent,
    ProgeoMeasureEventIndex,
    ProgeoMeasureEventReview,
    ProgeoMeasurement,
    ProgeoOutdoorClimate,
    ProgeoQA,
)

from . import clean_ratings
from .climate import RH_RANGE, TEMP_RANGE, dew_point, plausible
from .params import DEFAULT_PARAMS, DETECTOR_VERSION
from .pipeline import DetectedEvent, region_event

TAG = "[MEASURE-EVENTS]"
# Period of an event without end, for the matching of a re-run.
OPEN_END = timedelta(days=5)
# Longest review comment (characters).
MAX_COMMENT = 2000

# Updated on an event matched again: all of them while it is unreviewed, only
# the first ones once it is reviewed (frozen: onset, peak, end, sensors keep).
FROZEN_FIELDS = ["features", "scores", "predicted", "magnitude", "complete", "scan", "detector_version", "updated"]
ALL_FIELDS = [*FROZEN_FIELDS, "onset_at", "peak_at", "end_at", "pair_indices", "sensor_orders"]

INDEX_FIELDS = [
    "device_id", "device_label", "location", "onset_at", "sensor_count", "predicted", "predicted_score",
    "magnitude", "complete", "origin", "review_count", "reviewer_ids", "mean_ratings", "updated",
]

# The feature naming the pairs (0-based pair indices, as pair_indices) that founded a detected
# event (their own edge or spike); the event's other pairs were recruited. Pairs, not sensor
# numbers: a merge moves the sensor numbers (shift_event_sensors, project_db_move), never the
# pairs - and a rescan writes the features of a frozen event anew while its sensor_orders stay.
# Missing: not known (events of an older detector run, regions marked by hand).
FOUNDERS_KEY = "founder_pairs"

# A region marked by hand (create_manual_event): its span and its number of sensors.
MANUAL_MIN_SPAN = timedelta(hours=1)
MANUAL_MAX_SPAN = timedelta(days=14)
MANUAL_MAX_SENSORS = 50
# Plausible years of a region (the loads reach a month before it).
MANUAL_FIRST_YEAR, MANUAL_LAST_YEAR = 2000, 2100


# ---------------------------------------------------------------------------- loading

def is_pair_device(device) -> bool:
    """Whether the device measures EP/WP pairs: not a smartex io climate
    sensor, not an IMEI device (resistances only)."""
    return device.type not in (ProgeoDevice.DeviceType.SMARTEX_IO, ProgeoDevice.DeviceType.IMEI)


def _measurements(db, device, start, end, include_archived, lead_days=None):
    """The device's rows from `lead_days` (None: baseline_days) before `start` to `end` (None: open)."""
    rows = ProgeoMeasurement.objects.using(db).filter(device_id=device.pk, last_fetched__isnull=False)
    if not include_archived:
        rows = rows.filter(archived=False)
    if start is not None:
        lead = DEFAULT_PARAMS["baseline_days"] if lead_days is None else lead_days
        rows = rows.filter(last_fetched__gte=start - timedelta(days=lead))
    if end is not None:
        rows = rows.filter(last_fetched__lte=end)
    return rows


# Rows read from the database at a time (server-side cursor) - bounds the memory of a load.
LOAD_CHUNK_ROWS = 2000


def _widened(array, width):
    """`array` (rows x columns, float32) with NaN columns added up to `width`."""
    if array.shape[1] >= width:
        return array
    wider = np.full((array.shape[0], width), np.nan, dtype=np.float32)
    wider[:, :array.shape[1]] = array
    return wider


def load_device_series(db: str, device, start: datetime | None, end: datetime | None,
                       include_archived: bool = False, lead_days: float | None = None,
                       ) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """(ts, ep, wp) of the device's stored EP/WP (without disturbance
    profile), from `lead_days` (None: baseline_days; 0: exactly `start`)
    before `start` to `end` (None: open). ts: N datetime64[us], ep/wp: N x S
    float32 - shorter lists padded with NaN, rows without EP or WP skipped.
    Archived rows only with include_archived.

    Memory: the rows are counted first and written into preallocated float32
    arrays, LOAD_CHUNK_ROWS rows at a time from a server-side cursor - no
    Python list per row is kept (EP/WP are integers: float32 holds them
    exactly). A long history is read in windows by the scan
    (pipeline.scan_windows), not at once - with SeriesWindows, which reads
    each row once."""
    rows = _measurements(db, device, start, end, include_archived, lead_days)
    return _trimmed(*_read_rows(rows, int(device.sensor_count or 0)))


def _read_rows(rows, width: int):
    """(times, ep, wp, lengths) of the measurements `rows` with EP and WP, by
    (last_fetched, pk): ep/wp at least `width` wide (wider for a longer row),
    NaN-padded; lengths: the longer of a row's two lists."""
    values = rows.values_list("last_fetched", "eigenpotenzial", "wirkpotenzial").order_by("last_fetched", "pk")
    return _collect(((naive(at), ep, wp) for at, ep, wp in values.iterator(chunk_size=LOAD_CHUNK_ROWS)),
                    rows.count(), width)


def _collect(values, capacity: int, width: int):
    """_read_rows of the (naive time, EP list, WP list) `values` - about `capacity` of them (more:
    the arrays grow); rows without EP or WP are skipped."""
    times = np.empty(capacity, dtype="datetime64[us]")
    lengths = np.zeros(capacity, dtype=np.int64)
    ep_array = np.full((capacity, width), np.nan, dtype=np.float32)
    wp_array = np.full((capacity, width), np.nan, dtype=np.float32)
    filled = 0
    for at, ep, wp in values:
        if not ep or not wp:
            continue
        if filled == len(times):  # more rows than counted
            grow = max(LOAD_CHUNK_ROWS, len(times) // 4)
            times = np.concatenate((times, np.empty(grow, dtype=times.dtype)))
            lengths = np.concatenate((lengths, np.zeros(grow, dtype=lengths.dtype)))
            ep_array = np.concatenate((ep_array, np.full((grow, width), np.nan, dtype=np.float32)))
            wp_array = np.concatenate((wp_array, np.full((grow, width), np.nan, dtype=np.float32)))
        length = max(len(ep), len(wp))
        if length > width:
            width = length
            ep_array, wp_array = _widened(ep_array, width), _widened(wp_array, width)
        times[filled] = at
        lengths[filled] = length
        ep_array[filled, :len(ep)] = ep
        wp_array[filled, :len(wp)] = wp
        filled += 1
    if filled < len(times):  # rows without EP/WP skipped
        times, lengths = times[:filled], lengths[:filled]
        ep_array, wp_array = ep_array[:filled], wp_array[:filled]
    return times, ep_array, wp_array, lengths


# COPY ... (FORMAT binary): the file's signature; its timestamps count microseconds from 2000.
_COPY_SIGNATURE = b"PGCOPY\n\xff\r\n\x00"
_COPY_EPOCH = np.datetime64("2000-01-01T00:00:00", "us")


def _copy_rows(rows, width: int):
    """_read_rows by COPY (...) TO STDOUT (FORMAT binary) - the same arrays, read faster and
    mostly without the GIL (the scan reads the next window in a thread): Postgres sends the
    int4 arrays as stored instead of formatting them as text, psycopg2 builds no Python list
    per row, numpy takes the big-endian values as they come (_parse_copy). The times are
    converted to the current time zone by Postgres (timezone()) - the naive datetimes the ORM
    gives with USE_TZ = False. None: the driver has no copy_expert (not psycopg2) - the caller
    reads the ORM way.

    Raw SQL against the ORM rule, deliberately: COPY has no ORM form. The SELECT inside is the
    ORM's, its parameters quoted by the driver (mogrify) - nothing else is spliced in."""
    zone = timezone.get_current_timezone_name()
    query = rows.filter(eigenpotenzial__len__gt=0, wirkpotenzial__len__gt=0) \
        .annotate(local_time=Func(Value(zone), F("last_fetched"), function="timezone", output_field=DateTimeField())) \
        .order_by("last_fetched", "pk").values_list("local_time", "eigenpotenzial", "wirkpotenzial")
    sql, params = query.query.sql_with_params()
    with connections[rows.db].cursor() as cursor:
        driver = getattr(cursor, "cursor", None)
        if not hasattr(driver, "copy_expert") or not hasattr(driver, "mogrify"):
            return None
        buffer = io.BytesIO()
        driver.copy_expert(b"COPY (" + driver.mogrify(sql, params) + b") TO STDOUT (FORMAT binary)", buffer)
    return _parse_copy(buffer.getbuffer(), width)


def _int_array(blob) -> list:
    """A binary one-dimensional int4[] as a list - None for NULL elements."""
    ndim, has_null = np.frombuffer(blob, dtype=">i4", count=2)
    if ndim == 0:
        return []
    if not has_null:  # (length, value) pairs after the 20-byte header
        return np.frombuffer(blob, dtype=">i4", offset=20)[1::2].tolist()
    count = int(np.frombuffer(blob, dtype=">i4", count=1, offset=12)[0])
    out, pos = [], 20
    for _ in range(count):
        length = int.from_bytes(blob[pos:pos + 4], "big", signed=True)
        pos += 4
        if length < 0:
            out.append(None)
            continue
        out.append(int.from_bytes(blob[pos:pos + length], "big", signed=True))
        pos += length
    return out


def _parse_copy(data, width: int):
    """(times, ep, wp, lengths) of a binary COPY of (timestamp, int4[], int4[]) rows: all rows of
    the first one's layout (the usual case: the same number of pairs, no NULL) taken apart at
    once (_uniform_copy); anything else row by row (_int_array, _collect)."""
    data = memoryview(data)
    if bytes(data[:11]) != _COPY_SIGNATURE:
        raise ValueError("not a binary COPY")
    body = np.frombuffer(data, dtype=np.uint8, offset=19 + int.from_bytes(data[15:19], "big"))
    uniform = _uniform_copy(body)
    if uniform is not None:
        times, ep, wp = uniform
        length = max(ep.shape[1], wp.shape[1])
        size = max(width, length)
        return times, _widened(ep, size), _widened(wp, size), np.full(len(times), length, dtype=np.int64)

    def rows():
        pos = 0
        while True:
            fields = int.from_bytes(body[pos:pos + 2].tobytes(), "big", signed=True)
            pos += 2
            if fields < 0:
                return
            values = []
            for _ in range(fields):
                length = int.from_bytes(body[pos:pos + 4].tobytes(), "big", signed=True)
                pos += 4
                values.append(None if length < 0 else body[pos:pos + length].tobytes())
                pos += max(length, 0)
            at = _COPY_EPOCH + np.frombuffer(values[0], dtype=">i8")[0].astype("timedelta64[us]")
            yield at, *(None if value is None else _int_array(value) for value in values[1:])

    return _collect(rows(), 0, width)


def _uniform_copy(body):
    """(times, ep, wp) of a binary COPY body (after the header) if every row has the layout of
    the first - 3 fields, an 8-byte time, two one-dimensional int4 arrays of fixed lengths
    without NULL - checked field by field in every row; None otherwise."""
    if len(body) < 22:
        return None

    def number(offset, size):
        return int.from_bytes(body[offset:offset + size].tobytes(), "big", signed=True)

    if number(0, 2) != 3 or number(2, 4) != 8:
        return None
    ep_size = number(14, 4)
    wp_size = number(18 + ep_size, 4) if ep_size >= 20 and len(body) >= 22 + ep_size else -1
    row = 22 + ep_size + wp_size
    if wp_size < 20 or (len(body) - 2) % row or body[-2:].tobytes() != b"\xff\xff":
        return None
    table = body[:len(body) - 2].reshape(-1, row)

    def column(offset, size, dtype):
        return np.ascontiguousarray(table[:, offset:offset + size]).view(dtype)

    if not ((column(0, 2, ">i2") == 3).all() and (column(2, 4, ">i4") == 8).all()
            and (column(14, 4, ">i4") == ep_size).all() and (column(18 + ep_size, 4, ">i4") == wp_size).all()):
        return None
    arrays = []
    for offset, size in ((18, ep_size), (22 + ep_size, wp_size)):
        if (size - 20) % 8:
            return None
        values = column(offset, size, ">i4")  # ndim, has NULL, type, count, lower bound, (4, value) ...
        if not ((values[:, 0] == 1).all() and (values[:, 1] == 0).all()
                and (values[:, 3] == (size - 20) // 8).all() and (values[:, 5::2] == 4).all()):
            return None
        arrays.append(values[:, 6::2].astype(np.float32))
    times = _COPY_EPOCH + column(6, 8, ">i8")[:, 0].astype("timedelta64[us]")
    return times, arrays[0], arrays[1]


def _trimmed(times, ep, wp, lengths):
    """(ts, ep, wp) as load_device_series returns them: as wide as the widest row (sensor_count
    above what was measured is cut, like before), contiguous copies."""
    longest = int(lengths.max()) if len(lengths) else 0
    return times.copy(), ep[:, :longest].copy(), wp[:, :longest].copy()


class SeriesWindows:
    """load_device_series(db, device, start, end, include_archived, lead_days=0) for the
    windows of a scan (pipeline.scan_windows), one after the other - the same arrays, but each
    row read once: consecutive windows overlap (lead and post days, about 45 of 76 days), the
    rows of the overlap are kept from the window before and only the rows after its end read.
    Holds one window's rows (and hands out copies: a caller changing them cannot spoil the next
    window) - the memory stays bounded by a window, about twice the arrays of one. Windows
    going back, or not overlapping, are read anew."""

    def __init__(self, db: str, device, include_archived: bool = False):
        self.db, self.device, self.include_archived = db, device, include_archived
        self.rows = None  # (times, ep, wp, lengths) of [self.start, self.end]
        self.start = self.end = None

    def load(self, start: datetime, end: datetime) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        width = int(self.device.sensor_count or 0)
        if self.rows is None or not self.start <= start <= self.end or end < self.end:
            rows = self._read(_measurements(self.db, self.device, start, end, self.include_archived, 0), width)
        else:
            times, ep, wp, lengths = self.rows
            keep = int(np.searchsorted(times, np.datetime64(start, "us"), side="left"))
            later = _measurements(self.db, self.device, None, end, self.include_archived) \
                .filter(last_fetched__gt=self.end)
            new_times, new_ep, new_wp, new_lengths = self._read(later, width)
            width = max(ep.shape[1], new_ep.shape[1])
            rows = (np.concatenate((times[keep:], new_times)),
                    np.concatenate((_widened(ep[keep:], width), _widened(new_ep, width))),
                    np.concatenate((_widened(wp[keep:], width), _widened(new_wp, width))),
                    np.concatenate((lengths[keep:], new_lengths)))
        self.rows, self.start, self.end = rows, start, end
        return _trimmed(*rows)

    @staticmethod
    def _read(rows, width):
        """A window's rows are bounded (a month and its lead and post days): one binary COPY."""
        copied = _copy_rows(rows, width)
        return _read_rows(rows, width) if copied is None else copied


def data_span(db: str, device, start: datetime | None, end: datetime | None,
              include_archived: bool = False) -> tuple[datetime | None, datetime | None]:
    """First and last time of the device's rows with EP and WP in [start, end]
    (None: open) - the rows load_device_series reads without lead. (None, None)
    without any. One aggregate query."""
    from django.db.models import Max, Min

    rows = _measurements(db, device, start, end, include_archived, lead_days=0) \
        .filter(eigenpotenzial__len__gt=0, wirkpotenzial__len__gt=0)
    span = rows.aggregate(first=Min("last_fetched"), last=Max("last_fetched"))
    if span["first"] is None:
        return None, None
    return naive(span["first"]), naive(span["last"])


def _climate_arrays(times, temps, rhs, dews):
    """(ts, temp, rh, dew) arrays: temp/rh through climate.plausible (None ->
    NaN), dew NaN outside TEMP_RANGE and taken from temp/rh (Magnus) where
    it is missing."""
    temp, rh = plausible(np.array(temps, dtype=np.float64), np.array(rhs, dtype=np.float64))
    dew = plausible(np.array(dews, dtype=np.float64), np.full(len(dews), np.nan))[0]
    gaps = np.isnan(dew)
    dew[gaps] = dew_point(temp[gaps], rh[gaps])
    return np.array(times, dtype="datetime64[us]"), temp, rh, dew


def load_outdoor_climate(db: str, location_id: int | None, start: datetime | None, end: datetime | None):
    """(ts, temp, rh, dew) of the outdoor climate stored for the location
    (ProgeoOutdoorClimate, hourly, Open-Meteo) from baseline_days before
    `start` to `end` (None: open). Empty without location. Only reads the
    database."""
    rows = {}
    if location_id is not None:
        stored = ProgeoOutdoorClimate.objects.using(db).filter(location_id=location_id)
        if start is not None:
            stored = stored.filter(hour__gte=start - timedelta(days=DEFAULT_PARAMS["baseline_days"]))
        if end is not None:
            stored = stored.filter(hour__lte=end)
        for hour, temp, rh, dew in stored.values_list("hour", "temperature", "humidity", "dew_point"):
            rows[naive(hour)] = (temp, rh, dew)
    hours = sorted(rows)
    return _climate_arrays(hours, *(([rows[hour][i] for hour in hours]) for i in range(3)))


def load_climate(db: str, device, start: datetime | None, end: datetime | None):
    """(ts, temp, rh, dew): the MAIN climate source of the detector (scan),
    the staff detail view and the export - the outdoor climate at the
    device's location (load_outdoor_climate: hourly temperature °C, relative
    humidity %, dew point °C from Open-Meteo, stored by scan.run_scan).
    Empty for a device without location or a location without coordinates /
    not fetched yet. The device's own sensor is the second source
    (load_device_climate)."""
    return load_outdoor_climate(db, device.location_id, start, end)


def load_device_climate(db: str, device, start: datetime | None, end: datetime | None,
                        include_archived: bool = False):
    """(ts, temp, rh, dew): the SECOND climate source - the device's own
    temperature/humidity columns, same period as load_device_series; values
    outside climate.TEMP_RANGE / RH_RANGE are NaN (climate.plausible), rows
    with neither value plausible are not loaded, dew by the Magnus formula.
    The leak controllers have no climate sensor (their columns hold the
    scaling of empty fields, 150.3 °C / 1387.5 %): for them it is empty."""
    rows = _measurements(db, device, start, end, include_archived) \
        .filter(Q(temperature__range=TEMP_RANGE) | Q(humidity__range=RH_RANGE)) \
        .values_list("last_fetched", "temperature", "humidity").order_by("last_fetched", "pk")
    times, temps, rhs = [], [], []
    for at, temp, rh in rows.iterator(chunk_size=5000):
        times.append(naive(at))
        temps.append(temp)
        rhs.append(rh)
    return _climate_arrays(times, temps, rhs, [None] * len(times))


# ---------------------------------------------------------------------------- saving

def _json_safe(value):
    """Features/scores as JSON: numpy scalars to Python, NaN/inf to None."""
    if isinstance(value, dict):
        return {str(key): _json_safe(item) for key, item in value.items()}
    if isinstance(value, (list, tuple, np.ndarray)):
        return [_json_safe(item) for item in value]
    if isinstance(value, np.generic):
        value = value.item()
    if isinstance(value, float) and not math.isfinite(value):
        return None
    return value


def _finite(value, default=0.0):
    value = float(value) if value is not None else default
    return value if math.isfinite(value) else default


def _period(onset_at, end_at):
    return onset_at, end_at or onset_at + OPEN_END


def _sensor_overlap(a, b):
    a, b = set(a), set(b)
    return len(a & b) / min(len(a), len(b)) if a and b else 0.0


def _time_overlap(a, b):
    """Seconds the two periods share; None if they do not touch."""
    start, end = max(a[0], b[0]), min(a[1], b[1])
    return (end - start).total_seconds() if start <= end else None


def _is_manual(event) -> bool:
    """Not found by a search run (manual or heatmap): a search run never changes or deletes it."""
    return getattr(event, "origin", EventOrigin.DETECTED) != EventOrigin.DETECTED


def _matches(new, old, min_overlap):
    """[(new index, old event)] - each old event matched by at most one new
    one and vice versa, greedily by descending overlap (common sensors
    first, then shared time). Detected old events before manual ones: a
    detection follows its own event and lands on a manual one (marked by a
    reviewer) only where no detected event matches it."""
    candidates = []
    for i, (pairs, period, _) in enumerate(new):
        for event in old:
            shared_time = _time_overlap(period, _period(event.onset_at, event.end_at))
            if shared_time is None:
                continue
            sensors = _sensor_overlap(pairs, event.pair_indices)
            if sensors >= min_overlap:
                candidates.append((not _is_manual(event), sensors, shared_time, -i, -event.pk, i, event))
    candidates.sort(key=lambda candidate: candidate[:5], reverse=True)
    taken_new, taken_old, matches = set(), set(), []
    for *_, i, event in candidates:
        if i in taken_new or event.pk in taken_old:
            continue
        taken_new.add(i)
        taken_old.add(event.pk)
        matches.append((i, event))
    return matches


def _inside_manual(new, old, taken, min_overlap) -> set[int]:
    """The indices of `new` not in `taken` that overlap a manual event of
    `old` by the matching rule of _matches (time touching, at least
    `min_overlap` common sensors) - detections inside a reviewer's region
    that the one-to-one matching left over."""
    manual = [event for event in old if _is_manual(event)]
    inside = set()
    for i, (pairs, period, _) in enumerate(new):
        if i in taken:
            continue
        for event in manual:
            if _time_overlap(period, _period(event.onset_at, event.end_at)) is not None \
                    and _sensor_overlap(pairs, event.pair_indices) >= min_overlap:
                inside.add(i)
                break
    return inside


def _in_period(at, start, end):
    return (start is None or at >= start) and (end is None or at <= end)


CORRUPT = "corrupt"


def _corrupt_reach(params) -> timedelta:
    """How far after a corrupt event's end its continuation may start (rules-6): group_cells."""
    return timedelta(minutes=params["group_cells"] * params["step_min"])


def _extend(event, found, pairs, orders, params) -> bool:
    """rules-6: a stored corrupt event that `found` (corrupt, starting later - the part of the
    same fault in the next window or scan, pipeline.join_corrupt) continues: it keeps its onset
    and peak, takes the later end and the sensors of both. False (nothing changed) otherwise."""
    if found.predicted != CORRUPT or not found.onset_at > event.onset_at:
        return False
    end = max(event.end_at or event.peak_at, found.end_at or found.peak_at)
    mapping = dict(zip(event.pair_indices, event.sensor_orders, strict=False))
    mapping.update(zip(pairs, orders, strict=True))
    event.end_at = end
    event.pair_indices = sorted(mapping)
    event.sensor_orders = [mapping[pair] for pair in event.pair_indices]
    hours = (end - event.onset_at).total_seconds() / 3600
    event.features = {**event.features, "duration_h": hours,
                      "duration_cells": round(hours * 60 / params["step_min"])}
    return True


def _project_id_of(db, device):
    """Project id of the index rows: from the project database's alias, else
    (rows in "default") the one of the device's location - as rebuild_index
    groups them. None: not indexed."""
    key = project_key_from_alias(db)
    if isinstance(key, int):
        return key
    if device.location_id is None:
        return None
    return ProgeoLocation.objects.using(DEFAULT_DB_ALIAS).filter(pk=device.location_id) \
        .values_list("project_id", flat=True).first()


def save_events(db: str, scan, device, detected: list[DetectedEvent], start: datetime | None,
                end: datetime | None) -> dict:
    """Save the events detected for `device` in [start, end] (None: open),
    matched against the device's events already saved there: a match is
    updated (a reviewed event only in its scores, it stays frozen), an old
    event without match is deleted unless reviewed, a new one without match
    is created. Old events up to OPEN_END before `start` take part in the
    matching too (a re-detection of them just inside the period is no new
    event), but they are only ever updated like frozen ones, never moved or
    deleted. Pair indices without sensor (sensor_order_of: None) are left
    out. rules-6: a corrupt detection continuing a stored corrupt event (its
    sensors, starting at most group_cells after that one's end, however long
    before `start` it began) extends it (_extend) - unless reviewed. Manual events (marked by a reviewer, create_manual_event) take part
    in the matching too - every one overlapping the period, however long
    before `start` it begins (a region spans up to 14 days) - after the
    detected ones (_matches), but are never changed or deleted: a detection
    matching one is no new event and leaves it as the reviewer set it; so is
    every further detection inside the same region (_inside_manual). Returns
    {"created", "updated", "deleted", "kept_reviewed", "matched_manual": the
    detections that landed on a manual event}."""
    params = dict(DEFAULT_PARAMS, **(scan.params or {}))
    version = scan.detector_version or DETECTOR_VERSION
    new = _new_entries(device, detected, start, end, params)

    with transaction.atomic(using=db):
        old = _old_events(db, device, start, end, params)
        matches = _matches(new, old, params["match_overlap"])
        matched_new = {i for i, _ in matches}
        matched_old = {event.pk for _, event in matches}
        # A further detection inside a manual region already matched: no new event either.
        inside = _inside_manual(new, old, matched_new, params["match_overlap"])
        matched_new |= inside
        now = timezone.now()

        frozen, unfrozen, manual = _update_matched(matches, new, scan, version, now, start, end, params)
        ProgeoMeasureEvent.objects.using(db).bulk_update(frozen, FROZEN_FIELDS, batch_size=500)
        ProgeoMeasureEvent.objects.using(db).bulk_update(unfrozen, ALL_FIELDS, batch_size=500)

        created = [_fill(_new_event(device, pairs, found, orders), found, scan, version, now)
                   for i, (pairs, _, (found, orders)) in enumerate(new) if i not in matched_new]
        created = ProgeoMeasureEvent.objects.using(db).bulk_create(created, batch_size=500)

        unmatched = [event for event in old if event.pk not in matched_old and not _is_manual(event)
                     and _in_period(event.onset_at, start, end)]
        deleted = [event.pk for event in unmatched if not _reviewed(event)]
        ProgeoMeasureEvent.objects.using(db).filter(pk__in=deleted).delete()

    stats = {"created": len(created), "updated": len(matches) - len(manual), "deleted": len(deleted),
             "kept_reviewed": len(unmatched) - len(deleted), "matched_manual": len(manual) + len(inside)}
    _update_index(db, device, deleted, [*created, *frozen, *unfrozen])
    return stats


def _mapped_pairs(device, event):
    """(pair indices, sensor orders) of the pairs of `event` with a sensor at its onset."""
    pairs, orders = [], []
    for index in event.pair_indices:
        order = device.sensor_order_of(index, event.onset_at)
        if order is not None:
            pairs.append(int(index))
            orders.append(int(order))
    return pairs, orders


def _new_entries(device, detected, start, end, params):
    """save_events' detections: [(pair indices, period, (event, sensor orders))] of those with
    onset in [start, end] and at least one pair with a sensor - their founders noted in the
    features (FOUNDERS_KEY)."""
    new = []
    for event in detected:
        if not _in_period(event.onset_at, start, end):
            continue  # in the baseline lead before `start`
        pairs, orders = _mapped_pairs(device, event)
        if not pairs:
            continue
        # Which of them founded the event (the rest were recruited) - shown to the reviewer.
        founders = set(getattr(event, "founder_pairs", None) or ())
        if founders:  # unknown (none given): no key, rather than every sensor a recruit
            event.features = {**event.features, FOUNDERS_KEY: [pair for pair in pairs if pair in founders]}
        onset_at = event.onset_at
        if event.predicted == CORRUPT:  # may continue a corrupt event ending just before
            onset_at -= _corrupt_reach(params)
        new.append((pairs, _period(onset_at, event.end_at), (event, orders)))
    return new


def _old_events(db, device, start, end, params):
    """The device's saved events save_events matches its detections against - locked."""
    # A detected event shortly before the period may be re-detected inside it;
    # a manual region counts wherever it overlaps the period.
    old = ProgeoMeasureEvent.objects.using(db).filter(device_id=device.pk)
    if start is not None:
        # (An empty Q() would swallow the other side of the "|" - so only with a start.)
        old = old.filter(Q(onset_at__gte=start - OPEN_END) | (~Q(origin=EventOrigin.DETECTED) & Q(end_at__gte=start))
                         | Q(origin=EventOrigin.DETECTED, predicted=CORRUPT,
                             end_at__gte=start - _corrupt_reach(params)))
    if end is not None:
        old = old.filter(onset_at__lte=end)
    # Locked: a review arriving meanwhile (save_review locks the event too)
    # waits, so a just reviewed event is never deleted or moved. By pk, so
    # two scans of the device lock in the same order (no deadlock).
    return list(old.select_for_update().order_by("pk").annotate(
        has_review=Exists(ProgeoMeasureEventReview.objects.using(db).filter(event_id=OuterRef("pk")))
    ))


def _reviewed(event) -> bool:
    return event.review_count > 0 or event.has_review


def _update_matched(matches, new, scan, version, now, start, end, params):
    """(frozen, unfrozen, manual) of the saved events `matches` pairs with a detection: a manual
    one stays as the reviewer set it; a reviewed one, or one before `start`, takes the scores
    only (frozen); a corrupt one the detection continues is extended (_extend); any other
    follows the detection (unfrozen). Changed in place, not saved."""
    frozen, unfrozen, manual = [], [], []
    for i, event in matches:
        pairs, _, (found, orders) = new[i]
        if _is_manual(event):
            manual.append(event)  # the reviewer's region, features and scores stay
            continue
        was_corrupt = event.predicted == CORRUPT
        _fill(event, found, scan, version, now)
        reviewed = _reviewed(event)
        if not reviewed and was_corrupt and _extend(event, found, pairs, orders, params):
            unfrozen.append(event)
        elif reviewed or not _in_period(event.onset_at, start, end):
            frozen.append(event)
        else:
            event.onset_at, event.peak_at, event.end_at = found.onset_at, found.peak_at, found.end_at
            event.pair_indices, event.sensor_orders = pairs, orders
            unfrozen.append(event)
    return frozen, unfrozen, manual


def _new_event(device, pairs, found, orders):
    """An unsaved event of `device` where the detection `found` lies."""
    return ProgeoMeasureEvent(device_id=device.pk, onset_at=found.onset_at, peak_at=found.peak_at,
                              end_at=found.end_at, pair_indices=pairs, sensor_orders=orders)


def _update_index(db, device, deleted, saved):
    """The search index after save_events: `deleted` pks out, `saved` events in."""
    project_id = _project_id_of(db, device)
    if project_id is None:
        wlog(f"device {device.pk}: no project id, events not indexed", tag=TAG)
    else:
        drop_index(project_id, deleted)
        sync_index(db, project_id, saved)


def _fill(event, found, scan, version, now):
    """The values every saved event takes from a detection (frozen or not)."""
    event.features = _json_safe(found.features)
    event.scores = _json_safe(found.scores)
    event.predicted = found.predicted
    event.magnitude = _finite(found.magnitude)
    event.complete = bool(found.complete)
    event.scan = scan
    event.detector_version = version
    event.updated = now
    return event


def _sensor_pairs(device, start, sensor_orders, width) -> list[int]:
    """The 0-based pair indices of `sensor_orders` on `device` as mapped at
    `start` - like the staff detail's added sensors (sensor mapping; the
    pairs measured, at least the device's sensor_count). ValueError naming
    the sensors the device does not measure then."""
    sensor_map = device.sensor_map()
    available = {}  # sensor_order -> pair index
    for pair in range(max(width, int(device.sensor_count or 0))):
        order = sensor_map.order_of(pair, start)
        if order is not None:
            available.setdefault(order, pair)
    unknown = [order for order in sensor_orders if order not in available]
    if unknown:
        raise ValueError(f"sensors: {', '.join(map(str, unknown))} not measured by this device")
    return [available[order] for order in sensor_orders]


def _pair_sensors(device, start, pair_indices, width) -> list[int]:
    """The sensor_orders of the 0-based `pair_indices` on `device` as mapped
    at `start` (the pairs measured, at least the device's sensor_count).
    ValueError naming the pairs without a sensor then."""
    sensor_map = device.sensor_map()
    pairs = max(width, int(device.sensor_count or 0))
    orders = {pair: sensor_map.order_of(pair, start) if pair < pairs else None for pair in pair_indices}
    unknown = [pair for pair in pair_indices if orders[pair] is None]
    if unknown:
        raise ValueError(f"pair_indices: {', '.join(map(str, unknown))} without a sensor on this device then")
    return [orders[pair] for pair in pair_indices]


def _int_list(values, name, minimum):
    """`values` without repeats (first kept) - ValueError: not a list of
    integers >= minimum, or not 1 to MANUAL_MAX_SENSORS of them."""
    if not isinstance(values, (list, tuple)) or not all(
        isinstance(value, int) and not isinstance(value, bool) and value >= minimum for value in values
    ):
        kind = "positive" if minimum > 0 else "non-negative"
        raise ValueError(f"{name}: list of {kind} integers expected")
    values = list(dict.fromkeys(values))
    if not 1 <= len(values) <= MANUAL_MAX_SENSORS:
        raise ValueError(f"{name}: 1 to {MANUAL_MAX_SENSORS} sensors expected")
    return values


def _manual_region(start, end):
    """(start, end) of a manual event, naive - ValueError: years outside MANUAL_FIRST_YEAR ..
    MANUAL_LAST_YEAR, not start < end, shorter than MANUAL_MIN_SPAN or longer than MANUAL_MAX_SPAN."""
    start, end = naive(start), naive(end)
    if not (start.year >= MANUAL_FIRST_YEAR and end.year <= MANUAL_LAST_YEAR):
        raise ValueError(f"from/to: years {MANUAL_FIRST_YEAR} to {MANUAL_LAST_YEAR} expected")
    if not start < end:
        raise ValueError("from must lie before to")
    if end - start < MANUAL_MIN_SPAN:
        raise ValueError("region: at least 1 hour expected")
    if end - start > MANUAL_MAX_SPAN:
        raise ValueError("region: at most 14 days expected")
    return start, end


def _manual_sensors(sensor_orders, pair_indices):
    """(sensor orders, pair indices) of a manual event without repeats, the one not given None -
    ValueError: not exactly one of them given, or invalid (_int_list)."""
    if (sensor_orders is None) == (pair_indices is None):
        raise ValueError("either sensor_orders or pair_indices expected")
    if sensor_orders is not None:
        return _int_list(sensor_orders, "sensor_orders", 1), None
    return None, _int_list(pair_indices, "pair_indices", 0)


def _measured(ep, wp, inside, pairs) -> bool:
    """Whether any of `pairs` has a value (|WP - EP| finite) in the rows `inside`."""
    known = [pair for pair in pairs if pair < ep.shape[1]]
    if not known:
        return False
    with np.errstate(invalid="ignore"):
        return bool(np.isfinite(np.abs(wp[inside][:, known] - ep[inside][:, known])).any())


# Odd data the numpy helpers may stumble over (a region of one row, all-NaN sensors).
REGION_ERRORS = (ValueError, IndexError, ZeroDivisionError, FloatingPointError, np.linalg.LinAlgError)


def create_manual_event(db: str, device, start: datetime, end: datetime, sensor_orders: list[int] | None, user,
                        pair_indices: list[int] | None = None):
    """A region a reviewer marked by hand (origin "manual", created_by `user`):
    [start, end] (naive; 1 h to 14 days) on 1 to MANUAL_MAX_SENSORS sensors
    of the device - exactly one of `sensor_orders` (mapped to the pairs at
    `start`) or `pair_indices` (0-based; their sensor numbers taken at
    `start` - the Analyse page knows the pairs, not the numbers then). Its
    features and scores are those of exactly that region
    (pipeline.region_event, with the outdoor climate stored for the location
    - nothing is fetched - and the device's own), predicted the class scoring
    highest, complete (the reviewer set its end); NaN is stored as null.
    Saved and indexed - or neither: a failing index removes the event again,
    a retry duplicates nothing. A search run never changes or deletes it
    (save_events). ValueError: invalid input, a device without EP/WP pairs or
    without project, no measurements of the sensors in the region."""
    from progeo.helper.project_db_signals import ensure_users_in

    start, end = _manual_region(start, end)
    orders, pair_indices = _manual_sensors(sensor_orders, pair_indices)
    project_id, found, pairs, orders = _region_found(db, device, start, end, orders, pair_indices)

    # A staff user created moments ago is not mirrored into the project database yet.
    ensure_users_in(db, [user.pk])
    event = ProgeoMeasureEvent(device_id=device.pk, onset_at=found.onset_at, peak_at=found.peak_at,
                               end_at=found.end_at, pair_indices=pairs, sensor_orders=orders,
                               origin=EventOrigin.MANUAL, created_by_id=user.pk)
    _fill(event, found, None, DETECTOR_VERSION, timezone.now())
    event.complete = True  # the reviewer set its end
    event.save(using=db)
    try:
        sync_index(db, project_id, [event])
    except BaseException:
        # Not left behind unindexed: a retry of the reviewer would duplicate it.
        ProgeoMeasureEvent.objects.using(db).filter(pk=event.pk).delete()
        raise
    # The scoreboard's flat points for the region (recorded in "default", never raises).
    readiness_qa.region_marked(user, project_id, event.pk, device.location_id, at=event.created)
    return event


def _region_found(db, device, start, end, orders, pair_indices):
    """(project id, detection, pair indices, sensor orders) of exactly the
    region [start, end] on the sensors `orders` (mapped to the pairs at
    `start`) or `pair_indices` - the features and scores a manual or heatmap
    event takes (pipeline.region_event). ValueError: a device without EP/WP
    pairs or project, no measurements of the sensors in the region."""
    from .scan import positions_of, rain_starts_of  # scan imports this module

    if not is_pair_device(device):
        raise ValueError("device: measures no EP/WP pairs")
    project_id = _project_id_of(db, device)
    if project_id is None:
        raise ValueError("device: its location has no project")

    params = DEFAULT_PARAMS
    # The same lead as a search run's window (baseline, daily profile, noise).
    ts, ep, wp = load_device_series(db, device, start, end, lead_days=params["chunk_lead_days"])
    inside = ts >= np.datetime64(start, "us")
    if not inside.any():
        raise ValueError("no measurements in the region")
    if orders is not None:
        pairs = _sensor_pairs(device, start, orders, ep.shape[1])
    else:
        pairs, orders = pair_indices, _pair_sensors(device, start, pair_indices, ep.shape[1])
    if not _measured(ep, wp, inside, pairs):
        raise ValueError("no measurements of these sensors in the region")
    climate_ts, temp, rh, dew = load_climate(db, device, start, end)
    device_ts, _, _, device_dew = load_device_climate(db, device, start, end)
    width = max(ep.shape[1], max(pairs) + 1)
    try:
        with np.errstate(all="ignore"):
            found = region_event(ts, ep, wp, start, end, pairs, params, rain_starts=rain_starts_of(db, device),
                                 positions=positions_of(db, device, width), temp=temp, rh=rh,
                                 climate_ts=climate_ts, dew=dew, device_climate=(device_ts, device_dew))
    except REGION_ERRORS as error:
        raise ValueError(f"region: features cannot be computed from these measurements ({error})") from None
    return project_id, found, pairs, orders


def save_heatmap_event(db: str, device, start: datetime, end: datetime, sensor_orders: list[int], event=None,
                       complete: bool = False):
    """The event of a heatmap maximum that stood out (origin "heatmap",
    helper/heatmap_peak_events.py) over [start, end] on `sensor_orders`:
    created when `event` is None, else moved to the new end - its sensors
    stay those it was created with. Features and scores of exactly that
    region, like a manual one's; `complete` once the maximum is over. A
    reviewed event is frozen and returned unchanged; one longer than
    MANUAL_MAX_SPAN keeps its first 14 days and is complete. A search run
    never changes or deletes it. Saved and indexed - a failing index
    removes a new event again. ValueError as _region_found."""
    if event is not None and (event.review_count > 0 or event.reviews.using(db).exists()):
        return event
    start, end = naive(start), naive(end)
    if end - start > MANUAL_MAX_SPAN:
        end, complete = start + MANUAL_MAX_SPAN, True
    start, end = _manual_region(start, end)
    orders = list(event.sensor_orders) if event is not None else _int_list(sensor_orders, "sensor_orders", 1)
    project_id, found, pairs, orders = _region_found(db, device, start, end, orders, None)
    created = event is None
    if created:
        event = ProgeoMeasureEvent(device_id=device.pk, origin=EventOrigin.HEATMAP)
    event.onset_at, event.peak_at, event.end_at = found.onset_at, found.peak_at, found.end_at
    event.pair_indices, event.sensor_orders = pairs, orders
    _fill(event, found, None, DETECTOR_VERSION, timezone.now())
    event.complete = bool(complete)
    event.save(using=db)
    try:
        sync_index(db, project_id, [event])
    except BaseException:
        if created:
            ProgeoMeasureEvent.objects.using(db).filter(pk=event.pk).delete()
        raise
    return event


# ---------------------------------------------------------------------------- reviews

# Sensors one rating may cover at once (as many as a marked region holds).
MAX_REVIEW_SENSORS = MANUAL_MAX_SENSORS


def review_sensors(sensor_orders, event_sensors) -> list[int]:
    """The sensors of a rating: `sensor_orders` without repeats (first
    kept) - ValueError: not a list of 1 to MAX_REVIEW_SENSORS integers, or
    one that is not among the event's `event_sensors`."""
    if not isinstance(sensor_orders, (list, tuple)) or not all(
        isinstance(order, int) and not isinstance(order, bool) for order in sensor_orders
    ):
        raise ValueError("sensor_orders: list of integers expected")
    if not 1 <= len(sensor_orders) <= MAX_REVIEW_SENSORS:
        raise ValueError(f"sensor_orders: 1 to {MAX_REVIEW_SENSORS} sensors expected")
    orders, known = list(dict.fromkeys(sensor_orders)), set(event_sensors)
    unknown = [order for order in orders if order not in known]
    if unknown:
        raise ValueError(f"sensor_orders: {', '.join(map(str, unknown))} not a sensor of this event")
    return orders


def reviewer_count(user_ids: Iterable) -> int:
    """Distinct reviewers of review rows with these user ids - a reviewer of
    several sensors counts once; the rows of deleted users (None) count as
    one (they cannot be told apart)."""
    return len({user_id or 0 for user_id in user_ids})


def save_review(db: str, event, user, ratings: dict, comment: str = "", *, sensor_orders) -> list:
    """Save the rating of `user` for these sensors of `event` (sensor_orders,
    required - no default) - one review row per sensor, all with the same ratings
    and comment, in one transaction; rating a sensor again replaces its row.
    Then recount the event's reviewers and update its index row. Each sensor
    `user` rates for the first time gains the scoreboard's flat points
    (readiness_qa.event_rated). Returns the saved rows. ValueError: invalid
    ratings or sensors (review_sensors - checked against the locked event),
    a comment over MAX_COMMENT characters; ProgeoMeasureEvent.DoesNotExist:
    the event was deleted meanwhile."""
    from progeo.helper.project_db_signals import ensure_users_in

    cleaned = clean_ratings(ratings)
    if len(comment or "") > MAX_COMMENT:
        raise ValueError(f"comment: at most {MAX_COMMENT} characters")
    # A staff user created moments ago is not mirrored into the project database yet.
    ensure_users_in(db, [user.pk])
    saved, created = [], []
    with transaction.atomic(using=db):
        locked = ProgeoMeasureEvent.objects.using(db).select_for_update().get(pk=event.pk)
        orders = review_sensors(sensor_orders, locked.sensor_orders)
        for order in orders:
            review, new = ProgeoMeasureEventReview.objects.using(db).update_or_create(
                event_id=locked.pk, user_id=user.id, sensor_order=order,
                defaults={"ratings": cleaned, "comment": comment or ""},
            )
            saved.append(review)
            if new:
                created.append(review)
        locked.review_count = reviewer_count(
            ProgeoMeasureEventReview.objects.using(db).filter(event_id=locked.pk).values_list("user_id", flat=True)
        )
        locked.save(update_fields=["review_count", "updated"])
    event.review_count = locked.review_count
    project_id = _project_id_of(db, locked.device)
    if project_id is None:
        wlog(f"event {locked.pk}: no project id, not indexed", tag=TAG)
        return saved
    for review in created:
        # Before the index: the review is saved, a failing sync must not lose its point
        # (a retry finds the review there and gains nothing). Never raises.
        readiness_qa.event_rated(user, project_id, locked.pk, locked.device.location_id, at=review.created_at,
                                 sensor_order=review.sensor_order)
    sync_index(db, project_id, [locked])
    return saved


# ---------------------------------------------------------------------------- index

def _device_label(device):
    return (device_model_of(device) or device.type or "")[:64]


def sync_index(db: str, project_id: int, events: Iterable) -> None:
    """Write (insert or update) the index rows of `events` from database `db`
    as rows of project `project_id`, with the distinct reviewers (count and
    ids) and per-class means over all review rows that rated that class (a
    rating of several sensors counts once per sensor). Events no
    longer in `db` are skipped: one deleted (delete_events) between a save's
    commit and this sync must not come back as a ghost row of the index."""
    events = list(events)
    if not events:
        return
    existing = set()
    for chunk in _chunks([event.pk for event in events]):
        existing.update(ProgeoMeasureEvent.objects.using(db).filter(pk__in=chunk).values_list("pk", flat=True))
    events = [event for event in events if event.pk in existing]
    if not events:
        return
    ids = [event.pk for event in events]
    reviews = {}
    for event_id, user_id, ratings in ProgeoMeasureEventReview.objects.using(db) \
            .filter(event_id__in=ids).values_list("event_id", "user_id", "ratings"):
        reviews.setdefault(event_id, []).append((user_id, ratings or {}))
    devices = ProgeoDevice.objects.using(db).in_bulk({event.device_id for event in events})
    location_ids = {device.location_id for device in devices.values() if device.location_id}
    known_locations = set(ProgeoLocation.objects.using(DEFAULT_DB_ALIAS).filter(pk__in=location_ids)
                          .values_list("pk", flat=True))
    now = timezone.now()

    rows = []
    for event in events:
        device = devices.get(event.device_id)
        event_reviews = reviews.get(event.pk, [])
        sums, counts = {}, {}
        for _, ratings in event_reviews:
            for klass, level in ratings.items():
                sums[klass] = sums.get(klass, 0.0) + level
                counts[klass] = counts.get(klass, 0) + 1
        location_id = device.location_id if device is not None else None
        rows.append(ProgeoMeasureEventIndex(
            project_id=project_id,
            event_id=event.pk,
            device_id=event.device_id,
            device_label=_device_label(device) if device is not None else "",
            location_id=location_id if location_id in known_locations else None,
            onset_at=event.onset_at,
            sensor_count=len(event.sensor_orders),
            predicted=event.predicted,
            predicted_score=_finite((event.scores or {}).get(event.predicted)),
            magnitude=_finite(event.magnitude),
            complete=event.complete,
            origin=event.origin,
            review_count=reviewer_count(user_id for user_id, _ in event_reviews),
            reviewer_ids=sorted({user_id for user_id, _ in event_reviews if user_id is not None}),
            mean_ratings={klass: sums[klass] / counts[klass] for klass in sums},
            updated=now,
        ))
    ProgeoMeasureEventIndex.objects.using(DEFAULT_DB_ALIAS).bulk_create(
        rows, batch_size=500, update_conflicts=True, unique_fields=["project_id", "event_id"],
        update_fields=INDEX_FIELDS,
    )


def drop_index(project_id: int, event_ids: list[int]) -> None:
    """Remove the index rows of these events of project `project_id`."""
    if event_ids:
        ProgeoMeasureEventIndex.objects.using(DEFAULT_DB_ALIAS).filter(project_id=project_id, event_id__in=event_ids).delete()


# Ids per query of delete_events (PostgreSQL takes at most 65535 parameters).
DELETE_CHUNK = 1000


def _chunks(values: list, size: int = DELETE_CHUNK):
    for start in range(0, len(values), size):
        yield values[start:start + size]


def delete_events(index_rows: Iterable) -> dict:
    """Delete the events of these index rows (ProgeoMeasureEventIndex) - the
    superusers' delete of the staff page. Per project (events_db): the events
    with their reviews (cascade) in one transaction on that database, then
    their index rows in "default"; the scans stay. Event ids are only unique
    per database, so they are matched per project.

    Unlike a search run (save_events never deletes a reviewed event), REVIEWED
    events are deleted here too - an explicit decision of the superuser; their
    ratings are lost as training data. The events are locked first, like a
    scan does: a review arriving meanwhile waits and then finds no event
    (save_review: DoesNotExist). An index row whose event is gone already is
    removed as well. Returns {"deleted": events deleted, "deleted_reviewed":
    how many of them were reviewed}."""
    by_project = {}
    for row in index_rows:
        by_project.setdefault(row.project_id, []).append(row)
    deleted = reviewed = 0
    for project_id, rows in by_project.items():
        db = events_db(project_id)
        event_ids = sorted({row.event_id for row in rows})
        with transaction.atomic(using=db):
            for chunk in _chunks(event_ids):
                # By pk, so two deletes (or a scan) lock in the same order.
                locked = list(
                    ProgeoMeasureEvent.objects.using(db).filter(pk__in=chunk).select_for_update().order_by("pk")
                    .annotate(has_review=Exists(
                        ProgeoMeasureEventReview.objects.using(db).filter(event_id=OuterRef("pk"))
                    ))
                    .values_list("pk", "review_count", "has_review")
                )
                reviewed += sum(1 for _, count, has_review in locked if count > 0 or has_review)
                deleted += len(locked)
                ProgeoMeasureEvent.objects.using(db).filter(pk__in=[pk for pk, _, _ in locked]).delete()
        for chunk in _chunks([row.pk for row in rows]):
            ProgeoMeasureEventIndex.objects.using(DEFAULT_DB_ALIAS).filter(pk__in=chunk).delete()
    return {"deleted": deleted, "deleted_reviewed": reviewed}


def shift_event_sensors(db: str, device_pk: int, shift: int) -> int:
    """The sensor numbers (sensor_orders) of the device's events in `db` moved
    by `shift` - a merge whose device stays in its database (the sensors keep
    their measurements, only their numbers change; pair_indices stay) - and
    with them the sensor of their reviews (a whole-event review, NULL, stays).
    Returns the number of events."""
    if not shift:
        return 0
    with transaction.atomic(using=db):
        events = list(ProgeoMeasureEvent.objects.using(db).select_for_update()
                      .filter(device_id=device_pk).only("pk", "sensor_orders"))
        for event in events:
            event.sensor_orders = [order + shift for order in event.sensor_orders]
        ProgeoMeasureEvent.objects.using(db).bulk_update(events, ["sensor_orders"], batch_size=500)
        reviews = ProgeoMeasureEventReview.objects.using(db).filter(event__device_id=device_pk)
        # Unique (event, user, sensor) is checked row by row: moved through the negative
        # numbers (no sensor has one), so 1 -> 2 never meets the 2 not yet moved.
        reviews.filter(sensor_order__gt=0).update(sensor_order=-(F("sensor_order") + shift))
        reviews.filter(sensor_order__lt=0).update(sensor_order=-F("sensor_order"))
    return len(events)


def reindex_device(old_project_id: int | None, old_event_ids: list[int], db: str, project_id: int | None,
                   device_pk: int) -> None:
    """Index rows of a device whose events moved to `db` (project_db_move) or
    whose project changed (location_merge): the rows of the old ids
    (project `old_project_id`) dropped, the device's events in `db` written
    as rows of `project_id`. An old id that is another event's in `db` (ids
    are only unique per database) under the same project gets its row
    (dropped with the old ones) written again."""
    if old_project_id is not None:
        drop_index(old_project_id, old_event_ids)
    if project_id is None:
        wlog(f"device {device_pk}: no project id, events not indexed", tag=TAG)
    else:
        sync_index(db, project_id, ProgeoMeasureEvent.objects.using(db).filter(device_id=device_pk))
    if old_project_id is None:
        return
    others = ProgeoMeasureEvent.objects.using(db).filter(pk__in=old_event_ids).exclude(device_id=device_pk) \
        .select_related("device")
    again = [event for event in others if _project_id_of(db, event.device) == old_project_id]
    sync_index(db, old_project_id, again)


def _reindex(db, project_id, events):
    """Index rows of project `project_id` = `events`: sync them, drop the rest."""
    events = list(events)
    sync_index(db, project_id, events)
    ProgeoMeasureEventIndex.objects.using(DEFAULT_DB_ALIAS).filter(project_id=project_id) \
        .exclude(event_id__in=[event.pk for event in events]).delete()
    return len(events)


def _default_events(project_ids=None):
    """{project id: [events]} of the events still in "default" (no project
    database yet / PROJECT_DB_SPLIT off), by the project of their location."""
    events = ProgeoMeasureEvent.objects.using(DEFAULT_DB_ALIAS).select_related("device__location")
    if project_ids is not None:
        events = events.filter(device__location__project_id__in=project_ids)
    grouped = {}
    for event in events:
        location = event.device.location
        if location is None or location.project_id is None:
            continue
        grouped.setdefault(location.project_id, []).append(event)
    return grouped


def events_db(project_id) -> str:
    """Database holding the measure events (and read measurements) of a
    project: its project database once PROJECT_DB_SPLIT is on ("default"
    while it has none), with the flag off "default" - even where a project
    database exists, like the app reads the measurements then. Scan, API and
    rebuild_index all resolve it here."""
    return project_db_for(project_id) if split_enabled() else DEFAULT_DB_ALIAS


def rebuild_index(project_ids: list[int] | None) -> dict:
    """Rebuild the index rows of these projects (None: of all projects) from
    their events in events_db(): with PROJECT_DB_SPLIT on the project
    databases plus the events still in "default", with it off "default" only.
    Returns {project id: rows}."""
    counts = {}
    if project_ids is not None:
        for project_id in project_ids:
            db = events_db(project_id)
            if db == DEFAULT_DB_ALIAS:
                events = _default_events([project_id]).get(project_id, [])
            else:
                events = ProgeoMeasureEvent.objects.using(db).all()
            try:
                counts[project_id] = _reindex(db, project_id, events)
            finally:
                release_connection(db)
        return counts

    aliases = []
    if split_enabled():
        aliases = [register_project_db(alias) for alias in existing_project_aliases(refresh=True)]
    projects = {alias: project_key_from_alias(alias) for alias in aliases}

    def work(alias):
        project_id = projects[alias]
        if not isinstance(project_id, int):  # the database of devices without project
            left_out = ProgeoMeasureEvent.objects.using(alias).count()
            if left_out:
                wlog(f"{alias}: {left_out} events without project id not indexed", tag=TAG)
            return None, 0
        return project_id, _reindex(alias, project_id, ProgeoMeasureEvent.objects.using(alias).all())

    for project_id, rows in map_databases(work, aliases):
        if project_id is not None:
            counts[project_id] = rows
    for project_id, events in _default_events().items():
        if project_id not in counts:  # a project database's rows win over leftovers in "default"
            counts[project_id] = _reindex(DEFAULT_DB_ALIAS, project_id, events)
    ProgeoMeasureEventIndex.objects.using(DEFAULT_DB_ALIAS).exclude(project_id__in=list(counts)).delete()
    return counts


# ---------------------------------------------------------------------------- scoreboard points

def _qa_candidates(db, project_id=None, project_ids=None) -> list[tuple]:
    """[(check_key, points, user id, project id, location id, at)] of the
    scoreboard points the reviews and manual events in `db` are worth
    (readiness_qa.event_rated / region_marked). `project_id`: the project of
    `db`; None ("default"): the project of the device's location - only
    `project_ids` (None: all)."""
    reviews = ProgeoMeasureEventReview.objects.using(db).filter(user_id__isnull=False)
    marked = ProgeoMeasureEvent.objects.using(db).filter(origin=EventOrigin.MANUAL, created_by_id__isnull=False)
    if project_id is None:
        reviews = reviews.filter(event__device__location__project_id__isnull=False) \
            .annotate(project=F("event__device__location__project_id"))
        marked = marked.filter(device__location__project_id__isnull=False) \
            .annotate(project=F("device__location__project_id"))
        if project_ids is not None:
            reviews = reviews.filter(project__in=project_ids)
            marked = marked.filter(project__in=project_ids)
    else:
        reviews = reviews.annotate(project=Value(project_id))
        marked = marked.annotate(project=Value(project_id))
    rows = [
        # One per rated sensor; a whole-event review (sensor NULL) under the old key.
        (readiness_qa.event_rated_key(project, event_id, user_id, sensor_order), readiness_qa.EVENT_RATED_POINTS,
         user_id, project, location_id, at)
        for event_id, user_id, sensor_order, project, location_id, at in reviews.values_list(
            "event_id", "user_id", "sensor_order", "project", "event__device__location_id", "created_at")
    ]
    rows += [
        (readiness_qa.region_marked_key(project, event_id), readiness_qa.REGION_MARKED_POINTS,
         user_id, project, location_id, at)
        for event_id, user_id, project, location_id, at in marked.values_list(
            "pk", "created_by_id", "project", "device__location_id", "created")
    ]
    return rows


def backfill_qa_points(project_ids: list[int] | None = None) -> dict:
    """The scoreboard's points of the reviews and manual events saved before
    they were recorded (or missed meanwhile) - command
    backfill_measure_event_points. Reads the events like rebuild_index (the
    project databases plus the events still in "default"; `project_ids`
    None: all), writes the missing ProgeoQA rows in "default" at the time of
    the review / region, already notified (no toasts for old work), for
    staff members and superusers only. Rows there already are left as they
    are: running it again adds nothing. A merge or move copies events and
    reviews with new ids (a new check_key) but keeps their times - a review
    or region whose user has a row of its category at exactly its time
    already is the same work and gains nothing either. Counted: a rating of
    several sensors may save its rows at the same time, so each row there
    stands for one piece of work - the rows whose check_key is still a
    candidate's first, the rest for the copies.
    Returns {"rated": new rows, "marked": new rows}."""
    candidates = []
    if project_ids is not None:
        for project_id in project_ids:
            db = events_db(project_id)
            try:
                if db == DEFAULT_DB_ALIAS:
                    candidates += _qa_candidates(db, project_ids=[project_id])
                else:
                    candidates += _qa_candidates(db, project_id)
            finally:
                release_connection(db)
    else:
        aliases = []
        if split_enabled():
            aliases = [register_project_db(alias) for alias in existing_project_aliases(refresh=True)]
        projects = {alias: project_key_from_alias(alias) for alias in aliases}
        with_db = {project for project in projects.values() if isinstance(project, int)}
        # The database of devices without project: nothing to credit (like rebuild_index).
        for rows in map_databases(lambda alias: _qa_candidates(alias, projects[alias]),
                                  [alias for alias in aliases if isinstance(projects[alias], int)]):
            candidates += rows
        # Leftovers in "default" of a project with its own database: its database's rows win.
        candidates += [row for row in _qa_candidates(DEFAULT_DB_ALIAS) if row[3] not in with_db]

    db = router.db_for_write(ProgeoQA)
    existing = ProgeoQA.objects.using(db).filter(
        Q(check_key__startswith=f"{readiness_qa.EVENT_RATED_KEY}:")
        | Q(check_key__startswith=f"{readiness_qa.REGION_MARKED_KEY}:")
    ).values_list("check_key", "user_id", "created")
    # check_key -> (category, user, time); the rows per (category, user, time) not yet
    # matched to a candidate - the same work under a new id (a copy).
    recorded = {key: (readiness_qa.qa_category(key), user_id, created) for key, user_id, created in existing}
    spare = Counter(recorded.values())
    for key in {row[0] for row in candidates} & recorded.keys():
        spare[recorded[key]] -= 1
    seen = set(recorded)
    users = set(User.objects.using(db).filter(Q(is_staff=True) | Q(is_superuser=True))
                .filter(pk__in={row[2] for row in candidates}).values_list("pk", flat=True))
    facts = readiness_qa.location_facts({row[4] for row in candidates})
    now = timezone.now()
    new = []
    for key, points, user_id, project_id, location_id, at in candidates:
        if key in seen or user_id not in users:
            continue
        seen.add(key)
        work = (readiness_qa.qa_category(key), user_id, at)
        if spare[work] > 0:
            spare[work] -= 1
            continue
        new.append(readiness_qa.measure_event_row(key, points, user_id, project_id, location_id, at or now,
                                                  facts=facts.get(location_id), notified_at=now))
    ProgeoQA.objects.using(db).bulk_create(new, batch_size=500, ignore_conflicts=True)
    if new:
        readiness_qa.broadcast_update([], "award", using=db)
    rated = sum(1 for row in new if row.check_key.startswith(f"{readiness_qa.EVENT_RATED_KEY}:"))
    return {"rated": rated, "marked": len(new) - rated}
