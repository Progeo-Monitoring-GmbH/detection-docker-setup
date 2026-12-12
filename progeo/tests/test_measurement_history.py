"""Measurement storage and long histories: legacy sample slicing like
script.php, the derived potentials, measurement time, and the endpoints the
1-/3-year ranges of the location views use."""
import datetime
from datetime import timedelta

import pytest
from django.db import connections
from django.utils import timezone

from progeo.tests import factories as f
from progeo.tests.test_device_legacy_query import LEGACY_SAMPLE_Y
from progeo.v1.legacy.executor import cut_to_points, parse_legacy_data_measurement
from progeo.v1.models import ProgeoDevice, ProgeoLocation, ProgeoMeasurement

PERMS = ("module_locations_enabled", "module_measurements_enabled")


def _payload(m_points, values, headerlines=25):
    header = [5709, 4711, headerlines, 20, m_points, 21, 0, 1781790681, 1] + [0] * 16
    return ",".join(str(value) for value in header + list(values))


# ---------------------------------------------------------------------------- legacy parser

def test_samples_are_cut_to_m_points_pairs_like_script_php():
    # 4 points declared, a trailing (0, 97) pair appended by the controller.
    measurement = parse_legacy_data_measurement(_payload(4, [0, 10, 0, 20, 0, 30, 0, 40, 0, 97]), broadcast=False)
    assert measurement.samples == [0, 10, 0, 20, 0, 30, 0, 40]


def test_samples_start_at_m_headerlines():
    payload = _payload(2, [7, 7, 0, 10, 0, 20], headerlines=27)
    assert parse_legacy_data_measurement(payload, broadcast=False).samples == [0, 10, 0, 20]


def _with_length(body, zero=False):
    """A payload the way the controllers end it: [0,] <length of the string before>."""
    if zero:
        return f"{body},0,{len(body)}"
    return f"{body},{len(body)}"


@pytest.mark.parametrize("zero", [False, True])
def test_a_matching_length_check_is_verified_and_dropped(zero):
    payload = _with_length(_payload(4, [0, 10, 0, 20, 0, 30, 0, 40]), zero=zero)

    measurement = parse_legacy_data_measurement(payload, broadcast=False)

    assert measurement.length_check is True
    assert measurement.samples == [0, 10, 0, 20, 0, 30, 0, 40]


def test_a_length_that_counts_the_comma_before_it_matches_too():
    """Regression: the 424-point controllers (project 4091) count the comma in
    front of the length - every transmission failed and the file was dropped."""
    body = _payload(4, [0, 10, 0, 20, 0, 30, 0, 40])

    assert parse_legacy_data_measurement(f"{body},{len(body) + 1}", broadcast=False).length_check is True
    assert parse_legacy_data_measurement(f"{body},{len(body) + 2}", broadcast=False).length_check is False


def test_a_posted_payload_counts_its_y_and_the_comma(monkeypatch):
    """Regression: the controllers POSTing "Y=<values>,<length>" count the
    "Y=" as well - every transmission of 37 projects failed the check
    (~5,000 warnings a day). LEGACY_SAMPLE_Y is one of theirs (593 = 590 + 3)."""
    from progeo.v1.legacy import executor

    warnings = []
    monkeypatch.setattr(executor, "wlog", lambda *msg, **kwargs: warnings.append(" ".join(map(str, msg))))
    body = _payload(4, [0, 10, 0, 20, 0, 30, 0, 40])

    assert parse_legacy_data_measurement(LEGACY_SAMPLE_Y, broadcast=False).length_check is True
    assert parse_legacy_data_measurement(f"{body},{len(body) + 3}", broadcast=False).length_check is True
    assert not [warning for warning in warnings if "length check" in warning]
    assert parse_legacy_data_measurement(f"{body},{len(body) + 4}", broadcast=False).length_check is False


