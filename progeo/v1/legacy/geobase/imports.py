"""Importing what the GeobaseWEB endpoints receive into the portal's devices
and measurements (called by the Celery task import_geobase_upload, or
`manage.py geobase_import` to replay stored files):

- Afvalzorg files/database_*.zip (geologger): one ProgeoDevice per
  measuring section "Abschnitt" (MEA_11, MEA_12, ...) of the station, one
  ProgeoMeasurePoint per electrode (RD coordinates), the runs by their Job:
  - Dichtungskontrolle (Job 2, three runs per cycle): one ProgeoMeasurement
    per cycle and section, per electrode the mean of the runs - Ohne ->
    eigenpotenzial, Mit -> wirkpotenzial in µV - at the time of the first
    run; the single runs stay in raw_data "runs";
  - Ankopplung (Job 1, one per cycle, the logger's check of its electrodes):
    a ProgeoCouplingRun each, shown on a tab of its own;
  and the station's Lageplan, drawn from the database (lageplan.py).
- krefeld files/TAB.HTM (geologger status table): one measurement per row
  (Störung / Alarm / Status in raw_data); "Alarm: Ja" opens a ProgeoAlarm
  (or keeps the open one going) and notifies like any alarm, the next
  "Nein" row normalizes it.
- Afvalzorg files/smartex/s<time>.txt (smartex DATA.TXT): a measuring
  point per tap ("303-1", schema layout), one measurement per measuring
  block of the file: EP -> eigenpotenzial, MP -> wirkpotenzial.
- C2 <name>.tmd / .tld (geologger day files): like the databases - a
  device per section, a measurement per cycle, an Ankopplung run apart -
  but without coordinates: the electrodes are laid out as a schema, no
  Lageplan.

A station without project_id (sites.py) is not imported - the event says
so; the file stays and can be imported once the project is known. Every
import is idempotent: a run already stored (device + time + job) is skipped;
a cycle stored already takes the runs it lacks (a database uploaded while
the cycle was under way) and is computed again.

The endpoints are open (the loggers can't authenticate), so what arrives
live (catch.php -> import_upload(live=True)) is checked before it counts:
- times: none after tomorrow (any import), none older than LIVE_MAX_AGE
  (live) - left out, counted as `rejected`;
- structure: once a station has its devices, a live upload adds no device
  and no measuring point, moves no point and redraws no Lageplan - values of
  unknown points stay in raw_data "unknown";
- krefeld: a live "Alarm: Ja" older than LIVE_ALARM_MAX_AGE opens no alarm
  (it still prolongs an open one; "Nein" still normalizes).
What was left out becomes a warning: in the IMPORT event, and mailed to
ProGeo (mails.send_import_warning, once a day per station). A replay
(geobase_import) takes the stored history as it is - except the future.

The smartex alarm evaluation does not apply to these values (µV, other
rules - the geologger evaluates its runs itself), so it is never called
here; evaluate_measurements_db and check_existing_alarms_db skip geobase
devices (is_geobase_device) - krefeld's alarms follow its status rows only.
"""

import html
import re
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from html.parser import HTMLParser
from pathlib import Path

from django.db import transaction

from progeo.helper import heatmap_cache
from progeo.helper.basics import elog, ilog, wlog
from progeo.v1.legacy.geobase import lageplan, mdb, storage
from progeo.v1.legacy.geobase.sites import C2_RUN_FILE_PATTERN, SITES, Station

TAG = "[GEOBASE]"
RAW_HASH_PREFIX = "geobase-"
HARDWARE = "geologger"
ANKOPPLUNG, DICHTUNG = 1, 2
JOB_NAMES = {ANKOPPLUNG: "ankopplung", DICHTUNG: "dichtheit"}
# The Dichtungskontrolle runs of a cycle (3, hours apart - Afvalzorg's
# span the night) are closer than this; the cycles are a day or more apart.
CYCLE_GAP = timedelta(hours=12)
# How long before its first run a stored cycle can have begun.
CYCLE_LOOKBACK = timedelta(days=2)
# A run's time in raw_data "runs".
RUN_TIME_FORMAT = "%Y-%m-%d %H:%M:%S"
MICRO = 1_000_000
# Plausibility (ImportResult.accept_time): no time after tomorrow; live, none
# older than LIVE_MAX_AGE; a krefeld "Alarm: Ja" opens an alarm only while fresh.
FUTURE_TOLERANCE = timedelta(days=1)
LIVE_MAX_AGE = timedelta(days=30)
LIVE_ALARM_MAX_AGE = timedelta(hours=6)

_DATABASE_RE = re.compile(r"^files/database_\d{8}_\d{6}\.zip$")
_SMARTEX_RE = re.compile(r"^files/smartex/s\d+(?:_\d+)?\.txt$")
# C2's run files - also in year folders (2020/) of the old server.
_C2_RE = re.compile(rf"^(?:\d{{4}}/)?{C2_RUN_FILE_PATTERN}$")


def is_geobase_device(device) -> bool:
    return bool(device is not None and str(getattr(device, "raw_hash", "") or "").startswith(RAW_HASH_PREFIX))


def is_importable(site: str, relpath: str) -> bool:
    if site == "Afvalzorg":
        return bool(_DATABASE_RE.match(relpath) or _SMARTEX_RE.match(relpath))
    if site == "krefeld":
        return relpath == "files/TAB.HTM"
    if site == "C2":
        return bool(_C2_RE.match(relpath))
    return False


@dataclass
class ImportResult:
    station: str = ""
    created: int = 0
    skipped: int = 0
    # Stored cycles that took runs they lacked (_store_cycle).
    updated: int = 0
    # New Ankopplung runs (ProgeoCouplingRun).
    coupling: int = 0
    points: int = 0
    alarms: int = 0
    # The generated Lageplan: created / updated / unchanged / kept / failed: ...
    plan: str = ""
    reason: str = ""
    # A live upload (catch.php), not a replay of stored files: the station's
    # structure is locked and old times are refused (see the module).
    live: bool = False
    # Runs / rows / blocks left out for their time (accept_time).
    rejected: int = 0
    # What was not imported as sent - logged, mailed to ProGeo.
    warnings: list[str] = field(default_factory=list)
    now: datetime = field(default_factory=lambda: _now())
    # Live: did the station have devices before this import (the first
    # contact creates all of them)? Set by the first _device call.
    station_known: bool | None = None
    _refused_times: dict = field(default_factory=dict, repr=False)

    def accept_time(self, when: datetime) -> bool:
        """False (counted in `rejected`) for a time after tomorrow - no
        logger measures the future - and, live, for one older than
        LIVE_MAX_AGE: a station sends its runs within days."""
        if when > self.now + FUTURE_TOLERANCE:
            problem = "in der Zukunft"
        elif self.live and when < self.now - LIVE_MAX_AGE:
            problem = f"älter als {LIVE_MAX_AGE.days} Tage"
        else:
            return True
        self.rejected += 1
        self._refused_times.setdefault(problem, []).append(when)
        return False

    def finish(self) -> "ImportResult":
        for problem, times in self._refused_times.items():
            self.warnings.append(f"{len(times)} Messung(en) verworfen, Zeit {problem}:"
                                 f" {min(times):%d.%m.%Y %H:%M} bis {max(times):%d.%m.%Y %H:%M}")
        self._refused_times = {}
        return self


