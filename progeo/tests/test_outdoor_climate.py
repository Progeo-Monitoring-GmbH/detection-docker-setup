"""Outdoor climate of the locations from Open-Meteo (helper/outdoor_climate.py,
ProgeoOutdoorClimate) and how the measure-event scan uses it as the main
climate source. No network: every Open-Meteo request is answered by
FakeOpenMeteo."""

from datetime import date, datetime, timedelta
from unittest.mock import Mock

import numpy as np
import pytest
import requests
from django.core.cache import cache
from django.test import override_settings
from django.utils import timezone

from progeo.helper import outdoor_climate
from progeo.helper.measure_events import scan
from progeo.helper.measure_events.store import load_climate, load_device_climate
from progeo.helper.outdoor_climate import (
    OutdoorClimateError,
    _missing_rows,
    ensure_outdoor_climate,
    fetch_outdoor_climate,
)
from progeo.helper.project_db_copy import project_filters
from progeo.helper.project_dbs import is_project_model, project_models
from progeo.tests import test_measure_events_store as store_tests
from progeo.tests.factories import make_account, make_device, make_location
from progeo.v1.models import ProgeoDevice, ProgeoLocation, ProgeoMeasureEvent, ProgeoOutdoorClimate, ProgeoRainEvent

DB = store_tests.DB
PROJECT = store_tests.PROJECT
TODAY = date(2026, 11, 30)
NOW = datetime(2026, 11, 30, 12, 0)
LATITUDE, LONGITUDE = 51.2345, 9.8765  # an invented field near nothing in particular


class FakeResponse:
    def __init__(self, payload, status=200):
        self.payload, self.status = payload, status

    def raise_for_status(self):
        if self.status >= 400:
            raise requests.HTTPError(f"{self.status} Server Error")

    def json(self):
        if isinstance(self.payload, Exception):
            raise self.payload
        return self.payload


class FakeOpenMeteo:
    """requests.get of Open-Meteo: 24 hours per asked day, temperature 10 + hour / 10,
    humidity 80, dew point 6 (forecast: dew point 7, to tell the two APIs apart)."""

    def __init__(self):
        self.calls = []

    def days(self, url, params):
        if "start_date" in params:  # the archive
            first, last = date.fromisoformat(params["start_date"]), date.fromisoformat(params["end_date"])
        else:
            first = TODAY - timedelta(days=params["past_days"])
            last = TODAY + timedelta(days=params["forecast_days"] - 1)
        return [first + timedelta(days=n) for n in range((last - first).days + 1)]

    def __call__(self, url, params=None, timeout=None):
        self.calls.append((url, dict(params), timeout))
        hours = [datetime.combine(day, datetime.min.time()) + timedelta(hours=h)
                 for day in self.days(url, params) for h in range(24)]
        dew = 6.0 if "start_date" in params else 7.0
        return FakeResponse({"hourly": {
            "time": [hour.strftime("%Y-%m-%dT%H:%M") for hour in hours],
            "temperature_2m": [10 + hour.hour / 10 for hour in hours],
            "relative_humidity_2m": [80] * len(hours),
            "dew_point_2m": [dew] * len(hours),
        }})


@pytest.fixture(autouse=True)
def api_key(settings):
    """Open-Meteo is only asked with a key (the tests of the keyless case remove it)."""
    settings.OPEN_METEO_API_KEY = "test-key"
    settings.OPEN_METEO_BASE_URL = settings.OPEN_METEO_ARCHIVE_URL = ""


@pytest.fixture(autouse=True)
def forget_empty_days():
    """The days remembered as empty (Django cache, Redis) start and end empty - per test."""
    cache.delete_pattern("outdoor-climate-empty:*")
    yield
    cache.delete_pattern("outdoor-climate-empty:*")


@pytest.fixture
def open_meteo(monkeypatch):
    fake = FakeOpenMeteo()
    monkeypatch.setattr(outdoor_climate.requests, "get", fake)
    monkeypatch.setattr(outdoor_climate, "_today_and_now", lambda: (TODAY, NOW))
    return fake


@pytest.fixture
def field():
    return make_location(make_account(), project_id=PROJECT, latitude=LATITUDE, longitude=LONGITUDE)


