"""Alarm pipeline: evaluate_measurements_db (new / prolonged / normalized
alarms from a measurement window) and check_existing_alarms_db (the
15-minute re-check of open alarms against each device's newest measurement).

Measurements are tiny synthetic pair lists (sensor n = pair n, 1-based).
evaluate_measurements_db only sees the given window, so its tests work in a
far-future window no real data reaches. Rain is not part of it any more
(ProgeoRainEvent, fetched per location by the fetch_rain_events task).
"""
import datetime
import itertools

import pytest
from django.utils import timezone

from progeo.helper import alarm_evaluation
from progeo.helper.alarm_check import check_existing_alarms_db
from progeo.helper.alarm_evaluation import (
    evaluate_measurement_instantly,
    evaluate_measurements_db,
    parse_date_bound,
)
from progeo.tests import factories as f
from progeo.v1.models import ProgeoAlarm, ProgeoDevice, ProgeoLocation

_windows = itertools.count()


@pytest.fixture
def window():
    """(start, at(minutes), end): a private one-day window in 2037."""
    start = datetime.datetime(2037, 1, 1) + datetime.timedelta(days=next(_windows))
    return start, lambda minutes: start + datetime.timedelta(minutes=minutes), start + datetime.timedelta(hours=23)


@pytest.fixture
def site():
    location = f.make_location(f.make_account(), alarm_threshold=100, project_id=940001)
    return location, f.make_device(location)


def _alarms(device):
    return list(ProgeoAlarm.objects.using(f.DB).filter(measurement__device=device).order_by("id"))


def _evaluate(window, **kwargs):
    start, _at, end = window
    return evaluate_measurements_db(f.DB, start, end, **kwargs)


# -- parse_date_bound --------------------------------------------------------

@pytest.mark.parametrize(
    "value, kwargs, expected",
    [
        ("2026-05-04", {}, datetime.datetime(2026, 5, 4)),
        (" 2026-05-04 ", {"start_of_day": True}, datetime.datetime(2026, 5, 4)),
        ("2026-05-04", {"end_of_day": True}, datetime.datetime(2026, 5, 4, 23, 59, 59, 999999)),
        ("2026-05-04T13:14:15", {}, datetime.datetime(2026, 5, 4, 13, 14, 15)),
        ("2026-05-04T13:14:15", {"start_of_day": True}, datetime.datetime(2026, 5, 4)),
        (datetime.date(2026, 5, 4), {"end_of_day": True}, datetime.datetime(2026, 5, 4, 23, 59, 59, 999999)),
        (datetime.datetime(2026, 5, 4, 8), {"start_of_day": True}, datetime.datetime(2026, 5, 4, 8)),
        (None, {}, None),
        ("", {}, None),
        ("04.05.2026", {}, None),
        (20260504, {}, None),
    ],
)
def test_parse_date_bound(value, kwargs, expected):
    assert parse_date_bound(value, **kwargs) == expected


# -- evaluate_measurements_db: triggering ---------------------------------------

def test_measurement_below_threshold_creates_nothing(window, site):
    _location, device = site
    f.make_measurement(device, pairs=[50, 100], fetched_at=window[1](10))  # 100 is not "over" 100

    assert _evaluate(window) == (1, 0)
    assert _alarms(device) == []


def test_over_threshold_creates_one_alarm_with_every_sensor(window, site):
    _location, device = site
    measurement = f.make_measurement(device, pairs=[50, 180, 120, 99], fetched_at=window[1](10))

    assert _evaluate(window) == (1, 1)

    [alarm] = _alarms(device)
    assert alarm.measurement_id == measurement.id
    assert alarm.sensor_id == 2  # 1-based index of the strongest sensor
    assert alarm.max_value == 180
    assert alarm.threshold == 100
    assert alarm.sensor_max_values == [{"sensor_id": 2, "max_value": 180.0}, {"sensor_id": 3, "max_value": 120.0}]
    assert alarm.triggered_at == measurement.last_fetched == alarm.still_active_at
    assert alarm.normalized_at is None
    assert alarm.status == ProgeoAlarm.Status.NEU
    assert alarm.max_values == [{"ts": measurement.last_fetched.isoformat(), "value": 180.0, "sensor_id": 2}]


