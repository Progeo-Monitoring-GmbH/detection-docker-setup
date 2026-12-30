from datetime import UTC, datetime
from types import SimpleNamespace

import pytest
from django.contrib.auth.models import User
from django.core.cache import cache
from django.test import override_settings
from django.utils import timezone

from progeo.tests.factories import unique
from progeo.v1.creator import create_progeo_alarm_safe
from progeo.v1.legacy import executor
from progeo.v1.legacy.executor import (
    DataMeasurement,
    _device_cache_key,
    _legacy_measurement_datetime,
    get_device_id,
    parse_legacy_data_measurement,
    parse_sample_timestamp,
    save_measurement_from_legacy_data,
)
from progeo.v1.legacy.helper_resistance import calc_resistances
from progeo.v1.models import ProgeoDevice, ProgeoMeasurement

LEGACY_SAMPLE_Y = (
    "5709,4711,25,1000,118,21,0,1781790681,1,403,1074,958,2828,3958,0,8,3437,100,100,100,2,1,66,128,"
    "12905083,32,59,32,68,47,431,49,103,51,363,51,448,60,111,51,393,51,299,49,294,49,445,51,448,50,"
    "449,55,263,62,117,59,151,50,103,92,190,78,155,49,96,51,421,50,448,71,79,72,77,49,50,72,352,97,"
    "219,58,435,53,449,51,243,33,58,48,448,84,84,96,131,87,143,73,431,79,144,53,435,96,142,81,97,76,"
    "84,49,117,101,129,65,420,84,105,49,96,68,82,65,261,124,157,49,50,47,51,47,49,78,81,130,137,129,"
    "138,49,51,80,87,114,215,84,94,77,84,47,58,50,423,49,66,51,423,122,421,73,449,215,272,51,99,49,"
    "128,65,425,92,100,49,50,593"
)


@pytest.mark.parametrize("use_tz", [False, True])
def test_legacy_measurement_datetime_matches_database_timezone_mode(use_tz):
    epoch = 1792500000
    with override_settings(USE_TZ=use_tz, TIME_ZONE="Europe/Berlin"):
        with timezone.override("Asia/Tokyo"):
            result = _legacy_measurement_datetime(SimpleNamespace(m_date=epoch))

        assert result is not None
        expected = datetime.fromtimestamp(epoch)
        if use_tz:
            assert result == timezone.make_aware(expected, timezone.get_default_timezone())
            assert timezone.is_aware(result)
        else:
            assert result == expected
            assert timezone.is_naive(result)


@override_settings(USE_TZ=True)
def test_legacy_measurement_datetime_matches_database_values_for_deduplication(monkeypatch):
    measurement = SimpleNamespace(m_date=1792500000, project_id=5709)
    result = _legacy_measurement_datetime(measurement)
    assert result is not None
    database_value = result.astimezone(UTC)
    saved = []
    monkeypatch.setattr(executor, "ingest_db", lambda project_id: "default")
    monkeypatch.setattr(executor, "save_measurement_from_legacy_data", lambda **kwargs: saved.append(kwargs))

    assert executor.save_legacy_measurement_dedup(measurement, {database_value}) is False
    assert saved == []


def test_parse_sample_timestamp_parses_slash_format_as_aware_datetime():
    parsed = parse_sample_timestamp("2026/07/02 04:18:05")

    assert parsed is not None
    assert timezone.is_aware(parsed)
    local = timezone.localtime(parsed)
    assert (local.year, local.month, local.day) == (2026, 7, 2)
    assert (local.hour, local.minute, local.second) == (4, 18, 5)


def test_parse_sample_timestamp_parses_iso_z_format():
    parsed = parse_sample_timestamp("2026-07-02T04:18:05Z")

    assert parsed is not None
    assert timezone.is_aware(parsed)


