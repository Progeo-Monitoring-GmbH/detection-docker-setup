"""Heatmap v2 maxima for the stored history: one fixed configuration
(REFERENCE) for every location, so a change of the maxima is a change on
the roof - not one of somebody's settings on the page.

REFERENCE was chosen from 13 configurations on 43 snapshots of one project
(December 2026):
- WP − EP ("diff"): the quantity changed the maxima most (EP alone kept no
  maximum at all for long);
- cubic: linear and natural only snap the maxima onto the measure points;
  smooth pushed 39 % of them onto the area's edge;
- the mean of the last 30 runs: M1 jumped farther than a point spacing 6
  instead of 15 times (N=1), and fewer different points were ever M1;
- no ratio: with N=1 it only scales each run, with N=10 it changed nothing
  for diff.
Maxima at the field's edge are kept, flagged (`edge`).

A stored result carries ALGO_VERSION and config_hash(): when the
configuration, the algorithm, the plan's frame, its heat limitations, the
points or the exclusions change, so does the hash - results of different
hashes aren't one history.

Each maximum is traced back to its nearest measure point it sees (only
along a line inside the heat limitations - heatmap_field.Field.sees).
"""
import hashlib
import json
import math
from dataclasses import asdict, dataclass

from progeo.helper.account_db import account_db
from progeo.helper.heatmap_field import DEFAULT_LAMBDA, find_peaks, limits_of
from progeo.helper.heatmap_frames import device_starts
from progeo.helper.heatmap_plan import plan_geometry, plan_points
from progeo.helper.heatmap_slices import SliceBuilder, SliceError, build_frames, exclusions_of, location_devices

# 2: z (prominence) and device of every maximum.
ALGO_VERSION = 2


@dataclass(frozen=True)
class PeakConfig:
    method: str = "cubic"
    quantity: str = "diff"
    ratio: bool = False
    count: int = 30
    lam: float = DEFAULT_LAMBDA


REFERENCE = PeakConfig()


class PeakError(Exception):
    """No maxima for this plan and time, with a reason (`code` as the heatmap_v2 view's)."""

    def __init__(self, reason, code):
        super().__init__(reason)
        self.code = code


def frame_sites(values, points, excluded=()):
    """The field's sites [(x, y, value)] of one frame: per point on the plan
    its value ({nr: value}), excluded and missing ones left out, points at
    the same place merged into their mean - the frontend's sitesOf()."""
    skip = set(excluded)
    groups = {}
    for point in points:
        value = values.get(point["nr"])
        if point["nr"] in skip or value is None or not math.isfinite(value):
            continue
        group = groups.setdefault((point["x_m"], point["y_m"]), [0.0, 0])
        group[0] += value
        group[1] += 1
    return [(x, y, total / n) for (x, y), (total, n) in groups.items()]


def _floats(value):
    """Numbers as rounded floats, in lists too: 0, 0.0 and -0.0 (a plan in memory, the same one from the
    database) hash alike."""
    if isinstance(value, (list, tuple)):
        return [_floats(item) for item in value]
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return round(float(value), 9) + 0.0  # + 0.0: -0.0 becomes 0.0
    return value


def config_hash(config, geometry, points, excluded):
    """What the maxima depend on besides the measurements, as one hash."""
    payload = {
        "algo": ALGO_VERSION,
        "config": asdict(config),
        "calibration": _floats(geometry["calibration"]),
        "size": _floats([geometry["width"], geometry["height"]]),
        "limits": [[limit["kind"], _floats(limit["points"])] for limit in geometry["heat_limitations"]],
        "points": sorted([p["nr"], round(p["x_m"], 4), round(p["y_m"], 4)] for p in points),
        "excluded": sorted(excluded),
    }
    return hashlib.sha256(json.dumps(payload, sort_keys=True).encode()).hexdigest()


@dataclass
class PlanContext:
    """What the maxima of one plan depend on besides the measurements -
    loaded once for all snapshots of a plan."""

    location: object
    db_name: str
    plan: object
    config: PeakConfig
    geometry: dict
    points: list
    excluded: list
    limits: object
    hash: str
    builder: SliceBuilder


def plan_context(location, db_name, plan, queryset, account=None, config=REFERENCE):
    """The PlanContext of `plan`. `queryset`: the location's measurements to
    use (ProgeoMeasurement.for_account). Raises PeakError("uncalibrated")."""
    account = account or location.account
    geometry = plan_geometry(plan)
    if not geometry["calibrated"]:
        raise PeakError("The Lageplan has no scale (meters per pixel)", "uncalibrated")
    points = plan_points(location, db_name, plan, geometry)
    excluded = exclusions_of(account_db(account), location.pk)["points"]
    builder = SliceBuilder(queryset, device_starts(location, db_name), location_devices(location, db_name),
                           quantity=config.quantity, ratio=config.ratio, count=config.count)
    return PlanContext(location, db_name, plan, config, geometry, points, excluded, limits_of(geometry),
                       config_hash(config, geometry, points, excluded), builder)


