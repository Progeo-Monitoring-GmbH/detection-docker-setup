"""Dragino PS-NB sensors: the clock (UTC), the packet log of the old
receiver and its import (helper/dragino.py, patch_live --patch
dragino_import)."""
import json
from datetime import UTC, datetime

import pytest
from django.contrib.auth.models import User

from progeo.helper.device_overview import device_model
from progeo.helper.dragino import (
    DRAGINO_HARDWARE,
    _aware,
    import_dragino_log,
    log_packets,
    series_time,
)
from progeo.tests.factories import make_account, make_device, make_location
from progeo.v1.models import ProgeoDevice, ProgeoMeasurement

DB = "default"
IMEI = "861234500000017"
OTHER_IMEI = "861234500000025"
PROJECT = 990123


def _block(imei, message_id, received, series, battery=3.6):
    """One logged request of the receiver: header lines, then the body."""
    value = {str(index + 1): [0, vdc, stamp] for index, (vdc, stamp) in enumerate(series)}
    value.update({"IMEI": imei, "Model": "PS-NB", "battery": battery, "time": series[0][1]})
    body = {"payload": {"type": "JSON", "value": value}, "received": str(int(received.timestamp() * 1000)),
            "id": message_id, "type": "TELEMETRY_DATA"}
    return f"-----------------------------\nTime: x\nMethod: POST\nBody:\n{json.dumps(body)}\n\n"


LOG = "".join([
    _block(IMEI, "1-a", datetime(2026, 3, 1, 9, 19, 30, tzinfo=UTC), [(1.8, "2026/03/01 09:19:28")]),
    _block(IMEI, "1-b", datetime(2026, 7, 1, 4, 27, 33, tzinfo=UTC),
           [(1.7, "2026/07/01 04:27:32"), (1.71, "2026/07/01 04:12:32")]),
    # The same message logged twice.
    _block(IMEI, "1-b", datetime(2026, 7, 1, 4, 27, 33, tzinfo=UTC),
           [(1.7, "2026/07/01 04:27:32"), (1.71, "2026/07/01 04:12:32")]),
    _block(OTHER_IMEI, "1-c", datetime(2026, 8, 10, 20, 0, 0, tzinfo=UTC), [(0, "2026/08/10 20:00:00")]),
])


def test_series_time_reads_the_sensor_clock_as_utc():
    assert series_time("2026/12/01 21:40:19") == datetime(2026, 12, 1, 21, 40, 19, tzinfo=UTC)
    # Clock not set yet, or no time at all.
    assert series_time("1970/01/01 00:00:00") is None
    assert series_time("") is None
    assert series_time("garbage") is None


def test_log_packets_groups_by_imei_and_drops_twice_logged_messages():
    packets = log_packets(LOG)

    assert sorted(packets) == [IMEI, OTHER_IMEI]
    assert [packet["id"] for packet in packets[IMEI]] == ["1-a", "1-b"]


def test_dragino_hardware_is_a_known_model():
    assert device_model(DRAGINO_HARDWARE) == DRAGINO_HARDWARE


@pytest.mark.django_db(databases=["unit_tests", "default"])
def test_import_dry_run_writes_nothing():
    make_location(make_account(), project_id=PROJECT)

    report = import_dragino_log(LOG, apply=False, devices={IMEI: PROJECT})

    assert not ProgeoDevice.objects.using(DB).filter(raw_hash=IMEI).exists()
    sensor = report["sensors"][0]
    assert (sensor["created"], sensor["new"]) == (True, 2)
    assert report["left_out"] == {OTHER_IMEI: 1}


@pytest.mark.django_db(databases=["unit_tests", "default"])
def test_import_creates_the_sensor_and_its_measurements_once():
    location = make_location(make_account(), project_id=PROJECT)

    import_dragino_log(LOG, apply=True, devices={IMEI: PROJECT})

    device = ProgeoDevice.objects.using(DB).get(raw_hash=IMEI)
    assert device.type == ProgeoDevice.DeviceType.IMEI
    assert device.hardware == DRAGINO_HARDWARE
    assert device.location_id == location.pk
    measurements = list(ProgeoMeasurement.objects.using(DB).filter(device=device).order_by("last_fetched"))
    assert [m.raw_data["packet_id"] for m in measurements] == ["1-a", "1-b"]
    newest = measurements[-1]
    # The platform's receive time, and the newest value's time read as UTC.
    assert _aware(newest.last_fetched) == datetime(2026, 7, 1, 4, 27, 33, tzinfo=UTC)
    assert _aware(newest.last_updated) == datetime(2026, 7, 1, 4, 27, 32, tzinfo=UTC)
    assert newest.project_id == PROJECT
    assert len(newest.raw_data["samples"]) == 2
    assert newest.battery_v == 3.6

    # A second run finds every packet stored.
    report = import_dragino_log(LOG, apply=True, devices={IMEI: PROJECT})
    assert report["sensors"][0]["new"] == 0
    assert ProgeoMeasurement.objects.using(DB).filter(device=device).count() == 2


