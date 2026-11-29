"""
Status of every device of every database (/v1/status/devices/detailed/) as a
background job: reading all devices with their newest measurement and alarm
and pinging each one took minutes and blocked a web worker meanwhile.

The request only queues the job (start_job -> celery task
collect_device_status_detailed) and answers its id; the page polls
devices/detailed/<job_id>/ (get_job / public_job) until it is done. One job
per user at a time - starting again while one is queued or running answers
that one.

A job lives JOB_TTL_SECONDS in the cache (helper/safe_cache.py):

    {"job_id", "status": "queued" | "running" | "done" | "failed",
     "progress": {"stage": "reading" | "pinging", "databases", "databases_read",
                  "devices", "to_ping", "pinged"},
     "result": {"devices": [{"device", "model", "location", "ip", "online", "last_alarm"}, ...],
                "databases", "ping_limit_reached"} once done,
     "error": why it failed, "created", "updated"}

Pings run in a small thread pool (PING_WORKERS) without any database
connection, all of them within PING_SECONDS - a device not pinged by then is
reported with "online": None (unknown).
"""
import contextlib
import ipaddress
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from concurrent.futures import TimeoutError as FuturesTimeout
from datetime import datetime
from uuid import uuid4

from django.utils import timezone

from progeo.helper.basics import dlog, elog, wlog
from progeo.helper.safe_cache import cache_delete, cache_get, cache_set

JOB_TTL_SECONDS = 24 * 60 * 60
# The user's running job is answered again for this long at most (a worker
# that died mid-job leaves it "running" - after this a new one may start).
LOCK_SECONDS = 30 * 60
# A job still "queued" after this long was not taken by any worker.
STALE_SECONDS = 90
PING_WORKERS = 16
PING_TIMEOUT_SECONDS = 1
# Upper bound for all pings of a job together.
PING_SECONDS = 120
# The running job's progress goes to the cache at most this often.
PROGRESS_INTERVAL_SECONDS = 1.0

ACTIVE = ("queued", "running")


class JobError(Exception):
    """The job could not be queued or tracked (no cache, no broker)."""


# ---------------------------------------------------------------------------- collecting

def detailed_status_databases():
    """Every database with devices, as the periodic tasks see them
    (tasks._task_databases: with the split on the project databases, not
    the copies left in "default"), each physical database once - aliases
    sharing one would list its devices twice."""
    from django.db import connections

    from progeo.tasks import _task_databases

    seen = set()
    databases = []
    for name in _task_databases(measurements=True):
        config = connections.settings[name]
        physical = (config.get("HOST"), config.get("PORT"), config.get("NAME"))
        if physical in seen:
            continue
        seen.add(physical)
        databases.append(name)
    return databases


def _connected_devices():
    """The hotspot's DHCP leases by "ip", "mac" and "hostname" - empty where
    there is no hotspot."""
    from progeo.v1.viewsets.status_viewset import get_connected_devices

    success, connected = get_connected_devices()
    connected = connected if success else []
    return {
        key: {lease.get(key): lease for lease in connected if lease.get(key)}
        for key in ("ip", "mac", "hostname")
    }


def _alarm_payload(latest_alarm):
    if not latest_alarm or not isinstance(latest_alarm.raw_data, dict):
        return None
    alarm_data = latest_alarm.raw_data.get("alarm") or {}
    return {
        "triggered": alarm_data.get("triggered", False),
        "evaluated_at": alarm_data.get("evaluated_at") or latest_alarm.raw_data.get("evaluated_at"),
        "max_value": alarm_data.get("max_value"),
        "exceeding_values": alarm_data.get("exceeding_values", []),
        "threshold": latest_alarm.raw_data.get("threshold"),
    }


def _location_of(device):
    location = device.location
    if location is None:
        return None
    return {"id": location.pk, "project_id": location.project_id, "name": location.name}