@pytest.fixture
def legacy_warnings(monkeypatch, settings):
    """The [LEGACY] warnings of the parser, with a cache of its own."""
    from django.core.cache import cache

    from progeo.v1.legacy import executor

    settings.CACHES = {"default": {"BACKEND": "django.core.cache.backends.locmem.LocMemCache",
                                   "LOCATION": "legacy-warnings"}}
    cache.clear()
    warnings = []
    monkeypatch.setattr(executor, "wlog", lambda *msg, **kwargs: warnings.append(" ".join(map(str, msg))))
    return warnings


def test_a_whole_transmission_with_fewer_points_than_declared_is_no_warning(legacy_warnings):
    """Regression: controllers declare more points than they have and send
    their own - LEGACY_SAMPLE_Y declares 118 for 72 (5700: 118 for 32).
    The firmware cannot be changed; ~2,400 warnings a day said nothing."""
    measurement = parse_legacy_data_measurement(LEGACY_SAMPLE_Y, broadcast=False)

    assert measurement.length_check is True
    assert len(measurement.samples) // 2 == 72
    assert legacy_warnings == []


def test_a_trailing_comma_is_no_value_and_no_length(legacy_warnings):
    """Regression (5802, 5846, ...): the transmission ends with "," instead of
    a length. The empty value counted as a 0 - odd, so a failed length check."""
    measurement = parse_legacy_data_measurement(_payload(4, [0, 10, 0, 20, 0, 30, 0, 40]) + ",", broadcast=False)

    assert measurement.length_check is None
    assert measurement.samples == [0, 10, 0, 20, 0, 30, 0, 40]
    assert legacy_warnings == []


def test_without_a_length_only_fewer_pairs_than_last_time_are_missing(legacy_warnings):
    # 5802 declares 48 points and always sends its 32 (and no length): only a
    # transmission with fewer pairs than the one before lost values.
    def send(pairs):
        legacy_warnings.clear()
        parse_legacy_data_measurement(_payload(48, [0, 10] * pairs) + ",", broadcast=False)
        return legacy_warnings

    assert send(32) == []  # the first one: nothing to compare with
    assert send(32) == []
    assert send(20) == ["project 5709: 56 values missing for the 48 declared points"]
    assert send(32) == []


def test_a_short_transmission_with_a_wrong_length_is_still_reported(legacy_warnings):
    body = _payload(48, [0, 10] * 32)

    parse_legacy_data_measurement(f"{body},{len(body) + 7}", broadcast=False)

    assert legacy_warnings == [
        "project 5709: 31 values missing for the 48 declared points",
        "project 5709: length check failed - transmission may be truncated (65 values for 48 points)",
    ]


def test_a_whole_transmission_with_more_channels_than_declared_is_cut_without_a_warning(legacy_warnings):
    """Regression: controllers send more channels than are installed (5681:
    32 for 28, 5725: 941 for 591). Like script.php the surplus is cut; with a
    matching length the transmission is whole - ~5,300 warnings a week."""
    body = _payload(28, [0, 10] * 32)

    measurement = parse_legacy_data_measurement(f"{body},{len(body) + 3}", broadcast=False)

    assert measurement.length_check is True
    assert measurement.samples == [0, 10] * 28
    assert legacy_warnings == []


def test_more_channels_with_a_wrong_length_are_still_reported(legacy_warnings):
    body = _payload(28, [0, 10] * 32)

    measurement = parse_legacy_data_measurement(f"{body},{len(body) + 7}", broadcast=False)

    assert measurement.samples == [0, 10] * 28
    assert legacy_warnings == [
        "project 5709: 9 values after the 28 declared points (cut)",
        "project 5709: length check failed - transmission may be truncated (65 values for 28 points)",
    ]


def test_a_wrong_length_check_is_flagged_but_still_dropped():
    payload = _payload(4, [0, 10, 0, 20, 0, 30, 0, 40]) + ",0,95"

    measurement = parse_legacy_data_measurement(payload, broadcast=False)

    assert measurement.length_check is False
    assert measurement.samples == [0, 10, 0, 20, 0, 30, 0, 40]
    assert measurement.get_relevant_info()["length_check"] is False