def age_rows(location, day, hours):
    """The rows of `day` as stored `hours` ago."""
    ProgeoOutdoorClimate.objects.using(DB).filter(
        location=location, hour__gte=datetime.combine(day, datetime.min.time()),
        hour__lt=datetime.combine(day + timedelta(days=1), datetime.min.time()),
    ).update(created=timezone.now() - timedelta(hours=hours))


def stored_days(location):
    hours = ProgeoOutdoorClimate.objects.using(DB).filter(location=location).values_list("hour", flat=True)
    return sorted({hour.date() for hour in hours})


# ---------------------------------------------------------------------------- model wiring

def test_outdoor_climate_lives_in_the_project_database_next_to_the_rain():
    assert is_project_model(ProgeoOutdoorClimate)
    models = project_models()
    assert models.index(ProgeoOutdoorClimate) > models.index(ProgeoRainEvent)
    # Copied with its location, like the rain events.
    _where, params = project_filters(1)[ProgeoOutdoorClimate]
    assert params == project_filters(1)[ProgeoRainEvent][1]
    field =ProgeoOutdoorClimate._meta.get_field("location")
    assert field.related_model is ProgeoLocation and field.remote_field.on_delete.__name__ == "CASCADE"


def test_one_row_per_location_and_hour(field):
    ProgeoOutdoorClimate.objects.using(DB).create(location=field, hour=datetime(2026, 1, 1, 5), temperature=1.0)
    rows = ProgeoOutdoorClimate.objects.using(DB).bulk_create(
        [ProgeoOutdoorClimate(location=field, hour=datetime(2026, 1, 1, 5), temperature=2.0)], ignore_conflicts=True
    )
    assert len(rows) == 1 and ProgeoOutdoorClimate.objects.using(DB).get(location=field).temperature == 1.0
    assert ProgeoOutdoorClimate.objects.using(DB).get(location=field).source == "open-meteo"


# ---------------------------------------------------------------------------- fetch

def test_fetch_splits_archive_and_recent_days(open_meteo):
    rows = fetch_outdoor_climate(LATITUDE, LONGITUDE, date(2026, 11, 20), date(2026, 12, 3))
    (archive, archive_params, timeout), (forecast, forecast_params, _) = open_meteo.calls
    assert archive == outdoor_climate.CUSTOMER_ARCHIVE_URL and forecast == outdoor_climate.CUSTOMER_FORECAST_URL
    # Days older than 5 days from the archive, the rest from the forecast's past days.
    assert (archive_params["start_date"], archive_params["end_date"]) == ("2026-11-20", "2026-11-24")
    assert forecast_params["past_days"] == 5 and forecast_params["forecast_days"] == 1
    for params in (archive_params, forecast_params):
        # Only the coordinates leave the server - and the local time zone of the stored times.
        assert set(params) - {"start_date", "end_date", "past_days", "forecast_days"} == {
            "latitude", "longitude", "hourly", "timezone", "apikey"}
        assert params["timezone"] == "Europe/Berlin"
        assert params["hourly"] == "temperature_2m,relative_humidity_2m,dew_point_2m"
        assert (params["latitude"], params["longitude"]) == (LATITUDE, LONGITUDE)
    assert timeout and max(timeout) <= 30
    # Naive local hours, ascending, cut at the current hour (no forecast stored).
    assert rows[0] == {"hour": datetime(2026, 11, 20), "temperature": 10.0, "humidity": 80.0, "dew_point": 6.0}
    assert rows[-1]["hour"] == NOW and len(rows) == 10 * 24 + 13
    assert {row["dew_point"] for row in rows if row["hour"] >= datetime(2026, 11, 25)} == {7.0}
    assert [row["hour"] for row in rows] == sorted(row["hour"] for row in rows)


def test_fetch_of_old_days_only_asks_the_archive_in_pieces(open_meteo):
    rows = fetch_outdoor_climate(LATITUDE, LONGITUDE, date(2024, 1, 1), date(2025, 3, 1))
    assert {url for url, *_ in open_meteo.calls} == {outdoor_climate.CUSTOMER_ARCHIVE_URL} and len(open_meteo.calls) == 2
    assert open_meteo.calls[0][1]["end_date"] == "2024-12-31" and open_meteo.calls[1][1]["start_date"] == "2025-01-01"
    assert len(rows) == ((date(2025, 3, 1) - date(2024, 1, 1)).days + 1) * 24
    assert fetch_outdoor_climate(LATITUDE, LONGITUDE, date(2026, 12, 5), date(2026, 12, 9)) == []  # future only