def _now() -> datetime:
    # USE_TZ = False: naive local time, like the loggers' timestamps.
    return datetime.now()


def _listed(names, limit=10) -> str:
    names = list(names)
    return ", ".join(map(str, names[:limit])) + (f" (+{len(names) - limit})" if len(names) > limit else "")


def import_upload(site: str, relpath: str, live: bool = False) -> ImportResult:
    """Import one stored upload and log the outcome as a GeobaseEvent;
    `live`: just received by catch.php (the checks of the module) - a
    replay (geobase_import) imports the stored history as it is."""
    from progeo.v1.legacy.geobase import mails
    from progeo.v1.models import GeobaseEvent

    path = storage.site_dir(site) / relpath
    try:
        if site == "krefeld":
            result = import_status_table(path, SITES["krefeld"].stations["kre"], live=live)
        elif site == "C2":
            result = import_c2(path, SITES["C2"].stations["c2"], live=live)
        elif _SMARTEX_RE.match(relpath):
            result = import_smartex(path, SITES["Afvalzorg"].stations["smx"], live=live)
        else:
            result = import_database(path, site, live=live)
        result.finish()
    except (mdb.MdbError, OSError, ValueError) as error:
        elog(f"{site}: import of {relpath} failed: {error}", tag=TAG)
        GeobaseEvent.objects.using("default").create(
            site=site, kind=GeobaseEvent.Kind.ERROR, name=Path(relpath).name[:255],
            detail={"reason": f"import failed: {error}", "file": relpath},
        )
        return ImportResult(reason=str(error))

    GeobaseEvent.objects.using("default").create(
        site=site, station=result.station, name=Path(relpath).name[:255],
        # A reason without an exception: skipped on purpose (no project_id,
        # nothing in the file) - not an error.
        kind=GeobaseEvent.Kind.IMPORT,
        detail={"file": relpath, "created": result.created, "skipped": result.skipped,
                "updated": result.updated, "coupling": result.coupling, "points": result.points,
                "alarms": result.alarms, "plan": result.plan, "reason": result.reason, "live": live, "rejected": result.rejected,
                "warnings": result.warnings},
    )
    if result.reason:
        wlog(f"{site}: {relpath}: {result.reason}", tag=TAG)
    else:
        ilog(f"{site}: {relpath}: {result.created} measurements, {result.updated} completed,"
             f" {result.coupling} Ankopplung runs, {result.skipped} known", tag=TAG)
    if result.warnings:
        wlog(f"{site}: {relpath}: {'; '.join(result.warnings)}", tag=TAG)
        mails.send_import_warning(site, result.station, relpath, result.warnings)
    return result


# -------------------------------------------------------------- devices

def _device(station: Station, key: str, label: str, sensor_count: int | None = None,
            result: ImportResult | None = None):
    """(device, database) of one station part, created on first contact in
    the station's project (and its project database). Live (result.live):
    a station that has its devices gets no new one - (None, database)."""
    from progeo.v1.legacy.executor import forget_ingest_db, get_or_create_device, ingest_db
    from progeo.v1.models import ProgeoDevice, ProgeoLocation

    raw_hash = f"{RAW_HASH_PREFIX}{station.code}-{key}".lower()
    project_type = ProgeoLocation.PROJECT_TYPE_CHOICES.GEOLOGGER
    db_name = ingest_db(station.project_id, raw_hash, project_type=project_type)
    if _activate_project_database(station.project_id, db_name):
        forget_ingest_db(raw_hash)
        db_name = ingest_db(station.project_id, raw_hash, project_type=project_type)
    if result is not None and result.live:
        devices = ProgeoDevice.objects.using(db_name)
        if result.station_known is None:
            result.station_known = devices.filter(
                raw_hash__startswith=f"{RAW_HASH_PREFIX}{station.code}-".lower()).exists()
        if result.station_known and not devices.filter(raw_hash=raw_hash).exists():
            result.warnings.append(f"Neues Gerät {label} nicht angelegt (die Station hat ihre Geräte schon)")
            return None, db_name
    device = get_or_create_device(
        station.project_id, raw_hash=raw_hash, device_type=ProgeoDevice.DeviceType.LEGACY,
        project_type=project_type, db_name=db_name,
    )
    changes = {}
    if not device.hardware:
        changes["hardware"] = HARDWARE
    if not device.mac:
        # The name shown in the device lists.
        changes["mac"] = label
    if sensor_count and device.sensor_count != sensor_count:
        changes["sensor_count"] = sensor_count
    if changes:
        ProgeoDevice.objects.using(db_name).filter(pk=device.pk).update(**changes)
        for field, value in changes.items():
            setattr(device, field, value)
    return device, db_name


def _activate_project_database(project_id: int, db_name: str) -> bool:
    """With PROJECT_DB_SPLIT, a project without its own database gets it now,
    before the import writes. Else the first device lands in "default", its
    signal queues activate_project_database in Celery, and that moves the
    devices and points out of "default" while the import still writes
    measurements of them there (IntegrityError: device not present).
    True: look the database up again (activated now, or "default" came from
    the ingest cache of a moment before the activation)."""
    from django.db import DEFAULT_DB_ALIAS

    from progeo.helper.project_dbs import existing_project_aliases, project_alias, split_enabled

    if not split_enabled() or db_name != DEFAULT_DB_ALIAS:
        return False
    if project_alias(project_id) in existing_project_aliases(refresh=True):
        return True
    from progeo.helper.project_db_move import target_database

    alias = target_database(project_id)  # creates it, moves what "default" holds of the project
    ilog(f"project {project_id}: database {alias} activated for the import", tag=TAG)
    return True