def test_a_failed_length_check_is_logged_without_the_values(monkeypatch):
    """~2% of the transmissions fail it (thousands of warnings a day): the
    values made up 80% of errors.jsonl and were truncated anyway ([SHORTED])."""
    from progeo.v1.legacy import executor

    warnings = []
    monkeypatch.setattr(executor, "wlog", lambda *msg, **kwargs: warnings.append(" ".join(map(str, msg))))
    values = [0, 10, 0, 20, 0, 30, 0, 40]

    parse_legacy_data_measurement(_payload(4, values) + ",0,95", broadcast=False)

    assert warnings == ["project 5709: length check failed - transmission may be truncated (10 values for 4 points)"]


def test_a_chunk_ends_in_its_length_check_too():
    # 118 points declared, only 3 pairs in this chunk + the check value.
    payload = _with_length(_payload(118, [0, 10, 0, 20, 0, 30]))

    measurement = parse_legacy_data_measurement(payload, broadcast=False)

    assert measurement.length_check is True
    assert ProgeoMeasurement(raw_data={"samples": measurement.samples}).get_pairs() == [10, 20, 30]


def test_exact_payloads_have_nothing_to_check():
    assert parse_legacy_data_measurement(_payload(2, [0, 1, 0, 2]), broadcast=False).length_check is None


def test_shorter_payloads_keep_all_their_values():
    measurement = parse_legacy_data_measurement(LEGACY_SAMPLE_Y, broadcast=False)
    assert len(measurement.samples) == len(LEGACY_SAMPLE_Y.split(",")) - 25


# ---------------------------------------------------------------------------- model

@pytest.mark.parametrize(
    ("values", "m_points", "expected", "issue"),
    [
        ([1, 2, 3, 4, 5, 6, 7, 8], 4, [1, 2, 3, 4, 5, 6, 7, 8], None),
        ([1, 2, 3, 4, 5, 6, 7, 8, 0, 95], 4, [1, 2, 3, 4, 5, 6, 7, 8], None),  # the known artifact
        ([1, 2, 3, 4, 5, 6, 7, 8, 116], 4, [1, 2, 3, 4, 5, 6, 7, 8], None),
        ([1, 2, 3, 4, 5, 6, 7, 8, 0, 95, 7], 4, [1, 2, 3, 4, 5, 6, 7, 8], "3 values after the 4 declared points (cut)"),
        ([1, 2, 3, 4], 4, [1, 2, 3, 4], "4 values missing for the 4 declared points"),
    ],
)
def test_cut_to_points_flags_everything_but_the_known_artifact(values, m_points, expected, issue):
    assert cut_to_points(values, m_points) == (expected, issue)


def test_set_potentials_stores_two_lists():
    measurement = ProgeoMeasurement(raw_data={"samples": [9, 9]})

    measurement.set_potentials([100, 160, 200, 150, 50])

    assert measurement.eigenpotenzial == [100, 200]
    assert measurement.wirkpotenzial == [160, 150]  # the unpaired 50 is dropped
    assert measurement.get_sample_values() == [100, 160, 200, 150]
    assert measurement.get_pairs() == [60, 50]
    assert measurement.get_potentials() == {
        "eigenpotenzial": [100, 200], "wirkpotenzial": [160, 150], "pairs": [60, 50],
    }


def test_rows_without_lists_read_the_samples_in_raw_data():
    measurement = ProgeoMeasurement(raw_data={"samples": [100, 160, 200, 150]})
    assert measurement.get_potentials() == {
        "eigenpotenzial": [100, 200], "wirkpotenzial": [160, 150], "pairs": [60, 50],
    }


def test_potentials_are_the_base_of_every_read():
    stored = ProgeoMeasurement(eigenpotenzial=[100, 200], wirkpotenzial=[160, 150])
    assert stored.potentials() == ([100, 200], [160, 150])

    # A payload with an unpaired last sample: it stays in the sample list
    # only - no pair, no potential.
    payload = ProgeoMeasurement(raw_data={"samples": [100, 160, 200, 150, 50]})
    assert payload.potentials() == ([100, 200, 50], [160, 150])
    assert payload.get_sample_values() == [100, 160, 200, 150, 50]
    assert payload.get_pairs() == [60, 50]
    assert payload.get_potentials()["eigenpotenzial"] == [100, 200]

    # Lists of different length (never stored that way): the pairs they share.
    uneven = ProgeoMeasurement(eigenpotenzial=[1, 2, 3], wirkpotenzial=[5, 7])
    assert uneven.potentials() == ([1, 2], [5, 7])
    assert ProgeoMeasurement().potentials() == ([], [])