def peaks_at(context, at):
    """(result, field) of the plan at `at` (a database time): result =
    {"config", "config_hash", "algo_version", "frame", "spacing", "notes",
    "peaks"}. Raises PeakError: "no_data" (no run up to `at`), "few_points"."""
    config, geometry = context.config, context.geometry
    try:
        (frame,) = build_frames(context.builder, "average", [at])
    except SliceError as error:
        raise PeakError(str(error), "no_data") from error
    values = {nr: entry["dsp"] for nr, entry in frame["values"].items()}
    sites = frame_sites(values, context.points, context.excluded)
    try:
        field, peaks = find_peaks(sites, geometry["calibration"], geometry["width"], geometry["height"],
                                  config.method, config.lam, context.limits)
    except ValueError as error:  # FieldError: too few or collinear points
        raise PeakError(str(error), "few_points") from error
    skip = set(context.excluded)
    used = [p for p in context.points if p["nr"] not in skip and values.get(p["nr"]) is not None]
    median, spread = level_of([value for _x, _y, value in sites])
    devices = sensor_devices(context.builder, at)
    rows = []
    for rank, peak in enumerate(peaks, start=1):
        point, distance = field.nearest_seen(peak.x, peak.y, used)
        rows.append({
            "rank": rank, "x_m": peak.x, "y_m": peak.y, "value": peak.value, "edge": peak.edge,
            "z": (peak.value - median) / spread if spread else None,
            "sensor": point["nr"] if point else None,
            "sensor_name": point["name"] if point else None,
            "sensor_distance": distance,
            "device": devices.get(point["nr"]) if point else None,
        })
    meta = frame["meta"]
    result = {
        "config": asdict(config),
        "config_hash": context.hash,
        "algo_version": ALGO_VERSION,
        "frame": {"from": meta["from"], "to": meta["to"], "runs": meta["available_count"], "unit": meta["value_unit"]},
        "spacing": field.spacing,
        "notes": {**field.notes, "median": median, "spread": spread},
        "peaks": rows,
        "points": used,
        "devices": devices,
    }
    return result, field


def level_of(values):
    """(median, robust spread = 1.4826 · MAD) of a frame's values - the
    maxima's z is measured in it. Spread 0 (all alike): (median, None)."""
    if not values:
        return None, None
    ordered = sorted(values)
    median = _median(ordered)
    spread = 1.4826 * _median(sorted(abs(v - median) for v in ordered))
    return median, spread or None


def _median(ordered):
    n = len(ordered)
    return ordered[n // 2] if n % 2 else (ordered[n // 2 - 1] + ordered[n // 2]) / 2


def sensor_devices(builder, at):
    """{sensor: device pk} of the newest run of every device up to `at`."""
    rows = builder.window(at, 1)
    out = {}
    for run in builder.runs(rows):
        for sensor in run.values:
            out.setdefault(sensor, run.device)
    return out


def reference_peaks(location, db_name, plan, at, queryset, account=None, config=REFERENCE):
    """The maxima of `plan` at `at` under `config` (peaks_at's result)."""
    return peaks_at(plan_context(location, db_name, plan, queryset, account, config), at)[0]


# -- tracks ---------------------------------------------------------------------------------

#: A track ends when it found no maximum in this many snapshots in a row.
TRACK_GAP = 3


def open_tracks(previous):
    """{track: (x, y)} of the tracks still open: their last position in the
    previous snapshots `previous` (peaks lists, newest first, at most
    TRACK_GAP of them)."""
    found = {}
    for peaks in previous[:TRACK_GAP]:
        for peak in peaks:
            track = peak.get("track")
            if track is not None and track not in found:
                found[track] = (peak["x_m"], peak["y_m"])
    return found


def assign_tracks(peaks, previous, field, counter):
    """Sets "track" on every peak of `peaks` (highest first) and returns the
    new counter: a peak continues the nearest open track (open_tracks) not
    taken yet that is at most a point spacing away and that it sees along
    a line inside the heat limitations (Field.sees) - else it starts track
    counter + 1."""
    tracks = open_tracks(previous)
    taken = set()
    for peak in peaks:
        best, distance = None, field.spacing
        for track, (x, y) in tracks.items():
            if track in taken:
                continue
            d = math.hypot(peak["x_m"] - x, peak["y_m"] - y)
            if (d < distance or (best is None and d <= distance)) and field.sees((x, y), (peak["x_m"], peak["y_m"])):
                best, distance = track, d
        if best is None:
            counter += 1
            best = counter
        taken.add(best)
        peak["track"] = best
    return counter