# ------------------------------------------------------------ geologger

def station_for_project(site: str, project_rows: list[dict]) -> Station | None:
    """The station whose name is the database's Projekt.BVNamekurz."""
    names = {str(row.get("BVNamekurz") or "").strip().lower() for row in project_rows}
    names.discard("")
    for station in SITES[site].stations.values():
        if station.name.lower() in names:
            return station
    return None


def _electrode_key(abschnitt: int, busleitung: int, abgriff: int) -> str:
    return f"{abschnitt}-{busleitung}-{abgriff}"


def _plan_positions(abschnitt, electrodes, window) -> dict:
    """point name -> the point's fields, in (Busleitung, Abgriff) order: RD
    position, nx/ny fractions of the station's Lageplan (lageplan.PlanWindow,
    north up)."""
    return {_electrode_key(abschnitt, bus, abgriff): {"x": x, "y": y, "nx": window.nx(x), "ny": window.ny(y)}
            for (bus, abgriff), (x, y) in sorted(electrodes.items())}


def _schema_positions(cells, min_columns=1) -> dict:
    """(row, column) -> point fields, for points without coordinates: a
    schema - one row per line (sorted), the points along it by their number.
    x/y and grid_x/grid_y are column and row (no meters), nx/ny the cell
    centres."""
    rows = sorted({row for row, _column in cells})
    row_of = {row: index for index, row in enumerate(rows)}
    columns = max([min_columns, *(column for _row, column in cells)])
    return {
        (row, column): {
            "x": float(column), "y": float(row_of[row] + 1), "grid_x": column, "grid_y": row_of[row] + 1,
            "nx": (column - 0.5) / columns, "ny": (row_of[row] + 0.5) / len(rows),
        }
        for row, column in sorted(cells)
    }


def _sync_points(device, db_name, positions, result: ImportResult | None = None,
                 warn_moves: bool = True) -> dict[str, int]:
    """point name -> input of the device's points (1-based index into its
    measurements' lists; `positions`: name -> point fields, in the order new
    points are appended). Known points keep their input (by name), so
    earlier measurements stay valid - and are moved along when their
    position changes (the plan's window, an electrode's RD position). A
    point's sensor_order is first_sensor_order + input - 1; a new one may
    collide with the next device's until _number_location renumbers.

    Live (result.live) on a device with points: no point is added or moved -
    a warning instead (`warn_moves`: False for schema layouts, whose cells
    shift with the rows of the file, not with the ground)."""
    from progeo.v1.models import ProgeoMeasurePoint

    points = {point.name: point for point in ProgeoMeasurePoint.objects.using(db_name).filter(device_id=device.pk)
              if point.name}
    locked = bool(result is not None and result.live and points)
    first = device.first_sensor_order or 1
    orders = {name: point.sensor_order - first + 1 for name, point in points.items()}
    next_order = max(orders.values(), default=0) + 1
    new_points, moved, fields = [], [], set()
    refused, kept = [], []
    for key, position in positions.items():
        fields.update(position)
        point = points.get(key)
        if point is not None:
            if any(abs((getattr(point, name) or 0) - value) > 1e-9 for name, value in position.items()):
                if locked:
                    kept.append(key)
                    continue
                for name, value in position.items():
                    setattr(point, name, value)
                moved.append(point)
            continue
        if locked:
            refused.append(key)
            continue
        orders[key] = next_order
        new_points.append(ProgeoMeasurePoint(
            location_id=device.location_id, device_id=device.pk, name=key, sensor_order=first + next_order - 1,
            **{"grid_x": 0, "grid_y": 0, **position},
        ))
        next_order += 1
    if new_points:
        ProgeoMeasurePoint.objects.using(db_name).bulk_create(new_points)
    if moved:
        ProgeoMeasurePoint.objects.using(db_name).bulk_update(moved, sorted(fields))
    if refused:
        result.warnings.append(f"{device.mac or device.pk}: {len(refused)} neue Messpunkte nicht angelegt"
                               f" ({_listed(refused)}) - ihre Werte stehen in raw_data unknown")
    if kept and warn_moves:
        result.warnings.append(f"{device.mac or device.pk}: {len(kept)} Messpunkte mit neuer Position nicht"
                               f" verschoben ({_listed(kept)})")
    return orders


def _number_location(db_name, location_id) -> None:
    """Give each device of the location its own block of sensor numbers -
    sensor_order is the location's numbering: input i of a device is the
    point first_sensor_order + i - 1 (ProgeoDevice.sensor_order_of, the
    heatmap, device_inputs.device_lookup). The sections (devices, by pk:
    MEA_11, MEA_12, ...) one after the other, each as long as its highest
    input; a device's inputs - and so its measurements - stay as they are,
    only first_sensor_order and the points' sensor_order move. Repairs the
    numbering of older imports too (every section from 1). A location with
    points or devices of another kind is left alone."""
    from progeo.v1.models import ProgeoDevice, ProgeoMeasurePoint

    devices = list(ProgeoDevice.objects.using(db_name).filter(location_id=location_id).order_by("pk"))
    points = list(ProgeoMeasurePoint.objects.using(db_name).filter(location_id=location_id))
    ids = {device.pk for device in devices}
    if not all(is_geobase_device(device) for device in devices) or any(p.device_id not in ids for p in points):
        orders = [point.sensor_order for point in points]
        if len(orders) != len(set(orders)):
            wlog(f"location {location_id}: sensor numbers used twice - not geobase's alone, left as they are",
                 tag=TAG)
        return
    by_device = defaultdict(list)
    for point in points:
        by_device[point.device_id].append(point)
    start, renumbered = 1, []
    for device in devices:
        first = device.first_sensor_order or 1
        mine = by_device.get(device.pk, [])
        inputs = {point.pk: point.sensor_order - first + 1 for point in mine}
        if not inputs:
            continue
        if min(inputs.values()) < 1:
            # Not this numbering: keep the points' order within the device.
            inputs = {point.pk: index for index, point in enumerate(sorted(mine, key=lambda p: p.sensor_order), 1)}
        for point in mine:
            order = start + inputs[point.pk] - 1
            if point.sensor_order != order:
                point.sensor_order = order
                renumbered.append(point)
        size = max(inputs.values())
        if (first, device.sensor_count) != (start, size):
            ProgeoDevice.objects.using(db_name).filter(pk=device.pk).update(first_sensor_order=start, sensor_count=size)
        start += size
    if renumbered:
        ProgeoMeasurePoint.objects.using(db_name).bulk_update(renumbered, ["sensor_order"])
        ilog(f"location {location_id}: {len(renumbered)} measuring points renumbered", tag=TAG)


