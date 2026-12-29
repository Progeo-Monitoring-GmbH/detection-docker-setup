import time
import zlib

from celery import shared_task


@shared_task
def ping():
    import datetime
    return f"pong {datetime.datetime.now(datetime.UTC)}"


@shared_task
def run_location_merge(job_id: str):
    """Merge projects (helper/location_merge.py start_job): the devices,
    plans and access rules of the parts move into the main project - long
    with a long history, so in the background; the dialog polls the job."""
    from progeo.helper.location_merge import run_job

    return run_job(job_id)


@shared_task
def collect_device_status_detailed(job_id: str):
    """Status of every device of every database (status devices/detailed):
    read them all, then ping them - minutes with many devices, so in the
    background; the page polls the job (helper/device_status_job.py)."""
    from progeo.helper.device_status_job import run_job

    return run_job(job_id)


@shared_task
def download_device_config(device_ip: str, path: str | None = None):
    """Download the device config file from a private IPv4 device."""
    import logging

    import requests

    from progeo.helper.basics import dlog as _dlog
    from progeo.helper.device_utils import (
        ALLOWED_DEVICE_CONFIG_PATH,
        DEVICE_HTTP_TIMEOUT,
        normalize_config_path,
        normalize_device_base_url,
    )

    path = path or ALLOWED_DEVICE_CONFIG_PATH
    logger = logging.getLogger('progeo.tasks')

    try:
        base_url = normalize_device_base_url(device_ip)
        encoded_path = normalize_config_path(path)
        msg = f"download_device_config start ip={device_ip} path={path}"
        logger.info(f"[CELERY] {msg}")
        _dlog(msg, tag="[CELERY]")

        response = requests.get(f"{base_url}/download?path={encoded_path}", timeout=DEVICE_HTTP_TIMEOUT)
    except (ValueError, OSError) as exc:
        # A missing/invalid device IP or an unreachable device is a normal
        # failure of this task - return it like an HTTP failure, don't crash.
        reason = str(exc) or exc.__class__.__name__
        logger.warning(f"[CELERY] download_device_config failed ip={device_ip} path={path}: {reason}")
        return {"ok": False, "status_code": None, "content": "", "reason": reason}

    done_msg = f"download_device_config done status={response.status_code}"
    logger.info(f"[CELERY] {done_msg}")
    _dlog(done_msg, tag="[CELERY]")

    return {
        "ok": response.ok,
        "status_code": response.status_code,
        "content": response.text,
    }


@shared_task
def upload_device_config(device_ip: str, content: str, path: str | None = None):
    """Upload the device config file to a private IPv4 device."""
    import logging

    from progeo.helper.basics import dlog as _dlog
    from progeo.helper.device_utils import (
        ALLOWED_DEVICE_CONFIG_PATH,
        DEVICE_HTTP_TIMEOUT,
        normalize_config_path,
        normalize_device_base_url,
        socket_upload,
    )

    path = path or ALLOWED_DEVICE_CONFIG_PATH
    logger = logging.getLogger('progeo.tasks')

    try:
        base_url = normalize_device_base_url(device_ip)
        encoded_path = normalize_config_path(path)
        msg = f"upload_device_config start ip={device_ip} path={path}"
        logger.info(f"[CELERY] {msg}")
        _dlog(msg, tag="[CELERY]")

        body = (content or "").encode("utf-8")
        ok, status_code, response_content = socket_upload(base_url, encoded_path, body, timeout=DEVICE_HTTP_TIMEOUT)
    except (ValueError, OSError) as exc:
        # Same as download_device_config: report a missing/invalid IP or an
        # unreachable device instead of letting the task crash.
        reason = str(exc) or exc.__class__.__name__
        logger.warning(f"[CELERY] upload_device_config failed ip={device_ip} path={path}: {reason}")
        return {"ok": False, "status_code": None, "content": "", "reason": reason}

    done_msg = f"upload_device_config done status={status_code}"
    logger.info(f"[CELERY] {done_msg}")
    _dlog(done_msg, tag="[CELERY]")
    return {
        "ok": ok,
        "status_code": status_code,
        "content": response_content,
    }


