"""Outdoor climate of locations (ProgeoOutdoorClimate) from Open-Meteo:
hourly air temperature, relative humidity and dew point 2 m above ground at
the location's coordinates - the main climate source of the measure-event
detector (helper/measure_events).

Days older than ARCHIVE_AFTER_DAYS come from the archive API (reanalysis),
the recent days from the forecast API (past_days). Times are asked for in
settings.TIME_ZONE (Europe/Berlin), so the hours arrive as the naive local
times every other time in the database is stored as. Only the coordinates
leave the server - no name, id or address.

ensure_outdoor_climate() reads only the days a location is still missing and
stores them; the staff API only ever reads the table, it never calls
Open-Meteo. The scan asks only for the days around the events it found
(measure_events/scan.py); a dry run never asks, it uses the stored rows.

Only with settings.OPEN_METEO_API_KEY set is Open-Meteo asked at all (without
one every function returns without a request - no outdoor data then); the
customer endpoints are used (customer-api / customer-archive-api.open-meteo.com,
or settings.OPEN_METEO_BASE_URL / OPEN_METEO_ARCHIVE_URL) and every request
carries `apikey`; the key never shows in an error or a log line.

No unnecessary calls: a location-day with its hours stored is never read
again; a partial day (today) at most once per REFETCH_AFTER, by the newest
`created` of its rows; a day Open-Meteo answered without any hour at most
once per REFETCH_AFTER too (remembered in the Django cache - no row to tell
by; a lost cache only costs a request); adjacent missing days are one
request (day_runs)."""

import contextlib
import logging
from collections import Counter
from datetime import date, datetime, timedelta
from urllib.parse import quote, quote_plus
from zoneinfo import ZoneInfo

import requests
from django.conf import settings
from django.core.cache import cache
from django.utils import timezone
from django_redis.exceptions import ConnectionInterrupted
from redis.exceptions import RedisError

from progeo.helper.basics import ilog
from progeo.helper.weather import valid_position

logger = logging.getLogger(__name__)

# The commercial endpoints (only asked with settings.OPEN_METEO_API_KEY set).
CUSTOMER_FORECAST_URL = "https://customer-api.open-meteo.com/v1/forecast"
CUSTOMER_ARCHIVE_URL = "https://customer-archive-api.open-meteo.com/v1/archive"
FORECAST_PATH, ARCHIVE_PATH = "/v1/forecast", "/v1/archive"
SOURCE = "open-meteo"
TAG = "[OUTDOOR-CLIMATE]"
HOURLY = ("temperature_2m", "relative_humidity_2m", "dew_point_2m")
FIELDS = {"temperature_2m": "temperature", "relative_humidity_2m": "humidity", "dew_point_2m": "dew_point"}

# Days older than this come from the archive (the reanalysis lags ~5 days behind).
ARCHIVE_AFTER_DAYS = 5
# Longest archive request; a longer range is read in pieces of this size.
ARCHIVE_CHUNK_DAYS = 366
# (connect, read) seconds - a scan waits for these.
TIMEOUT = (5, 20)
# A past day with this many hours stored counts as complete (23: the day the clocks go forward).
COMPLETE_HOURS = 23
# Missing days closer than this are read in one request.
MERGE_GAP_DAYS = 7
# A partial day (today, or one Open-Meteo gave too few hours of) is read again after this at the earliest.
REFETCH_AFTER = timedelta(hours=6)
# Cache key of a location-day Open-Meteo answered without any hour (the database alias, the location id, the day).
EMPTY_DAY_KEY = "outdoor-climate-empty:{db}:{location}:{day}"


_disabled_logged = False


class OutdoorClimateError(Exception):
    """Open-Meteo could not be read (network, HTTP status, malformed answer)."""


def _today_and_now():
    """(today, the current hour) in settings.TIME_ZONE, naive - also on a server running in UTC."""
    now = datetime.now(ZoneInfo(settings.TIME_ZONE)).replace(tzinfo=None, minute=0, second=0, microsecond=0)
    return now.date(), now


def _stored(moment):
    """A naive local time as the database stores it (aware with USE_TZ)."""
    return timezone.make_aware(moment) if settings.USE_TZ else moment


def _naive(moment):
    return timezone.make_naive(moment) if timezone.is_aware(moment) else moment


def _as_date(value) -> date:
    return value.date() if isinstance(value, datetime) else value


def _api_key() -> str:
    return (getattr(settings, "OPEN_METEO_API_KEY", "") or "").strip()


def enabled() -> bool:
    """Open-Meteo is asked only with an API key; says so once per process when there is none."""
    global _disabled_logged
    if _api_key():
        return True
    if not _disabled_logged:
        _disabled_logged = True
        ilog("Open-Meteo disabled: no API key", tag=TAG)
    return False