def _stempel_info(row: dict) -> dict:
    info = {}
    for column in ("Referenzpunkt", "Messspannung", "Messerder", "Gebaeude", "GEModus", "ConfTyp"):
        value = mdb.to_int(row.get(column))
        if value is not None:
            info[column.lower()] = value
    count = mdb.to_int(row.get("GECount")) or 0
    info["ge"] = [mdb.to_int(row.get(f"GE__{i}")) for i in range(1, 5)][:max(count, 0)]
    for column in ("SignalU", "SignalI"):
        value = mdb.to_float(row.get(column))
        if value is not None:
            info[column.lower()] = value
    return info


def import_database(zip_path: Path, site: str = "Afvalzorg", tables: dict | None = None,
                    live: bool = False) -> ImportResult:
    """Import one geologger database (tables: already read, for tests)."""
    tables = tables if tables is not None else mdb.read_zip(zip_path)
    station = station_for_project(site, tables.get("Projekt", []))
    if station is None:
        names = [row.get("BVNamekurz") for row in tables.get("Projekt", [])]
        return ImportResult(reason=f"no station for Projekt {names}", live=live)
    result = ImportResult(station=station.code, live=live)
    if station.project_id is None:
        result.reason = f"{station.name}: no project_id configured (sites.py)"
        return result

    electrodes = defaultdict(dict)  # abschnitt -> {(bus, abgriff): (x, y)}
    for row in tables.get("Koordges", []):
        abschnitt, bus, abgriff = (mdb.to_int(row.get(k)) for k in ("Abschnitt", "Busleitung", "Abgriff"))
        x, y = mdb.to_float(row.get("XKoord")), mdb.to_float(row.get("YKoord"))
        if None in (abschnitt, bus, abgriff, x, y):
            continue
        electrodes[abschnitt][(bus, abgriff)] = (x, y)
    all_xy = [xy for section in electrodes.values() for xy in section.values()]
    if not all_xy:
        result.reason = "no electrodes (Koordges empty)"
        return result
    drawing = lageplan.parse_drawing(tables.get("KoordZusatz", []))
    window = lageplan.plan_window(all_xy, drawing)

    stempel = {}
    for row in tables.get("Stempel", []):
        when = mdb.to_datetime(row.get("Stempel"))
        abschnitt, job = mdb.to_int(row.get("Abschnitt")), mdb.to_int(row.get("Job"))
        if when is not None and abschnitt is not None and job is not None:
            stempel[(when, abschnitt, job)] = _stempel_info(row)

    runs = defaultdict(list)
    for row in tables.get("Messdaten", []):
        when = mdb.to_datetime(row.get("Stempel"))
        abschnitt, job = mdb.to_int(row.get("Abschnitt")), mdb.to_int(row.get("Job"))
        if when is None or abschnitt is None or job is None:
            continue
        runs[(when, abschnitt, job)].append(row)

    devices = {}
    for abschnitt in sorted({key[1] for key in runs} | set(electrodes)):
        if abschnitt not in electrodes:
            continue
        device, db_name = _device(station, f"mea{abschnitt}", f"MEA_{abschnitt}", len(electrodes[abschnitt]),
                                  result=result)
        if device is None:
            continue  # live: its runs are skipped as of an unknown section
        orders = _sync_points(device, db_name, _plan_positions(abschnitt, electrodes[abschnitt], window), result)
        result.points += len(orders)
        devices[abschnitt] = (device, db_name, orders)
    if devices:
        device, db_name, _orders = next(iter(devices.values()))
        _number_location(db_name, device.location_id)
        try:
            result.plan = lageplan.sync_lageplan(device.location_id, db_name, station.code, station.name,
                                                 window, drawing, keep_existing=live)
        except (OSError, ValueError) as error:
            # The measurements matter more than their background.
            elog(f"{station.name}: Lageplan failed: {error!r}", tag=TAG)
            result.plan = f"failed: {error}"
        if result.plan == "kept":
            result.warnings.append("Die Datenbank zeichnet einen anderen Lageplan - der bestehende bleibt")

    _store_runs(result, devices, station, site, zip_path.name, runs, stempel)
    return result


def _store_runs(result, devices, station, site, file_name, runs, stempel, fill_stempel=False):
    """Store the runs ((when, abschnitt, job) -> Messdaten rows): an
    Ankopplung run (Job 1) as a ProgeoCouplingRun, the Dichtungskontrolle
    runs (Job 2) of a cycle as one measurement (_store_cycle). Runs stored
    already are skipped; `fill_stempel`: a known run without its Stempel
    info gets it (C2's .tld comes after the .tmd)."""
    dichtung = defaultdict(list)  # abschnitt -> [run], in time order
    for (when, abschnitt, job), rows in sorted(runs.items()):
        if not result.accept_time(when):
            continue
        if abschnitt not in devices:
            wlog(f"{file_name}: run {when} of unknown section {abschnitt} - skipped", tag=TAG)
            result.skipped += 1
            continue
        orders = devices[abschnitt][2]
        run = _run(orders, abschnitt, rows, when, file_name, stempel.get((when, abschnitt, job), {}))
        if job == DICHTUNG:
            dichtung[abschnitt].append(run)
        elif job == ANKOPPLUNG:
            _store_coupling(result, devices[abschnitt], station, site, abschnitt, run, fill_stempel)
        else:
            wlog(f"{file_name}: run {when} of section {abschnitt} with unknown job {job} - skipped", tag=TAG)
            result.skipped += 1
    for abschnitt, section_runs in dichtung.items():
        for cycle in _cycles(section_runs):
            _store_cycle(result, devices[abschnitt], station, site, abschnitt, cycle, fill_stempel)


def _microvolt(value) -> int | None:
    number = mdb.to_float(value)
    return None if number is None else round(number * MICRO)