@shared_task
def request_device_measurement(device_id: int, db_name: str = "default"):
    """POST /measure to a single device's private-IP endpoint on demand.

    Mirrors what `manage.py scan_devices` does for its periodic scan (same
    `/measure` call, same samples/points extraction) but for one already-known
    device instead of a fresh LAN discovery, and without the scan's location-
    creation or root-server-forwarding steps - this is a manual "take a
    reading now" request, not a rerun of the discovery scan. The stored
    measurement is picked up by the regular `evaluate_measurements` beat task
    like any other (or evaluated right away with PROGEO_CONFIG_EVALUATE_INSTANTLY).

    db_name: the device's database (its project database with the split on -
    device ids are only unique per database); "default" for queued old calls.
    """
    import ipaddress

    import requests
    from django.utils import timezone

    from progeo.helper.alarm_evaluation import evaluate_measurement_instantly
    from progeo.helper.basics import dlog, elog
    from progeo.helper.project_dbs import is_project_alias, register_project_db
    from progeo.v1.creator import create_progeo_measurement_safe
    from progeo.v1.models import ProgeoDevice, ProgeoMeasurement

    if is_project_alias(db_name):
        register_project_db(db_name)
    device = ProgeoDevice.objects.using(db_name).filter(pk=device_id).first()
    if not device:
        return {"ok": False, "error": "Device not found"}
    if not device.device_ip:
        return {"ok": False, "error": "Device has no known IP address"}

    try:
        parsed_ip = ipaddress.ip_address(device.device_ip)
        if parsed_ip.version != 4 or not parsed_ip.is_private:
            return {"ok": False, "error": "Only private IPv4 addresses are allowed"}
    except ValueError:
        return {"ok": False, "error": "Invalid device IP address"}

    base_url = f"http://{parsed_ip}"
    try:
        response = requests.post(f"{base_url}/measure", timeout=(30, 500))
        response.raise_for_status()
    except requests.RequestException as exc:
        elog(f"[request_device_measurement] POST /measure failed for {device.raw_hash}: {exc}")
        return {"ok": False, "error": str(exc)}

    try:
        measure_payload = response.json()
    except ValueError:
        measure_payload = {"text": response.text}

    measurement, created = create_progeo_measurement_safe(
        device=device,
        raw_data={"measure": measure_payload, "requested_at": timezone.now().isoformat()},
        db=db_name,
    )
    if not measurement:
        return {"ok": False, "error": "Failed to store measurement"}

    samples = ProgeoMeasurement.normalize_samples(
        measure_payload.get("samples") if isinstance(measure_payload, dict) else None
    )

    measurement.project_id = (measure_payload.get("project_id") if isinstance(measure_payload, dict) else None) or device.project_id
    measurement.set_potentials(samples)
    if samples:
        measurement.raw_data = ProgeoMeasurement.without_samples(measurement.raw_data)
    measurement.save(using=db_name)
    evaluate_measurement_instantly(measurement, db_name)

    dlog(
        f"[request_device_measurement] stored measurement {measurement.pk} for device "
        f"{device.raw_hash} ({'created' if created else 'existing'})"
    )
    return {"ok": True, "measurement_id": measurement.pk, "device_id": device.pk}


@shared_task
def evaluate_measurement(measurement_id: int, account_id: int | None = None):
    """Evaluate a single measurement: update sensor points and compute spots."""
    from progeo.helper.basics import dlog as _dlog
    from progeo.helper.measurement_utils import (
        compute_weighted_spots,
        extract_measurement_values,
    )
    from progeo.v1.models import ProgeoMeasurement, ProgeoMeasurePoint

    queryset = ProgeoMeasurement.objects
    if account_id is not None:
        queryset = queryset.filter(device__location__account_id=account_id)

    measurement = queryset.filter(pk=measurement_id).first()
    if not measurement:
        raise ValueError(f"Measurement with id {measurement_id} not found")

    device = measurement.device
    if not device:
        raise ValueError(f"Measurement with id {measurement_id} has no associated device")

    values = extract_measurement_values(measurement.raw_data)
    if len(values) == 0:
        raise ValueError(f"Measurement with id {measurement_id} has no data")

    points = device.points.all()
    points_by_sensor_order = {point.sensor_order: point for point in points}

    relevant_points = []
    updated_points = []
    for i, value in enumerate(values):
        sensor_order = device.sensor_order_of(i, measurement.last_fetched)
        if sensor_order is None:
            continue  # an input without sensor (sensor mapping)
        point = points_by_sensor_order.get(sensor_order)
        if not point:
            _dlog(f"No point for measurement {measurement_id} sensor {sensor_order} with value {value}")
            continue
        if value is None or value <= 0:
            _dlog(f"No positive value for measurement {measurement_id} point {point.id} sensor {sensor_order}")
            continue
        point.last_value = float(value)
        updated_points.append(point)
        relevant_points.append(point)

    if updated_points:
        ProgeoMeasurePoint.objects.bulk_update(updated_points, ["last_value"])

    spots = compute_weighted_spots(relevant_points)

    raw_data = measurement.raw_data
    if not isinstance(raw_data, dict):
        raw_data = {"values": values}

    raw_data.update({
        "spot_count": len(spots),
        "relevant_point_count": len(relevant_points),
        "spots": spots,
    })
    measurement.raw_data = raw_data
    measurement.save(last_updated=True)

    return {
        "measurement_id": measurement_id,
        "spot_count": len(spots),
        "relevant_point_count": len(relevant_points),
        "spots": spots,
    }


def _task_databases(db=None, measurements=False):
    """Databases the per-database tasks below run on: `db`, else every
    configured one. Project databases only once PROJECT_DB_SPLIT is on -
    before that they are copies under construction (split_project_dbs), and
    evaluating them would raise every alarm a second time. The template is
    never one.

    measurements=True (alarm evaluation/checks): with the split on, the
    measurements arrive in the project databases - "default" only keeps the
    copied rows until `split_project_dbs --purge`, and scanning its huge
    unindexed measurement table would evaluate them a second time."""
    from django.db import DEFAULT_DB_ALIAS, connections

    from progeo.helper.project_dbs import (
        is_project_alias,
        register_all_project_dbs,
        split_enabled,
        template_alias,
    )

    if db:
        return [db]
    split = split_enabled()
    if split:
        # Project databases created since this worker process registered
        # them (activate_project_database in another process) count too.
        register_all_project_dbs()
    # connections.settings: the active DATABASES incl. the registered project databases.
    return [
        name for name in connections.settings
        if name != template_alias()
        and (split or not is_project_alias(name))
        and not (split and measurements and name == DEFAULT_DB_ALIAS)
    ]


_WRITES_CACHE_KEY = "periodic-task-db-writes:{}"
_ACTIVE_ALARMS_CACHE_KEY = "check-existing-alarms:dbs-with-active-alarms"
_FULL_SWEEP_KEY = "check-existing-alarms:last-full-sweep"
FULL_SWEEP_SECONDS = 60 * 60