def test_every_over_threshold_sensor_is_recorded_and_the_peak_is_the_strongest(window, site):
    """Project 4161: 25 sensors of one device over the threshold, the strongest
    ones late in the pair order - capped at the first ten, they never became
    a Verdachtsstelle and the alarm named a weaker sensor as its peak."""
    _location, device = site
    pairs = [101 + i for i in range(25)]
    f.make_measurement(device, pairs=pairs, fetched_at=window[1](10))

    _evaluate(window)

    [alarm] = _alarms(device)
    assert [pair["sensor_id"] for pair in alarm.sensor_max_values] == list(range(1, 26))
    assert (alarm.sensor_id, alarm.max_value) == (25, 125)


def test_the_recheck_records_every_over_threshold_sensor(window, site):
    _location, device = site
    f.make_measurement(device, pairs=[150], fetched_at=timezone.now() - datetime.timedelta(minutes=20))
    alarm = f.make_alarm(device, sensor_id=1, value=150, triggered_ago=datetime.timedelta(minutes=20))
    f.make_measurement(device, pairs=[150] + [101 + i for i in range(20)])

    check_existing_alarms_db(f.DB)

    alarm.refresh_from_db(using=f.DB)
    assert sorted(pair["sensor_id"] for pair in alarm.sensor_max_values) == list(range(1, 22))
    assert alarm.normalized_at is None


def test_evaluate_all_keeps_the_strongest_when_limited():
    measurement = f.make_measurement(f.make_device(f.make_location(f.make_account())), pairs=[120, 400, 101, 300, 99])

    assert measurement.evaluate_all(100) == [(0, 120), (1, 400), (2, 101), (3, 300)]
    assert measurement.evaluate_all(100, limit=2) == [(1, 400), (3, 300)]


def test_consecutive_over_threshold_measurements_prolong_one_alarm(window, site):
    _location, device = site
    first = f.make_measurement(device, pairs=[150, 120], fetched_at=window[1](10))
    second = f.make_measurement(device, pairs=[130, 200, 105], fetched_at=window[1](70))

    assert _evaluate(window) == (1, 2)

    [alarm] = _alarms(device)
    assert alarm.measurement_id == first.id
    assert alarm.triggered_at == first.last_fetched
    assert alarm.still_active_at == second.last_fetched
    assert [entry["value"] for entry in alarm.max_values] == [150.0, 200.0]
    # Highest value per sensor across both measurements.
    assert sorted((p["sensor_id"], p["max_value"]) for p in alarm.sensor_max_values) == [
        (1, 150.0), (2, 200.0), (3, 105.0),
    ]


def test_re_evaluating_the_same_window_is_idempotent(window, site):
    _location, device = site
    f.make_measurement(device, pairs=[150], fetched_at=window[1](10))
    f.make_measurement(device, pairs=[160], fetched_at=window[1](20))

    _evaluate(window)
    _evaluate(window)

    [alarm] = _alarms(device)
    assert len(alarm.max_values) == 2


def _queries_to_evaluate(window, measurements):
    """Queries of one pass over `measurements` over-threshold readings of a
    fresh device, plus one calm reading that normalizes the alarm."""
    from django.db import connections
    from django.test.utils import CaptureQueriesContext

    location = f.make_location(f.make_account(), alarm_threshold=100, project_id=940001)
    device = f.make_device(location)
    for minute in range(measurements):
        f.make_measurement(device, pairs=[150 + minute], fetched_at=window[1](minute))
    calm = f.make_measurement(device, pairs=[20], fetched_at=window[1](measurements))
    with CaptureQueriesContext(connections[f.DB]) as queries:
        location_count, triggered = _evaluate(window)
    assert location_count == 1
    # Galloping may evaluate only a sample of a long over-threshold stretch.
    assert 0 < triggered <= measurements
    [alarm] = _alarms(device)
    assert 0 < len(alarm.max_values) <= measurements
    assert alarm.normalized_at == calm.last_fetched
    assert alarm.still_active_at == window[1](measurements - 1)
    return len(queries)