@pytest.mark.parametrize("answer", [
    requests.ConnectionError("no route"),
    requests.Timeout("too slow"),
    FakeResponse({}, status=503),
    FakeResponse(ValueError("not JSON")),
    FakeResponse({"error": True, "reason": "Latitude must be in range of -90 to 90°."}),
    FakeResponse({"hourly": {"temperature_2m": [1.0]}}),
    FakeResponse(["no", "object"]),
])
def test_fetch_failures_raise_one_exception(monkeypatch, answer):
    def get(url, params=None, timeout=None):
        if isinstance(answer, Exception):
            raise answer
        return answer

    monkeypatch.setattr(outdoor_climate.requests, "get", get)
    monkeypatch.setattr(outdoor_climate, "_today_and_now", lambda: (TODAY, NOW))
    with pytest.raises(OutdoorClimateError):
        fetch_outdoor_climate(LATITUDE, LONGITUDE, date(2026, 1, 1), date(2026, 1, 2))


def test_fetch_leaves_out_hours_without_any_value(monkeypatch):
    payload = {"hourly": {"time": ["2026-01-01T00:00", "2026-01-01T01:00"], "temperature_2m": [None, 3.5],
                          "relative_humidity_2m": [None, None], "dew_point_2m": [None, 1.0]}}
    monkeypatch.setattr(outdoor_climate.requests, "get", lambda *args, **kwargs: FakeResponse(payload))
    monkeypatch.setattr(outdoor_climate, "_today_and_now", lambda: (TODAY, NOW))
    assert fetch_outdoor_climate(LATITUDE, LONGITUDE, date(2026, 1, 1), date(2026, 1, 1)) == [
        {"hour": datetime(2026, 1, 1, 1), "temperature": 3.5, "humidity": None, "dew_point": 1.0}]


# ---------------------------------------------------------------------------- ensure

def test_ensure_stores_the_missing_days_once(open_meteo, field):
    assert ensure_outdoor_climate(DB, field, date(2026, 1, 1), date(2026, 1, 10)) == 240
    assert stored_days(field) == [date(2026, 1, d) for d in range(1, 11)]
    row = ProgeoOutdoorClimate.objects.using(DB).get(location=field, hour=datetime(2026, 1, 3, 15))
    assert (row.temperature, row.humidity, row.dew_point, row.source) == (11.5, 80.0, 6.0, "open-meteo")

    calls = len(open_meteo.calls)
    assert ensure_outdoor_climate(DB, field, date(2026, 1, 1), date(2026, 1, 10)) == 0  # idempotent
    assert len(open_meteo.calls) == calls  # nothing asked again

    # A day with hours missing is read again - only that one (once its rows are older than 6 hours).
    ProgeoOutdoorClimate.objects.using(DB).filter(location=field, hour__gte=datetime(2026, 1, 5, 6),
                                                  hour__lt=datetime(2026, 1, 5, 12)).delete()
    age_rows(field, date(2026, 1, 5), hours=7)
    assert ensure_outdoor_climate(DB, field, datetime(2026, 1, 1, 8), datetime(2026, 1, 10, 17)) == 6
    assert (open_meteo.calls[-1][1]["start_date"], open_meteo.calls[-1][1]["end_date"]) == ("2026-01-05", "2026-01-05")
    assert ProgeoOutdoorClimate.objects.using(DB).filter(location=field).count() == 240


def test_ensure_reads_close_gaps_in_one_request(open_meteo, field):
    ensure_outdoor_climate(DB, field, date(2026, 1, 3), date(2026, 1, 4))
    open_meteo.calls.clear()
    assert ensure_outdoor_climate(DB, field, date(2026, 1, 1), date(2026, 1, 6)) == 4 * 24
    assert [(params["start_date"], params["end_date"]) for _, params, _ in open_meteo.calls] == [
        ("2026-01-01", "2026-01-06")]


def test_ensure_today_up_to_the_current_hour(open_meteo, field):
    assert ensure_outdoor_climate(DB, field, TODAY, TODAY) == 13  # 00:00 .. 12:00
    assert ensure_outdoor_climate(DB, field, TODAY, TODAY) == 0