def _databases_with_writes(task, db_names, keep=()):
    """(databases to visit, their write counters): the part of `db_names`
    written to since `task`'s last run, plus `keep`. With ~1000 project
    databases, connecting to each one costs a scheduled run most of its time,
    while only a few of them received anything. A database unknown to the
    last run (new, or the cache was lost) is visited."""
    from django.core.cache import cache

    from progeo.helper.project_dbs import database_write_counters

    before = cache.get(_WRITES_CACHE_KEY.format(task)) or {}
    counters = database_write_counters(db_names)
    keep = set(keep)
    visit = [
        name for name in db_names
        if name in keep or name not in before or before[name] != counters.get(name)
    ]
    return visit, counters


def _remember_writes(task, counters, failed=()):
    """Store the counters read at the start of the run - writes during the run
    count as new for the next one. Failed databases are left out, so the next
    run visits them again."""
    from django.core.cache import cache

    failed = set(failed)
    cache.set(_WRITES_CACHE_KEY.format(task), {name: n for name, n in counters.items() if name not in failed}, None)


@shared_task
def evaluate_measurements(db: str | None = None, lookback_hours: int = 1, days: int | None = None,
                          start_date=None, end_date=None, project_id: int | None = None):
    """
    Evaluate measurements (default: of the last hour) for every location and raise
    or prolong alarms via create_progeo_alarm_safe.

    The evaluation window can be widened for backfills:
      - days: int          -> evaluate the last N days (from now)
      - start_date/end_date-> explicit window, ISO "YYYY-MM-DD" or datetime
                             (each optional; a missing side falls back to the
                             1h lookback / now respectively)
    Optional filter:
      - project_id         -> only evaluate measurements of this project

    Runs for every configured database unless a single `db` is given. Scheduled
    through celery beat; can also be triggered manually:
        python manage.py evaluate_measurements                       # last hour
        python manage.py evaluate_measurements --days 7              # last 7 days
        python manage.py evaluate_measurements --start 2026-08-01 --end 2026-08-20
        python manage.py evaluate_measurements --project-id 42
    """
    import datetime

    from django.utils import timezone

    from progeo.helper.alarm_evaluation import (
        evaluate_measurements_db,
        parse_date_bound,
    )
    from progeo.helper.basics import elog, ilog
    from progeo.helper.project_dbs import release_connection
    now = timezone.now()

    if days is not None:
        start = now - datetime.timedelta(days=days)
        end = now
    elif start_date is not None or end_date is not None:
        start = parse_date_bound(start_date, start_of_day=True)
        end = parse_date_bound(end_date, end_of_day=True)
        if start is None:
            start = now - datetime.timedelta(hours=lookback_hours)
        if end is None:
            end = now
    else:
        start = now - datetime.timedelta(hours=lookback_hours)
        end = now

    db_names = _task_databases(db, measurements=True)
    # The scheduled run (last hour, every database) only needs the databases
    # that got measurements since the previous one; backfills visit all.
    scheduled = db is None and lookback_hours == 1 and days is None and start_date is None \
        and end_date is None and project_id is None
    visit, counters = _databases_with_writes("evaluate_measurements", db_names) if scheduled else (db_names, None)

    total_locations = 0
    total_triggered = 0
    failed = []

    for db_name in visit:
        try:
            locations, triggered = evaluate_measurements_db(db_name, start, end, project_id=project_id)
        except Exception as exc:  # noqa: BLE001 - one failing database must not stop the others
            elog(f"[evaluate_measurements] db={db_name} failed: {exc}")
            failed.append(db_name)
            continue
        finally:
            # ~1000 project databases: an open connection each exceeds max_connections.
            release_connection(db_name)

        total_locations += locations
        total_triggered += triggered
        ilog(f"[evaluate_measurements] db={db_name} locations={locations} alarms_triggered={triggered}")

    if counters is not None:
        _remember_writes("evaluate_measurements", counters, failed)
    ilog(f"[evaluate_measurements] visited {len(visit)} of {len(db_names)} databases, "
         f"total locations={total_locations} alarms_triggered={total_triggered}")
    return {
        "databases": visit,
        "skipped_unchanged": len(db_names) - len(visit),
        "window_start": start.isoformat() if start else None,
        "window_end": end.isoformat() if end else None,
        "project_id": project_id,
        "locations": total_locations,
        "alarms_triggered": total_triggered,
    }


