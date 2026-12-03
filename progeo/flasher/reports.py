"""The installation reports of the LUA Flasher (docs/specs/lua_flasher.md 3.4),
processed: the values the admin lists, filters and sorts by, read from the
report as the app sent it.

The raw JSON (RouterReport.data) stays the source of truth - everything here
is derived from it and can be derived again (migration 0003 did so for the
reports stored before). Nothing here rejects a report: a value that is
missing or not what the format says is left empty, and what was wrong with
the Wi-Fi measurement is noted in `wifi_problem`.

Pure functions on plain dicts - no database, no Django."""

import math

# The app's quality of a modem and rating of a Wi-Fi measurement - the same
# scale ("none": no signal / no samples).
RATINGS = ("excellent", "good", "fair", "poor", "none")
RATING_LABELS = {"excellent": "sehr gut", "good": "gut", "fair": "mäßig", "poor": "schlecht", "none": "keine"}
RATING_RANK = {"excellent": 4, "good": 3, "fair": 2, "poor": 1, "none": 0}

WIFI_VERSION = 1
# The app widens bucket_s for longer measurements - more is noted, still shown.
MAX_BUCKETS = 3600
STATS_NUMBERS = (
    "sent", "lost", "loss_pct", "rtt_median_ms", "rtt_p95_ms", "rtt_max_ms", "jitter_ms",
    "rssi_median_dbm", "rssi_min_dbm", "rssi_max_dbm", "link_median_mbps",
)
SERIES = ("sent", "lost", "rtt_median_ms", "rtt_max_ms", "rssi_dbm", "link_mbps")
MODEM_FIELDS = ("operator", "technology", "band", "rssi", "rsrp", "rsrq", "sinr", "quality")

# RouterReport's columns filled from the report (all of them, None if unknown).
COLUMNS = (
    "firmware",
    "mobile_operator", "mobile_technology", "mobile_band", "mobile_rsrp", "mobile_sinr", "mobile_quality",
    "wifi_rating", "wifi_rssi_median_dbm", "wifi_rssi_min_dbm", "wifi_rtt_median_ms", "wifi_rtt_p95_ms",
    "wifi_loss_pct", "wifi_duration_s", "wifi_points", "wifi_problem",
)
TEXT_LENGTHS = {"firmware": 255, "mobile_operator": 255, "mobile_technology": 32, "mobile_band": 32}
PROBLEM_LENGTH = 255
LABEL_LENGTH = 200


# ---------------------------------------------------------------------------- values

def number(value):
    """A finite number (int, float or numeric text) as float - else None.
    true/false are no numbers."""
    if isinstance(value, bool) or value is None:
        return None
    if isinstance(value, int | float):
        result = float(value)
    elif isinstance(value, str):
        try:
            result = float(value.strip())
        except ValueError:
            return None
    else:
        return None
    return result if math.isfinite(result) else None


def text(value, length):
    """A scalar as stripped text of at most `length` characters - else None."""
    if isinstance(value, bool) or value is None or isinstance(value, dict | list):
        return None
    result = str(value).strip()
    return result[:length] or None


def rating(value):
    """One of RATINGS (case ignored) - else None."""
    if not isinstance(value, str):
        return None
    value = value.strip().lower()
    return value if value in RATINGS else None


class Problems(list):
    """What was wrong with the Wi-Fi measurement - names, never values."""

    def number(self, value, name):
        """`value` as number; null is fine, anything else not a number is noted."""
        if value is None:
            return None
        result = number(value)
        if result is None:
            self.append(f"{name}: keine Zahl")
        return result

    def text(self):
        joined = "; ".join(dict.fromkeys(self))
        if len(joined) > PROBLEM_LENGTH:
            joined = joined[:PROBLEM_LENGTH - 1] + "…"
        return joined or None


# ---------------------------------------------------------------------------- mobile

def _has_values(modem):
    return isinstance(modem, dict) and any(modem.get(field) is not None for field in MODEM_FIELDS)


def best_modem(modems):
    """The modem with the best quality (the first of equals) among those
    with any value - None without one."""
    if not isinstance(modems, list):
        return None
    candidates = [modem for modem in modems if _has_values(modem)]
    if not candidates:
        return None
    return max(candidates, key=lambda modem: RATING_RANK.get(rating(modem.get("quality")), -1))


# ---------------------------------------------------------------------------- wifi

def stats(summary, name, problems):
    """A STATS object of the measurement, every key present (None if
    unknown). None (noted) if it is no object."""
    if not isinstance(summary, dict):
        problems.append(f"{name}: fehlt" if summary is None else f"{name}: kein JSON-Objekt")
        return None
    result = {key: problems.number(summary.get(key), f"{name}.{key}") for key in STATS_NUMBERS}
    result["rating"] = rating(summary.get("rating"))
    if result["rating"] is None and summary.get("rating") is not None:
        problems.append(f"{name}.rating: unbekannt")
    if result["loss_pct"] is None and result["sent"] and result["lost"] is not None:
        result["loss_pct"] = round(100 * result["lost"] / result["sent"], 2)
    return result