@pytest.mark.parametrize("position", [(None, None), (None, 9.0), (0.0, 0.0), (123.0, 9.0)])
def test_ensure_without_coordinates_asks_nothing(open_meteo, position):
    location = make_location(make_account(), project_id=PROJECT, latitude=position[0], longitude=position[1])
    assert ensure_outdoor_climate(DB, location, date(2026, 1, 1), date(2026, 1, 3)) == 0
    assert _missing_rows(DB, location, date(2026, 1, 1), date(2026, 1, 3)) == []
    assert open_meteo.calls == [] and not ProgeoOutdoorClimate.objects.exists()


def test_missing_rows_are_not_stored(open_meteo, field):
    rows = _missing_rows(DB, field, date(2026, 1, 1), date(2026, 1, 2))
    assert len(rows) == 48 and not ProgeoOutdoorClimate.objects.exists()


# ---------------------------------------------------------------------------- sources

def test_load_climate_is_the_outdoor_one_the_device_the_second(field):
    device = make_device(field, type=ProgeoDevice.DeviceType.NODE, hardware="smartex mx")
    ts, ep, wp = store_tests.series(days=2, sensors=None)
    store_tests.write_series(device, ts, ep, wp, temp=np.full(len(ts), 21.0), rh=np.full(len(ts), 40.0))
    ProgeoOutdoorClimate.objects.using(DB).bulk_create([
        ProgeoOutdoorClimate(location=field, hour=datetime(2026, 1, 1, h), temperature=2.0, humidity=95.0,
                             dew_point=None if h == 3 else 1.5)
        for h in range(6)
    ])
    ts_out, temp, rh, dew = load_climate(DB, device, None, None)
    assert len(ts_out) == 6 and set(temp) == {2.0} and set(rh) == {95.0}
    assert dew[0] == 1.5 and 1 < dew[3] < 2  # a missing dew point: Magnus of 2 °C / 95 %
    ts_dev, temp_dev, _, dew_dev = load_device_climate(DB, device, None, None)
    assert len(ts_dev) == len(ts) and set(temp_dev) == {21.0} and 6 < dew_dev[0] < 8


# ---------------------------------------------------------------------------- scan

@pytest.fixture
def field_device(field):
    device = make_device(field, type=ProgeoDevice.DeviceType.NODE, hardware="smartex mx")
    store_tests.write_series(device, *store_tests.series())
    return device


def spy_add_climate(monkeypatch):
    seen = []
    real = scan.add_climate

    def spy(*args, **kwargs):
        seen.append(kwargs)
        return real(*args, **kwargs)

    monkeypatch.setattr(scan, "add_climate", spy)
    return seen


# The leak of store_tests.series() starts on 9 Jan: its climate window is 6 .. 16 Jan.
EVENT_DAYS = [date(2026, 1, d) for d in range(6, 17)]


def test_scan_stores_the_outdoor_climate_only_around_the_events(open_meteo, field, field_device, monkeypatch):
    make_device(field, type=ProgeoDevice.DeviceType.NODE, hardware="smartex mx")  # no data: skipped
    second = make_device(field, type=ProgeoDevice.DeviceType.NODE, hardware="smartex mx")
    store_tests.write_series(second, *store_tests.series(sensors=None))  # no event: no climate asked
    seen = spy_add_climate(monkeypatch)
    result = scan.run_scan(PROJECT)
    assert len(open_meteo.calls) == 1  # once for the location, not per device
    assert stored_days(field) == EVENT_DAYS  # not the whole series (1 .. 20 Jan)
    assert result["outdoor_climate"] == {"locations": 1, "rows": len(EVENT_DAYS) * 24, "failed": [], "stored": True}
    assert len(seen) == 1 and len(seen[0]["dew"]) == len(EVENT_DAYS) * 24
    features = ProgeoMeasureEvent.objects.using(DB).get(device=field_device).features
    assert features["dew_point_mean"] == pytest.approx(6.0)

    scan.run_scan(PROJECT, full=True)
    assert len(open_meteo.calls) == 1  # all there: nothing asked again


def test_scan_asks_open_meteo_per_run_of_close_event_days(open_meteo, field, monkeypatch):
    """Two events 30 days apart: two short ranges, not the month between them."""
    device = make_device(field, type=ProgeoDevice.DeviceType.NODE, hardware="smartex mx")
    ts, ep, wp = store_tests.series(days=50, at=8)
    store_tests.add_leak(wp, ts, [5, 6], at=store_tests.day(38))
    store_tests.write_series(device, ts, ep, wp)
    scan.run_scan(PROJECT)
    asked = sorted((params["start_date"], params["end_date"]) for _url, params, _ in open_meteo.calls)
    assert asked == [("2026-01-06", "2026-01-16"), ("2026-02-05", "2026-02-15")]