@shared_task
def check_existing_alarms(db: str | None = None, silence_hours: int = 24):
    """
    Re-evaluate every still-active (unnormalized) alarm against its device's
    latest measurement and normalize alarms that no longer exceed the location
    threshold.

    Complements evaluate_measurements, which only looks at measurements of the
    last hour: an alarm whose below-threshold measurement is older than that
    window (or whose device went silent) would otherwise stay "active" forever,
    which keeps is_active=true in the API and skews the alarm timeline.

    Rules per alarm:
      - latest measurement still exceeds the threshold  -> prolong still_active_at
      - latest measurement is below the threshold       -> normalize (is_active=false)
      - device has no newer data within `silence_hours` -> normalize as silent
    """
    from django.core.cache import cache

    from progeo.helper.alarm_check import check_existing_alarms_db
    from progeo.helper.basics import elog, ilog
    from progeo.helper.project_dbs import release_connection

    db_names = _task_databases(db, measurements=True)
    # Only a database with an active alarm has work. Those of the last run are
    # visited again (an alarm can end without a write: its device fell
    # silent), plus those flagged with a new or reopened alarm since. Nearly
    # every database gets measurements between two runs, so the write
    # counters alone selected ~870 of ~1100 databases for ~155 open alarms;
    # they still decide the hourly full sweep - the safety net for alarms
    # written without the flag (raw SQL, a lost cache).
    scheduled = db is None and silence_hours == 24
    counters = None
    if scheduled:
        from progeo.helper.alarm_check import pop_flagged_alarm_databases

        keep = set(cache.get(_ACTIVE_ALARMS_CACHE_KEY) or ()) | pop_flagged_alarm_databases(db_names)
        if time.time() - (cache.get(_FULL_SWEEP_KEY) or 0) >= FULL_SWEEP_SECONDS:
            visit, counters = _databases_with_writes("check_existing_alarms", db_names, keep=keep)
        else:
            known = cache.get(_WRITES_CACHE_KEY.format("check_existing_alarms")) or {}
            visit = [name for name in db_names if name in keep or name not in known]
    else:
        visit = db_names

    total_checked = 0
    total_normalized = 0
    failed = []
    with_active_alarms = []

    for db_name in visit:
        try:
            checked, normalized = check_existing_alarms_db(db_name, silence_hours=silence_hours)
        except Exception as exc:  # noqa: BLE001 - one failing database must not stop the others
            elog(f"[check_existing_alarms] db={db_name} failed: {exc}")
            failed.append(db_name)
            continue
        finally:
            # ~1000 project databases: an open connection each exceeds max_connections.
            release_connection(db_name)

        if checked > normalized:
            with_active_alarms.append(db_name)
        total_checked += checked
        total_normalized += normalized
        ilog(f"[check_existing_alarms] db={db_name} checked={checked} normalized={normalized}")

    if counters is not None:
        _remember_writes("check_existing_alarms", counters, failed)
        cache.set(_FULL_SWEEP_KEY, time.time(), None)
    if scheduled:
        # Failed databases are tried again by the next run.
        cache.set(_ACTIVE_ALARMS_CACHE_KEY, with_active_alarms + failed, None)
    ilog(f"[check_existing_alarms] visited {len(visit)} of {len(db_names)} databases, "
         f"total checked={total_checked} normalized={total_normalized}")
    return {
        "databases": visit,
        "skipped_unchanged": len(db_names) - len(visit),
        "checked": total_checked,
        "normalized": total_normalized,
    }


@shared_task
def generate_daily_alarm_report(db: str | None = None, report_date=None):
    """
    Bundle the alarm data of one day into an AlarmDailyReport for every account.

    Aggregates all alarms triggered on `report_date` (default: yesterday) into
    totals, per-location / per-sensor counts, an hourly distribution and the
    top alarms of that day. Also checks project connectivity: every location
    is classified as online / disconnected / dead based on whether measurements
    arrive at the start and end of the day (statistics only - no mails; the
    offline notifications are detect_offline_devices / process_notification_cases). The
    report row is upserted per account+date, so re-running the task for the
    same day simply refreshes the report.

    Runs through celery beat (daily); can also be triggered manually:
        python manage.py shell -c "from progeo.tasks import generate_daily_alarm_report; generate_daily_alarm_report()"
        python manage.py shell -c "from progeo.tasks import generate_daily_alarm_report as g; g(report_date='2026-08-20')"
    """
    import datetime

    from django.utils import timezone

    from progeo.helper.basics import elog, ilog
    from progeo.helper.project_dbs import is_project_alias, release_connection
    from progeo.helper.report_utils import generate_daily_report_db

    if report_date is None:
        report_date = (timezone.now() - datetime.timedelta(days=1)).date()
    elif not hasattr(report_date, "year"):
        report_date = datetime.date.fromisoformat(str(report_date))

    # A report per account database: with the split on, the report of
    # "default" reads its locations' project databases itself.
    db_names = [db] if db else [name for name in _task_databases() if not is_project_alias(name)]
    total_reports = 0

    for db_name in db_names:
        try:
            generated = generate_daily_report_db(db_name, report_date)
        except Exception as exc:  # noqa: BLE001 - one failing database must not stop the others
            elog(f"[generate_daily_alarm_report] db={db_name} failed: {exc}")
            continue
        finally:
            # ~1000 project databases: an open connection each exceeds max_connections.
            release_connection(db_name)
        total_reports += 1 if generated else 0
        ilog(f"[generate_daily_alarm_report] db={db_name} report={report_date} generated={bool(generated)}")

    ilog(f"[generate_daily_alarm_report] total reports generated={total_reports}")
    return {"date": report_date.isoformat(), "reports": total_reports}


@shared_task
def collect_host_storage_info():
    """Collect host storage info into SETUP_DIR/spec-logs/storage_info.json
    (only the latest report is kept)."""
    from django.conf import settings

    from progeo.helper.storage_utils import collect_storage_info_to_file

    return collect_storage_info_to_file(settings.SETUP_DIR, settings.BASE_DIR)


@shared_task
def refresh_project_db_stats():
    """Size and measurement count of every project database onto its
    locations (helper/project_db_stats.py)."""
    from progeo.helper.project_db_stats import refresh_project_db_stats as refresh

    return {alias: {"size": stats["size"], "count": stats["count"]} for alias, stats in refresh().items()}


@shared_task
def refresh_location_readiness():
    """The readiness score of every location (helper/location_readiness.py)."""
    from progeo.helper.location_readiness import refresh

    return refresh()