def test_samples_are_not_kept_twice_in_raw_data():
    raw = {"measure": {"samples": [1, 2], "voltage": 12}, "samples": [1, 2], "hostname": "x"}
    assert ProgeoMeasurement.without_samples(raw) == {"measure": {"voltage": 12}, "hostname": "x"}


# ---------------------------------------------------------------------------- long-range endpoints

@pytest.fixture
def climate_location(api_client):
    account = f.make_account()
    location = f.make_location(account, project_id=4344, project_type=ProgeoLocation.PROJECT_TYPE_CHOICES.SMARTEX_IO)
    sensor = f.make_device(location, raw_hash=f.unique("EUI"), mac="keller", type=ProgeoDevice.DeviceType.SMARTEX_IO)
    noon = timezone.now().replace(hour=12, minute=0, second=0, microsecond=0)
    day = noon - timedelta(days=200)
    f.make_measurement(sensor, humidity=40.0, temperature=10.0, fetched_at=day - timedelta(hours=2))
    f.make_measurement(sensor, humidity=60.0, temperature=20.0, fetched_at=day + timedelta(hours=2))
    f.make_measurement(sensor, humidity=50.0, temperature=15.0, fetched_at=noon - timedelta(days=2))
    api_client.force_authenticate(user=f.make_user(perms=PERMS, accounts=[account]))
    return location, day


def test_long_climate_ranges_return_daily_averages(api_client, climate_location):
    location, _ = climate_location

    response = api_client.get(f"/v1/location/{location.id}/climate/?days=365")

    assert response.status_code == 200, response.content
    body = response.json()
    assert body["bucket_seconds"] == 24 * 3600
    keller = body["devices"][0]
    assert keller["humidity"] == [50.0, 50.0]  # (40 + 60) / 2, then the single one
    assert keller["temperature"] == [15.0, 15.0]
    assert keller["timestamps"] == sorted(keller["timestamps"])


def test_short_climate_ranges_stay_raw(api_client, climate_location):
    location, _ = climate_location

    body = api_client.get(f"/v1/location/{location.id}/climate/?days=7").json()

    assert body["bucket_seconds"] is None
    assert body["devices"][0]["humidity"] == [50.0]


def test_climate_carries_the_rain_events_of_its_range(api_client, climate_location):
    """The LoRaWAN charts shade the location's rain - the events reaching into the range."""
    from progeo.v1.models import ProgeoRainEvent

    location, _ = climate_location
    now = timezone.now().replace(minute=0, second=0, microsecond=0)
    recent = ProgeoRainEvent.objects.using(f.DB).create(
        location=location, start=now - timedelta(days=2), end=now - timedelta(days=2) + timedelta(hours=3), amount=4.5
    )
    ProgeoRainEvent.objects.using(f.DB).create(  # before the 7 days
        location=location, start=now - timedelta(days=30), end=now - timedelta(days=30, hours=-1), amount=1.0
    )

    body = api_client.get(f"/v1/location/{location.id}/climate/?days=7").json()

    assert [(event["id"], event["amount"], event["duration_hours"]) for event in body["rain_events"]] == [
        (recent.pk, 4.5, 3.0)
    ]


def test_climate_allows_three_years(api_client, climate_location):
    location, _ = climate_location
    assert api_client.get(f"/v1/location/{location.id}/climate/?days=5000").json()["days"] == 1096