def _run(orders, abschnitt, rows, when, file_name, stempel_info) -> dict:
    """One run's values by sensor_order - 1 (None: no value), as kept in
    raw_data: Ohne -> eigenpotenzial, Mit -> wirkpotenzial in µV, Differenz
    in V; "unknown": electrodes of the run that are no point of the section."""
    size = max(orders.values(), default=0)
    eigen, wirk, differenz = [None] * size, [None] * size, [None] * size
    unknown = []
    for row in rows:
        bus, abgriff = mdb.to_int(row.get("Busleitung")), mdb.to_int(row.get("Anschluß") or row.get("Anschluss"))
        order = orders.get(_electrode_key(abschnitt, bus, abgriff)) if None not in (bus, abgriff) else None
        ohne, mit = _microvolt(row.get("Ohne")), _microvolt(row.get("Mit"))
        if order is None or ohne is None or mit is None:
            unknown.append(_electrode_key(abschnitt, bus, abgriff))
            continue
        eigen[order - 1], wirk[order - 1] = ohne, mit
        diff = mdb.to_float(row.get("Differenz"))
        differenz[order - 1] = None if diff is None else round(diff, 7)
    run = {"time": when.strftime(RUN_TIME_FORMAT), "file": file_name, "stempel": stempel_info,
           "eigenpotenzial": eigen, "wirkpotenzial": wirk, "differenz": differenz}
    if unknown:
        run["unknown"] = unknown[:50]
    return run


def _run_time(run) -> datetime:
    return datetime.strptime(run["time"], RUN_TIME_FORMAT)


def _cycles(runs):
    """The Dichtungskontrolle runs of a section (in time order) by cycle: a
    run more than CYCLE_GAP after the one before starts the next."""
    cycle = []
    for run in runs:
        if cycle and _run_time(run) - _run_time(cycle[-1]) > CYCLE_GAP:
            yield cycle
            cycle = []
        cycle.append(run)
    if cycle:
        yield cycle


def _base_raw_data(station, site, abschnitt, job, file_name) -> dict:
    return {"source": "geobase", "site": site, "station": station.code, "file": file_name,
            "abschnitt": abschnitt, "job": job, "job_name": JOB_NAMES[job], "unit": "uV"}


def _filled(known_runs, new_runs) -> bool:
    """Give the known runs without Stempel info that of the same run in
    `new_runs`; whether one got it."""
    info = {run["time"]: run["stempel"] for run in new_runs if run["stempel"]}
    filled = False
    for run in known_runs:
        if not run.get("stempel") and info.get(run["time"]):
            run["stempel"] = info[run["time"]]
            filled = True
    return filled


def _known_cycle(device, db_name, first, last):
    """The stored cycle measurement with a run within CYCLE_GAP of
    [first, last], if any."""
    from progeo.v1.models import ProgeoMeasurement

    since, until = first - CYCLE_LOOKBACK, last + CYCLE_GAP
    candidates = ProgeoMeasurement.objects.using(db_name).filter(
        device_id=device.pk, raw_data__job=DICHTUNG, raw_data__has_key="runs",
        # last_fetched too: the partition key narrows the partitions read.
        last_fetched__gte=since, last_fetched__lte=until, last_updated__gte=since, last_updated__lte=until,
    ).order_by("last_updated")
    for measurement in candidates:
        times = [_run_time(run) for run in measurement.raw_data["runs"]]
        if times and max(times) >= first - CYCLE_GAP and min(times) <= last + CYCLE_GAP:
            return measurement
    return None


def _store_cycle(result, section, station, site, abschnitt, runs, fill_stempel):
    """The Dichtungskontrolle runs of one cycle as one measurement: per
    electrode the mean of the runs' values (eigen / wirk; a run without a
    value for it is left out), at the time of the cycle's first run; the
    runs themselves in raw_data "runs". A cycle stored already (a run of it
    within CYCLE_GAP of these) takes the runs it lacks - a database uploaded
    while the cycle was under way - and is computed again."""
    from progeo.v1.models import ProgeoMeasurement

    device, db_name, orders = section
    first = _run_time(runs[0])
    known = _known_cycle(device, db_name, first, _run_time(runs[-1]))
    if known is None:
        raw_data = _cycle_raw_data(_base_raw_data(station, site, abschnitt, DICHTUNG, runs[0]["file"]), runs, orders)
        eigen, wirk = _cycle_values(runs, orders)
        _save_measurement(db_name, ProgeoMeasurement(
            device_id=device.pk, project_id=station.project_id,
            eigenpotenzial=eigen, wirkpotenzial=wirk, raw_data=raw_data,
            # The cycle's own time - also the receive time (partition key):
            # a cycle arrives hours or a day later, the cycles stay apart on
            # the time axis.
            last_fetched=first, last_updated=first,
        ))
        result.created += 1
        return

    known_runs = [dict(run) for run in known.raw_data["runs"]]
    times = {run["time"] for run in known_runs}
    added = [run for run in runs if run["time"] not in times]
    result.skipped += len(runs) - len(added)
    filled = fill_stempel and _filled(known_runs, runs)
    if not added and not filled:
        return
    all_runs = sorted(known_runs + added, key=lambda run: run["time"])
    eigen, wirk = _cycle_values(all_runs, orders)
    when = _run_time(all_runs[0])
    base = {key: value for key, value in known.raw_data.items() if key not in CYCLE_KEYS}
    ProgeoMeasurement.objects.using(db_name).filter(pk=known.pk).update(
        eigenpotenzial=eigen, wirkpotenzial=wirk, raw_data=_cycle_raw_data(base, all_runs, orders),
        last_fetched=when, last_updated=when,
    )
    # Values changed in place: the cached heatmap frames don't see it.
    heatmap_cache.forget_database(db_name)
    if added:
        result.updated += 1


# What _cycle_raw_data computes from the runs.
CYCLE_KEYS = ("aggregate", "stempel", "differenz", "missing", "unknown", "runs")


def _cycle_size(runs, orders) -> int:
    return max([max(orders.values(), default=0)] + [len(run["eigenpotenzial"]) for run in runs])


def _mean(values) -> float | None:
    values = [value for value in values if value is not None]
    return sum(values) / len(values) if values else None


def _at(values, index):
    return values[index] if index < len(values) else None


def _cycle_values(runs, orders) -> tuple[list[int], list[int]]:
    """(eigen, wirk): per electrode the mean over the runs, in µV - 0 where
    no run has a value (like a missing value of a single run)."""
    size = _cycle_size(runs, orders)
    lists = []
    for key in ("eigenpotenzial", "wirkpotenzial"):
        means = [_mean(_at(run[key], index) for run in runs) for index in range(size)]
        lists.append([0 if mean is None else round(mean) for mean in means])
    return lists[0], lists[1]