def test_prolonging_an_alarm_costs_no_query_per_measurement(window):
    start = datetime.datetime(2037, 1, 1) + datetime.timedelta(days=next(_windows))
    other_window = (start, lambda minutes: start + datetime.timedelta(minutes=minutes),
                    start + datetime.timedelta(hours=23))

    assert _queries_to_evaluate(window, 2) == _queries_to_evaluate(other_window, 12)


def test_long_active_stretch_is_galloped_and_normalizes_at_the_exact_calm_row(window, site, monkeypatch):
    _location, device = site
    for minute in range(40):
        f.make_measurement(device, pairs=[150], fetched_at=window[1](minute))
    calm = f.make_measurement(device, pairs=[20], fetched_at=window[1](40))

    evaluated = []
    original = alarm_evaluation._evaluate_measurement

    def counting_evaluate(measurement, *args, **kwargs):
        evaluated.append(measurement.pk)
        return original(measurement, *args, **kwargs)

    monkeypatch.setattr(alarm_evaluation, "_evaluate_measurement", counting_evaluate)

    location_count, triggered = _evaluate(window)

    assert location_count == 1
    # 41 rows, but the gallop only needs a probe chain plus the calm row.
    assert 0 < len(evaluated) <= 12
    assert len(set(evaluated)) == len(evaluated)  # nothing is evaluated twice
    [alarm] = _alarms(device)
    assert alarm.normalized_at == calm.last_fetched
    assert alarm.triggered_at == window[1](0)
    assert alarm.still_active_at == window[1](39)
    # Every evaluated row before the calm one hit the alarm; skipped rows left
    # no history entries.
    assert triggered == len(evaluated) - 1 == len(alarm.max_values)


# -- evaluate_measurements_db: normalizing --------------------------------------

def test_drop_below_threshold_normalizes_without_a_weather_lookup(window, site, monkeypatch):
    import requests

    def no_requests(*args, **kwargs):
        raise AssertionError("the alarm evaluation must not ask the weather service")

    monkeypatch.setattr(requests, "get", no_requests)
    _location, device = site
    f.make_measurement(device, pairs=[150], fetched_at=window[1](10))
    calm = f.make_measurement(device, pairs=[20], fetched_at=window[1](40))
    f.make_measurement(device, pairs=[10], fetched_at=window[1](50))

    assert _evaluate(window) == (1, 1)

    [alarm] = _alarms(device)
    assert alarm.normalized_at == calm.last_fetched
    assert alarm.status == ProgeoAlarm.Status.GELOEST


def test_normalizing_keeps_acknowledged_status(window, site):
    _location, device = site
    trigger = f.make_measurement(device, pairs=[150], fetched_at=window[1](10))
    _evaluate((window[0], None, trigger.last_fetched))
    ProgeoAlarm.objects.using(f.DB).filter(measurement__device=device).update(status=ProgeoAlarm.Status.QUITTIERT)
    calm = f.make_measurement(device, pairs=[20], fetched_at=window[1](40))

    _evaluate(window)

    [alarm] = _alarms(device)
    assert (alarm.status, alarm.normalized_at) == (ProgeoAlarm.Status.QUITTIERT, calm.last_fetched)


def test_retrigger_after_normalization_starts_a_new_alarm(window, site):
    _location, device = site
    f.make_measurement(device, pairs=[150], fetched_at=window[1](10))
    f.make_measurement(device, pairs=[20], fetched_at=window[1](40))
    retrigger = f.make_measurement(device, pairs=[170], fetched_at=window[1](90))

    assert _evaluate(window) == (1, 2)

    first, second = _alarms(device)
    assert first.normalized_at is not None
    assert (second.triggered_at, second.normalized_at, second.max_value) == (retrigger.last_fetched, None, 170)