def test_parse_sample_timestamp_returns_none_for_invalid_input():
    assert parse_sample_timestamp("") is None
    assert parse_sample_timestamp("not-a-date") is None
    assert parse_sample_timestamp(None) is None


def test_parse_legacy_data_measurement_direct_function_call():
    measurement = parse_legacy_data_measurement(LEGACY_SAMPLE_Y)

    assert isinstance(measurement, DataMeasurement)
    assert measurement.project_id == 5709
    assert measurement.m_points == 118
    assert measurement.start == 1
    assert measurement.mac345 == 12905083
    assert isinstance(measurement.samples, list)
    assert measurement.samples[:3] == [32, 59, 32]
    assert len(measurement.samples) > 0


def test_parse_legacy_data_measurement_normalizes_12bit_fields():
    # Values at indexes 9..15 are 12-bit ADC/header values in the legacy format.
    payload = [
        1, 0, 25, 1000, 30, 1, 0, 1781790681, 0,
        5000, -1, 4096, 8191, 12345, -15, 65535,
        0, 0, 0, 0, 0, 0, 0, 0, 0,
        10, 11, 12,
    ]
    measurement = parse_legacy_data_measurement(payload)

    assert measurement.m_i == (5000 & 0x0FFF)
    assert measurement.m_u == (-1 & 0x0FFF)
    assert measurement.m_aux == (4096 & 0x0FFF)
    assert measurement.m_temp == (8191 & 0x0FFF)
    assert measurement.m_hum == (12345 & 0x0FFF)
    assert measurement.m_pres == (-15 & 0x0FFF)
    assert measurement.voltage == (65535 & 0x0FFF)


def test_parse_legacy_data_measurement_invalid_fields_become_zero():
    payload = [
        5709, 0, 25, 1000, 30, 1, 0, 1781790681, 0,
        "�", "�L", "", None, "NaN", "foo", "Infinity",
        0, 0, 0, 0, 0, 0, 0, 0, 0,
        1, "bar", 3,
    ]

    measurement = parse_legacy_data_measurement(payload)

    assert measurement.m_i == 0
    assert measurement.m_u == 0
    assert measurement.m_aux == 0
    assert measurement.m_temp == 0
    assert measurement.m_hum == 0
    assert measurement.m_pres == 0
    assert measurement.voltage == 0
    assert measurement.samples[:3] == [1, 0, 3]


@pytest.mark.django_db(databases=["unit_tests", "default"])
def test_progeomeasurement_get_pairs_fast_path():
    device = ProgeoDevice.objects.using("default").create(raw_hash="pair-values-device")
    measurement = ProgeoMeasurement.objects.using("default").create(
        device=device,
        eigenpotenzial=[10, 99, 7],
        wirkpotenzial=[5, 111, 7],
        raw_data={},
    )

    assert measurement.get_sample_values() == [10, 5, 99, 111, 7, 7]
    assert measurement.get_pairs() == [5, 12, 0]


@pytest.mark.django_db(databases=["unit_tests", "default"])
def test_save_measurement_from_legacy_data_with_datameasurement():
    measurement = parse_legacy_data_measurement(LEGACY_SAMPLE_Y)

    saved = save_measurement_from_legacy_data(measurement=measurement, project_id=measurement.project_id)

    assert saved is not None
    assert saved.project_id == 5709
    assert saved.device.raw_hash == "5709"
    assert saved.device.project_id == 5709
    # Stored as the two lists.
    assert "samples" not in saved.raw_data
    assert saved.eigenpotenzial[:2] == [32, 32]
    assert saved.wirkpotenzial[:2] == [59, 68]
    assert saved.get_sample_values()[:3] == [32, 59, 32]
    assert saved.raw_data.get("filetype") == 1000
    assert saved.raw_data.get("m_i") == measurement.m_i
    assert saved.raw_data.get("m_u") == measurement.m_u
    assert saved.raw_data.get("m_aux") == measurement.m_aux
    assert saved.raw_data.get("m_temp") == measurement.m_temp
    assert saved.raw_data.get("m_hum") == measurement.m_hum
    assert saved.raw_data.get("m_pres") == measurement.m_pres
    assert saved.raw_data.get("voltage_raw") == measurement.voltage


