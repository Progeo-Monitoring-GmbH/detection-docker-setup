"""Status of every device of every database as a background job:
helper/device_status_job.py, the celery task collect_device_status_detailed
and /v1/status/devices/detailed/ (start) + devices/detailed/<job_id>/ (poll).
Pings and the celery queue are monkeypatched - nothing here talks to the
network or a worker."""
import time
from datetime import timedelta

import pytest
from django.db import connections
from django.utils import timezone

from progeo import tasks
from progeo.helper import device_status_job
from progeo.helper.safe_cache import cache_delete
from progeo.tests import factories as f
from progeo.v1.viewsets import setup_viewset, status_viewset

URL = "/v1/status/devices/detailed/"
DEVICES = ("module_devices_enabled",)


@pytest.fixture
def forget_jobs():
    """Drops the user lock and jobs a test left in the (shared, real) cache -
    user ids repeat between tests."""
    users, jobs = [], []
    yield users, jobs
    for user in users:
        cache_delete(device_status_job._user_key(user.pk))
    for job_id in jobs:
        cache_delete(device_status_job._job_key(job_id))


@pytest.fixture
def staff(forget_jobs):
    user = f.make_user(staff=True, perms=DEVICES)
    cache_delete(device_status_job._user_key(user.pk))
    forget_jobs[0].append(user)
    return user


@pytest.fixture
def no_hotspot(monkeypatch):
    monkeypatch.setattr(status_viewset, "get_connected_devices", lambda *args, **kwargs: (False, {}))


@pytest.fixture
def pings(monkeypatch):
    """The addresses pinged; only 192.168.10.7 answers."""
    pinged = []

    def ping(ip_address, timeout_seconds=1):
        pinged.append(ip_address)
        return ip_address == "192.168.10.7"

    monkeypatch.setattr(setup_viewset, "ping_host_quick", ping)
    return pinged


@pytest.fixture
def queued(monkeypatch):
    jobs = []
    monkeypatch.setattr(tasks.collect_device_status_detailed, "delay", jobs.append)
    return jobs


def _measure(device, raw_data):
    measurement = f.make_measurement(device)
    type(measurement).objects.using(f.DB).filter(pk=measurement.pk).update(raw_data=raw_data)
    return measurement


def _devices():
    location = f.make_location(f.make_account(), name="Testhalle Nord")
    answering = f.make_device(location, raw_hash="9301-01", hardware="smartex dm", device_ip="10.0.0.9")
    _measure(answering, {"ip": "192.168.10.7"})
    _measure(answering, {"alarm": {"triggered": True, "max_value": 180, "exceeding_values": [3]}, "threshold": 150})
    # The newest measurement reports the address that counts.
    _measure(answering, {"ip": "192.168.10.7"})
    # Behind the same router: pinged once for both.
    neighbour = f.make_device(location, raw_hash="9301-02", device_ip="192.168.10.7")
    silent = f.make_device(location, raw_hash="9301-03", device_ip="192.168.10.8")
    unaddressed = f.make_device(location, raw_hash="9301-04")
    return answering, neighbour, silent, unaddressed


def _rows_of(result, *devices):
    by_id = {row["device"]["id"]: row for row in result["devices"]}
    return [by_id[device.pk] for device in devices]


# -- collecting --------------------------------------------------------------

def test_collect_reports_model_ping_and_last_alarm(no_hotspot, pings):
    answering, neighbour, silent, unaddressed = _devices()
    progress = []

    result = device_status_job.collect_detailed_device_status(["default"], progress=lambda **c: progress.append(c))

    rows = _rows_of(result, answering, neighbour, silent, unaddressed)
    assert [row["online"] for row in rows] == [True, True, False, False]
    assert rows[0]["model"] == "smartex dm"
    assert rows[0]["device"]["raw_hash"] == "9301-01"
    assert set(rows[0]) == {"device", "model", "location", "ip", "online", "last_alarm"}
    assert [row["ip"] for row in rows] == ["192.168.10.7", "192.168.10.7", "192.168.10.8", None]
    assert rows[0]["location"]["name"] == "Testhalle Nord"
    assert rows[0]["last_alarm"] == {
        "triggered": True, "evaluated_at": None, "max_value": 180, "exceeding_values": [3], "threshold": 150,
    }
    assert rows[2]["last_alarm"] is None
    # One ping per address, none for a device without one.
    assert pings.count("192.168.10.7") == 1
    assert "10.0.0.9" not in pings
    assert result["databases"] == 1
    assert result["ping_limit_reached"] is False
    assert progress[0]["stage"] == "reading"
    assert progress[-1]["stage"] == "pinging"
    assert progress[-1]["pinged"] == progress[-1]["to_ping"] == len(set(pings))
    assert progress[-1]["devices"] >= 4


def test_pings_beyond_the_time_limit_are_unknown(no_hotspot, monkeypatch):
    location = f.make_location(f.make_account())
    device = f.make_device(location, device_ip="192.168.10.20")

    def slow_ping(ip_address, timeout_seconds=1):
        time.sleep(0.5)
        return True

    monkeypatch.setattr(setup_viewset, "ping_host_quick", slow_ping)
    monkeypatch.setattr(device_status_job, "PING_WORKERS", 1)

    result = device_status_job.collect_detailed_device_status(["default"], ping_seconds=0.05)

    assert _rows_of(result, device)[0]["online"] is None
    assert result["ping_limit_reached"] is True