def test_alarms_of_other_devices_stay_open(window, site):
    location, device = site
    neighbour = f.make_device(location)
    f.make_measurement(neighbour, pairs=[150], fetched_at=window[1](10))
    f.make_measurement(device, pairs=[20], fetched_at=window[1](40))

    _evaluate(window)

    [alarm] = _alarms(neighbour)
    assert alarm.normalized_at is None


# -- evaluate_measurements_db: scoping / setup ----------------------------------

def test_only_measurements_inside_the_window_count(window, site):
    start, _at, end = window
    _location, device = site
    f.make_measurement(device, pairs=[150], fetched_at=start - datetime.timedelta(minutes=1))
    f.make_measurement(device, pairs=[150], fetched_at=end + datetime.timedelta(minutes=1))

    assert _evaluate(window) == (0, 0)
    assert _alarms(device) == []


def test_project_id_filter_matches_measurement_or_device(window, site):
    location, device = site
    other = f.make_device(f.make_location(location.account, project_id=940002), project_id=940002)
    tagged = f.make_device(location)
    f.make_measurement(device, pairs=[150], fetched_at=window[1](10))
    f.make_measurement(other, pairs=[150], fetched_at=window[1](10))
    f.make_measurement(tagged, pairs=[150], fetched_at=window[1](10), project_id=940002)

    assert _evaluate(window, project_id=940002) == (2, 2)

    assert _alarms(device) == []
    assert len(_alarms(other)) == 1
    assert len(_alarms(tagged)) == 1


def test_location_count_counts_project_changes(window, site):
    location, device = site
    second_device = f.make_device(f.make_location(location.account, project_id=940003))
    f.make_measurement(device, pairs=[1], fetched_at=window[1](10))
    f.make_measurement(device, pairs=[1], fetched_at=window[1](20))
    f.make_measurement(second_device, pairs=[1], fetched_at=window[1](15))

    assert _evaluate(window) == (2, 0)


def test_each_location_uses_its_own_threshold(window):
    account = f.make_account()
    strict = f.make_device(f.make_location(account, alarm_threshold=50, project_id=940004))
    lenient = f.make_device(f.make_location(account, alarm_threshold=500, project_id=940005))
    f.make_measurement(strict, pairs=[80], fetched_at=window[1](10))
    f.make_measurement(lenient, pairs=[80], fetched_at=window[1](10))

    _evaluate(window)

    assert len(_alarms(strict)) == 1
    assert _alarms(lenient) == []


def test_device_without_location_gets_one_by_project_id(window):
    device = f.make_device(None, project_id=940777)
    f.make_measurement(device, pairs=[150], fetched_at=window[1](10))

    _evaluate(window)

    device = ProgeoDevice.objects.using(f.DB).get(pk=device.pk)
    assert device.location is not None
    assert device.location.project_id == 940777
    assert device.location.alarm_threshold == 100
    assert len(_alarms(device)) == 1


def test_orphan_device_without_project_id_does_not_abort_the_pass(window, site):
    _location, device = site
    ProgeoLocation.objects.using(f.DB).create(project_id=None)
    ProgeoLocation.objects.using(f.DB).create(project_id=None)
    orphan = f.make_device(None, project_id=None)
    f.make_measurement(orphan, pairs=[150], fetched_at=window[1](5))
    f.make_measurement(device, pairs=[150], fetched_at=window[1](10))

    _evaluate(window)

    assert len(_alarms(device)) == 1


# -- per-measure-point threshold overrides ---------------------------------------

def test_raised_sensor_threshold_suppresses_the_alarm(window, site):
    location, device = site
    f.make_measure_point(location, 1, threshold=500)
    f.make_measurement(device, pairs=[150, 20], fetched_at=window[1](10))

    _evaluate(window)

    assert _alarms(device) == []


def test_lowered_sensor_threshold_triggers_the_alarm(window, site):
    location, device = site
    f.make_measure_point(location, 2, threshold=50)
    f.make_measurement(device, pairs=[20, 80], fetched_at=window[1](10))

    _evaluate(window)

    [alarm] = _alarms(device)
    assert alarm.sensor_id == 2
    assert alarm.threshold == 50