def test_views_load_the_payload_only_where_the_samples_come_from_it():
    """lean: raw_data stays in the database for measurements with stored
    potentials; the others get theirs in one query, not one each."""
    from django.test.utils import CaptureQueriesContext

    from progeo.v1.viewsets.location_common import lean

    device = f.make_device(f.make_location(f.make_account(), project_id=4344), raw_hash=f.unique("lean"))
    stored = f.make_measurement(device, pairs=[5, 7])
    old = [f.make_measurement(device), f.make_measurement(device)]
    rows = ProgeoMeasurement.objects.using(f.DB)
    rows.filter(pk=stored.pk).update(raw_data={"imei": "350000000000001"})
    rows.filter(pk=old[0].pk).update(raw_data={"samples": [0, 3, 0, 4]})
    rows.filter(pk=old[1].pk).update(raw_data={"measure": {"samples": [0, 8]}})

    with CaptureQueriesContext(connections[f.DB]) as captured:
        loaded = lean(rows.filter(device=device).order_by("pk")[:10])
        samples = [row.get_sample_values(raw=True) for row in loaded]

    assert samples == [[0, 5, 0, 7], [0, 3, 0, 4], [0, 8]]
    assert len(captured) == 2
    assert [("raw_data" in row.get_deferred_fields()) for row in loaded] == [True, False, False]


def test_measurement_range_reports_the_data_span(api_client, climate_location):
    location, day = climate_location

    response = api_client.get(f"/v1/location/{location.id}/measurement-range/")

    assert response.status_code == 200, response.content
    body = response.json()
    assert "count" not in body  # counting read every measurement of the location
    assert datetime.datetime.fromisoformat(body["first"]) == day - timedelta(hours=2)
    assert datetime.datetime.fromisoformat(body["last"]) > datetime.datetime.fromisoformat(body["first"])


def test_measurement_range_expects_the_next_measurement_after_the_send_interval(api_client):
    account = f.make_account()
    location = f.make_location(account, project_id=4345)
    now = timezone.now().replace(microsecond=0)
    hourly = f.make_device(location, raw_hash=f.unique("hourly"), data_interval=3600)
    quick = f.make_device(location, raw_hash=f.unique("quick"), data_interval=1800)
    f.make_device(location, raw_hash=f.unique("silent"), data_interval=600)  # never measured
    f.make_measurement(hourly, pairs=[1], fetched_at=now - timedelta(minutes=50))
    f.make_measurement(quick, pairs=[1], fetched_at=now - timedelta(hours=3))
    f.make_measurement(quick, pairs=[1], fetched_at=now - timedelta(minutes=10))
    api_client.force_authenticate(user=f.make_user(perms=PERMS, accounts=[account]))

    body = api_client.get(f"/v1/location/{location.id}/measurement-range/").json()

    # hourly: 50 min ago + 60 min -> in 10 min; quick: 10 min ago + 30 min -> in 20 min.
    # The earliest expected measurement counts.
    assert datetime.datetime.fromisoformat(body["next"]) == now + timedelta(minutes=10)


def test_measurement_range_has_no_next_measurement_without_measurements(api_client):
    account = f.make_account()
    location = f.make_location(account, project_id=4346)
    f.make_device(location, raw_hash=f.unique("unused"))
    api_client.force_authenticate(user=f.make_user(perms=PERMS, accounts=[account]))

    body = api_client.get(f"/v1/location/{location.id}/measurement-range/").json()

    assert (body["last"], body["next"]) == (None, None)


# ---------------------------------------------------------------------------- ?kind= (leak / climate tabs)

@pytest.fixture
def mixed_location(api_client):
    """An M5 with leak samples (newest 2 h ago, hourly) and an RS485 climate
    sensor on it (newest 5 min ago, every 10 min)."""
    account = f.make_account()
    location = f.make_location(account, project_id=4347)
    now = timezone.now().replace(microsecond=0)
    m5 = f.make_device(location, raw_hash=f.unique("4347-01"), data_interval=3600, first_sensor_order=1)
    climate = f.make_device(location, raw_hash=f.unique("4347-01-RS1"), data_interval=600,
                            type=ProgeoDevice.DeviceType.SMARTEX_IO)
    f.make_measurement(m5, pairs=[1, 2], fetched_at=now - timedelta(hours=3))
    f.make_measurement(m5, pairs=[3, 4], fetched_at=now - timedelta(hours=2))
    f.make_measurement(climate, humidity=50.0, temperature=20.0, fetched_at=now - timedelta(minutes=5))
    api_client.force_authenticate(user=f.make_user(perms=PERMS, accounts=[account]))
    return location, now