@pytest.mark.django_db(databases=["unit_tests", "default"])
def test_save_measurement_from_legacy_data_with_dict_payload():
    payload = {
        "project_id": 6001,
        "samples": [1, 2, 3],
    }

    saved = save_measurement_from_legacy_data(
        measurement=payload,
        project_id=6001,
        battery_V=3800,
        last_battery_percentage=82,
    )

    assert saved is not None
    assert saved.project_id == 6001
    assert saved.device.raw_hash == "6001"
    # Non-pair samples stay in raw_data.
    assert saved.raw_data.get("samples") == [1, 2, 3]
    assert saved.get_sample_values() == [1, 2, 3]
    assert saved.raw_data.get("battery_V") == 3800
    assert saved.raw_data.get("last_battery_percentage") == 82


@pytest.mark.django_db(databases=["unit_tests", "default"])
def test_create_progeo_alarm_safe_uses_current_alarm_model():
    device = ProgeoDevice.objects.using("default").create(raw_hash="alarm-safe-device")
    measurement = ProgeoMeasurement.objects.using("default").create(device=device, raw_data={})
    evaluated_at = timezone.now()

    alarm, created = create_progeo_alarm_safe(
        measurement=measurement,
        sensor_id=3,
        threshold=25.5,
        max_value=42.0,
        triggered_at=evaluated_at,
        status=2,
        db="default",
    )

    assert created is True
    assert alarm is not None
    assert alarm.status == 2
    assert alarm.triggered_at == evaluated_at
    assert alarm.threshold == 25.5
    assert alarm.max_value == 42.0
    # The reading is recorded in the alarm's development history.
    assert [entry["value"] for entry in alarm.max_values] == [42.0]
    assert alarm.max_values[0]["sensor_id"] == 3


@pytest.mark.django_db(databases=["unit_tests", "default"])
def test_catch_legacy_data_query_parses_and_saves(api_client):
    user = User.objects.using("default").order_by("id").first()
    assert user is not None
    api_client.force_authenticate(user=user)

    before_count = ProgeoMeasurement.objects.using("default").count()

    response = api_client.post(
        "/v1/device/sample/query/",
        {"Y": LEGACY_SAMPLE_Y},
    )

    assert response.status_code == 200, response.content
    payload = response.json()
    assert payload.get("success") is True

    measurement_payload = payload.get("measurement") or {}
    assert measurement_payload.get("project_id") == 5709
    assert measurement_payload.get("m_points") == 118
    assert isinstance(measurement_payload.get("samples"), list)
    assert len(measurement_payload.get("samples")) > 0

    after_count = ProgeoMeasurement.objects.using("default").count()
    assert after_count == before_count + 1

    stored = ProgeoMeasurement.objects.using("default").order_by("-id").first()
    assert stored is not None
    assert stored.device.raw_hash == "5709"
    assert stored.project_id == 5709
    assert stored.eigenpotenzial
    assert len(stored.eigenpotenzial) == len(stored.wirkpotenzial)


@pytest.mark.django_db(databases=["unit_tests", "default"])
def test_legacy_measurement_is_written_with_one_insert():
    """Regression: create() and then save() wrote every legacy measurement
    twice - INSERT plus an UPDATE of the whole row (both potential arrays,
    raw_data) only to set last_updated. ~9,000 controller requests an hour."""
    from django.db import connections
    from django.test.utils import CaptureQueriesContext

    measurement = parse_legacy_data_measurement(LEGACY_SAMPLE_Y, broadcast=False, log=False)
    with CaptureQueriesContext(connections["default"]) as ctx:
        stored = save_measurement_from_legacy_data(measurement=measurement, project_id=measurement.project_id)

    writes = [q["sql"] for q in ctx.captured_queries
              if q["sql"].startswith(("INSERT", "UPDATE")) and '"progeo_progeomeasurement"' in q["sql"].split("SET")[0]]
    assert len(writes) == 1 and writes[0].startswith("INSERT"), writes
    stored = ProgeoMeasurement.objects.using("default").get(pk=stored.pk)
    assert stored.last_updated == _legacy_measurement_datetime(measurement)
    assert stored.last_fetched is not None
    assert stored.eigenpotenzial and len(stored.eigenpotenzial) == len(stored.wirkpotenzial)