def _cycle_raw_data(base, runs, orders) -> dict:
    size = _cycle_size(runs, orders)
    differenz = [_mean(_at(run["differenz"], index) for run in runs) for index in range(size)]
    raw_data = {
        **base,
        # eigen / wirk (and differenz) are the means of the cycle's runs.
        "aggregate": "mean",
        # The first run's that has one: the runs of a cycle measure alike.
        "stempel": next((run["stempel"] for run in runs if run["stempel"]), {}),
        "differenz": [None if value is None else round(value, 7) for value in differenz],
        # Electrodes of the section without a value in any run (0 in the lists).
        "missing": [index + 1 for index in range(size)
                    if all(_at(run["eigenpotenzial"], index) is None for run in runs)],
        "runs": runs,
    }
    unknown = sorted({key for run in runs for key in run.get("unknown", ())})
    if unknown:
        raw_data["unknown"] = unknown[:50]
    return raw_data


def _store_coupling(result, section, station, site, abschnitt, run, fill_stempel):
    """An Ankopplung run as a ProgeoCouplingRun - once (device + time)."""
    from progeo.v1.models import ProgeoCouplingRun

    device, db_name, _orders = section
    when = _run_time(run)
    known = ProgeoCouplingRun.objects.using(db_name).filter(device_id=device.pk, measured=when).first()
    if known is not None:
        if fill_stempel and run["stempel"] and not known.raw_data.get("stempel"):
            known.raw_data = {**known.raw_data, "stempel": run["stempel"]}
            known.save(using=db_name, update_fields=["raw_data"])
        result.skipped += 1
        return
    raw_data = {
        **_base_raw_data(station, site, abschnitt, ANKOPPLUNG, run["file"]),
        "stempel": run["stempel"],
        "differenz": run["differenz"],
        # Electrodes of the section without a value in this run (0 in the lists).
        "missing": [index + 1 for index, value in enumerate(run["eigenpotenzial"]) if value is None],
    }
    if run.get("unknown"):
        raw_data["unknown"] = run["unknown"]
    ProgeoCouplingRun.objects.using(db_name).create(
        device_id=device.pk, measured=when, raw_data=raw_data,
        eigenpotenzial=[value or 0 for value in run["eigenpotenzial"]],
        wirkpotenzial=[value or 0 for value in run["wirkpotenzial"]],
    )
    result.coupling += 1


def _save_measurement(db_name, measurement):
    # RootModel.save() stamps last_fetched with "now" unless told not to.
    with transaction.atomic(using=db_name):
        measurement.save(using=db_name, force_insert=True, last_fetched=False)


# ------------------------------------------------------- krefeld status