@shared_task(ignore_result=True)
def recheck_location_readiness(location_id):
    """One location checked again after a staff member changed it
    (helper/readiness_qa.py) - its fixes go onto the scoreboard."""
    from progeo.helper.readiness_qa import recheck

    result = recheck(location_id)
    return None if result is None else {"score": result["score"], "qa": len(result["qa"])}


@shared_task
def ensure_measurement_partitions():
    """Measurement partitions of the current and next year in the template
    and every project database (helper/project_db_partitions.py) - so the
    new year's partition exists long before New Year's Eve."""
    from django.db import connections

    from progeo.helper.basics import elog
    from progeo.helper.project_db_partitions import ensure_upcoming_partitions
    from progeo.helper.project_dbs import prepare_template, register_all_project_dbs

    prepare_template()
    done, failed = [], []
    for alias in register_all_project_dbs():
        try:
            ensure_upcoming_partitions(alias)
            done.append(alias)
        except Exception as exc:  # noqa: BLE001 - keep going, report below
            elog(f"partitions of {alias} failed: {exc!r}", tag="[PROJECT_DB]")
            failed.append(alias)
        finally:
            connections[alias].close()
    return {"done": len(done), "failed": failed}


@shared_task
def activate_project_database(project_id: int | None = None):
    """Give a project its own database on its first device (projects without
    devices live in default, see project_dbs.project_keys_in_use): create it,
    move the project's rows from default (copy, verify, then delete them
    there). Queued twice by the device signal (helper/project_db_signals.py);
    the second run catches rows other processes still wrote to default.
    One run per project at a time (advisory lock)."""
    from django.db import DEFAULT_DB_ALIAS, connections

    from progeo.helper.project_db_copy import (
        purge_project,
        sync_project,
        verify_project,
    )
    from progeo.helper.project_dbs import project_alias, split_enabled

    if not split_enabled():
        return {"skipped": "PROJECT_DB_SPLIT is off - default is still the source of truth"}
    # crc32, not hash(): Python randomizes str hashes per process, the lock
    # must be the same number in every worker.
    lock_key = zlib.crc32(f"activate_project_database:{project_alias(project_id)}".encode()) % (2 ** 31)
    with connections[DEFAULT_DB_ALIAS].cursor() as cursor:
        cursor.execute("SELECT pg_try_advisory_lock(%s)", [lock_key])
        if not cursor.fetchone()[0]:
            return {"skipped": "another activation of this project is running"}
    try:
        result = sync_project(project_id, upsert=True, delta=True)
        verified = verify_project(project_id, result["alias"])
        missing = {model.__name__: info["missing"] for model, info in verified.items() if info["missing"]}
        if missing:
            return {"alias": result["alias"], "ok": False, "missing": missing}
        deleted = purge_project(project_id, verified)
        return {"alias": result["alias"], "ok": True, "moved": {m.__name__: n for m, n in deleted.items()}}
    finally:
        with connections[DEFAULT_DB_ALIAS].cursor() as cursor:
            cursor.execute("SELECT pg_advisory_unlock(%s)", [lock_key])


@shared_task
def create_database_backup(database: str, account_id: int | None, user_id: int | None = None):
    """The "Create backup" button: dumps one database (minutes for "default" -
    far longer than the proxy waits for a request) and lists the new file as a
    Backup of the account (the default account; Backup rows live in "default")."""
    import os

    from django.conf import settings
    from django.core.management import call_command

    from progeo.helper.project_dbs import (
        is_project_alias,
        register_project_db,
        release_connection,
    )
    from progeo.v1.models import Backup

    if is_project_alias(database):
        register_project_db(database)
    before = set(os.listdir(settings.BACKUP_DIR)) if os.path.isdir(settings.BACKUP_DIR) else set()
    try:
        call_command("dbbackup", "--noinput", "--compress", f"--database={database}")
    finally:
        release_connection(database)
    created = sorted(set(os.listdir(settings.BACKUP_DIR)) - before)
    for name in created:
        backup, new = Backup.objects.using("default").get_or_create(name=name, account_id=account_id)
        if new and user_id:
            backup.user_id = user_id  # by id - see the database router
            backup.save()
    return {"database": database, "files": created}


# track_started: the result endpoint reports STARTED while ffmpeg runs, so the
# frontend can tell a busy render from a task no worker has picked up.
@shared_task(track_started=True)
def render_heatmap_video(job_id: str, framerate: int = 2):
    """Render uploaded heatmap frames into an MP4 and pack frames + video
    into a ZIP; returns its media-relative path (see helper/heatmap_video.py)."""
    from progeo.helper.heatmap_video import render_job

    return {"path": render_job(job_id, framerate=framerate)}


@shared_task
def run_cad_import(job_id: str):
    """DWG/DXF measure point import: runs progeo-cad_factory and streams its
    log, then stores the points (helper/cad_import.py)."""
    from progeo.helper.cad_import import run_job

    run_job(job_id)


@shared_task
def auto_heat_limitations_task(db_name: str, lageplan_id: int):
    """Detect the heat limitations (building outlines) of a Lageplan while it
    has none or only automatic ones - queued after a plan upload, a CAD
    import, a placement or an alignment (helper/auto_heat_limits.py)."""
    from progeo.helper.auto_heat_limits import run_for_plan

    result = run_for_plan(db_name, lageplan_id)
    return {"status": result.status if result else "missing", "areas": len(result.areas) if result else 0}