@pytest.mark.django_db(databases=["unit_tests", "default"])
def test_catch_legacy_data_query_returns_request_failed_on_parse_error(api_client):
    user = User.objects.using("default").order_by("id").first()
    assert user is not None
    api_client.force_authenticate(user=user)

    before_count = ProgeoMeasurement.objects.using("default").count()

    # With the pseudo password (query_guard), so it reaches the parser.
    response = api_client.post("/v1/device/sample/query/", {"Y": "1,4711,3"})

    assert response.status_code == 400, response.content
    payload = response.json()
    assert payload.get("success") is False
    assert "Invalid legacy data:" in (payload.get("reason") or "")
    after_count = ProgeoMeasurement.objects.using("default").count()
    assert after_count == before_count


@pytest.mark.django_db(databases=["unit_tests", "default"])
def test_catch_legacy_data_query_uses_project_id_as_device_id(api_client):
    user = User.objects.using("default").order_by("id").first()
    assert user is not None
    api_client.force_authenticate(user=user)

    response = api_client.post("/v1/device/sample/query/", {"Y": LEGACY_SAMPLE_Y})

    assert response.status_code == 200, response.content
    payload = response.json()
    assert payload.get("success") is True
    assert payload.get("measurement", {}).get("project_id") == 5709

    stored = ProgeoMeasurement.objects.using("default").order_by("-id").first()
    assert stored is not None
    # device_id is built from project_id in the view and becomes device.raw_hash in saver
    assert stored.device.raw_hash == "5709"


@pytest.mark.django_db(databases=["unit_tests", "default"])
def test_catch_legacy_field_data_builds_samples_from_payload_value_arrays(api_client):
    user = User.objects.using("default").order_by("id").first()
    assert user is not None
    api_client.force_authenticate(user=user)

    payload = {
        "project_id": 7001,
        "sample": {
            "1": [0, 11.524, "2026/07/01 10:16:21"],
            "2": [0, 11.525, "2026/07/01 10:01:21"],
            "vdc_intput": 11.525,
            "idc_intput": 0,
            "IMEI": "863663069840161",
            "battery": 3.651,
        },
    }

    response = api_client.post("/v1/device/sample/imei/", payload, format="json")

    assert response.status_code == 200, response.content
    body = response.json()
    assert body.get("success") is True
    assert body.get("count") == 2

    expected = [
        round(calc_resistances(vdc_intput=11.524, idc_intput=0).get("r_vdc_ohm"), 2),
        round(calc_resistances(vdc_intput=11.525, idc_intput=0).get("r_vdc_ohm"), 2),
    ]
    assert body.get("sample") == expected

    saved = ProgeoMeasurement.objects.using("default").order_by("-id").first()
    assert saved is not None
    assert saved.project_id == 7001
    # An IMEI in the payload identifies the device, not the project_id.
    assert saved.device.raw_hash == "863663069840161"
    # The resistances stay in raw_data - the first is the VDC resistance.
    assert saved.raw_data["samples"] == expected
    assert saved.get_resistance_vdc() == expected[0]
    assert saved.battery_v == 3.651
    assert body.get("battery_v") == 3.651
    # Filed under the location of the payload's project.
    assert saved.device.location is not None
    assert saved.device.location.project_id == 7001