def test_measurement_range_by_kind(api_client, mixed_location):
    location, now = mixed_location
    url = f"/v1/location/{location.id}/measurement-range/"

    leak = api_client.get(url + "?kind=leak").json()
    climate = api_client.get(url + "?kind=climate").json()
    everything = api_client.get(url).json()

    assert datetime.datetime.fromisoformat(leak["first"]) == now - timedelta(hours=3)
    assert datetime.datetime.fromisoformat(leak["last"]) == now - timedelta(hours=2)
    # The climate sensor's 10-min interval does not move the leak forecast.
    assert datetime.datetime.fromisoformat(leak["next"]) == now - timedelta(hours=1)
    assert climate["first"] == climate["last"]
    assert datetime.datetime.fromisoformat(climate["last"]) == now - timedelta(minutes=5)
    assert datetime.datetime.fromisoformat(everything["first"]) == now - timedelta(hours=3)
    assert datetime.datetime.fromisoformat(everything["last"]) == now - timedelta(minutes=5)


def test_measurement_range_rejects_unknown_kind(api_client, mixed_location):
    location, _ = mixed_location
    assert api_client.get(f"/v1/location/{location.id}/measurement-range/?kind=wind").status_code == 400


@pytest.mark.parametrize("query", ["", "days=7", "latest=1"])
def test_heatmap_leaves_out_climate_devices(api_client, mixed_location, query):
    location, now = mixed_location

    body = api_client.get(f"/v1/location/{location.id}/heatmap/?kind=leak&{query}").json()

    climate_ts = (now - timedelta(minutes=5)).timestamp()
    assert body["timestamps"], body
    assert all(abs(ts - climate_ts) > 1 for ts in body["timestamps"])
    assert api_client.get(f"/v1/location/{location.id}/heatmap/?kind=wind&{query}").status_code == 400


def test_analyse_measurements_list_only_leak_devices(api_client, mixed_location):
    location, _ = mixed_location

    body = api_client.get(f"/v1/location/{location.id}/measurements/?days=7").json()

    m5 = ProgeoDevice.objects.using(f.DB).get(location=location, type__isnull=True)
    assert [device["id"] for device in body["devices"]] == [m5.pk]
    # The climate sensor measured last - the default is still the M5.
    assert body["device"] == m5.pk
    assert body["count"] == 2


def test_the_installation_is_offline_after_three_missed_measurements(api_client):
    """"offline_after": when the third expected measurement is missed - per
    device its newest measurement plus three send intervals, the latest of
    them (the installation reports while one device still does)."""
    account = f.make_account()
    location = f.make_location(account, project_id=4348)
    now = timezone.now().replace(microsecond=0)
    quick = f.make_device(location, raw_hash=f.unique("quick"), data_interval=300)
    slow = f.make_device(location, raw_hash=f.unique("slow"), data_interval=3600)
    f.make_measurement(quick, pairs=[1], fetched_at=now - timedelta(hours=18, minutes=24))
    f.make_measurement(slow, pairs=[1], fetched_at=now - timedelta(hours=20))
    api_client.force_authenticate(user=f.make_user(perms=PERMS, accounts=[account]))

    body = api_client.get(f"/v1/location/{location.id}/measurement-range/").json()

    # quick: 18 h 24 min ago + 3 x 5 min; slow: 20 h ago + 3 x 1 h -> 17 h ago (later).
    assert datetime.datetime.fromisoformat(body["offline_after"]) == now - timedelta(hours=17)