class _TableParser(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.rows, self._row, self._cell = [], None, None

    def handle_starttag(self, tag, attrs):
        if tag == "tr":
            self._row = []
        elif tag in ("td", "th") and self._row is not None:
            self._cell = []

    def handle_endtag(self, tag):
        if tag in ("td", "th") and self._row is not None and self._cell is not None:
            self._row.append(" ".join("".join(self._cell).split()))
            self._cell = None
        elif tag == "tr" and self._row is not None:
            self.rows.append(self._row)
            self._row = None

    def handle_data(self, data):
        if self._cell is not None:
            self._cell.append(data)


def parse_status_table(text: str) -> list[dict]:
    """The rows of TAB.HTM: Datum | Störung | Alarm | Status ("Ja"/"Nein")."""
    parser = _TableParser()
    parser.feed(text)
    rows = []
    for cells in parser.rows:
        if len(cells) < 4:
            continue
        try:
            when = datetime.strptime(cells[0], "%d.%m.%Y %H:%M:%S")
        except ValueError:
            continue  # the header row
        rows.append({
            "time": when,
            "stoerung": cells[1].strip().lower() == "ja",
            "alarm": cells[2].strip().lower() == "ja",
            "status": html.unescape(cells[3]).strip(),
        })
    return rows


def import_status_table(path: Path, station: Station, live: bool = False) -> ImportResult:
    from progeo.v1.models import ProgeoMeasurement

    result = ImportResult(station=station.code, live=live)
    rows = parse_status_table(path.read_bytes().decode("latin-1"))
    if station.project_id is None:
        result.reason = f"{station.name}: no project_id configured (sites.py)"
        return result
    rows = [row for row in rows if result.accept_time(row["time"])]
    if not rows:
        result.reason = "no rows"
        return result
    device, db_name = _device(station, "status", station.name, result=result)
    if device is None:
        result.reason = "no device"
        return result
    known = set(
        ProgeoMeasurement.objects.using(db_name)
        .filter(device_id=device.pk, last_updated__in=[row["time"] for row in rows])
        .values_list("last_updated", flat=True)
    )
    new = [
        ProgeoMeasurement(
            device_id=device.pk, project_id=station.project_id, last_fetched=row["time"], last_updated=row["time"],
            raw_data={"source": "geobase", "site": "krefeld", "station": station.code, "file": path.name,
                      "stoerung": row["stoerung"], "alarm": row["alarm"], "status": row["status"]},
        )
        for row in rows if row["time"] not in known
    ]
    if new:
        ProgeoMeasurement.objects.using(db_name).bulk_create(new)
    result.created, result.skipped = len(new), len(rows) - len(new)
    result.alarms = _follow_status_alarms(device, db_name, sorted(new, key=lambda m: m.last_updated), result)
    return result


def _follow_status_alarms(device, db_name, measurements, result: ImportResult) -> int:
    """The alarm of the status rows, oldest first: "Alarm: Ja" opens a
    ProgeoAlarm or prolongs the open one, "Nein" normalizes it (still NEU:
    resolved by itself -> GELOEST). Live, a "Ja" older than
    LIVE_ALARM_MAX_AGE opens none (a warning). Returns the number of new
    alarms."""
    from progeo.helper.notifications import queue_alarm_notification
    from progeo.v1.creator import create_progeo_alarm_safe, find_overlapping_alarms
    from progeo.v1.models import ProgeoAlarm, ProgeoLocation

    location = ProgeoLocation.objects.using(db_name).filter(pk=device.location_id).first()
    created_count = 0
    stale = []
    for measurement in measurements:
        if not measurement.raw_data["alarm"]:
            open_alarms = ProgeoAlarm.objects.using(db_name).filter(
                measurement__device_id=device.pk, normalized_at__isnull=True)
            open_alarms.filter(status=ProgeoAlarm.Status.NEU).update(
                normalized_at=measurement.last_updated, status=ProgeoAlarm.Status.GELOEST)
            open_alarms.update(normalized_at=measurement.last_updated)
            continue
        if (result.live and measurement.last_updated < result.now - LIVE_ALARM_MAX_AGE
                and not find_overlapping_alarms(device, measurement.last_updated, db_name)):
            stale.append(measurement.last_updated)
            continue
        alarm, created = create_progeo_alarm_safe(
            measurement=measurement, triggered_at=measurement.last_updated, db=db_name)
        if created:
            created_count += 1
            wlog(f"krefeld: alarm {measurement.last_updated}: {measurement.raw_data['status']}", tag=TAG)
            # A replayed history is too old to notify (ALARM_NOTIFY_MAX_AGE_HOURS).
            queue_alarm_notification(alarm, location, db_name)
    if stale:
        result.warnings.append(
            f"{len(stale)} Zeile(n) mit Alarm älter als {LIVE_ALARM_MAX_AGE.seconds // 3600} h - kein Alarm"
            f" geöffnet: {min(stale):%d.%m.%Y %H:%M} bis {max(stale):%d.%m.%Y %H:%M}")
    return created_count


# --------------------------------------------------------- smartex DATA.TXT

_SMARTEX_ROW = re.compile(r"^\s*(\d+);\s*(\d+);((?:\s*-?\d+;)+)\s*(?:Temp\s*=\s*(-?[\d.]+))?")
_SMARTEX_TIME = re.compile(r"^(\d{2}\.\d{2}\.\d{4});(\d{2}:\d{2}:\d{2})")


def parse_smartex(text: str) -> dict:
    """DATA.TXT: "Projekt <n>", then measuring blocks - "<dd.mm.yyyy>;<hh:mm:ss>;",
    "Dachtemperaturen", " T1 = .. T2 = ..", per measuring tap
    "1;30301; -107;  627;  734; 1235;1; Temp = -99.0": the tap number (3
    digits group, 2 digits position: 30301 = 303-1), the computed potential
    (MP - EP), MP, EP, the diode voltage (a check value) - the first and the
    last number are always 1, kept as sent. A file holds ~4 blocks (some
    without tap rows - dropped)."""
    data = {"project": None, "blocks": []}
    block = None
    for line in text.splitlines():
        stripped = line.strip()
        time_match = _SMARTEX_TIME.match(stripped)
        if stripped.startswith("Projekt"):
            data["project"] = mdb.to_int(stripped.split()[-1])
        elif time_match:
            block = {"time": datetime.strptime(" ".join(time_match.groups()), "%d.%m.%Y %H:%M:%S"),
                     "temperatures": {}, "rows": []}
            data["blocks"].append(block)
        elif block is None:
            continue
        elif stripped.startswith("T1"):
            for name, value in re.findall(r"(T\d)\s*=\s*(-?[\d.]+)", stripped):
                block["temperatures"][name] = float(value)
        else:
            match = _SMARTEX_ROW.match(line)
            values = ([int(value) for value in match.group(3).replace(" ", "").strip(";").split(";")]
                      if match else [])
            if len(values) < 4:
                continue
            tap = int(match.group(2))
            block["rows"].append({
                "tap": f"{tap // 100}-{tap % 100}",
                "group": tap // 100,
                "position": tap % 100,
                "potential": values[0],
                "mp": values[1],
                "ep": values[2],
                "diode": values[3],
                # The always-1 numbers, as sent: before the tap, after the diode.
                "flags": [int(match.group(1)), *values[4:]],
                "temp": float(match.group(4)) if match.group(4) is not None else None,
            })
    data["blocks"] = [block for block in data["blocks"] if block["rows"]]
    return data


def import_smartex(path: Path, station: Station, live: bool = False) -> ImportResult:
    """One measurement per block: a measuring point per tap ("303-1", laid
    out as a schema - a row per group), EP -> eigenpotenzial, MP ->
    wirkpotenzial as sent (the pair |MP - EP| is the computed potential);
    the diode voltages and the rows themselves stay in raw_data."""
    from progeo.v1.models import ProgeoDevice, ProgeoMeasurement

    result = ImportResult(station=station.code, live=live)
    data = parse_smartex(path.read_bytes().decode("latin-1"))
    if station.project_id is None:
        result.reason = f"{station.name}: no project_id configured (sites.py)"
        return result
    data["blocks"] = [block for block in data["blocks"] if result.accept_time(block["time"])]
    if not data["blocks"]:
        result.reason = "no measurement in the file"
        return result
    device, db_name = _device(station, "data", station.name, result=result)
    if device is None:
        result.reason = "no device"
        return result
    cells = {(row["group"], row["position"]) for block in data["blocks"] for row in block["rows"]}
    orders = _sync_points(device, db_name, {
        f"{group}-{position}": fields for (group, position), fields in _schema_positions(cells).items()
    }, result, warn_moves=False)
    result.points = len(orders)
    if device.sensor_count != len(orders):
        ProgeoDevice.objects.using(db_name).filter(pk=device.pk).update(sensor_count=len(orders))
    size = max(orders.values())
    known = set(
        ProgeoMeasurement.objects.using(db_name)
        .filter(device_id=device.pk, last_updated__in=[block["time"] for block in data["blocks"]])
        .values_list("last_updated", flat=True)
    )
    for block in data["blocks"]:
        if block["time"] in known:
            result.skipped += 1
            continue
        known.add(block["time"])
        eigen, wirk, diode = [0] * size, [0] * size, [None] * size
        unknown = []
        for row in block["rows"]:
            if row["tap"] not in orders:
                unknown.append(row["tap"])  # live: a tap the device has no point for
                continue
            index = orders[row["tap"]] - 1
            eigen[index], wirk[index], diode[index] = row["ep"], row["mp"], row["diode"]
        seen = {orders[row["tap"]] for row in block["rows"] if row["tap"] in orders}
        raw_data = {"source": "geobase", "site": "Afvalzorg", "station": station.code, "file": path.name,
                    "smartex_project": data["project"], "temperatures": block["temperatures"],
                    # Diode voltage per point (index = sensor_order - 1) - a check value.
                    "diode": diode,
                    # The device's points this block has no row for (0 in the lists).
                    "missing": [order for order in range(1, size + 1) if order not in seen],
                    "rows": block["rows"]}
        if unknown:
            raw_data["unknown"] = unknown[:50]
        _save_measurement(db_name, ProgeoMeasurement(
            device_id=device.pk, project_id=station.project_id, last_fetched=block["time"],
            last_updated=block["time"],
            temperature=next((t for t in block["temperatures"].values() if t > -99), None),
            eigenpotenzial=eigen, wirkpotenzial=wirk, raw_data=raw_data,
        ))
        result.created += 1
    return result


# ------------------------------------------------------------------- C2

# The C2 logger's daily files are rows of its database tables, comma-separated,
# DOS (CRLF, ^Z at the end): .tmd = TMD (the values), .tld = Stempel (the runs)
# without their Kennummer.
C2_TMD_COLUMNS = ("Stempel", "Abschnitt", "Busleitung", "Anschluß", "Mit", "Ohne", "Differenz",
                  "n1", "Job", "n2", "n3", "n4")
C2_TLD_COLUMNS = ("Stempel", "Job", "Abschnitt", "Gebaeude", "Messerder", "Messspannung", "Referenzpunkt",
                  "GEModus", "ConfTyp", "GECount", "GE__1", "GE__2", "GE__3", "GE__4", "SignalU", "SignalI")
C2_TIME_FORMAT = "%d.%m.%Y %H:%M:%S"
# The schematic layout of electrodes without coordinates: one row per bus line.
C2_TAPS_PER_ROW = 40


def parse_c2_rows(text: str, columns: tuple[str, ...]) -> list[dict]:
    """The file's rows as {column: text}, "Stempel" as datetime; rows with
    another column count or an unreadable time are left out."""
    rows = []
    for line in text.replace("\x1a", "").splitlines():
        values = [value.strip() for value in line.split(",")]
        if len(values) != len(columns):
            continue
        row = dict(zip(columns, values, strict=True))
        try:
            row["Stempel"] = datetime.strptime(row["Stempel"], C2_TIME_FORMAT)
        except ValueError:
            continue
        rows.append(row)
    return rows


def _c2_positions(electrodes) -> dict[int, dict]:
    """abschnitt -> {point name: fields}: no coordinates exist - a schema
    with a row per bus line (the sections' lines one below the other), the
    electrodes along it (_schema_positions)."""
    schema = _schema_positions({((a, bus), abgriff) for a, bus, abgriff in electrodes}, C2_TAPS_PER_ROW)
    positions = defaultdict(dict)
    for ((abschnitt, bus), abgriff), fields in schema.items():
        positions[abschnitt][_electrode_key(abschnitt, bus, abgriff)] = fields
    return positions


def import_c2(path: Path, station: Station, live: bool = False) -> ImportResult:
    """One day of C2: <name>.tmd with the <name>.tld next to it, if there
    (it comes after the .tmd, if at all - its arrival fills in the Stempel
    info of the runs already stored)."""
    result = ImportResult(station=station.code, live=live)
    if station.project_id is None:
        result.reason = f"{station.name}: no project_id configured (sites.py)"
        return result
    tmd, tld = path.with_suffix(".tmd"), path.with_suffix(".tld")
    if not tmd.is_file():
        result.reason = f"no {tmd.name} for {path.name}"
        return result
    values = parse_c2_rows(tmd.read_bytes().decode("latin-1"), C2_TMD_COLUMNS)
    runs = defaultdict(list)
    electrodes = set()
    for row in values:
        abschnitt, job = mdb.to_int(row["Abschnitt"]), mdb.to_int(row["Job"])
        bus, abgriff = mdb.to_int(row["Busleitung"]), mdb.to_int(row["Anschluß"])
        if None in (abschnitt, job, bus, abgriff):
            continue
        electrodes.add((abschnitt, bus, abgriff))
        runs[(row["Stempel"], abschnitt, job)].append(row)
    if not runs:
        result.reason = f"no values in {tmd.name}"
        return result
    stempel = {}
    if tld.is_file():
        for row in parse_c2_rows(tld.read_bytes().decode("latin-1"), C2_TLD_COLUMNS):
            abschnitt, job = mdb.to_int(row["Abschnitt"]), mdb.to_int(row["Job"])
            if abschnitt is not None and job is not None:
                stempel[(row["Stempel"], abschnitt, job)] = _stempel_info(row)

    devices = {}
    for abschnitt, positions in sorted(_c2_positions(electrodes).items()):
        device, db_name = _device(station, f"mea{abschnitt}", f"MEA_{abschnitt}", len(positions), result=result)
        if device is None:
            continue
        orders = _sync_points(device, db_name, positions, result, warn_moves=False)
        result.points += len(orders)
        devices[abschnitt] = (device, db_name, orders)
    if devices:
        device, db_name, _orders = next(iter(devices.values()))
        _number_location(db_name, device.location_id)
    _store_runs(result, devices, station, "C2", tmd.name, runs, stempel, fill_stempel=True)
    return result


# ------------------------------------------------------------------ reset

def _station_databases(station: Station) -> list[str]:
    """Where a station's devices can be: "default" and, split on, its
    project's database (if it exists)."""
    from django.db import DEFAULT_DB_ALIAS

    from progeo.helper.project_dbs import existing_project_aliases, project_alias, register_project_db, split_enabled

    databases = [DEFAULT_DB_ALIAS]
    if split_enabled() and station.project_id is not None:
        alias = project_alias(station.project_id)
        if alias in existing_project_aliases(refresh=True):
            databases.append(register_project_db(alias))
    return databases


def reset_runs(site: str) -> dict[str, int]:
    """Delete the stored geologger runs of the site's stations - the
    measurements of the databases / C2 day files (raw_data "job") and the
    Ankopplung runs - to import them again (geobase_import --reset), e.g.
    after the import changed how it stores them. Devices, measuring points,
    Lageplans and the other measurements (krefeld status rows, smartex
    blocks) stay. Returns the counts deleted."""
    from progeo.v1.models import ProgeoCouplingRun, ProgeoMeasurement

    counts = {"measurements": 0, "coupling": 0}
    for station in SITES[site].stations.values():
        prefix = f"{RAW_HASH_PREFIX}{station.code}-".lower()
        for db_name in _station_databases(station):
            with transaction.atomic(using=db_name):
                counts["coupling"] += ProgeoCouplingRun.objects.using(db_name).filter(
                    device__raw_hash__startswith=prefix).delete()[1].get(ProgeoCouplingRun._meta.label, 0)
                counts["measurements"] += ProgeoMeasurement.objects.using(db_name).filter(
                    device__raw_hash__startswith=prefix, raw_data__has_key="job",
                ).delete()[1].get(ProgeoMeasurement._meta.label, 0)
    return counts