@pytest.mark.django_db(databases=["unit_tests", "default"])
def test_catch_legacy_field_data_accepts_test_json_shape_without_project_id(api_client):
    user = User.objects.using("default").order_by("id").first()
    assert user is not None
    api_client.force_authenticate(user=user)

    payload = {
        "payload": {
            "type": "JSON",
            "value": {
                "1": [0, 11.524, "2026/07/01 10:16:21"],
                "2": [0, 11.524, "2026/07/01 10:01:21"],
                "IMEI": "863663069840180",
            },
        },
        "type": "TELEMETRY_DATA",
    }

    response = api_client.post("/v1/device/sample/imei/", payload, format="json")

    assert response.status_code == 200, response.content
    body = response.json()
    assert body.get("success") is True
    assert body.get("project_id") is None
    assert body.get("device_id") == "863663069840180"
    assert body.get("count") == 2

    saved = ProgeoMeasurement.objects.using("default").order_by("-id").first()
    assert saved is not None
    assert saved.project_id is None
    assert saved.device.raw_hash == "863663069840180"
    assert isinstance(saved.raw_data["samples"], list)
    assert len(saved.raw_data["samples"]) == 2
    # No battery in the payload.
    assert saved.battery_v is None
    # No project: the location is keyed by the IMEI (too long for ProgeoLocation.project_id).
    assert saved.device.location is not None
    assert saved.device.location.project_id is None
    assert saved.device.location.name == "863663069840180"


@pytest.mark.django_db(databases=["unit_tests", "default"])
def test_measurements_watch_toggle(api_client):
    user = User.objects.using("default").order_by("id").first()
    assert user is not None
    api_client.force_authenticate(user=user)

    measurement = parse_legacy_data_measurement(LEGACY_SAMPLE_Y)
    saved = save_measurement_from_legacy_data(
        measurement=measurement,
        project_id=measurement.project_id,
    )
    assert saved.is_watching is False

    response = api_client.post(
        "/v1/status/measurements/watch/",
        {"measurement_id": saved.id, "is_watching": True},
    )
    assert response.status_code == 200, response.content
    payload = response.json()
    assert payload.get("success") is True
    assert payload.get("is_watching") is True

    saved.refresh_from_db(using="default")
    assert saved.is_watching is True


@pytest.mark.django_db(databases=["unit_tests", "default"])
def test_get_device_id_is_cached_and_forgotten_on_delete(django_capture_on_commit_callbacks,
                                                          django_assert_num_queries):
    raw_hash = unique("cached-device")
    with django_capture_on_commit_callbacks(execute=True):
        device_id = get_device_id(project_id=None, raw_hash=raw_hash)

    # The hot path: a known device costs no query at all.
    with django_assert_num_queries(0):
        assert get_device_id(project_id=None, raw_hash=raw_hash) == device_id

    ProgeoDevice.objects.using("default").filter(pk=device_id).delete()
    assert cache.get(_device_cache_key("default", raw_hash=raw_hash)) is None


@pytest.mark.django_db(databases=["unit_tests", "default"])
def test_get_device_id_does_not_cache_uncommitted_devices():
    raw_hash = unique("uncommitted-device")

    get_device_id(project_id=None, raw_hash=raw_hash)

    # Still inside the test transaction (rolled back afterwards) - nothing cached.
    assert cache.get(_device_cache_key("default", raw_hash=raw_hash)) is None