@shared_task(time_limit=10 * 60, soft_time_limit=9 * 60)
def auto_repair_task(db_name: str, lageplan_id: int):
    """Read an uploaded mx-PEEL plan's MPLE lines and put its measure points on
    the sensor marks in their order - left for the wizard's review when a line
    has no readable number (helper/auto_repair.py)."""
    from progeo.helper.auto_repair import run_for_plan

    outcome = run_for_plan(db_name, lageplan_id)
    return {"state": outcome.get("state"), "placed": outcome.get("placed")}


@shared_task
def send_alarm_notification(alarm_id: int, location_id: int, db_name: str = "default"):
    """Open/extend the alarm case of a new alarm and send its first stage
    (helper/notifications.notify_alarm) - queued by queue_alarm_notification."""
    from progeo.helper.notifications import notify_alarm
    from progeo.v1.models import ProgeoAlarm, ProgeoLocation

    alarm = ProgeoAlarm.objects.using(db_name).filter(pk=alarm_id).first()
    location = ProgeoLocation.objects.using(db_name).filter(pk=location_id).first()
    if alarm is None or location is None:
        return {"skipped": "missing"}
    return notify_alarm(alarm, location, db_name)


@shared_task
def detect_offline_devices(db: str | None = None):
    """Open, update and resolve the offline NotificationCases: per device,
    whether it still sends (helper/notification_cases.detect_offline). No
    mails - those go out with process_notification_cases inside the window.
    The very first run is the baseline: outages that already existed open
    muted cases (staff release them in the monitoring)."""
    from progeo.helper import notification_cases
    from progeo.helper.basics import elog, ilog
    from progeo.helper.project_dbs import release_connection

    baseline = not notification_cases.baseline_done()
    totals = {"opened": 0, "reopened": 0, "updated": 0, "resolved": 0}
    failed = []
    for db_name in _task_databases(db, measurements=True):
        try:
            result = notification_cases.detect_offline(db_name, baseline=baseline)
        except Exception as exc:  # noqa: BLE001 - one failing database must not stop the others
            elog(f"[detect_offline_devices] db={db_name} failed: {exc}")
            failed.append(db_name)
            continue
        finally:
            release_connection(db_name)
        for key, value in result.items():
            totals[key] += value
    if baseline and not failed:
        notification_cases.mark_baseline_done()
    ilog(f"[detect_offline_devices] {totals} baseline={baseline} failed={failed}")
    return {**totals, "baseline": baseline, "failed": failed}


@shared_task
def process_notification_cases():
    """Send the due stages of the NotificationCases (alarms at any time,
    offline mails only inside NOTIFY_WINDOW_*), the "wieder online" mails
    and the daily staff digest. One run at a time (cache lock)."""
    from django.core.cache import cache

    from progeo.helper import notification_cases
    from progeo.helper.basics import wlog

    try:
        locked = cache.add(notification_cases.LOCK_KEY, 1, timeout=14 * 60)
    except Exception as exc:  # noqa: BLE001 - cache (Redis) unavailable: the per-case row locks still hold
        wlog(f"[process_notification_cases] run lock not available, running anyway: {exc!r}")
        locked = True
    if not locked:
        return {"skipped": "running"}
    try:
        result = notification_cases.process()
        try:
            cache.set(notification_cases.LAST_RUN_KEY, time.time(), None)
        except Exception as exc:  # noqa: BLE001 - cache (Redis) unavailable: monitoring only
            wlog(f"[process_notification_cases] last run not stored: {exc!r}")
        return result
    finally:
        try:
            cache.delete(notification_cases.LOCK_KEY)
        except Exception as exc:  # noqa: BLE001 - cache (Redis) unavailable: the lock expires on its own
            wlog(f"[process_notification_cases] run lock not released: {exc!r}")


@shared_task
def send_migration_invites():
    """One batch of the one-time migration campaign (helper/migration_invites.py)
    - does nothing unless MIGRATION_INVITES_ENABLED."""
    from progeo.helper import migration_invites

    return migration_invites.send_due()


@shared_task
def send_template_mail_task(sent_to: list, template_name: str, context: dict | None = None,
                            category: str = "system", language: str | None = None):
    """emailhelper.send_template_mail in the background (outbound.dispatch).
    Never for mails with secrets - task arguments end up in the result backend.
    `language`: the template language, by default the recipient's."""
    from progeo.helper.emailhelper import send_template_mail

    return bool(send_template_mail(sent_to, template_name, context, category=category, language=language))


@shared_task
def send_login_link_task(user_id: int, purpose: str = "login", template: str | None = None,
                         language: str | None = None, context: dict | None = None):
    """Create a one-time login link for the user and mail it - the token is
    made here, inside the worker, so it never passes the broker. `language`:
    the one chosen on the page that asked for it (else the user's).
    `context`: extra template values (location invites), never secrets."""
    from progeo.helper.login_links import send_login_link

    return send_login_link(user_id, purpose, template, language=language, context=context)


@shared_task
def send_password_reset_task(user_id: int, language: str | None = None):
    """Mail a password reset link (token made inside the worker) - or, for a
    user without 2FA, how to get in instead (helper/password_reset.py)."""
    from progeo.helper.password_reset import send_reset

    return send_reset(user_id, language=language)


@shared_task
def send_password_change_task(user_id: int, language: str | None = None):
    """Mail the password change link a user asked for in Mein Konto (token
    made inside the worker, helper/password_reset.py)."""
    from progeo.helper.password_reset import send_change

    return send_change(user_id, language=language)


@shared_task
def send_access_verification_task(access_request_id: int):
    """Double opt-in mail of an access request (token made inside the worker)."""
    from progeo.helper.access_requests import send_verification

    return send_verification(access_request_id)