def test_the_range_lists_each_device_for_the_online_count(api_client):
    """"devices": per device of the location its newest measurement and own
    offline time - also a device that never measured (the status page's
    "4/5 online")."""
    account = f.make_account()
    location = f.make_location(account, project_id=4350)
    now = timezone.now().replace(microsecond=0)
    reporting = f.make_device(location, raw_hash=f.unique("reporting"), data_interval=600)
    f.make_device(location, raw_hash=f.unique("silent"), data_interval=600)
    f.make_measurement(reporting, pairs=[1], fetched_at=now - timedelta(minutes=5))
    api_client.force_authenticate(user=f.make_user(perms=PERMS, accounts=[account]))

    devices = api_client.get(f"/v1/location/{location.id}/measurement-range/").json()["devices"]

    assert devices[0]["last"] is not None
    assert datetime.datetime.fromisoformat(devices[0]["offline_after"]) == now + timedelta(minutes=25)
    assert devices[1] == {"last": None, "next": None, "offline_after": None}


def test_no_offline_time_without_a_send_interval(api_client):
    account = f.make_account()
    location = f.make_location(account, project_id=4349)
    device = f.make_device(location, raw_hash=f.unique("no-interval"), data_interval=0)
    f.make_measurement(device, pairs=[1], fetched_at=timezone.now())
    api_client.force_authenticate(user=f.make_user(perms=PERMS, accounts=[account]))

    assert api_client.get(f"/v1/location/{location.id}/measurement-range/").json()["offline_after"] is None


# ---------------------------------------------------------------------------- daylight saving time
# The servers keep USE_TZ = False: naive Berlin wall-clock times go into
# timestamptz columns, the connection's time zone (TIME_ZONE) makes instants
# of them (docs/todo/timezones.md).

AUTUMN_DAY = datetime.date(2026, 10, 25)  # 03:00 CEST -> 02:00 CET: 02:00-02:59 twice
SPRING_DAY = datetime.date(2026, 3, 29)  # 02:00 CET -> 03:00 CEST: 02:00-02:59 missing


def _wall_clock(day, hour, minute):
    return datetime.datetime.combine(day, datetime.time(hour, minute))


def _as_utc(measurement):
    with connections[f.DB].cursor() as cursor:
        cursor.execute(
            f"SELECT last_fetched AT TIME ZONE 'UTC' FROM {ProgeoMeasurement._meta.db_table} WHERE id = %s",
            [measurement.pk],
        )
        return cursor.fetchone()[0]


def test_the_doubled_autumn_hour_is_ordered_by_pk_not_by_receive_time():
    """In the doubled hour the naive receive times repeat and even run
    backwards (02:50 summer time, then 02:10 winter time). Only the pk - one
    sequence, chronological - still tells the newest measurement."""
    account = f.make_account()
    location = f.make_location(account, project_id=4350)
    device = f.make_device(location, raw_hash=f.unique("dst"))
    summer = f.make_measurement(device, pairs=[1], fetched_at=_wall_clock(AUTUMN_DAY, 2, 50))  # 00:50 UTC
    winter = f.make_measurement(device, pairs=[2], fetched_at=_wall_clock(AUTUMN_DAY, 2, 10))  # 01:10 UTC
    repeated = f.make_measurement(device, pairs=[3], fetched_at=_wall_clock(AUTUMN_DAY, 2, 10))

    measurements = ProgeoMeasurement.objects.using(f.DB).filter(device=device)
    assert list(measurements.order_by("-pk")) == [repeated, winter, summer]
    # The receive time alone picks the oldest one as the newest.
    assert measurements.order_by("-last_fetched").first() == summer
    assert winter.last_fetched == repeated.last_fetched == _wall_clock(AUTUMN_DAY, 2, 10)
    # The database reads every naive time of that hour as winter time: the
    # summer-time measurement is stored an hour late, which no migration can undo.
    assert _as_utc(summer) == _wall_clock(AUTUMN_DAY, 1, 50)


def test_a_time_in_the_spring_gap_comes_back_an_hour_later():
    """02:30 on the spring day does not exist in Berlin: the database reads it
    as winter time and hands back 03:30. timezone.now() never yields such a
    time - only times parsed from text (devices, imports, user input) can."""
    account = f.make_account()
    location = f.make_location(account, project_id=4351)
    device = f.make_device(location, raw_hash=f.unique("dst"))

    measurement = f.make_measurement(device, pairs=[1], fetched_at=_wall_clock(SPRING_DAY, 2, 30))

    assert measurement.last_fetched == _wall_clock(SPRING_DAY, 3, 30)
