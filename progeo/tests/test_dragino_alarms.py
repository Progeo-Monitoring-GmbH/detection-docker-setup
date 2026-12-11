"""Alarms of the Dragino sensors (helper/dragino_alarms.py): wetness through
the normal alarm and escalation, longer silence limits, low battery and the
daily staff mail. Invented IMEIs only."""
from datetime import UTC, datetime, timedelta

import pytest
from django.test import override_settings
from django.utils import timezone

from progeo.helper import alarm_evaluation, device_overview, dragino_alarms, notification_cases, notifications
from progeo.helper import dragino_ingest as ingest
from progeo.helper import dragino_log as log
from progeo.helper import dragino_registry as registry
from progeo.helper.dragino import DRAGINO_HARDWARE
from progeo.tests import factories as f
from progeo.v1.models import ProgeoAlarm, ProgeoDevice, SystemConfig

DB = "default"
IMEI, OTHER = "861234500000017", "861234500000025"

pytestmark = pytest.mark.django_db(databases=["unit_tests", "default"])


def _packet(imei, message_id, when, idc, battery=3.6):
    stamp = when.strftime("%Y/%m/%d %H:%M:%S")
    body = {"payload": {"type": "JSON", "value": {"1": [idc, 1.97, stamp], "IMEI": imei, "battery": battery,
                                                  "signal": 20, "time": stamp}},
            "received": str(int(when.timestamp() * 1000)), "id": message_id, "type": "TELEMETRY_DATA"}
    return log.packet_of(body, "122")


@pytest.fixture
def location():
    location = f.make_location(f.make_account(), project_id=990127)
    f.make_measure_point(location, 3)
    return location


@pytest.fixture
def notified(monkeypatch):
    calls = []
    monkeypatch.setattr(notifications, "queue_alarm_notification", lambda alarm, *args: calls.append(alarm.pk))
    return calls


def _register(location, **fields):
    return registry.register({"imei": IMEI, "location_id": location.pk, "label": "smartex io 3",
                              "measure_point": 3, **fields})


def _alarms():
    return list(ProgeoAlarm.objects.using(DB).filter(measurement__device__raw_hash=IMEI).order_by("pk"))


# ---------------------------------------------------------------------------- wetness

def test_a_wet_value_raises_an_alarm_at_the_measuring_point_and_a_dry_one_ends_it(location, notified):
    _register(location)
    now = timezone.now().replace(microsecond=0)

    report = ingest.ingest_packets([_packet(IMEI, "1-a", now - timedelta(hours=2), idc=2.5)], apply=True)

    alarm = _alarms()[0]
    assert report["assigned"][0]["wet_alarms"] == 1
    assert (alarm.sensor_id, alarm.max_value, alarm.threshold, alarm.status) == (3, 2.5, 1.0, ProgeoAlarm.Status.NEU)
    assert alarm.normalized_at is None and notified == [alarm.pk]

    # Still wet: the same alarm, prolonged - no second one, no second notice.
    report = ingest.ingest_packets([_packet(IMEI, "1-b", now - timedelta(hours=1), idc=4.0)], apply=True)
    assert "alarm_error" not in report["assigned"][0]
    assert len(_alarms()) == 1 and _alarms()[0].peak_value == 4.0 and notified == [alarm.pk]

    report = ingest.ingest_packets([_packet(IMEI, "1-c", now, idc=0.2)], apply=True)
    assert report["assigned"][0]["normalized"] == 1
    alarm.refresh_from_db(using=DB)
    assert alarm.normalized_at is not None and alarm.status == ProgeoAlarm.Status.GELOEST


def test_the_threshold_of_the_sensor_wins(location, notified):
    _register(location, wet_threshold_ma=5)

    ingest.ingest_packets([_packet(IMEI, "1-a", timezone.now(), idc=2.5)], apply=True)

    assert _alarms() == [] and notified == []


def test_the_hourly_evaluation_leaves_the_wetness_alarm_alone(location, notified):
    _register(location)
    now = timezone.now().replace(microsecond=0)
    ingest.ingest_packets([_packet(IMEI, "1-a", now - timedelta(minutes=30), idc=2.5)], apply=True)

    alarm_evaluation.evaluate_measurements_db(DB, now - timedelta(days=1), now + timedelta(minutes=1))

    assert _alarms()[0].normalized_at is None
    assert dragino_alarms.evaluates_own_alarms(ProgeoDevice.objects.using(DB).get(raw_hash=IMEI))