def test_cleared_sensor_threshold_falls_back_to_the_location(window, site):
    location, device = site
    f.make_measure_point(location, 1, threshold=None)
    f.make_measurement(device, pairs=[150], fetched_at=window[1](10))

    _evaluate(window)

    assert len(_alarms(device)) == 1


def test_sensor_overrides_follow_device_sensor_offset_and_gallop(window, site):
    location, device = site
    device.first_sensor_order = 10
    device.save(using=f.DB, update_fields=["first_sensor_order"])
    f.make_measure_point(location, 10, threshold=500)
    f.make_measure_point(location, 11, threshold=50)
    for minute in range(20):
        f.make_measurement(device, pairs=[150, 80], fetched_at=window[1](minute))
    calm = f.make_measurement(device, pairs=[150, 40], fetched_at=window[1](20))

    _evaluate(window)

    [alarm] = _alarms(device)
    assert (alarm.sensor_id, alarm.threshold) == (11, 50)
    assert alarm.normalized_at == calm.last_fetched
    assert alarm.sensor_max_values == [{"sensor_id": 11, "max_value": 80.0}]


# -- thresholds changed between evaluations -----------------------------------

def test_a_raised_location_threshold_applies_to_the_next_evaluation(window, site):
    location, device = site
    f.make_measurement(device, pairs=[150], fetched_at=window[1](10))
    ProgeoLocation.objects.using(f.DB).filter(pk=location.pk).update(alarm_threshold=200)

    _evaluate(window)

    assert _alarms(device) == []


def test_a_lowered_location_threshold_triggers_where_the_old_one_did_not(window, site):
    location, device = site
    f.make_measurement(device, pairs=[80], fetched_at=window[1](10))
    _evaluate(window)
    assert _alarms(device) == []

    ProgeoLocation.objects.using(f.DB).filter(pk=location.pk).update(alarm_threshold=50)
    _evaluate(window)

    [alarm] = _alarms(device)
    assert (alarm.sensor_id, alarm.threshold, alarm.max_value) == (1, 50, 80)


def test_a_sensor_threshold_raised_after_the_alarm_normalizes_it_at_the_next_check(site):
    location, device = site
    alarm = _open_alarm(device)
    f.make_measurement(device, pairs=[150], fetched_at=timezone.now() - f.minutes(1))
    check_existing_alarms_db(f.DB)
    assert _reload(alarm).normalized_at is None  # still over 100

    f.make_measure_point(location, 1, threshold=500)
    check_existing_alarms_db(f.DB)

    assert _reload(alarm).normalized_at is not None


def test_a_raised_location_threshold_normalizes_the_open_alarm_at_the_next_check(site):
    location, device = site
    alarm = _open_alarm(device)
    f.make_measurement(device, pairs=[150], fetched_at=timezone.now() - f.minutes(1))
    ProgeoLocation.objects.using(f.DB).filter(pk=location.pk).update(alarm_threshold=200)

    check_existing_alarms_db(f.DB)

    assert _reload(alarm).normalized_at is not None


# -- disabled sensors never alarm ---------------------------------------------------

def test_a_disabled_sensor_triggers_no_alarm(window, site):
    location, device = site
    f.make_measure_point(location, 1, disabled=True)
    f.make_measurement(device, pairs=[900], fetched_at=window[1](10))

    _evaluate(window)

    assert _alarms(device) == []


def test_a_disabled_sensor_is_left_out_of_an_alarm_of_the_others(window, site):
    location, device = site
    f.make_measure_point(location, 1, disabled=True)
    f.make_measurement(device, pairs=[900, 150], fetched_at=window[1](10))

    _evaluate(window)

    [alarm] = _alarms(device)
    assert (alarm.sensor_id, alarm.max_value) == (2, 150)
    assert alarm.sensor_max_values == [{"sensor_id": 2, "max_value": 150.0}]


def test_disabled_wins_over_a_threshold_of_the_same_sensor(window, site):
    location, device = site
    f.make_measure_point(location, 1, threshold=10)
    f.make_measure_point(location, 1, disabled=True)  # a second point of the sensor
    f.make_measurement(device, pairs=[900], fetched_at=window[1](10))

    _evaluate(window)

    assert _alarms(device) == []