@shared_task
def process_bounces():
    """Read the bounce mailbox and suppress dead addresses (helper/bounces.py)."""
    from progeo.helper.bounces import process_bounce_mailbox

    return process_bounce_mailbox()


@shared_task
def cleanup_access_requests():
    """Delete unconfirmed / long rejected access requests (helper/access_requests.py)."""
    from progeo.helper.access_requests import cleanup_access_requests as cleanup

    return cleanup()


@shared_task
def cleanup_activity():
    """Delete usage events older than ACTIVITY_RETENTION_DAYS (helper/activity.py)."""
    from progeo.helper.activity import cleanup_activity as cleanup

    return cleanup()


@shared_task
def fetch_rain_events(location_id=None, hours=None):
    """Hourly: the rain of every location with rain_check_enabled
    (helper/weather.py) - the last RAIN_LOOKBACK hours are read again and
    replace the stored ProgeoRainEvents. `hours` reads further back
    (backfill, e.g. `manage.py fetch_weather --days 30`)."""
    import datetime

    from django.utils import timezone

    from progeo.helper.weather import sync_all_rain_events

    since = timezone.now() - datetime.timedelta(hours=hours) if hours else None
    return sync_all_rain_events(location_id=location_id, since=since)


@shared_task
def update_heatmap_peaks(location_id=None, days=None, rebuild=False):
    """Every 6 hours: the heatmap v2 maxima of the block just over for every
    calibrated plan of every surface location (helper/heatmap_peak_history.py)
    - stored as ProgeoHeatmapPeaks with their tracks."""
    from progeo.helper.heatmap_peak_history import update_all

    return update_all(location_id=location_id, days=days, rebuild=rebuild)


@shared_task
def refresh_demo_account():
    """`manage.py demo_account`: regenerates the demo locations with
    measurements up to now, so the public demo never looks stale. Account,
    user and the handed-out demo links stay."""
    from io import StringIO

    from django.core.management import call_command

    out = StringIO()
    call_command("demo_account", stdout=out)
    return out.getvalue()


SIGNAL_LINK_CACHE = "progeo:signal_link:"


@shared_task
def signal_link_wait_task(login_id: str, step_id: str):
    """Waits until ProGeo's Signal phone scanned the bridge's QR code
    (helper/messenger.signal_link_start) and stores the outcome for the
    Schnittstelle page, which polls it (InterfaceViewSet.signal_link_state)."""
    from django.core.cache import cache

    from progeo.helper.messenger import MessengerError, signal_link_wait

    try:
        result = {"state": "linked", **signal_link_wait(login_id, step_id)}
    except MessengerError as exc:
        result = {"state": "failed", "error": str(exc)}
    cache.set(f"{SIGNAL_LINK_CACHE}{login_id}", result, 3600)
    return result


@shared_task
def matrix_account_task(user_pk: int, action: str):
    """The chat account follows its portal user (helper/matrix_accounts.py):
    deactivate / erase / reactivate it in MAS."""
    from progeo.helper.basics import elog, ilog
    from progeo.helper.matrix_accounts import MatrixAdminError, set_account_state

    try:
        result = set_account_state(user_pk, action)
    except MatrixAdminError as exc:
        elog(f"[matrix_account] {action} user {user_pk} failed: {exc}")
        return {"error": str(exc)}
    ilog(f"[matrix_account] {action} user {user_pk}: {result}")
    return {"result": result}


@shared_task
def mirror_project_rows_task(payload: dict):
    """Copies the users/profiles/accounts one "default" transaction changed into
    the project databases (helper/project_db_signals.py, _MirrorBatch.dispatch)."""
    from progeo.helper.project_db_signals import _MirrorBatch

    _MirrorBatch.from_payload(payload).flush()


@shared_task(time_limit=60 * 60, soft_time_limit=55 * 60)
def fetch_screen_reviews_task():
    """The screen review's runs from the staging server (helper/screen_review_fetch.py)."""
    from progeo.helper.screen_review_fetch import run_fetch

    return run_fetch()


@shared_task
def refresh_legacy_gprs_state():
    """Snapshot of the legacy GPRS controllers' configuration and alarms for
    their answers (v1/legacy/gprs_state.py); returns the number of projects."""
    from progeo.v1.legacy.gprs_state import refresh

    return len(refresh()["projects"])


@shared_task(time_limit=30 * 60, soft_time_limit=25 * 60)
def check_router_firmware(dry_run=False):
    """Weekly: Teltonika's current RutOS release of our router models, the image
    downloaded into media/firmware/routers/ when it is new, a mail to
    ROUTER_FIRMWARE_NOTIFY (helper/router_firmware.py). Returns the summary."""
    from progeo.helper import router_firmware

    result = router_firmware.check(dry_run=dry_run)
    if not dry_run:
        router_firmware.notify(result)
    return result


@shared_task(time_limit=10 * 60, soft_time_limit=9 * 60, ignore_result=True)
def warm_favorite_locations(user_id: int):
    """After a login: the user's favorite locations loaded in the background,
    so opening one is fast (helper/login_warmup.py)."""
    from progeo.helper.login_warmup import warm

    return warm(user_id)