def test_the_dm_dragino_keeps_the_resistance_evaluation(location):
    device = ProgeoDevice(hardware=DRAGINO_HARDWARE, type=ProgeoDevice.DeviceType.IMEI)

    assert not dragino_alarms.evaluates_own_alarms(device)


# ---------------------------------------------------------------------------- silent, battery

def test_a_dragino_may_skip_messages_before_it_counts_as_offline():
    now = datetime(2026, 12, 11, 12, 0, tzinfo=UTC)
    twelve_hours = 12 * 3600

    assert device_overview.is_online(now - timedelta(hours=40), twelve_hours, now, DRAGINO_HARDWARE)
    assert not device_overview.is_online(now - timedelta(hours=49), twelve_hours, now, DRAGINO_HARDWARE)
    assert not device_overview.is_online(now - timedelta(hours=40), twelve_hours, now, "smartex dm")
    assert notification_cases.offline_after(twelve_hours, DRAGINO_HARDWARE) == timedelta(hours=72)
    assert notification_cases.offline_after(600) == timedelta(hours=6)


def test_warnings_of_a_measuring_point():
    now = datetime(2026, 12, 11, 12, 0, tzinfo=UTC)

    assert dragino_alarms.warnings_of({"battery_v": 3.36, "last_seen": (now - timedelta(hours=50)).isoformat()},
                                      now) == ["battery_low", "silent"]
    assert dragino_alarms.warnings_of({"battery_v": 3.6, "last_seen": now.isoformat()}, now) == []
    assert dragino_alarms.warnings_of({}, now) == []  # never sent: not installed yet


def test_health_report_mails_each_new_warning_once(location, monkeypatch):
    sent = []
    monkeypatch.setattr("progeo.helper.emailhelper.send_template_mail",
                        lambda to, template, context, **kw: sent.append((template, context)) or "hash")
    _register(location)
    old = timezone.now() - timedelta(days=3)
    ingest.ingest_packets([_packet(IMEI, "1-a", old, idc=0, battery=3.36)], apply=True)

    assert dragino_alarms.health_report() == {"skipped": "import off"}
    with override_settings(DRAGINO_IMPORT_ENABLED=True):
        first = dragino_alarms.health_report()
        second = dragino_alarms.health_report()

    assert first["new"] == [f"{IMEI}:battery_low", f"{IMEI}:silent"] and first["mailed"] is True
    assert second["new"] == [] and second["mailed"] is False
    template, context = sent[0]
    assert template == "dragino_health" and context["rows"][0]["battery_text"] == "3.36 V"
    assert SystemConfig.objects.using(DB).get(key=dragino_alarms.HEALTH_KEY).value["warnings"] == first["new"]


def test_health_mail_renders():
    from progeo.helper.emailhelper import render_mail

    rendered = render_mail("dragino_health", {
        "rows": [{"label": "smartex io 3", "project": "9000 · Musterhalle", "warnings": ["battery_low", "silent"],
                  "battery_text": "3.36 V", "last_seen_text": "08.12.2026 10:00"}],
        "new": 1, "battery_low_v": 3.4, "silent_hours": 48, "staff_url": "https://dashboard.progeo.com/staff/dragino/"})

    assert "1 neue Warnung" in rendered["subject"] and "3.36 V" in rendered["text"]


# ---------------------------------------------------------------------------- API

def test_staff_list_shows_warnings_and_limits(api_client, location):
    api_client.force_authenticate(user=f.make_user(staff=True, is_superuser=True))
    _register(location)
    ingest.ingest_packets([_packet(IMEI, "1-a", timezone.now(), idc=0, battery=3.3)], apply=True)

    body = api_client.get("/v1/dragino/sensors/").json()

    assert body["sensors"][0]["warnings"] == ["battery_low"]
    assert body["limits"] == {"wet_threshold_ma": 1.0, "battery_low_v": 3.4, "silent_hint_hours": 48,
                              "silent_alarm_hours": 72}


def test_device_overview_marks_a_low_battery(api_client, location):
    api_client.force_authenticate(user=f.make_user(staff=True, is_superuser=True))
    _register(location)
    ingest.ingest_packets([_packet(IMEI, "1-a", timezone.now(), idc=0, battery=3.3)], apply=True)
    other = f.make_device(location, raw_hash=OTHER)
    f.make_measurement(other)

    rows = {row["raw_hash"]: row for row in
            api_client.get("/v1/status/location_devices/", {"location": location.pk}).json()["devices"]}

    assert (rows[IMEI]["battery_low"], rows[IMEI]["battery_v"], rows[IMEI]["online"]) == (True, 3.3, True)
    assert rows[OTHER]["battery_low"] is False