def test_dry_run_never_asks_open_meteo_and_uses_the_stored_rows(open_meteo, field, field_device, monkeypatch):
    seen = spy_add_climate(monkeypatch)
    result = scan.run_scan(PROJECT, dry_run=True)
    assert open_meteo.calls == [] and not ProgeoOutdoorClimate.objects.exists()
    assert not ProgeoMeasureEvent.objects.exists()
    assert result["outdoor_climate"]["rows"] == 0 and result["outdoor_climate"]["stored"] is False
    ProgeoOutdoorClimate.objects.using(DB).bulk_create([
        ProgeoOutdoorClimate(location=field, hour=datetime.combine(day, datetime.min.time()) + timedelta(hours=h),
                             temperature=5.0, humidity=90.0, dew_point=4.0)
        for day in EVENT_DAYS for h in range(24)])
    scan.run_scan(PROJECT, dry_run=True)
    assert open_meteo.calls == [] and set(seen[-1]["dew"]) == {4.0}  # the stored rows are used all the same


def test_scan_goes_on_without_outdoor_climate_when_open_meteo_fails(field, field_device, monkeypatch):
    def broken(*args, **kwargs):
        raise requests.ConnectionError("no network")

    warnings = []
    monkeypatch.setattr(outdoor_climate.requests, "get", broken)
    monkeypatch.setattr(scan, "wlog", lambda *msg, **kwargs: warnings.append((msg, kwargs)))
    result = scan.run_scan(PROJECT)
    assert result["devices"] == 1 and result["events"]["leak"] == 1
    assert result["outdoor_climate"]["failed"] == [field.pk]
    assert warnings and warnings[0][1]["tag"] == scan.TAG and "no network" in warnings[0][0][0]
    features = ProgeoMeasureEvent.objects.using(DB).get(device=field_device).features
    assert features["dew_point_mean"] is None and features["diurnal_strength"] is not None


# ---------------------------------------------------------------------------- commercial tier

TEST_KEY = "k3y-for-tests-only"


class RecordingOpenMeteo:
    """requests.get answering one hour per call, recording url and params."""

    def __init__(self, error=None):
        self.calls, self.error = [], error

    def __call__(self, url, params=None, timeout=None):
        self.calls.append((url, dict(params)))
        if self.error:
            raise self.error
        return FakeResponse({"hourly": {"time": ["2026-01-01T05:00"], "temperature_2m": [1.0],
                                        "relative_humidity_2m": [90], "dew_point_2m": [-0.5]}})


@pytest.fixture
def recording(monkeypatch):
    fake = RecordingOpenMeteo()
    monkeypatch.setattr(outdoor_climate.requests, "get", fake)
    monkeypatch.setattr(outdoor_climate, "_today_and_now", lambda: (TODAY, NOW))
    return fake


def test_without_a_key_nothing_is_asked_and_the_scan_still_works(settings, field, field_device, monkeypatch, caplog):
    settings.OPEN_METEO_API_KEY = ""
    get = Mock(side_effect=AssertionError("no request without a key"))
    monkeypatch.setattr(outdoor_climate.requests, "get", get)
    monkeypatch.setattr(outdoor_climate, "_disabled_logged", False)
    with caplog.at_level("INFO"):
        assert fetch_outdoor_climate(LATITUDE, LONGITUDE, date(2026, 1, 1), date(2026, 1, 3)) == []
        assert ensure_outdoor_climate(DB, field, date(2026, 1, 1), date(2026, 1, 3)) == 0
        assert _missing_rows(DB, field, date(2026, 1, 1), date(2026, 1, 3)) == []
        result = scan.run_scan(PROJECT)
    get.assert_not_called()
    assert caplog.text.count("Open-Meteo disabled: no API key") == 1  # once per process
    assert result["devices"] == 1 and result["events"]["leak"] == 1 and not ProgeoOutdoorClimate.objects.exists()
    features = ProgeoMeasureEvent.objects.using(DB).get(device=field_device).features
    assert features["dew_point_mean"] is None


