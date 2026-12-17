"""Heatmap v2: the time slices of a location's measurements - what the
reference portal's makeClipData.php hands its viewer (showHeatmap1.php),
computed from our measurements (spec ProGeo_Heatmap_Spezifikation.md, 3.1-3.3).

One run (Messdurchlauf) is one measurement of one device. A frame at time T
takes, per device, its last N measurements up to and including T; per
measure point the mean over those runs (`dsp`). Order of the steps as in
the reference:

1. the quantity per sensor (QUANTITIES), unclean (raw=True - the noise
   profiles are a v1 feature that clamps at 0, the reference has none);
2. with `ratio`: per run the value / mean of all valid sensors of that run
   (the mean only when |mean| > max(1e-12, 1e-10 * largest |value|)), so
   every run counts alike - the quotient of the means would be another number;
3. per point the mean over the window's runs (samples = valid runs);
4. a difference only now: T2 - T1 (or T1 - T2), common points only.

Signal quality (3.3), on the quantity before the ratio, independent of N:
per frame the last QUALITY_RUNS runs per device up to the frame (at T2 for a
difference), per point a least-squares line a + b*t over at least
QUALITY_MIN_SAMPLES values, sigma of its residuals; the reference window are
the QUALITY_RUNS runs of the device right before the first frame's quality
window. sigma_scale: the 90 % quantile of the reference sigmas > 1e-9.

The legacy channels: the device sends pairs "ohne - mit" (legacyPro
script.php): ohne = sp = our eigenpotenzial (EP), mit = tp (GP) = our
wirkpotenzial (WP); the legacy portal's stored "WP" (column ep) is
mit - ohne = our WP - EP (quantity "diff", signed - v1's "diff" is its
absolute value), "plus" is WP + EP ("sum"). geobase devices store µV,
scaled to mV here like the smartex values.

Times are epoch milliseconds (the frontend's), measurements ordered by their
receive time last_fetched (the partition key; also what the timeline shows).
Nothing here checks access: the view passes the measurements the user may see.
"""
import math
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import UTC, datetime

from django.conf import settings
from django.utils import timezone

from progeo.helper.device_kinds import LEAK, kind_q

#: Value per sensor (?quantity=): signed WP - EP (the reference's "WP", the
#: default), WP + EP, WP, EP.
QUANTITIES = ("diff", "sum", "wp", "ep")
QUANTITY_LABELS = {"diff": "WP − EP", "sum": "WP + EP", "wp": "WP", "ep": "EP"}
MAX_RUNS = 1000
MAX_FRAMES = 20
QUALITY_RUNS = 30
QUALITY_MIN_SAMPLES = 5
GEOBASE_PREFIX = "geobase-"  # legacy/geobase/imports.RAW_HASH_PREFIX


class SliceError(Exception):
    """Refused with a reason for the user (no measurement, bad parameters)."""


def ms(when) -> int:
    """Epoch ms of a database time (naive = settings.TIME_ZONE without USE_TZ)."""
    if timezone.is_naive(when):
        when = timezone.make_aware(when)
    return round(when.timestamp() * 1000)


def from_ms(value) -> datetime:
    """Epoch ms as the database compares it (location_common.db_datetime)."""
    when = datetime.fromtimestamp(int(value) / 1000, tz=UTC)
    if settings.USE_TZ:
        return when
    return timezone.make_naive(when)


def quantity_values(eigen, wirk, quantity, scale=1.0, missing=()):
    """Per pair the quantity (None where a value is missing - a geobase
    electrode without value is stored as 0 and listed in raw_data "missing",
    1-based)."""
    skip = set(missing or ())
    out = []
    for index in range(min(len(eigen), len(wirk))):
        e, w = eigen[index], wirk[index]
        if index + 1 in skip or e is None or w is None:
            out.append(None)
            continue
        if quantity == "diff":
            value = w - e
        elif quantity == "sum":
            value = w + e
        elif quantity == "wp":
            value = w
        else:
            value = e
        out.append(value * scale)
    return out


def ratio_values(values: dict) -> dict:
    """{sensor: value / mean of the run's valid values} - empty when the mean
    is (numerically) zero (spec 3.1 step 3)."""
    valid = [v for v in values.values() if v is not None and math.isfinite(v)]
    if not valid:
        return {}
    mean = sum(valid) / len(valid)
    magnitude = max(abs(v) for v in valid)
    if not abs(mean) > max(1e-12, magnitude * 1e-10):
        return {}
    return {sensor: v / mean for sensor, v in values.items() if v is not None and math.isfinite(v)}