def _read_database(database, connected):
    """[(row without "online", address to ping)] of every device in `database`."""
    from progeo.helper.device_overview import device_model_of
    from progeo.v1.models import ProgeoDevice
    from progeo.v1.serializers import DeviceSerializer
    from progeo.v1.viewsets.setup_viewset import (
        get_latest_alarm_measurement,
        get_latest_measurement,
    )

    rows = []
    for device in ProgeoDevice.objects.using(database).select_related("location").order_by("id"):
        dlog("Evaluating status for device", device.id, device.raw_hash)
        latest = get_latest_measurement(device, database)
        latest_data = latest.raw_data if latest and isinstance(latest.raw_data, dict) else {}
        hostname = latest_data.get("hostname") or getattr(device.location, "address", None)
        lease = (
            connected["ip"].get(latest_data.get("ip"))
            or connected["mac"].get(latest_data.get("mac"))
            or connected["hostname"].get(hostname)
        )
        address = latest_data.get("ip") or (lease or {}).get("ip") or device.device_ip
        rows.append(({
            "device": dict(DeviceSerializer(device).data),
            "model": device_model_of(device),
            "location": _location_of(device),
            "last_alarm": _alarm_payload(get_latest_alarm_measurement(device, database)),
        }, address))
    return rows


def _pingable(address):
    """`address` as an IPv4 string, None if it can't be pinged (ping_host_quick
    answers False for those without running ping)."""
    try:
        parsed = ipaddress.ip_address(str(address).strip()) if address else None
    except ValueError:
        return None
    return str(parsed) if parsed is not None and parsed.version == 4 else None


def _ping_all(addresses, progress, seconds=PING_SECONDS):
    """{address: reachable} of `addresses`, pinged PING_WORKERS at a time.
    Addresses not pinged within `seconds` are missing. The threads only run
    ping (no database, no cache); progress(pinged) is called from this thread."""
    from progeo.v1.viewsets import setup_viewset

    results = {}
    if not addresses:
        return results
    pool = ThreadPoolExecutor(max_workers=min(PING_WORKERS, len(addresses)), thread_name_prefix="device-ping")
    try:
        futures = {
            pool.submit(setup_viewset.ping_host_quick, address, timeout_seconds=PING_TIMEOUT_SECONDS): address
            for address in addresses
        }
        try:
            for future in as_completed(futures, timeout=seconds):
                try:
                    results[futures[future]] = bool(future.result())
                except Exception as exc:  # noqa: BLE001 - one failed ping is "not reachable"
                    dlog("Ping of", futures[future], "failed:", exc)
                    results[futures[future]] = False
                progress(len(results))
        except FuturesTimeout:
            wlog(f"[device-status] {len(addresses) - len(results)} of {len(addresses)} addresses "
                 f"not pinged within {seconds}s")
    finally:
        # Pings not started yet are dropped; running ones end within their timeout.
        pool.shutdown(wait=True, cancel_futures=True)
    return results


def collect_detailed_device_status(db_names, progress=None, ping_seconds=PING_SECONDS) -> dict:
    """Every device of `db_names` with its precise model, whether it answers
    a ping and its newest alarm:

        {"devices": [{"device": DeviceSerializer data, "model": device_model_of,
                      "location": {"id", "project_id", "name"} | None,
                      "ip": the address pinged | None,
                      "online": True | False | None (not pinged in time),
                      "last_alarm": {...} | None}],
         "databases": len(db_names), "ping_limit_reached": bool}

    The databases are read first (map_databases), the pings follow without
    any open connection. progress(**counts) gets the counts as they grow."""
    from progeo.helper.project_dbs import map_databases

    db_names = list(db_names)
    report = progress or (lambda **counts: None)
    lock = threading.Lock()
    counts = {"stage": "reading", "databases": len(db_names), "databases_read": 0, "devices": 0,
              "to_ping": 0, "pinged": 0}
    report(**counts)
    connected = _connected_devices()

    def read(database):
        rows = _read_database(database, connected)
        with lock:
            counts["databases_read"] += 1
            counts["devices"] += len(rows)
            report(**counts)
        return rows

    rows = [row for chunk in map_databases(read, db_names) for row in chunk]

    # Each address once - devices behind one router share it.
    addresses = sorted({address for _row, raw in rows if (address := _pingable(raw))})
    counts.update(stage="pinging", to_ping=len(addresses))
    report(**counts)

    def pinged(done):
        counts["pinged"] = done
        report(**counts)

    reachable = _ping_all(addresses, pinged, seconds=ping_seconds)
    devices = []
    for row, raw in rows:
        address = _pingable(raw)
        row["ip"] = address or (str(raw).strip() if raw else None)
        row["online"] = False if address is None else reachable.get(address)
        devices.append(row)
    return {
        "devices": devices,
        "databases": len(db_names),
        "ping_limit_reached": len(reachable) < len(addresses),
    }