def test_databases_are_listed_once_per_physical_database():
    databases = device_status_job.detailed_status_databases()

    physical = [connections.settings[name]["NAME"] for name in databases]
    assert databases
    assert len(physical) == len(set(physical))


# -- the job -----------------------------------------------------------------

def test_run_job_stores_the_result_and_frees_the_user(staff, queued, no_hotspot, pings, monkeypatch, forget_jobs):
    answering = _devices()[0]
    monkeypatch.setattr(device_status_job, "detailed_status_databases", lambda: ["default"])
    job_id, reused = device_status_job.start_job(staff)
    forget_jobs[1].append(job_id)
    assert (queued, reused) == ([job_id], False)

    summary = tasks.collect_device_status_detailed(job_id)

    job = device_status_job.get_job(job_id)
    assert summary == {"devices": len(job["result"]["devices"])}
    assert job["status"] == "done"
    assert _rows_of(job["result"], answering)[0]["online"] is True
    assert job["progress"]["stage"] == "pinging"
    # The next start is a new job.
    assert device_status_job.start_job(staff)[0] != job_id


def test_run_job_reports_why_it_failed(staff, queued, monkeypatch, forget_jobs):
    def broken(db_names, progress=None):
        raise RuntimeError("database unreachable")

    monkeypatch.setattr(device_status_job, "detailed_status_databases", lambda: ["default"])
    monkeypatch.setattr(device_status_job, "collect_detailed_device_status", broken)
    job_id, _reused = device_status_job.start_job(staff)
    forget_jobs[1].append(job_id)

    device_status_job.run_job(job_id)

    job = device_status_job.get_job(job_id)
    assert (job["status"], job["error"]) == ("failed", "database unreachable")


def test_a_job_no_worker_took_is_replaced(staff, queued, forget_jobs):
    old_id, _reused = device_status_job.start_job(staff)
    forget_jobs[1].append(old_id)
    created = timezone.now() - timedelta(seconds=device_status_job.STALE_SECONDS + 5)
    device_status_job._update_job(old_id, created=created.isoformat())

    new_id, reused = device_status_job.start_job(staff)
    forget_jobs[1].append(new_id)

    assert new_id != old_id and reused is False
    assert device_status_job.get_job(old_id)["status"] == "failed"


# -- endpoints ---------------------------------------------------------------

def test_start_answers_the_job_id_and_reuses_a_running_job(api_client, staff, queued, forget_jobs):
    api_client.force_authenticate(user=staff)

    first = api_client.post(URL, {}, format="json")
    forget_jobs[1].append(first.json()["job_id"])
    second = api_client.get(URL)  # the old GET starts (or finds) it as well

    assert first.status_code == second.status_code == 200
    body = first.json()
    assert len(body["job_id"]) == 32
    assert (body["status"], body["reused"]) == ("queued", False)
    assert (second.json()["job_id"], second.json()["reused"]) == (body["job_id"], True)
    assert queued == [body["job_id"]]


def test_start_answers_503_without_a_broker(api_client, staff, monkeypatch):
    def unreachable(job_id):
        raise ConnectionError("broker down")

    monkeypatch.setattr(tasks.collect_device_status_detailed, "delay", unreachable)
    api_client.force_authenticate(user=staff)

    response = api_client.post(URL, {}, format="json")

    assert response.status_code == 503
    assert response.json()["success"] is False


def test_status_of_a_done_job_lists_its_rows(api_client, staff, forget_jobs):
    job_id = "b" * 32
    forget_jobs[1].append(job_id)
    row = {"device": {"id": 7, "raw_hash": "9301-07"}, "model": "smartex dm", "online": True, "last_alarm": None}
    device_status_job._update_job(job_id, job_id=job_id, status="done", user_id=staff.pk,
                                  created=timezone.now().isoformat(),
                                  progress={"stage": "pinging", "to_ping": 1, "pinged": 1},
                                  result={"devices": [row], "databases": 1, "ping_limit_reached": False})
    api_client.force_authenticate(user=staff)

    response = api_client.get(f"{URL}{job_id}/")

    assert response.status_code == 200
    job = response.json()["job"]
    assert (job["job_id"], job["status"], job["stale"]) == (job_id, "done", False)
    assert job["result"]["devices"] == [row]
    assert "user_id" not in job


def test_status_of_another_users_job_is_not_found(api_client, staff, forget_jobs):
    job_id = "c" * 32
    forget_jobs[1].append(job_id)
    device_status_job._update_job(job_id, job_id=job_id, status="running", user_id=staff.pk + 1000)
    api_client.force_authenticate(user=staff)

    assert api_client.get(f"{URL}{job_id}/").status_code == 404
    assert api_client.get(f"{URL}{'d' * 32}/").status_code == 404


def test_non_staff_gets_403(api_client, queued):
    api_client.force_authenticate(user=f.make_user(perms=DEVICES, email="techniker@progeo.com"))

    assert api_client.post(URL, {}, format="json").status_code == 403
    assert api_client.get(URL).status_code == 403
    assert api_client.get(f"{URL}{'e' * 32}/").status_code == 403
    assert queued == []