def detrended_sigma(series):
    """sigma of the residuals of a least-squares line through [(t, v)]
    (t in seconds) - None below QUALITY_MIN_SAMPLES values or without spread
    in time (makeClipData.php qualityRead)."""
    n = len(series)
    if n < QUALITY_MIN_SAMPLES:
        return None
    origin = series[0][0]
    mx = sum(t - origin for t, _ in series) / n
    my = sum(v for _, v in series) / n
    xx = xy = 0.0
    for t, v in series:
        dx = t - origin - mx
        xx += dx * dx
        xy += dx * (v - my)
    if xx <= 0:
        return None
    slope = xy / xx
    ss = sum((v - my - slope * (t - origin - mx)) ** 2 for t, v in series)
    return math.sqrt(max(0.0, ss / (n - 2)))


def sigma_scale(sigmas):
    """The 0.9 quantile (index floor(0.9 * (m - 1))) of the sigmas > 1e-9."""
    valid = sorted(s for s in sigmas if s is not None and s > 1e-9)
    return valid[math.floor(0.9 * (len(valid) - 1))] if valid else None


def animation_indices(count):
    """Indices of at most MAX_FRAMES frames out of `count` times, first and
    last included: round(i * (count - 1) / 19)."""
    if count <= MAX_FRAMES:
        return list(range(count))
    return sorted({round(i * (count - 1) / (MAX_FRAMES - 1)) for i in range(MAX_FRAMES)})


@dataclass
class Run:
    pk: int
    device: int
    at: datetime
    values: dict = field(default_factory=dict)  # {sensor_order: quantity value}


class DeviceRuns:
    """A device's measurements (pk, time) ascending - the windows are cut from it."""

    def __init__(self, device, rows):
        self.device = device
        self.rows = sorted(rows, key=lambda row: row[1])

    def last(self, until, count, strict=False):
        """The last `count` rows at or before `until` (before it with `strict`)."""
        picked = [row for row in self.rows if (row[1] < until if strict else row[1] <= until)]
        return picked[-count:] if count else []


class SliceBuilder:
    """Loads a location's runs once and cuts the frames from them."""

    def __init__(self, queryset, starts, devices, quantity="diff", ratio=False, count=1):
        """`queryset`: the location's measurements the user may see;
        `starts`: device_starts(); `devices`: {pk: is_geobase}."""
        self.queryset = queryset
        self.starts = starts
        self.devices = devices
        self.quantity = quantity
        self.ratio = ratio
        self.count = max(1, min(MAX_RUNS, int(count)))
        self.timelines: dict[int, DeviceRuns] = {}
        self._runs: dict[int, Run] = {}

    # -- loading -------------------------------------------------------------

    def load_times(self, since, until):
        """Per device the runs in [since, until] plus the max(N, 30) + 30
        before `since` (enough for every window and the quality reference)."""
        before = max(self.count, QUALITY_RUNS) + QUALITY_RUNS
        for device in self.devices:
            rows = self.queryset.filter(device_id=device)
            inside = list(rows.filter(last_fetched__gte=since, last_fetched__lte=until)
                          .values_list("pk", "last_fetched"))
            earlier = list(rows.filter(last_fetched__lt=since).order_by("-last_fetched")
                           .values_list("pk", "last_fetched")[:before])
            self.timelines[device] = DeviceRuns(device, inside + earlier)

    def _load_values(self, rows):
        """The quantity per sensor of the runs `rows` [(pk, time, device)] not loaded yet."""
        wanted = [row for row in rows if row[0] not in self._runs]
        if not wanted:
            return
        info = {pk: (device, at) for pk, at, device in wanted}
        fields = ("pk", "eigenpotenzial", "wirkpotenzial", "raw_data__missing")
        for pk, eigen, wirk, missing in self.queryset.filter(pk__in=info).values_list(*fields):
            device, at = info[pk]
            if eigen is None or wirk is None:
                eigen, wirk = self._raw_potentials(pk)
            scale = 0.001 if self.devices.get(device) else 1.0  # geobase: µV -> mV
            values = quantity_values(eigen or [], wirk or [], self.quantity, scale, missing)
            entry = self.starts.get(device)
            if entry is not None and hasattr(entry, "values"):
                by_sensor = entry.values(values, at)
            else:
                first = entry or 1
                by_sensor = {first + index: value for index, value in enumerate(values)}
            self._runs[pk] = Run(pk, device, at, {s: v for s, v in by_sensor.items() if v is not None})

    def _raw_potentials(self, pk):
        measurement = self.queryset.filter(pk=pk).only("raw_data", "eigenpotenzial", "wirkpotenzial", "device").first()
        return measurement.potentials(raw=True) if measurement else ([], [])

    def runs(self, rows):
        self._load_values(rows)
        return [self._runs[row[0]] for row in rows]

    # -- windows -------------------------------------------------------------

    def window(self, until, count, strict=False):
        """[(pk, time, device)] of every device's last `count` runs up to `until`."""
        out = []
        for device, timeline in self.timelines.items():
            out += [(pk, at, device) for pk, at in timeline.last(until, count, strict)]
        return out

    def window_values(self, rows):
        """{sensor: (mean, samples, sample std)} over the runs `rows` - per
        run first the ratio, if asked (spec 3.1 steps 3-4)."""
        per_sensor = defaultdict(list)
        for run in self.runs(rows):
            values = ratio_values(run.values) if self.ratio else run.values
            for sensor, value in values.items():
                per_sensor[sensor].append(value)
        out = {}
        for sensor, values in per_sensor.items():
            n = len(values)
            mean = sum(values) / n
            std = math.sqrt(sum((v - mean) ** 2 for v in values) / (n - 1)) if n > 1 else None
            out[sensor] = (mean, n, std)
        return out

    def quality(self, rows):
        """{sensor: (sigma, samples)} of the runs `rows` (raw quantity, no ratio)."""
        series = defaultdict(list)
        for run in sorted(self.runs(rows), key=lambda r: r.at):
            for sensor, value in run.values.items():
                series[sensor].append((run.at.timestamp(), value))
        return {sensor: (detrended_sigma(values), len(values)) for sensor, values in series.items()}

    def reference_rows(self, first_quality_rows):
        """Per device the QUALITY_RUNS runs right before its oldest run of the first quality window."""
        oldest = {}
        for _pk, at, device in first_quality_rows:
            oldest[device] = min(at, oldest.get(device, at))
        out = []
        for device, at in oldest.items():
            out += [(pk, t, device) for pk, t in self.timelines[device].last(at, QUALITY_RUNS, strict=True)]
        return out

    def times_between(self, since, until):
        """Every run time in [since, until] (all devices), ascending, distinct."""
        return sorted({at for timeline in self.timelines.values() for _pk, at in timeline.rows if since <= at <= until})