def test_a_disabled_sensor_follows_the_device_sensor_offset(window, site):
    location, device = site
    device.first_sensor_order = 10
    device.save(using=f.DB, update_fields=["first_sensor_order"])
    f.make_measure_point(location, 10, disabled=True)
    f.make_measurement(device, pairs=[900, 150], fetched_at=window[1](10))

    _evaluate(window)

    [alarm] = _alarms(device)
    assert alarm.sensor_id == 11


def test_disabling_the_alarming_sensor_normalizes_its_alarm_at_the_next_check(site):
    location, device = site
    alarm = _open_alarm(device)
    f.make_measurement(device, pairs=[150], fetched_at=timezone.now() - f.minutes(1))
    f.make_measure_point(location, 1, disabled=True)

    check_existing_alarms_db(f.DB)

    assert _reload(alarm).normalized_at is not None


def test_instant_evaluation_skips_disabled_sensors(settings, window, site):
    settings.PROGEO_CONFIG_EVALUATE_INSTANTLY = True
    location, device = site
    f.make_measure_point(location, 2, disabled=True)

    assert evaluate_measurement_instantly(f.make_measurement(device, pairs=[50, 900], fetched_at=window[1](10)),
                                          f.DB) is False
    assert _alarms(device) == []


# -- check_existing_alarms_db ------------------------------------------------

def _open_alarm(device, value=150, fetched_ago=datetime.timedelta(minutes=30), **fields):
    measurement = f.make_measurement(device, pairs=[value], fetched_at=timezone.now() - fetched_ago)
    fields.setdefault("triggered_at", measurement.last_fetched)
    return ProgeoAlarm.objects.using(f.DB).create(
        measurement=measurement, threshold=100, sensor_id=1, max_value=value,
        sensor_max_values=[{"sensor_id": 1, "max_value": float(value)}], **fields,
    )


def _reload(alarm):
    return ProgeoAlarm.objects.using(f.DB).get(pk=alarm.pk)


def test_still_exceeding_alarm_is_prolonged_with_the_newest_measurement(site):
    _location, device = site
    alarm = _open_alarm(device)
    latest = f.make_measurement(device, pairs=[120, 300], fetched_at=timezone.now() - f.minutes(1))

    check_existing_alarms_db(f.DB)

    alarm = _reload(alarm)
    assert alarm.normalized_at is None
    assert alarm.status == ProgeoAlarm.Status.NEU
    assert alarm.still_active_at == latest.last_fetched
    assert alarm.max_values == [{"ts": latest.last_fetched.isoformat(), "value": 300.0, "sensor_id": 2}]
    assert sorted((p["sensor_id"], p["max_value"]) for p in alarm.sensor_max_values) == [(1, 150.0), (2, 300.0)]


def test_repeated_checks_do_not_duplicate_history(site):
    _location, device = site
    alarm = _open_alarm(device)
    f.make_measurement(device, pairs=[200], fetched_at=timezone.now() - f.minutes(1))

    check_existing_alarms_db(f.DB)
    check_existing_alarms_db(f.DB)

    assert len(_reload(alarm).max_values) == 1


def test_alarm_normalizes_at_the_newest_calm_measurement(site):
    _location, device = site
    alarm = _open_alarm(device, status=ProgeoAlarm.Status.QUITTIERT)
    calm = f.make_measurement(device, pairs=[40], fetched_at=timezone.now() - f.minutes(2))

    check_existing_alarms_db(f.DB)

    alarm = _reload(alarm)
    assert alarm.normalized_at == calm.last_fetched
    assert alarm.status == ProgeoAlarm.Status.QUITTIERT


def test_only_the_newest_measurement_decides(site):
    _location, device = site
    alarm = _open_alarm(device)
    f.make_measurement(device, pairs=[20], fetched_at=timezone.now() - f.minutes(20))
    f.make_measurement(device, pairs=[180], fetched_at=timezone.now() - f.minutes(5))

    check_existing_alarms_db(f.DB)

    assert _reload(alarm).normalized_at is None