@shared_task(time_limit=60 * 60, soft_time_limit=55 * 60)
def run_measure_event_scan(project_id, start=None, end=None, user_id=None, full=False):
    """The search of the measure events (disturbance vs. leak) over a project,
    started from the staff page (helper/measure_events/scan.py) - without
    start from the last scan on, with `full` over the whole history."""
    from datetime import datetime

    from django.contrib.auth.models import User

    from progeo.helper.measure_events.scan import run_scan

    user = User.objects.filter(pk=user_id).first() if user_id else None
    result = run_scan(
        project_id,
        start=datetime.fromisoformat(start) if start else None,
        end=datetime.fromisoformat(end) if end else None,
        user=user,
        full=bool(full),
    )
    if "span" in result:
        result["span"] = {key: value.isoformat() if value else None for key, value in result["span"].items()}
    if "incremental" in result:  # {device id: start of an incremental scan, None: the whole history}
        result["incremental"] = {str(key): value.isoformat() if value else None
                                 for key, value in result["incremental"].items()}
    return result


@shared_task
def import_geobase_upload(site: str, relpath: str, live: bool = False):
    """Import an upload of a GeobaseWEB endpoint (catch.php) into devices and
    measurements - a geologger database takes a few seconds (mdb-export),
    too long for the upload request (progeo/v1/legacy/geobase/imports.py).
    live: just received - checked against the station (imports.py)."""
    from progeo.v1.legacy.geobase.imports import import_upload

    result = import_upload(site, relpath, live=live)
    return {"station": result.station, "created": result.created, "skipped": result.skipped,
            "points": result.points, "rejected": result.rejected, "warnings": result.warnings,
            "reason": result.reason}


@shared_task
def cleanup_geobase_events():
    """The GeobaseWEB endpoints' log (GeobaseEvent: sender IPs, Basic Auth
    names, posted messages) older than GEOBASE_EVENT_RETENTION_DAYS is
    deleted - it must not grow without end, nor keep IPs forever."""
    from datetime import timedelta

    from django.conf import settings
    from django.utils import timezone

    from progeo.v1.models import GeobaseEvent

    cutoff = timezone.now() - timedelta(days=settings.GEOBASE_EVENT_RETENTION_DAYS)
    deleted, _ = GeobaseEvent.objects.using("default").filter(created__lt=cutoff).delete()
    return {"deleted": deleted}


# Airtable down: tries again after 1, 2, 4, ... 32 minutes (about an hour in all).
DEVICE_CONFIG_RETRIES = 6


@shared_task(bind=True, max_retries=DEVICE_CONFIG_RETRIES, ignore_result=True)
def store_device_config_in_airtable(self, sealed):
    """The config of a device confirmed on "Gerät hinzufügen" as a JSON file in
    Airtable, linked to its project (helper/airtable_device_configs.py).
    `sealed`: the document, encrypted - never the passwords in the queue or
    in a failure log."""
    from progeo.flasher import crypto
    from progeo.helper import airtable_device_configs as configs
    from progeo.helper.basics import elog, ilog, wlog

    try:
        document = configs.unseal(sealed)
    except crypto.Unreadable:
        elog("[airtable] a device config cannot be decrypted (key changed?) - not uploaded")
        return
    device_hash = document.get("device_hash")
    try:
        record_id = configs.upload(document)
    except configs.NotUploadable as exc:
        wlog(f"[airtable] config of {device_hash} not uploaded: {exc}")
        configs.set_status(device_hash, configs.SKIPPED, **configs.describe(exc))
        return
    except configs.ProjectBusy as exc:
        raise self.retry(exc=exc, countdown=15) from None
    except Exception as exc:  # noqa: BLE001 - Airtable or the network: again later, then give up loudly
        if self.request.retries >= DEVICE_CONFIG_RETRIES:
            elog(f"[airtable] config of {device_hash} not uploaded after {DEVICE_CONFIG_RETRIES} retries: "
                 f"{exc!r} - manage.py upload_device_configs uploads it later")
            configs.set_status(device_hash, configs.FAILED, **configs.describe(exc))
            return
        attempt = self.request.retries + 1
        configs.set_status(device_hash, configs.RETRYING, **configs.describe(exc),
                           attempt=attempt, max_attempts=DEVICE_CONFIG_RETRIES)
        raise self.retry(exc=exc, countdown=60 * 2 ** self.request.retries) from None
    configs.set_status(device_hash, configs.DONE, record_id=record_id)
    ilog(f"[airtable] config of {device_hash} stored as document {record_id}")


@shared_task
def node_sync(trigger: str = "hourly"):
    """A node server brings its project data in step with its root server and
    sends its new measurements (helper/node_link.py, docs/specs/node_sync.md):
    hourly (celery beat, node servers only) and shortly after a local change.
    Does nothing on a server that is no node or not registered yet."""
    from progeo.helper.node_link import run_sync

    return run_sync(trigger=trigger)


@shared_task
def import_dragino_log():
    """Import what the Dragino receiver appended to dragino.txt since the
    last run (helper/dragino_ingest.sync) - while DRAGINO_IMPORT_ENABLED."""
    from django.conf import settings

    from progeo.helper.basics import elog
    from progeo.helper.dragino_ingest import sync

    if not settings.DRAGINO_IMPORT_ENABLED:
        return {"skipped": "DRAGINO_IMPORT_ENABLED is off"}
    try:
        return sync(apply=True)
    except Exception as exc:  # logged and raised; the next run reads the same part again
        elog(f"dragino import failed: {exc!r}", tag="[DRAGINO]")
        raise


@shared_task
def dragino_health_report():
    """Mail the staff the Dragino sensors with a new warning (low battery,
    silent) - helper/dragino_alarms.health_report; only while the import runs."""
    from progeo.helper.dragino_alarms import health_report

    return health_report()