def _span(rows):
    times = [at for _pk, at, _device in rows]
    return (ms(min(times)), ms(max(times))) if times else (None, None)


def _per_device(rows):
    counts = defaultdict(int)
    for _pk, _at, device in rows:
        counts[device] += 1
    return {str(device): n for device, n in sorted(counts.items())}


def build_frames(builder: SliceBuilder, mode, times, direction="d+"):
    """The frames (and their meta) of `mode`:
    - "average": times = [T];
    - "animation": times = [from, to] - up to MAX_FRAMES run times of the range, each its own window;
    - "difference": times = [T1, T2]; direction "d+" = T2 - T1, "d-" = T1 - T2."""
    if mode == "average":
        (stamp,) = times
        builder.load_times(stamp, stamp)
        stamps = [stamp]
    elif mode == "animation":
        since, until = sorted(times)
        builder.load_times(since, until)
        all_times = builder.times_between(since, until)
        if not all_times:
            raise SliceError("Keine Messungen im gewählten Zeitraum.")
        stamps = [all_times[i] for i in animation_indices(len(all_times))]
    elif mode == "difference":
        t1, t2 = times
        builder.load_times(min(t1, t2), max(t1, t2))
        stamps = [t1, t2]
    else:
        raise SliceError(f"Unbekannter Modus: {mode}")

    windows = []
    for stamp in stamps:
        rows = builder.window(stamp, builder.count)
        if not rows:
            raise SliceError("Keine Messung bis zum gewählten Zeitpunkt vorhanden.")
        windows.append(rows)

    frames = []
    if mode == "difference":
        values_1, values_2 = (builder.window_values(rows) for rows in windows)
        sign = -1 if direction == "d-" else 1
        data = {
            sensor: (sign * (second[0] - values_1[sensor][0]), min(second[1], values_1[sensor][1]), None)
            for sensor, second in values_2.items() if sensor in values_1
        }
        (from_1, to_1), (from_2, to_2) = _span(windows[0]), _span(windows[1])
        frames.append(({"mode": "difference", "direction": direction, "from": to_1, "to": to_2,
                        "start_t1": from_1, "start_t2": from_2,
                        "count_t1": len(windows[0]), "count_t2": len(windows[1])},
                       data, stamps[1], windows[1]))
    else:
        for stamp, rows in zip(stamps, windows, strict=True):
            start, end = _span(rows)
            meta = {"mode": mode, "requested_count": builder.count, "available_count": len(rows),
                    "devices": _per_device(rows), "from": start, "to": end, "requested": ms(stamp)}
            if mode == "animation":
                meta["window_start"] = start
            frames.append((meta, builder.window_values(rows), stamp, rows))

    # Quality: per frame the last QUALITY_RUNS runs up to the frame (T2 for a difference).
    quality_windows = [builder.window(stamp, QUALITY_RUNS) for _meta, _data, stamp, _rows in frames]
    reference_rows = builder.reference_rows(quality_windows[0])
    reference = builder.quality(reference_rows)
    scale = sigma_scale(sigma for sigma, _n in reference.values())
    reference_span = _span(reference_rows)
    out = []
    for (meta, data, _stamp, _rows), quality_rows in zip(frames, quality_windows, strict=True):
        current = builder.quality(quality_rows)
        q_from, q_to = _span(quality_rows)
        meta["quality"] = {
            "window_runs": QUALITY_RUNS, "minimum_samples": QUALITY_MIN_SAMPLES,
            "from": q_from, "to": q_to, "reference_from": reference_span[0], "reference_to": reference_span[1],
            "sigma_scale": scale, "method": "linear_detrended_residual_std",
        }
        meta["quantity"] = builder.quantity
        meta["mean_ratio"] = builder.ratio
        meta["value_label"] = QUANTITY_LABELS[builder.quantity] + (" / Mittelwert" if builder.ratio else "")
        meta["value_unit"] = "1" if builder.ratio else "mV"
        meta["quality_unit"] = "mV"
        points = {}
        for sensor, (value, samples, std) in data.items():
            sigma, n = current.get(sensor, (None, 0))
            ref_sigma, ref_n = reference.get(sensor, (None, 0))
            points[sensor] = {
                "dsp": value, "samples": samples, "noise_std": std,
                "quality": {"sigma": sigma, "reference_sigma": ref_sigma, "samples": n, "reference_samples": ref_n},
            }
        out.append({"meta": meta, "values": points})
    return out