@pytest.mark.django_db(databases=["unit_tests", "default"])
def test_catch_live_data_stores_potentials_and_device_info(api_client):
    user = User.objects.using("default").order_by("id").first()
    assert user is not None
    api_client.force_authenticate(user=user)

    device_hash = unique("live")
    payload = {
        "event": "sample", "sensors": 2, "samples": "10,15,20,40,99,99",
        "chip_id": 3467113, "heap": 17824, "ip": "192.168.43.79", "mac": "2c:f4:32:34:e7:69",
        "device_hash": device_hash, "project_id": "1312",
    }

    response = api_client.post("/v1/device/1312/sample/", payload, format="json")

    assert response.status_code == 200, response.content
    body = response.json()
    assert body.get("count") == 2

    saved = ProgeoMeasurement.objects.using("default").get(pk=body["measurement_id"])
    assert saved.project_id == 1312
    # Cut to `sensors` pairs.
    assert saved.eigenpotenzial == [10, 20]
    assert saved.wirkpotenzial == [15, 40]
    assert "samples" not in saved.raw_data
    assert saved.raw_data["heap"] == 17824
    assert saved.raw_data["mac"] == "2c:f4:32:34:e7:69"

    device = saved.device
    assert device.raw_hash == device_hash
    assert device.chip_id == "3467113"
    assert device.device_ip == "192.168.43.79"
    assert device.type == ProgeoDevice.DeviceType.SMARTBOX
    # device.mac is the custom name - not overwritten by the MAC.
    assert device.mac is None
    # No mux_faults / mux_found sent - none stored.
    assert "mux_faults" not in saved.raw_data
    assert "mux_found" not in saved.raw_data


@pytest.mark.django_db(databases=["unit_tests", "default"])
def test_catch_live_data_keeps_the_mux_report_in_raw_data(api_client):
    user = User.objects.using("default").order_by("id").first()
    api_client.force_authenticate(user=user)
    payload = {
        "event": "sample", "sensors": 2, "samples": "10,15,20,40", "device_hash": unique("faults"),
        "project_id": "1312",
        # The broken entries are dropped.
        "mux_faults": [{"mux": 2, "missing_channels": 16}, {"mux": "x", "missing_channels": 1}, "junk"],
        "mux_found": [3, 1, 1, 0, 33, True, "x"],
    }

    response = api_client.post("/v1/device/1312/sample/", payload, format="json")

    assert response.status_code == 200, response.content
    saved = ProgeoMeasurement.objects.using("default").get(pk=response.json()["measurement_id"])
    assert saved.raw_data["mux_faults"] == [{"mux": 2, "missing_channels": 16}]
    assert saved.raw_data["mux_found"] == [1, 3]


# ---------------------------------------------------------------------------- cost of a transmission

@pytest.mark.django_db(databases=["unit_tests", "default"])
def test_location_project_id_is_indexed():
    """ingest_db looks the location up by project_id on most legacy
    transmissions (~2.5/s in production) - without an index a full scan of
    the wide table each time (1.2 ms, the top statement in pg_stat_statements)."""
    from django.db import connections

    with connections["default"].cursor() as cursor:
        constraints = connections["default"].introspection.get_constraints(cursor, "progeo_progeolocation")

    assert any(info["index"] and info["columns"] == ["project_id"] for info in constraints.values())


@pytest.mark.django_db(databases=["unit_tests", "default"])
def test_ingest_db_reads_only_the_project_number_of_the_location(settings):
    """The 60 s database cache outlives few send intervals, so the location
    lookup runs on most transmissions: only id and project_id are read."""
    from django.db import connections
    from django.test.utils import CaptureQueriesContext

    settings.PROJECT_DB_SPLIT = True
    executor.ingest_legacy_query(LEGACY_SAMPLE_Y)  # device and location exist
    executor.forget_ingest_db("5709")  # the cache expired between two transmissions

    with CaptureQueriesContext(connections["default"]) as ctx:
        executor.ingest_legacy_query(LEGACY_SAMPLE_Y)

    lookups = [q["sql"] for q in ctx.captured_queries
               if q["sql"].startswith('SELECT "progeo_progeolocation"."id"') and '"project_id" = 5709' in q["sql"]]
    assert len(lookups) == 1
    selected = lookups[0].split(" FROM ")[0]
    assert selected == 'SELECT "progeo_progeolocation"."id", "progeo_progeolocation"."project_id"'