def test_silent_device_normalizes_even_if_last_reading_was_high(site):
    _location, device = site
    alarm = _open_alarm(device, fetched_ago=datetime.timedelta(hours=30))

    check_existing_alarms_db(f.DB, silence_hours=24)

    alarm = _reload(alarm)
    assert alarm.normalized_at == alarm.measurement.last_fetched
    assert alarm.status == ProgeoAlarm.Status.GELOEST


def test_silence_window_is_configurable(site):
    _location, device = site
    alarm = _open_alarm(device, fetched_ago=datetime.timedelta(hours=30))

    check_existing_alarms_db(f.DB, silence_hours=48)

    assert _reload(alarm).normalized_at is None


def test_missing_trigger_time_is_backfilled(site):
    _location, device = site
    alarm = _open_alarm(device, triggered_at=None)

    check_existing_alarms_db(f.DB)

    alarm = _reload(alarm)
    assert alarm.triggered_at is not None
    assert alarm.normalized_at is None


def test_already_normalized_alarms_are_left_alone(site):
    _location, device = site
    normalized_at = timezone.now() - f.minutes(10)
    alarm = _open_alarm(device, normalized_at=normalized_at, status=ProgeoAlarm.Status.GELOEST)
    f.make_measurement(device, pairs=[400], fetched_at=timezone.now())

    check_existing_alarms_db(f.DB)

    alarm = _reload(alarm)
    assert (alarm.normalized_at, alarm.max_values) == (normalized_at, [])


def test_check_respects_sensor_threshold_override(site):
    location, device = site
    f.make_measure_point(location, 1, threshold=500)
    alarm = _open_alarm(device)
    f.make_measurement(device, pairs=[150], fetched_at=timezone.now() - f.minutes(1))

    check_existing_alarms_db(f.DB)

    assert _reload(alarm).normalized_at is not None


def test_check_uses_offset_sensor_ids_and_thresholds(site):
    location, device = site
    device.first_sensor_order = 10
    device.save(using=f.DB, update_fields=["first_sensor_order"])
    f.make_measure_point(location, 10, threshold=500)
    f.make_measure_point(location, 11, threshold=50)
    alarm = _open_alarm(device)
    f.make_measurement(device, pairs=[150, 80], fetched_at=timezone.now() - f.minutes(1))

    check_existing_alarms_db(f.DB)

    alarm = _reload(alarm)
    assert alarm.normalized_at is None
    assert alarm.max_values[-1]["sensor_id"] == 11
    assert {"sensor_id": 11, "max_value": 80.0} in alarm.sensor_max_values


# -- evaluate_measurement_instantly ----------------------------------------------

def test_instant_evaluation_is_off_by_default(settings, window, site):
    settings.PROGEO_CONFIG_EVALUATE_INSTANTLY = False
    _location, device = site
    measurement = f.make_measurement(device, pairs=[50, 180], fetched_at=window[1](10))

    assert evaluate_measurement_instantly(measurement, f.DB) is False
    assert _alarms(device) == []


def test_instant_evaluation_triggers_and_normalizes(settings, window, site):
    settings.PROGEO_CONFIG_EVALUATE_INSTANTLY = True
    _location, device = site
    over = f.make_measurement(device, pairs=[50, 180], fetched_at=window[1](10))

    assert evaluate_measurement_instantly(over, f.DB) is True
    [alarm] = _alarms(device)
    assert (alarm.measurement_id, alarm.sensor_id, alarm.max_value) == (over.id, 2, 180)
    assert alarm.normalized_at is None

    below = f.make_measurement(device, pairs=[50, 60], fetched_at=window[1](20))
    assert evaluate_measurement_instantly(below, f.DB) is False
    alarm.refresh_from_db(using=f.DB)
    assert alarm.normalized_at == below.last_fetched
    assert alarm.status == ProgeoAlarm.Status.GELOEST