def test_a_complete_day_is_never_read_again(open_meteo, field):
    ensure_outdoor_climate(DB, field, date(2026, 1, 1), date(2026, 1, 1))
    age_rows(field, date(2026, 1, 1), hours=500)
    open_meteo.calls.clear()
    assert ensure_outdoor_climate(DB, field, date(2026, 1, 1), date(2026, 1, 1)) == 0
    assert open_meteo.calls == []


def test_a_partial_day_is_read_again_only_after_six_hours(open_meteo, field, monkeypatch):
    assert ensure_outdoor_climate(DB, field, TODAY, TODAY) == 13
    monkeypatch.setattr(outdoor_climate, "_today_and_now", lambda: (TODAY, datetime(2026, 11, 30, 15, 0)))
    open_meteo.calls.clear()
    age_rows(field, TODAY, hours=5)
    assert ensure_outdoor_climate(DB, field, TODAY, TODAY) == 0 and open_meteo.calls == []  # too young
    age_rows(field, TODAY, hours=7)
    assert ensure_outdoor_climate(DB, field, TODAY, TODAY) == 3 and len(open_meteo.calls) == 1  # 13:00 .. 15:00


def test_adjacent_missing_days_are_one_request(open_meteo, field):
    ensure_outdoor_climate(DB, field, date(2026, 1, 1), date(2026, 1, 3))
    open_meteo.calls.clear()
    ensure_outdoor_climate(DB, field, date(2026, 1, 1), date(2026, 1, 9))  # 4 .. 9 missing
    assert [(p["start_date"], p["end_date"]) for _, p, _ in open_meteo.calls] == [("2026-01-04", "2026-01-09")]


def test_with_a_key_the_customer_endpoints_are_asked_with_it(recording):
    with override_settings(OPEN_METEO_API_KEY=TEST_KEY):
        fetch_outdoor_climate(LATITUDE, LONGITUDE, date(2026, 1, 1), date(2026, 1, 1))
        fetch_outdoor_climate(LATITUDE, LONGITUDE, TODAY, TODAY)
    assert [url for url, _ in recording.calls] == [outdoor_climate.CUSTOMER_ARCHIVE_URL,
                                                   outdoor_climate.CUSTOMER_FORECAST_URL]
    assert all(params["apikey"] == TEST_KEY for _, params in recording.calls)


@pytest.mark.parametrize("base, archive", [
    ("https://weather.progeo.com", "https://weather.progeo.com/archive-api/"),
    ("https://weather.progeo.com/v1/forecast", "https://weather.progeo.com/archive-api/v1/archive"),
])
def test_configured_endpoints_win(recording, base, archive):
    with override_settings(OPEN_METEO_API_KEY=TEST_KEY, OPEN_METEO_BASE_URL=base, OPEN_METEO_ARCHIVE_URL=archive):
        assert outdoor_climate.endpoints() == ("https://weather.progeo.com/v1/forecast",
                                               "https://weather.progeo.com/archive-api/v1/archive")
    with override_settings(OPEN_METEO_API_KEY=TEST_KEY, OPEN_METEO_BASE_URL=base):
        fetch_outdoor_climate(LATITUDE, LONGITUDE, TODAY, TODAY)
    assert recording.calls[-1][0] == "https://weather.progeo.com/v1/forecast"


def test_the_key_never_shows_in_an_error(monkeypatch):
    error = requests.HTTPError(f"403 Client Error: Forbidden for url: {outdoor_climate.CUSTOMER_ARCHIVE_URL}"
                               f"?latitude=51.2&apikey={TEST_KEY}")
    monkeypatch.setattr(outdoor_climate.requests, "get", RecordingOpenMeteo(error=error))
    monkeypatch.setattr(outdoor_climate, "_today_and_now", lambda: (TODAY, NOW))
    with override_settings(OPEN_METEO_API_KEY=TEST_KEY), pytest.raises(OutdoorClimateError) as caught:
        fetch_outdoor_climate(LATITUDE, LONGITUDE, date(2026, 1, 1), date(2026, 1, 1))
    assert TEST_KEY not in str(caught.value) and "apikey=***" in str(caught.value)
    assert caught.value.__cause__ is None and caught.value.__suppress_context__  # no traceback with the URL