def _endpoint(configured: str, path: str, customer: str) -> str:
    """A configured base URL (with or without `path`), else the customer
    endpoint (only ever asked with a key - enabled())."""
    configured = (configured or "").strip().rstrip("/")
    if configured:
        return configured if configured.endswith(path) else configured + path
    return customer


def endpoints() -> tuple[str, str]:
    """(forecast URL, archive URL) of Open-Meteo after the settings."""
    return (_endpoint(getattr(settings, "OPEN_METEO_BASE_URL", ""), FORECAST_PATH, CUSTOMER_FORECAST_URL),
            _endpoint(getattr(settings, "OPEN_METEO_ARCHIVE_URL", ""), ARCHIVE_PATH, CUSTOMER_ARCHIVE_URL))


def _redacted(text: str) -> str:
    """`text` with the API key masked - as is and percent-encoded (quote / quote_plus), as it
    stands in a URL."""
    key = _api_key()
    if not key:
        return text
    for form in sorted({key, quote(key, safe=""), quote_plus(key)}, key=len, reverse=True):
        text = text.replace(form, "***")
    return text


def _request(url, params):
    key = _api_key()
    if key:
        params = {**params, "apikey": key}
    try:
        response = requests.get(url, params=params, timeout=TIMEOUT)
        response.raise_for_status()
        data = response.json()
    # requests' JSONDecodeError is a RequestException and a ValueError.
    except (requests.RequestException, ValueError) as error:
        # The URL in an HTTP error carries the query - and so the key.
        raise OutdoorClimateError(_redacted(f"Open-Meteo: {error}")) from None
    if not isinstance(data, dict) or data.get("error"):
        reason = data.get("reason") if isinstance(data, dict) else None
        raise OutdoorClimateError(_redacted(f"Open-Meteo: {reason or 'unexpected answer'}"))
    hourly = data.get("hourly")
    if not isinstance(hourly, dict) or not isinstance(hourly.get("time"), list):
        raise OutdoorClimateError("Open-Meteo: answer without hourly times")
    rows = []
    columns = {key: hourly.get(key) or [] for key in HOURLY}
    for i, raw in enumerate(hourly["time"]):
        try:
            hour = datetime.fromisoformat(raw)
        except (TypeError, ValueError) as error:
            raise OutdoorClimateError(f"Open-Meteo: bad time {raw!r}") from error
        row = {"hour": hour}
        for key, name in FIELDS.items():
            value = columns[key][i] if i < len(columns[key]) else None
            row[name] = float(value) if isinstance(value, (int, float)) else None
        if any(row[name] is not None for name in FIELDS.values()):
            rows.append(row)
    return rows


def fetch_outdoor_climate(latitude, longitude, start: date, end: date) -> list[dict]:
    """[{"hour", "temperature", "humidity", "dew_point"}] of every hour of the
    days start..end (inclusive, cut at the current hour) at the coordinates,
    ascending; hours without any value are left out. hour: naive local time
    (settings.TIME_ZONE). Raises OutdoorClimateError on any network, HTTP or
    format error. [] without an API key (no request)."""
    if not enabled():
        return []
    today, now = _today_and_now()
    start, end = _as_date(start), min(_as_date(end), today)
    if start > end:
        return []
    base = {"latitude": round(float(latitude), 4), "longitude": round(float(longitude), 4),
            "hourly": ",".join(HOURLY), "timezone": settings.TIME_ZONE}
    first_recent = today - timedelta(days=ARCHIVE_AFTER_DAYS)
    forecast_url, archive_url = endpoints()
    rows = []
    piece = start
    while piece <= min(end, first_recent - timedelta(days=1)):
        last = min(piece + timedelta(days=ARCHIVE_CHUNK_DAYS - 1), end, first_recent - timedelta(days=1))
        rows += _request(archive_url,
                         {**base, "start_date": piece.isoformat(), "end_date": last.isoformat()})
        piece = last + timedelta(days=1)
    if end >= first_recent:
        recent_start = max(start, first_recent)
        rows += _request(forecast_url,
                         {**base, "past_days": (today - recent_start).days, "forecast_days": 1})
    low, high = datetime.combine(start, datetime.min.time()), datetime.combine(end + timedelta(days=1),
                                                                             datetime.min.time())
    by_hour = {row["hour"]: row for row in rows if low <= row["hour"] < high and row["hour"] <= now}
    return [by_hour[hour] for hour in sorted(by_hour)]


def _empty_key(db, location_id, day: date) -> str:
    return EMPTY_DAY_KEY.format(db=db, location=location_id, day=day.isoformat())


def _empty_days(db, location_id, days: list[date]) -> set[date]:
    """Of `days` those Open-Meteo answered without any hour within REFETCH_AFTER
    (remembered by _remember_empty). Without the cache (Redis down): none - a
    request too many, nothing worse."""
    if not days:
        return set()
    keys = {_empty_key(db, location_id, day): day for day in days}
    try:
        found = cache.get_many(list(keys))
    except (ConnectionInterrupted, RedisError):
        return set()
    return {keys[key] for key in found}