@pytest.mark.django_db(databases=["unit_tests", "default"])
def test_import_corrects_the_times_of_stored_measurements():
    """A packet stored by the first forwarding: its time read as local time,
    received months later - matched by its newest value's time, not
    imported again, its times corrected."""
    device = make_device(make_location(make_account()), raw_hash=IMEI, type=ProgeoDevice.DeviceType.IMEI)
    stored = ProgeoMeasurement.objects.using(DB).create(
        device=device, raw_data={"raw": {"1": [0, 1.8, "2026/03/01 09:19:28"], "IMEI": IMEI}},
    )
    ProgeoMeasurement.objects.using(DB).filter(pk=stored.pk).update(
        last_fetched=datetime(2026, 7, 3, 11, 53, tzinfo=UTC), last_updated=datetime(2026, 3, 1, 8, 19, 28, tzinfo=UTC),
    )

    report = import_dragino_log(LOG, apply=True, devices={IMEI: None})

    sensor = report["sensors"][0]
    assert (sensor["created"], sensor["new"], sensor["corrected"]) == (False, 1, 1)
    stored.refresh_from_db(using=DB)
    assert _aware(stored.last_updated) == datetime(2026, 3, 1, 9, 19, 28, tzinfo=UTC)
    assert _aware(stored.last_fetched) == datetime(2026, 3, 1, 9, 19, 30, tzinfo=UTC)
    assert ProgeoMeasurement.objects.using(DB).filter(device=device).count() == 2


@pytest.mark.django_db(databases=["unit_tests", "default"])
def test_imei_endpoint_reads_the_sensor_clock_as_utc_and_keeps_the_message_id(api_client):
    api_client.force_authenticate(user=User.objects.using(DB).order_by("id").first())
    payload = {
        "payload": {"type": "JSON", "value": {"1": [0, 1.8, "2026/12/01 21:40:19"], "IMEI": IMEI}},
        "id": "1-endpoint",
        "type": "TELEMETRY_DATA",
    }

    response = api_client.post("/v1/device/sample/imei/", payload, format="json")

    assert response.status_code == 200, response.content
    saved = ProgeoMeasurement.objects.using(DB).filter(device__raw_hash=IMEI).get()
    assert _aware(saved.last_updated) == datetime(2026, 12, 1, 21, 40, 19, tzinfo=UTC)
    assert saved.raw_data["packet_id"] == "1-endpoint"


@pytest.mark.django_db(databases=["unit_tests", "default"])
def test_import_keeps_packets_that_resend_a_stale_series_value():
    """A sensor resends the same newest value (same series time) in new
    messages: each message is a measurement of its own; a measurement stored
    without message id takes one of them."""
    device = make_device(make_location(make_account()), raw_hash=IMEI, type=ProgeoDevice.DeviceType.IMEI)
    ProgeoMeasurement.objects.using(DB).create(
        device=device, raw_data={"raw": {"1": [0, 1.9, "2026/02/10 12:06:38"], "IMEI": IMEI}},
    )
    stale = [(1.9, "2026/02/10 12:06:38")]
    log = "".join(_block(IMEI, f"1-s{day}", datetime(2026, 2, day, 7, 50, tzinfo=UTC), stale) for day in (20, 21, 22))

    report = import_dragino_log(log, apply=True, devices={IMEI: None})

    assert report["sensors"][0]["new"] == 2
    assert ProgeoMeasurement.objects.using(DB).filter(device=device).count() == 3
    # Nothing new on a second run.
    assert import_dragino_log(log, apply=True, devices={IMEI: None})["sensors"][0]["new"] == 0