def test_instant_evaluation_uses_sensor_threshold_overrides(settings, window, site):
    settings.PROGEO_CONFIG_EVALUATE_INSTANTLY = True
    location, device = site
    f.make_measure_point(location, 1, threshold=500)
    f.make_measure_point(location, 2, threshold=50)
    over = f.make_measurement(device, pairs=[150, 80], fetched_at=window[1](10))

    assert evaluate_measurement_instantly(over, f.DB) is True
    [alarm] = _alarms(device)
    assert (alarm.sensor_id, alarm.threshold) == (2, 50)

    calm = f.make_measurement(device, pairs=[150, 40], fetched_at=window[1](20))
    assert evaluate_measurement_instantly(calm, f.DB) is False
    assert _reload(alarm).normalized_at == calm.last_fetched


def test_instant_evaluation_never_raises(settings, monkeypatch, window, site):
    settings.PROGEO_CONFIG_EVALUATE_INSTANTLY = True
    _location, device = site
    measurement = f.make_measurement(device, pairs=[180], fetched_at=window[1](10))

    def boom(*args, **kwargs):
        raise RuntimeError("boom")

    monkeypatch.setattr(type(measurement), "evaluate_all", boom)
    assert evaluate_measurement_instantly(measurement, f.DB) is False


# -- check_existing_alarms: which databases a scheduled run visits -----------------

@pytest.fixture
def four_databases(monkeypatch, settings):
    """A scheduled run over four databases that all receive measurements
    (pg_stat_database changes everywhere, as in production): returns the
    list of visited databases per run."""
    from progeo import tasks
    from progeo.helper import alarm_check, project_dbs

    settings.CACHES = {"default": {"BACKEND": "django.core.cache.backends.locmem.LocMemCache"}}
    names = ["p1", "p2", "p3", "p4"]
    writes = itertools.count(1)
    monkeypatch.setattr(tasks, "_task_databases", lambda db=None, measurements=False: list(names))
    monkeypatch.setattr(project_dbs, "database_write_counters", lambda aliases: {n: next(writes) for n in aliases})
    monkeypatch.setattr(project_dbs, "release_connection", lambda alias: None)
    visited = []

    def check(db, silence_hours=24):
        visited[-1].append(db)
        return (1, 0) if db == "p2" else (0, 0)  # only p2 has an active alarm

    monkeypatch.setattr(alarm_check, "check_existing_alarms_db", check)

    def run():
        visited.append([])
        tasks.check_existing_alarms()
        return visited[-1]

    return run


def test_between_full_sweeps_only_databases_with_alarms_are_visited(four_databases):
    """Measurements alone never give check_existing_alarms work: a run visited
    ~870 of ~1100 databases every 10 minutes for ~155 open alarms."""
    from django.core.cache import cache

    from progeo import tasks
    from progeo.helper.alarm_check import flag_active_alarm

    assert four_databases() == ["p1", "p2", "p3", "p4"]  # first run: full sweep
    assert four_databases() == ["p2"]  # p2 still has its alarm
    flag_active_alarm("p4")  # a new alarm in p4 (post_save of ProgeoAlarm)
    assert four_databases() == ["p2", "p4"]
    assert four_databases() == ["p2"]  # the flag is used up

    cache.set(tasks._FULL_SWEEP_KEY, 0, None)  # the hour is over
    assert four_databases() == ["p1", "p2", "p3", "p4"]


@pytest.mark.django_db(databases=["unit_tests", "default"])
def test_a_saved_active_alarm_flags_its_database(settings, site):
    from django.core.cache import cache

    from progeo.helper.alarm_check import pop_flagged_alarm_databases

    settings.CACHES = {"default": {"BACKEND": "django.core.cache.backends.locmem.LocMemCache"}}
    cache.clear()
    _location, device = site
    measurement = f.make_measurement(device)

    alarm = ProgeoAlarm.objects.using(f.DB).create(measurement=measurement, triggered_at=timezone.now())

    assert pop_flagged_alarm_databases([f.DB, "other"]) == {f.DB}
    alarm.normalized_at = timezone.now()
    alarm.save(using=f.DB)
    assert pop_flagged_alarm_databases([f.DB]) == set()  # a normalized alarm gives no work