def location_devices(location, db_name):
    """{pk: is_geobase} of the location's leak devices."""
    from progeo.v1.models import ProgeoDevice

    rows = ProgeoDevice.objects.using(db_name).filter(kind_q(LEAK), location=location).values_list("pk", "raw_hash")
    return {pk: str(raw_hash or "").startswith(GEOBASE_PREFIX) for pk, raw_hash in rows}


# -- products ------------------------------------------------------------------

#: project_type -> how v2 draws it (the reference's SysCode switch, legacyPro
#: alarmPrm.php: SysCode 0 "smartex mx Score" and 6 "smartex mx mV" get the
#: surface, 1 vt, 2 is, 3-5 dm the single circles): the smartex mx products
#: (7 mx-PEEL, 8 mx-va, 9 mx-al) and the geologger's grids (2) are surfaces;
#: smartex dm (1) has no v2 (its sensors are band lines - v1 draws them).
SURFACE_TYPES = frozenset({2, 7, 8, 9})
NO_V2_TYPES = frozenset({1})


def drawing_of(project_type):
    """"surface", "circles" or None (no v2 for the product)."""
    if project_type in NO_V2_TYPES:
        return None
    return "surface" if project_type in SURFACE_TYPES else "circles"


# -- exclusions ----------------------------------------------------------------

#: The measure points (sensor_order) left out of the spatial calculation for
#: everyone at a location - their values stay, the timeline shows them. Kept
#: as SystemConfig rows (key -> JSON, "default"): no schema change; the
#: version refuses a stale save (two open windows, two users).
EXCLUSIONS_KEY = "heatmap_exclusions:{db}:{location}"


def exclusions_key(db_name, location_id):
    return EXCLUSIONS_KEY.format(db=db_name, location=location_id)


def _clean_exclusions(stored):
    stored = stored if isinstance(stored, dict) else {}
    points = sorted({int(p) for p in stored.get("points", []) if str(p).lstrip("-").isdigit()})
    return {"version": int(stored.get("version") or 0), "points": points}


def exclusions_of(db_name, location_id):
    """{"version": int, "points": [sensor_order, ...]} of a location ("version" 0: never saved)."""
    from django.db import DEFAULT_DB_ALIAS

    from progeo.v1.models import SystemConfig

    row = SystemConfig.objects.using(DEFAULT_DB_ALIAS).filter(key=exclusions_key(db_name, location_id)).first()
    return _clean_exclusions(row.value if row else None)


class ExclusionConflict(Exception):
    def __init__(self, current):
        super().__init__("stale version")
        self.current = current


def save_exclusions(db_name, location_id, version, points):
    """Store `points` when `version` is still the stored one (else
    ExclusionConflict with the stored state); returns the new state."""
    from django.db import DEFAULT_DB_ALIAS, transaction

    from progeo.v1.models import SystemConfig

    key = exclusions_key(db_name, location_id)
    with transaction.atomic(using=DEFAULT_DB_ALIAS):
        row, _created = SystemConfig.objects.using(DEFAULT_DB_ALIAS).select_for_update().get_or_create(
            key=key, defaults={"value": {"version": 0, "points": []}}
        )
        current = _clean_exclusions(row.value)
        if current["version"] != version:
            raise ExclusionConflict(current)
        row.value = _clean_exclusions({"version": version + 1, "points": points})
        row.save(using=DEFAULT_DB_ALIAS, update_fields=["value"])
    return row.value