def test_the_key_never_shows_percent_encoded_either(monkeypatch):
    from urllib.parse import quote, quote_plus

    key = "k3y with/plus+"
    error = requests.HTTPError(f"403 for url: ...?apikey={quote_plus(key)} - or {quote(key, safe='')}")
    monkeypatch.setattr(outdoor_climate.requests, "get", RecordingOpenMeteo(error=error))
    monkeypatch.setattr(outdoor_climate, "_today_and_now", lambda: (TODAY, NOW))
    with override_settings(OPEN_METEO_API_KEY=key), pytest.raises(OutdoorClimateError) as caught:
        fetch_outdoor_climate(LATITUDE, LONGITUDE, date(2026, 1, 1), date(2026, 1, 1))
    message = str(caught.value)
    assert quote_plus(key) not in message and quote(key, safe="") not in message
    assert message.count("***") == 2


class GapOpenMeteo(FakeOpenMeteo):
    """FakeOpenMeteo without any hour of the days in `gaps` (Open-Meteo has none of them)."""

    def __init__(self, gaps):
        super().__init__()
        self.gaps = set(gaps)

    def days(self, url, params):
        return [day for day in super().days(url, params) if day not in self.gaps]


def test_a_day_without_any_hour_is_not_asked_again_within_six_hours(monkeypatch, field):
    gap = date(2026, 1, 2)
    fake = GapOpenMeteo([gap])
    monkeypatch.setattr(outdoor_climate.requests, "get", fake)
    monkeypatch.setattr(outdoor_climate, "_today_and_now", lambda: (TODAY, NOW))
    assert ensure_outdoor_climate(DB, field, date(2026, 1, 1), date(2026, 1, 3)) == 48
    assert stored_days(field) == [date(2026, 1, 1), date(2026, 1, 3)]
    # The next scans: the empty day is remembered - nothing asked.
    assert ensure_outdoor_climate(DB, field, date(2026, 1, 1), date(2026, 1, 3)) == 0
    assert ensure_outdoor_climate(DB, field, gap, gap) == 0
    assert len(fake.calls) == 1
    # After REFETCH_AFTER (the cache entry gone) it is asked again - and stored once Open-Meteo has it.
    cache.delete_pattern("outdoor-climate-empty:*")
    fake.gaps.clear()
    assert ensure_outdoor_climate(DB, field, date(2026, 1, 1), date(2026, 1, 3)) == 24
    assert len(fake.calls) == 2 and fake.calls[-1][1]["start_date"] == "2026-01-02"


def test_empty_days_are_remembered_per_location_and_for_six_hours(monkeypatch, field):
    seen = {}
    monkeypatch.setattr(outdoor_climate.cache, "set_many", lambda values, timeout: seen.update(timeout=timeout,
                                                                                                keys=sorted(values)))
    monkeypatch.setattr(outdoor_climate.requests, "get", GapOpenMeteo([date(2026, 1, 2)]))
    monkeypatch.setattr(outdoor_climate, "_today_and_now", lambda: (TODAY, NOW))
    ensure_outdoor_climate(DB, field, date(2026, 1, 1), date(2026, 1, 3))
    assert seen == {"timeout": 6 * 3600, "keys": [f"outdoor-climate-empty:{DB}:{field.pk}:2026-01-02"]}


def test_without_the_cache_an_empty_day_is_simply_asked_again(monkeypatch, field):
    from redis.exceptions import ConnectionError as RedisConnectionError

    def down(*args, **kwargs):
        raise RedisConnectionError("cache down")

    monkeypatch.setattr(outdoor_climate.cache, "get_many", down)
    monkeypatch.setattr(outdoor_climate.cache, "set_many", down)
    fake = GapOpenMeteo([date(2026, 1, 2)])
    monkeypatch.setattr(outdoor_climate.requests, "get", fake)
    monkeypatch.setattr(outdoor_climate, "_today_and_now", lambda: (TODAY, NOW))
    assert ensure_outdoor_climate(DB, field, date(2026, 1, 1), date(2026, 1, 3)) == 48
    assert ensure_outdoor_climate(DB, field, date(2026, 1, 1), date(2026, 1, 3)) == 0
    assert len(fake.calls) == 2  # the gap asked again, no error


def test_endpoints_are_the_customer_ones_without_configuration():
    assert outdoor_climate.endpoints() == (outdoor_climate.CUSTOMER_FORECAST_URL,
                                           outdoor_climate.CUSTOMER_ARCHIVE_URL)