# ---------------------------------------------------------------------------- background job

def _job_key(job_id):
    return f"progeo:device-status-detailed:{job_id}"


def _user_key(user_id):
    return f"progeo:device-status-detailed-user:{user_id}"


def get_job(job_id):
    return cache_get(_job_key(job_id)) if job_id else None


def _update_job(job_id, /, **fields):
    # Positional-only: "job_id" is also one of the stored fields (start_job).
    job = get_job(job_id) or {}
    job.update(fields, updated=timezone.now().isoformat())
    if not cache_set(_job_key(job_id), job, JOB_TTL_SECONDS):
        raise JobError("The cache is not available")
    return job


def is_stale(job, now=None) -> bool:
    """Still "queued" after STALE_SECONDS: no worker took it."""
    if not job or job.get("status") != "queued" or not job.get("created"):
        return False
    created = datetime.fromisoformat(job["created"])
    return ((now or timezone.now()) - created).total_seconds() > STALE_SECONDS


def public_job(job):
    """What the page sees (no user id)."""
    keys = ("job_id", "status", "progress", "result", "error", "created", "updated")
    return {**{key: job.get(key) for key in keys}, "stale": is_stale(job)}


def start_job(user):
    """(job_id, reused): the user's queued or running job, else a new one
    queued for celery. Raises JobError if it can't be queued."""
    from progeo.tasks import collect_device_status_detailed

    current = get_job(cache_get(_user_key(user.pk)))
    if current is not None and current.get("status") in ACTIVE:
        if not is_stale(current):
            return current["job_id"], True
        _update_job(current["job_id"], status="failed", error="No background worker took the job")
        wlog(f"[device-status] job {current['job_id']} was never taken by a worker - started again")

    job_id = uuid4().hex
    _update_job(job_id, job_id=job_id, status="queued", user_id=user.pk, created=timezone.now().isoformat(),
                progress=None, result=None, error=None)
    cache_set(_user_key(user.pk), job_id, LOCK_SECONDS)
    try:
        collect_device_status_detailed.delay(job_id)
    except Exception as exc:  # broker unavailable - re-raised as JobError
        cache_delete(_user_key(user.pk))
        _update_job(job_id, status="failed", error="The job could not be queued")
        raise JobError("The job could not be queued") from exc
    return job_id, False


def run_job(job_id, db_names=None):
    """The celery side of start_job: collect, with the progress in the job."""
    job = get_job(job_id)
    if job is None:
        wlog(f"[device-status] job {job_id} not found")
        return None
    last_write = {"at": 0.0, "stage": None}

    def progress(**counts):
        # Every change of stage and the last step of one, else at most every PROGRESS_INTERVAL_SECONDS.
        now = time.monotonic()
        if counts["stage"] == "reading":
            complete = counts["databases_read"] == counts["databases"]
        else:
            complete = counts["pinged"] == counts["to_ping"]
        if counts["stage"] != last_write["stage"] or complete or now - last_write["at"] >= PROGRESS_INTERVAL_SECONDS:
            last_write.update(at=now, stage=counts["stage"])
            _update_job(job_id, progress=dict(counts))

    try:
        _update_job(job_id, status="running")
        result = collect_detailed_device_status(
            detailed_status_databases() if db_names is None else db_names, progress=progress,
        )
        _update_job(job_id, status="done", result=result)
        return {"devices": len(result["devices"])}
    except Exception as exc:  # noqa: BLE001 - reported to the page, logged with the trace
        import traceback

        elog(f"[device-status] job {job_id} failed: {exc!r}", traceback.format_exc())
        with contextlib.suppress(JobError):
            _update_job(job_id, status="failed", error=str(exc) or type(exc).__name__)
        return None
    finally:
        user_id = job.get("user_id")
        if user_id is not None and cache_get(_user_key(user_id)) == job_id:
            cache_delete(_user_key(user_id))