def _remember_empty(db, location_id, days: list[date]) -> None:
    """Remember for REFETCH_AFTER that Open-Meteo had no hour of these days."""
    if not days:
        return
    # Only an optimisation: without the cache the days are asked again next time.
    with contextlib.suppress(ConnectionInterrupted, RedisError):
        cache.set_many({_empty_key(db, location_id, day): 1 for day in days},
                       timeout=int(REFETCH_AFTER.total_seconds()))


def _missing_days(db, location_id, start: date, end: date) -> list[date]:
    """The days start..end (cut at today) the location has too few hours of
    - leaving out a partial day whose newest row is younger than REFETCH_AFTER
    and a day Open-Meteo answered without any hour within REFETCH_AFTER."""
    from progeo.v1.models import ProgeoOutdoorClimate

    today, now = _today_and_now()
    end = min(end, today)
    if start > end:
        return []
    rows = ProgeoOutdoorClimate.objects.using(db).filter(
        location_id=location_id,
        hour__gte=_stored(datetime.combine(start, datetime.min.time())),
        hour__lt=_stored(datetime.combine(end + timedelta(days=1), datetime.min.time())),
    ).values_list("hour", "created")
    per_day, newest = Counter(), {}
    for hour, created in rows:
        per_day[_naive(hour).date()] += 1
        newest[_naive(hour).date()] = max(created, newest.get(_naive(hour).date(), created))
    fresh = timezone.now() - REFETCH_AFTER
    missing = []
    day = start
    while day <= end:
        # Today: complete up to the current hour.
        wanted = now.hour + 1 if day == today else COMPLETE_HOURS
        # A partial day already read within REFETCH_AFTER is left alone.
        if per_day[day] < wanted and not (per_day[day] and newest[day] > fresh):
            missing.append(day)
        day += timedelta(days=1)
    empty = _empty_days(db, location_id, [day for day in missing if not per_day[day]])
    return [day for day in missing if day not in empty]


def day_runs(days: list[date]) -> list[tuple[date, date]]:
    """Sorted days as (first, last) ranges; gaps up to MERGE_GAP_DAYS are bridged (one request)."""
    runs = []
    for day in days:
        if runs and (day - runs[-1][1]).days <= MERGE_GAP_DAYS:
            runs[-1] = (runs[-1][0], day)
        else:
            runs.append((day, day))
    return runs


def _missing_rows(db, location, start, end) -> list[dict]:
    """The hours of the days start..end the location (in `db`) is missing,
    read from Open-Meteo (fetch_outdoor_climate rows; hours already stored
    are left out); a day answered without any hour is remembered
    (_remember_empty). [] without an API key or valid coordinates - no
    request then. Raises OutdoorClimateError."""
    from progeo.v1.models import ProgeoOutdoorClimate

    if not enabled() or not valid_position(location.latitude, location.longitude):
        return []
    start, end = _as_date(start), _as_date(end)
    missing = _missing_days(db, location.pk, start, end)
    if not missing:
        return []
    fetched = []
    for first, last in day_runs(missing):
        fetched += fetch_outdoor_climate(location.latitude, location.longitude, first, last)
    wanted = set(missing)
    fetched = [row for row in fetched if row["hour"].date() in wanted]
    answered = {row["hour"].date() for row in fetched}
    today, _now = _today_and_now()
    # Today has no hour yet just after midnight - not remembered as empty.
    _remember_empty(db, location.pk, [day for day in missing if day not in answered and day != today])
    if not fetched:
        return []
    have = {_naive(hour) for hour in ProgeoOutdoorClimate.objects.using(db).filter(
        location_id=location.pk, hour__gte=_stored(fetched[0]["hour"]), hour__lte=_stored(fetched[-1]["hour"]),
    ).values_list("hour", flat=True)}
    return [row for row in fetched if row["hour"] not in have]


def ensure_outdoor_climate(db, location, start, end) -> int:
    """Store the hours of the days start..end the location is missing in
    ProgeoOutdoorClimate (in `db`, the location's project database) - only
    days with too few hours are read again, a day Open-Meteo had no hour of
    not again within REFETCH_AFTER. Returns the rows added; 0 without valid
    coordinates or without an API key (no request). Raises OutdoorClimateError."""
    from progeo.v1.models import ProgeoOutdoorClimate

    rows = _missing_rows(db, location, start, end)
    ProgeoOutdoorClimate.objects.using(db).bulk_create(
        [ProgeoOutdoorClimate(location_id=location.pk, source=SOURCE, **{**row, "hour": _stored(row["hour"])})
         for row in rows],
        batch_size=2000, ignore_conflicts=True,  # a second scan storing the same hours meanwhile
    )
    if rows:
        logger.info(f"outdoor climate: location {location.pk}: {len(rows)} hours stored")
    return len(rows)