def _points(points, problems):
    """The named measuring points - [] without any, None if no list."""
    if points is None:
        return []
    if not isinstance(points, list):
        problems.append("points: keine Liste")
        return None
    result = []
    for index, point in enumerate(points):
        name = f"points[{index}]"
        if not isinstance(point, dict):
            problems.append(f"{name}: kein JSON-Objekt")
            continue
        result.append({
            "label": text(point.get("label"), LABEL_LENGTH),
            "start_s": problems.number(point.get("start_s"), f"{name}.start_s"),
            "end_s": problems.number(point.get("end_s"), f"{name}.end_s"),
            "summary": stats(point.get("summary"), f"{name}.summary", problems),
        })
    return result


def _series(series, problems):
    """The series as equally long lists of numbers (None where a value is
    null or no number). None without usable series."""
    if series is None:
        return None
    if not isinstance(series, dict):
        problems.append("series: kein JSON-Objekt")
        return None
    bucket_s = problems.number(series.get("bucket_s"), "series.bucket_s")
    if bucket_s is not None and bucket_s <= 0:
        problems.append("series.bucket_s: nicht positiv")
        bucket_s = None
    lists = {}
    for key in ("t_s", *SERIES):
        values = series.get(key)
        if values is None:
            continue
        if not isinstance(values, list):
            problems.append(f"series.{key}: keine Liste")
            continue
        converted = [number(value) for value in values]
        if any(value is not None and result is None for value, result in zip(values, converted, strict=True)):
            problems.append(f"series.{key}: Werte, die keine Zahl sind")
        lists[key] = converted
    if not lists:
        problems.append("series: keine Reihen")
        return None
    lengths = {len(values) for values in lists.values()}
    length = min(lengths)
    if len(lengths) > 1:
        problems.append("series: Reihen unterschiedlich lang")
    if length > MAX_BUCKETS:
        problems.append(f"series: mehr als {MAX_BUCKETS} Werte")
    if "t_s" not in lists:
        if bucket_s is None:
            problems.append("series: t_s und bucket_s fehlen")
            return None
        lists["t_s"] = [index * bucket_s for index in range(length)]
    if bucket_s is None:
        times = [value for value in lists["t_s"][:2] if value is not None]
        bucket_s = times[1] - times[0] if len(times) == 2 and times[1] > times[0] else 1.0
    result = {"bucket_s": bucket_s, "length": length}
    for key in ("t_s", *SERIES):
        result[key] = lists.get(key, [None] * length)[:length]
    return result


def wifi_measurement(data):
    """(measurement, problems): the report's `wifi_measurement` normalized -
    None if it has none or it is no object - and what was wrong with it."""
    problems = Problems()
    raw = data.get("wifi_measurement") if isinstance(data, dict) else None
    if raw is None:
        return None, problems
    if not isinstance(raw, dict):
        problems.append("wifi_measurement: kein JSON-Objekt")
        return None, problems
    version = raw.get("version")
    if version != WIFI_VERSION:
        problems.append("version: fehlt" if version is None else "version: unbekannt")
    probe = raw.get("probe") if isinstance(raw.get("probe"), dict) else {}
    measurement = {
        "version": version if isinstance(version, int) and not isinstance(version, bool) else None,
        "started": text(raw.get("started"), 64),
        "duration_s": problems.number(raw.get("duration_s"), "duration_s"),
        "ssid": text(raw.get("ssid"), 64),
        "frequency_mhz": problems.number(raw.get("frequency_mhz"), "frequency_mhz"),
        "probe": {
            "method": text(probe.get("method"), 16),
            "interval_ms": number(probe.get("interval_ms")),
            "timeout_ms": number(probe.get("timeout_ms")),
        },
        "summary": stats(raw.get("summary"), "summary", problems),
        "points": _points(raw.get("points"), problems),
        "series": _series(raw.get("series"), problems),
    }
    return measurement, problems


# ---------------------------------------------------------------------------- columns

def extract(data):
    """{column: value} of RouterReport (COLUMNS) from a report as the app sent
    it - every column, None where the report has no (usable) value."""
    data = data if isinstance(data, dict) else {}
    columns = dict.fromkeys(COLUMNS)
    columns["firmware"] = text(data.get("firmware"), TEXT_LENGTHS["firmware"])

    modem = best_modem(data.get("modems"))
    if modem is not None:
        for field in ("operator", "technology", "band"):
            columns[f"mobile_{field}"] = text(modem.get(field), TEXT_LENGTHS[f"mobile_{field}"])
        columns["mobile_rsrp"] = number(modem.get("rsrp"))
        columns["mobile_sinr"] = number(modem.get("sinr"))
        columns["mobile_quality"] = rating(modem.get("quality"))

    measurement, problems = wifi_measurement(data)
    if measurement is not None:
        summary = measurement["summary"] or {}
        columns.update({
            "wifi_rating": summary.get("rating"),
            "wifi_rssi_median_dbm": summary.get("rssi_median_dbm"),
            "wifi_rssi_min_dbm": summary.get("rssi_min_dbm"),
            "wifi_rtt_median_ms": summary.get("rtt_median_ms"),
            "wifi_rtt_p95_ms": summary.get("rtt_p95_ms"),
            "wifi_loss_pct": summary.get("loss_pct"),
            "wifi_duration_s": measurement["duration_s"],
            "wifi_points": None if measurement["points"] is None else len(measurement["points"]),
        })
    columns["wifi_problem"] = problems.text()
    return columns
