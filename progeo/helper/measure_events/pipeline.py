"""detect(): grid -> daily cycle out -> candidates -> groups -> features -> scores for one device.
add_climate(): the climate features of detected events (a step after detect, the scan reads the
outdoor climate only around the events). scan_windows() / detect_windowed(): a history month
by month, so the memory of a scan stays bounded."""

import warnings
from dataclasses import dataclass, field
from datetime import datetime, timedelta

import numpy as np

from .candidates import (
    EdgeTable,
    Group,
    daily_recurrence,
    edge_steps,
    find_edges,
    find_spikes,
    group_edges,
    recruit_members,
)
from .climate import climate_features, dew_point, on_grid
from .diurnal import deseasonalise
from .features import event_features
from .funnel import FUNNEL_KEYS
from .grid import LazyGrid, floor_to_step, noise_scale, resample
from .link import Linkage
from .params import DEFAULT_PARAMS
from .quality import Quality, corrupt_groups, quality_features, raw_quality, rise_cover
from .scoring import score


@dataclass
class DetectedEvent:
    onset_at: datetime
    peak_at: datetime
    end_at: datetime | None
    pair_indices: list[int]  # 0-based pair indices of the affected sensors
    features: dict
    scores: dict[str, float]
    predicted: str
    magnitude: float
    complete: bool
    # The pairs that founded the event (their own edge or spike) - the others of pair_indices were
    # recruited (recruit_members); empty where not known (a region marked by hand).
    founder_pairs: list[int] = field(default_factory=list)


# Features describing which sensors an event covers: taken from all members, recruited ones included.
SCOPE_KEYS = ("n_sensors", "sensor_fraction", "onset_spread_h", "spatial_spread", "rise_height_sum", "saturated",
              *FUNNEL_KEYS)


def _cell_time(times, cell):
    """Naive datetime of a grid cell; None for a missing (NaN/None) cell."""
    if cell is None or (isinstance(cell, float) and np.isnan(cell)):
        return None
    return times[int(cell)].astype("datetime64[us]").item()


def _rain_cells(times, rain_starts, step_min):
    """Grid cell of every rain start; negative for rain before the first cell (still counts for rain_48h)."""
    if not len(times) or not rain_starts:
        return np.zeros(0, dtype=np.int64)
    starts = np.asarray(rain_starts, dtype="datetime64[m]")
    return ((starts - times[0]) // np.timedelta64(int(step_min), "m")).astype(np.int64)


def _high_enough(features, params, kind):
    """The height measured for the features clears the edge threshold (median over the sensors);
    an edge event also the daily swing taken out at its onset (c_daily * daily_amplitude)."""
    if not (features["rise_height"] >= params["min_height"] and features["rise_snr"] >= params["k_noise"]):
        return False
    return kind == "spike" or features["rise_height"] > params["c_daily"] * features["daily_amplitude"]


# rules-5: the classes a sensor below the noise floor can never found
EVENT_CLASSES = ("leak", "step", "overlay")


def _no_event_class(scores):
    """`scores` of an event that cannot be a leak, step or overlay (mostly in the background
    noise): those three 0, none = 1 - the largest of box, spike and corrupt, as in scoring.score."""
    out = {**scores, **dict.fromkeys(EVENT_CLASSES, 0.0)}
    out["none"] = 1 - max(out["box"], out["spike"], out.get("corrupt", 0.0))
    return out


def _quality_of(ts, ep, wp, raw, params, floor, pairs=None):
    """The corrupt-data flags (quality.raw_quality) of the rows on the cells of `raw`."""
    if not len(raw.times):
        return None
    return raw_quality(ts, ep, wp, raw.times[0], len(raw.times), params, floor, pairs)


def _covered(events, sensors, start, end, step):
    """Whether `events` already account for flags of `sensors` from `start` to `end`: a corrupt
    event holding one of them and overlapping, or another event founded by one of them (not a
    recruit - a wide disturbance must not swallow a fault) whose rise (onset to peak +
    edge_cells) the flags start in - a leak pinned at the ceiling after its rise is that leak,
    not a second, corrupt event."""
    for event in events:
        if event.predicted == "corrupt":
            last = event.end_at or event.peak_at
            if set(event.pair_indices) & set(sensors) and event.onset_at <= end and last + step >= start:
                return True
        elif (set(event.founder_pairs or event.pair_indices) & set(sensors)
              and event.onset_at <= start <= event.peak_at + step):
            return True
    return False


def _split_corrupt(group, features, quality, params):
    """The founders of `group` whose rise (own onset .. the peak) is flagged for at least
    corrupt_sensor_share of its cells - they are split off the event (their flags make corrupt
    events of their own, _corrupt_events). [] when none or all of them are."""
    peak = features.get("peak_cell")
    if quality is None or len(group.sensors) < 2 or not isinstance(peak, (int, np.integer)):
        return []
    cover = rise_cover(quality, group.sensors, group.cells, peak)
    bad = cover >= float(params["corrupt_sensor_share"])
    if not bad.any() or bad.all():
        return []
    return [int(s) for s, flagged in zip(group.sensors, bad, strict=True) if flagged]


def _corrupt_events(grid, ep_grid, wp_grid, raw, quality, noise, params, rain_cells, positions, found, clip=0):
    """rules-6: the corrupt events that need no edge - runs of flagged cells (quality.corrupt_groups,
    runs going on at cell `clip` starting there) not already accounted for by `found` (_covered).
    Onset: the first flagged cell, end: the last one; the features as an edge group with its
    onset there, the corrupt ones over the whole run; kept only if they score corrupt highest.
    Whole groups: no noise floor, no recruits."""
    step = timedelta(minutes=int(params["step_min"]) * int(params["edge_cells"]))
    events = []
    last_cell = len(grid.times) - 1
    for run in corrupt_groups(quality, params, clip):
        group = run.group
        start, end = _cell_time(grid.times, group.onset), _cell_time(grid.times, run.end)
        if _covered(found, group.sensors, start, end, step):
            continue
        features = event_features(grid, ep_grid, wp_grid, group, noise, params, rain_cells, positions,
                                  raw=raw, quality=quality)
        duration = run.end - group.onset
        peak = features["peak_cell"]
        if not (isinstance(peak, (int, np.integer)) and group.onset <= peak <= run.end):
            peak = group.onset
        complete = run.end < last_cell  # the run ended inside the window
        features.update(
            end_cell=int(run.end), peak_cell=int(peak), duration_cells=int(duration),
            duration_h=duration * params["step_min"] / 60, returned=bool(complete), complete=bool(complete),
        )
        features.update(quality_features(quality, group.sensors, group.cells, run.end, run.end))
        scores = score(features, group.kind, params)
        if max(scores, key=scores.get) != "corrupt":
            continue
        events.append(DetectedEvent(
            onset_at=start,
            peak_at=_cell_time(grid.times, peak),
            end_at=end,
            pair_indices=[int(s) for s in group.sensors],
            features=features,
            scores=scores,
            predicted="corrupt",
            magnitude=features["rise_height_sum"],
            complete=bool(complete),
            founder_pairs=[int(s) for s in group.sensors],
        ))
    return events


def _reaching(raw, group, sensors, cells, features, floor, params):
    """The `sensors` (with their onset `cells`) whose level as measured (raw: D with the daily
    swing) reaches the noise floor within the event: the highest cell median from the sensor's
    onset to the event's end (returned) or window_after_cells after the onset."""
    end = features.get("end_cell")
    if isinstance(end, (int, np.integer)) or (isinstance(end, float) and np.isfinite(end)):
        stop = int(end)
    else:
        stop = int(group.onset) + int(params["window_after_cells"])
    out = []
    for s, cell in zip(sensors, cells, strict=True):
        column = raw.med[int(cell):max(stop, int(cell)) + 1, s]
        if len(column) and np.isfinite(column).any() and float(np.nanmax(column)) >= floor[s]:
            out.append(int(s))
    return out


def _as_values(values):
    """float32 stays float32 (store.load_device_series), anything else becomes float64."""
    values = np.asarray(values)
    return values if values.dtype == np.float32 else values.astype(np.float64)


def d_grid(ts, ep, wp, params: dict | None = None):
    """The grid of D = |WP - EP| as detect() and add_climate() compute it - computed once by a
    caller passing it to both (scan.scan_device)."""
    params = dict(DEFAULT_PARAMS, **(params or {}))
    return resample(ts, np.abs(_as_values(wp) - _as_values(ep)), params["step_min"], params["gap_hours"])


def prepare(ts, ep, wp, params: dict | None = None, noise_floor: float | np.ndarray | None = None,
            pairs: int | None = None, grid=None) -> tuple:
    """(grid, quality) of the rows as detect() computes them with these arguments - d_grid (the
    one given, if any) and the corrupt-data flags (quality.raw_quality), about half of
    detect()'s time. A caller may compute them ahead (the scan: in the threads reading and
    preparing the next windows) and pass both."""
    params = dict(DEFAULT_PARAMS, **(params or {}))
    if noise_floor is not None:
        params["noise_floor"] = noise_floor
    grid = d_grid(ts, ep, wp, params) if grid is None else grid
    floor = np.broadcast_to(np.asarray(params["noise_floor"], dtype=np.float64), (grid.med.shape[1],))
    return grid, _quality_of(ts, _as_values(ep), _as_values(wp), grid, params, floor, pairs)



def _climate_on_grid(grid, ts, params, temp, rh, climate_ts, dew, device_climate):
    """(outdoor dew, device dew) on the cells of `grid` (None: no such source)."""
    outdoor_dew = device_dew = None
    if len(grid.times):
        # On the cells of the D grid, wherever the climate's own timestamps lie.
        if dew is None and temp is not None and rh is not None:
            dew = dew_point(temp, rh)
        if dew is not None:
            outdoor_dew = on_grid(ts if climate_ts is None else climate_ts, dew, grid.times[0],
                                  len(grid.times), params["step_min"])
        if device_climate is not None:
            device_dew = on_grid(*device_climate, grid.times[0], len(grid.times), params["step_min"])
    return outdoor_dew, device_dew


def _climate_into(events, grid, params, outdoor_dew, device_dew):
    """The climate features (climate.CLIMATE_KEYS) of `events` on the D grid `grid` (as measured)."""
    if not len(grid.times):
        return
    step = np.timedelta64(int(params["step_min"]), "m")
    for event in events:
        onset = int((np.datetime64(event.onset_at, "m") - grid.times[0]) // step)
        if not 0 <= onset < len(grid.times):
            continue
        span_end = onset + int(event.features["duration_cells"])
        event.features.update(climate_features(grid.med, outdoor_dew, onset, span_end, params, device_dew))


def add_climate(
    events: list[DetectedEvent],
    ts: np.ndarray,
    ep: np.ndarray,
    wp: np.ndarray,
    params: dict | None = None,
    temp: np.ndarray | None = None,
    rh: np.ndarray | None = None,
    climate_ts: np.ndarray | None = None,
    dew: np.ndarray | None = None,
    device_climate: tuple[np.ndarray, np.ndarray] | None = None,
    grid=None,
) -> list[DetectedEvent]:
    """Set the climate features of `events` (found by detect() on the same ts/ep/wp) in place,
    from the climate arguments of detect() - the same values detect() would have given them
    with those arguments. The scores do not use them. grid: d_grid(ts, ep, wp, params) if the
    caller has it. Returns `events`."""
    params = dict(DEFAULT_PARAMS, **(params or {}))
    if events:
        grid = d_grid(ts, ep, wp, params) if grid is None else grid
        _climate_into(events, grid, params,
                      *_climate_on_grid(grid, ts, params, temp, rh, climate_ts, dew, device_climate))
    return events


def _top(scores):
    """The class scoring highest (the first of equal ones)."""
    return max(scores, key=scores.get)


def _subgroup(group, sensors):
    """`group` reduced to `sensors` (a non-empty part of its sensors), each with its own onset cell."""
    cells = dict(zip(group.sensors, group.cells, strict=True))
    return Group(min(cells[s] for s in sensors), sensors, group.kind, [cells[s] for s in sensors])


def _clip_cell(times, clip_from, step):
    """The cell of `clip_from` on the grid `times` (0: none, or before the first cell)."""
    if clip_from is None or not len(times):
        return 0
    return max(int((floor_to_step(np.datetime64(clip_from, "m"), step) - times[0])
                   // np.timedelta64(int(step), "m")), 0)


@dataclass
class _Scene:
    """What detect() measures every group of one device against: the grids, the noise, the
    candidates and the place linkage - shared by all groups of the call."""

    grid: object  # D without the daily cycle (deseasonalise)
    raw: object  # D as measured
    ep_grid: LazyGrid
    wp_grid: LazyGrid
    noise: np.ndarray
    params: dict
    rain_cells: np.ndarray | None
    positions: np.ndarray | None
    quality: Quality | None
    floor: np.ndarray
    steps: object  # candidates.edge_steps, for recruit_members
    linkage: Linkage | None
    recurring: dict  # kind -> (candidates, EdgeTable) for daily_recurrence
    memo: dict = field(default_factory=dict)  # what consecutive calls of the same onset share (event_features)

    def features(self, group):
        return event_features(self.grid, self.ep_grid, self.wp_grid, group, self.noise, self.params,
                              self.rain_cells, self.positions, raw=self.raw, quality=self.quality, memo=self.memo)

    def recurrence(self, group):
        candidates, table = self.recurring[group.kind]
        return daily_recurrence(group, candidates, self.params, table)

    def reaching(self, group, sensors, cells, features):
        return _reaching(self.raw, group, sensors, cells, features, self.floor, self.params)

    def too_few_spikes(self, kind, founders):
        return kind == "spike" and len(founders) < self.params["spike_min_sensors"]


def _founded(scene, group):
    """(group, features, corrupt) of an edge or spike group high enough to be an event - its
    founders made of corrupt data split off (corrupt: those sensors, [] when none); None:
    dropped."""
    params = scene.params
    if scene.too_few_spikes(group.kind, group.sensors):
        return None  # a spike on one or two sensors only: not kept (rules-5)
    features = scene.features(group)
    if not _high_enough(features, params, group.kind):
        return None  # tiny against the baseline (or the daily swing): ratio features would be meaningless
    corrupt = _split_corrupt(group, features, scene.quality, params)
    if corrupt:
        # rules-6: founders made of corrupt data leave the event, the rest is scored anew
        group = _subgroup(group, [s for s in group.sensors if s not in corrupt])
        if scene.too_few_spikes(group.kind, group.sensors):
            return None
        features = scene.features(group)
        if not _high_enough(features, params, group.kind):
            return None  # the corrupt sensors carried it
    return group, features, corrupt


def _trimmed_to_floor(scene, group, above):
    """(group, features, scores) of a leak, step or overlay without its sensors below the floor,
    scored anew - None unless that still is a leak, step or overlay (it may confirm one of those
    classes, never create it)."""
    trimmed = _subgroup(group, above)
    features = scene.features(trimmed)
    if not _high_enough(features, scene.params, trimmed.kind):
        return None
    features["daily_recurrence"] = scene.recurrence(trimmed)
    scores = score(features, trimmed.kind, scene.params)
    return (trimmed, features, scores) if _top(scores) in EVENT_CLASSES else None


@dataclass
class _Judged:
    """A group past the noise floor (_judged): its class decided, `disturbance` when it can be no
    leak, step or overlay."""

    group: Group
    features: dict
    scores: dict
    disturbance: bool


def _judged(scene, group, features):
    """rules-5: the class is decided on ALL founders first, the noise floor only then. None:
    dropped (noise, and no disturbance either)."""
    scores = score(features, group.kind, scene.params)
    above = scene.reaching(group, group.sensors, group.cells, features)
    if not above and _top(scores) in EVENT_CLASSES:
        return None  # a leak, step or overlay entirely below the floor: noise, and no disturbance either
    background = len(group.sensors) - len(above) > scene.params["floor_max_below_share"] * len(group.sensors)
    disturbance = _top(scores) not in EVENT_CLASSES or background
    if not disturbance and len(above) < len(group.sensors):
        # a leak, step or overlay: its sensors below the floor are left out and the rest scored anew
        trimmed = _trimmed_to_floor(scene, group, above)
        if trimmed is not None:
            group, features, scores = trimmed
        else:
            disturbance = True  # the survivors alone are no leak: the whole group as a disturbance
    if disturbance:
        if _top(scores) in EVENT_CLASSES:
            scores = _no_event_class(scores)  # mostly in the background noise: never leak/step/overlay
        if _top(scores) == "none" and not above:
            return None  # nothing but background noise
    return _Judged(group, features, scores, disturbance)


def _recruit(scene, judged, founders, corrupt):
    """Moderately rising sensors join only now and widen the event's scope (SCOPE_KEYS of
    judged.features); the shape features (and so the scores) stay those of the founding
    sensors - low-SNR members would blur them. Changes judged.group in place."""
    group, features = judged.group, judged.features
    if group.kind != "edge":
        return
    if len(recruit_members(scene.grid, scene.noise, [group], scene.params, scene.steps)[0].sensors) <= len(founders):
        return  # no sensor rising with it
    cells = dict(zip(group.sensors, group.cells, strict=True))
    # the sensors split off as corrupt never come back as recruits
    kept = {s for s in group.sensors if s not in corrupt}
    if scene.linkage is not None:  # rules-7: a recruit joins only when linked to the event
        kept &= set(founders) | set(scene.linkage.joining(founders, [s for s in group.sensors
                                                                     if s not in founders]))
    if not judged.disturbance:  # a recruit joins a leak, step or overlay only above the floor too
        joined = [s for s in group.sensors if s not in founders]
        kept &= set(founders) | set(scene.reaching(group, joined, [cells[s] for s in joined], features))
    group.sensors = [s for s in group.sensors if s in kept]
    group.cells = [cells[s] for s in group.sensors]
    if len(group.sensors) > len(founders):
        widened = scene.features(group)
        features.update({key: widened[key] for key in SCOPE_KEYS})


def _group_event(scene, group):
    """The event of one edge or spike group of detect() - None: dropped."""
    founded = _founded(scene, group)
    if founded is None:
        return None
    group, features, corrupt = founded
    features["daily_recurrence"] = scene.recurrence(group)
    judged = _judged(scene, group, features)
    if judged is None:
        return None
    founders = list(judged.group.sensors)
    _recruit(scene, judged, founders, corrupt)
    group, features, scores = judged.group, judged.features, judged.scores
    if _top(scores) == "spike" and len(founders) < scene.params["spike_min_sensors"]:
        return None  # recruits do not count: a spike needs that many founders
    linkage = scene.linkage
    features["lines_n"] = linkage.lines_of(group.sensors) if linkage is not None else float("nan")
    onset_at = _cell_time(scene.grid.times, group.onset)
    return DetectedEvent(
        onset_at=onset_at,
        peak_at=_cell_time(scene.grid.times, features["peak_cell"]) or onset_at,
        end_at=_cell_time(scene.grid.times, features["end_cell"]),
        pair_indices=[int(s) for s in group.sensors],
        features=features,
        scores=scores,
        predicted=_top(scores),
        magnitude=features["rise_height_sum"],
        complete=bool(features["complete"]),
        founder_pairs=[int(s) for s in founders],
    )


def detect(
    ts: np.ndarray,
    ep: np.ndarray,
    wp: np.ndarray,
    params: dict | None = None,
    rain_starts: list[datetime] | None = None,
    positions: np.ndarray | None = None,
    temp: np.ndarray | None = None,
    rh: np.ndarray | None = None,
    climate_ts: np.ndarray | None = None,
    dew: np.ndarray | None = None,
    device_climate: tuple[np.ndarray, np.ndarray] | None = None,
    noise_floor: float | np.ndarray | None = None,
    quality: Quality | None = None,
    pairs: int | None = None,
    clip_from: datetime | None = None,
    lines: np.ndarray | None = None,
    grid=None,
) -> list[DetectedEvent]:
    """Events of one device. ts: N timestamps, ep/wp: N x S raw values (without disturbance profile).

    rain_starts: naive datetimes of rain event starts (None = unknown); positions: S x 2 (NaN where unknown).
    temp/rh: outdoor temperatures (°C) and relative humidities (%) at `climate_ts` (None: the rows of
    `ts`), NaN where missing (implausible values count as missing, climate.plausible); dew: the dew
    points at `climate_ts` (None: from temp/rh, climate.dew_point) - the main climate source.
    device_climate: (timestamps, dew points) of the device's own climate sensor, the second source.
    The climate features (climate.CLIMATE_KEYS) of a source missing are NaN; diurnal_strength needs
    none. Hourly values fill the half-hour cells between them (climate.on_grid). The same as
    detect() without climate followed by add_climate().

    rules-4: the daily cycle of every sensor is taken out of D first (diurnal.deseasonalise);
    edges, spikes and the shape features are found on that series, with its own noise; an edge
    clears max(k_noise * noise, min_height, c_daily * the daily swing taken out). daily_recurrence
    (candidates.daily_recurrence) and scoring.daily_score push daily disturbances to "none".
    Groups whose measured height (median over the sensors) is below those thresholds are dropped;
    the surviving edge groups then take in the sensors that rise moderately at the same time
    (recruit_members): they count for the scope (SCOPE_KEYS, magnitude, pair_indices), not for the
    shape features and scores. Datetimes in the result are naive and in the time zone of `ts`,
    sorted by onset.

    rules-5: noise_floor (a number or one per sensor; None: params["noise_floor"], the floor at
    the default pulldown of 100 kOhm - params.floor_for_pulldown) - |WP - EP| below it is the
    background noise / the accuracy limit of the measurement. The class is decided on all
    founders first. A box, spike or none stays whole, sensors below the floor included (a
    disturbance); a none none of whose sensors reaches the floor is dropped, and so is a leak,
    step or overlay none of whose founders reaches it (no disturbance either). A leak, step or
    overlay loses its sensors below the floor (_reaching: the highest cell median from the
    sensor's onset to the return, else window_after_cells) and is scored anew on the rest -
    which may confirm such a class, never create one: falling to box, spike or none, or with
    more than floor_max_below_share of the founders below the floor, the whole group is kept as
    a disturbance with leak, step and overlay set to 0 (_no_event_class). Recruits join a leak,
    step or overlay only above the floor. Spikes - found as such or predicted - need
    spike_min_sensors founders at once; fewer are dropped.

    rules-6: corrupt data (quality.py) - the raw rows are checked for frozen values, jumps to 0
    or to the top and back, impossible values, identical pairs on many sensors and wrong row
    lengths (quality.raw_quality; `quality`: those flags computed already, on the cells of this
    grid; pairs: the device's declared number of pairs, sensor_count). Every event gets the
    corrupt features (weighted per sensor, quality.quality_features) and the corrupt score from
    the flags covering its rise (scoring.corrupt_score). Founders whose own rise is mostly
    flagged (corrupt_sensor_share) are split off and the rest scored anew - like the noise-floor
    trim, a leak keeps its class without them; the rest too low: dropped. An event all of whose
    founders are flagged scores corrupt and counts as a disturbance for the noise floor (kept
    whole). Runs of flagged cells that no event accounts for become corrupt events of their own
    (quality.corrupt_groups, _corrupt_events); clip_from: such runs going on at that time start
    there (the scan window's core, scan_windows - join_corrupt joins the parts).

    rules-7: lines - the measuring line (MPLE) of every pair, -1 where unknown. An edge group
    splits into the parts linked by their place - the same line, or near each other on the plan
    (link.py) - and recruits join only when linked; feature lines_n: the lines the event covers.

    grid: d_grid(ts, ep, wp, params) if the caller has it already (it passes it to add_climate
    too). The EP and WP grids are computed only at the cells the features look at (LazyGrid).
    """
    params = dict(DEFAULT_PARAMS, **(params or {}))
    if noise_floor is not None:
        params["noise_floor"] = noise_floor
    step, gap = params["step_min"], params["gap_hours"]
    ep, wp = _as_values(ep), _as_values(wp)
    raw = resample(ts, np.abs(wp - ep), step, gap) if grid is None else grid
    floor = np.broadcast_to(np.asarray(params["noise_floor"], dtype=np.float64), (raw.med.shape[1],))
    ep_grid, wp_grid = LazyGrid(ts, ep, step, gap), LazyGrid(ts, wp, step, gap)
    if quality is None:
        quality = _quality_of(ts, ep, wp, raw, params, floor, pairs)
    grid = deseasonalise(raw, noise_scale(raw.med), params)
    noise = noise_scale(grid.med)
    steps = edge_steps(grid, params)
    edges = [edge for edge in find_edges(grid, noise, params, steps) if edge.direction > 0]
    spikes = find_spikes(grid, noise, params)
    groups = group_edges(edges, params) + group_edges(spikes, params, kind="spike")
    linkage = Linkage.of(positions, lines, params, grid.med.shape[1])
    if linkage is not None:
        # rules-7: rising at the same time is not enough - an edge group splits into its linked parts
        groups = [part for group in groups
                  for part in (linkage.split(group, params) if group.kind == "edge" else [group])]
    rain_cells = None if rain_starts is None else _rain_cells(grid.times, rain_starts, step)

    scene = _Scene(
        grid=grid, raw=raw, ep_grid=ep_grid, wp_grid=wp_grid, noise=noise, params=params,
        rain_cells=rain_cells, positions=positions, quality=quality, floor=floor, steps=steps, linkage=linkage,
        # daily_recurrence's candidates of each kind
        recurring={"edge": (edges, EdgeTable.of(edges)), "spike": (spikes, EdgeTable.of(spikes))},
    )
    events = []
    for group in groups:
        event = _group_event(scene, group)
        if event is not None:
            events.append(event)
    if quality is not None:
        clip = _clip_cell(grid.times, clip_from, step)
        events += _corrupt_events(grid, ep_grid, wp_grid, raw, quality, noise, params, rain_cells, positions,
                                  events, clip)
    events.sort(key=lambda event: (event.onset_at, event.pair_indices))
    if temp is not None or dew is not None or device_climate is not None:
        _climate_into(events, raw, params, *_climate_on_grid(raw, ts, params, temp, rh, climate_ts, dew, device_climate))
    return events


def sensor_evidence(ts, ep, wp, onset_at, pair_indices, params: dict | None = None) -> list[dict]:
    """Why each pair of `pair_indices` belongs to an event with onset `onset_at`,
    as detect() sees it: on D without the daily cycle (deseasonalise) its noise
    (noise_scale), its rise (median of the edge_cells cells from the onset's cell
    on minus the median of the edge_cells before) and the thresholds - a
    founder's max(k_noise * noise, min_height, c_daily * the daily swing taken
    out at the onset), a recruit's max(k_member * noise, min_height). For the
    reviewer (staff detail): the detector looked at each sensor's own onset, here
    the event's is taken. {"rise", "noise", "founder_threshold",
    "recruit_threshold"} per pair, NaN where it cannot be computed."""
    p = dict(DEFAULT_PARAMS, **(params or {}))
    step, e = p["step_min"], int(p["edge_cells"])
    nan = float("nan")
    empty = {"rise": nan, "noise": nan, "founder_threshold": nan, "recruit_threshold": nan}
    if len(ts) == 0:
        return [dict(empty) for _ in pair_indices]
    raw = d_grid(ts, ep, wp, p)
    grid = deseasonalise(raw, noise_scale(raw.med), p)
    noise = noise_scale(grid.med)
    cell = int((floor_to_step(onset_at, step) - grid.times[0]) // np.timedelta64(step, "m"))
    out = []
    for pair in pair_indices:
        if not (0 <= pair < grid.med.shape[1] and 0 <= cell < len(grid.times)):
            out.append(dict(empty))
            continue
        column = grid.med[:, pair].astype(np.float64)
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", RuntimeWarning)  # cells without data
            rise = float(np.nanmedian(column[cell:cell + e]) - np.nanmedian(column[max(cell - e, 0):cell]))
        daily = float(grid.daily_amp[cell, pair]) if grid.daily_amp is not None else 0.0
        sensor_noise = float(noise[pair])
        out.append({
            "rise": rise,
            "noise": sensor_noise,
            "founder_threshold": max(p["k_noise"] * sensor_noise, p["min_height"], p["c_daily"] * daily),
            "recruit_threshold": max(p["k_member"] * sensor_noise, p["min_height"]),
        })
    return out


def region_event(
    ts: np.ndarray,
    ep: np.ndarray,
    wp: np.ndarray,
    start: datetime,
    end: datetime,
    pair_indices: list[int],
    params: dict | None = None,
    rain_starts: list[datetime] | None = None,
    positions: np.ndarray | None = None,
    temp: np.ndarray | None = None,
    rh: np.ndarray | None = None,
    climate_ts: np.ndarray | None = None,
    dew: np.ndarray | None = None,
    device_climate: tuple[np.ndarray, np.ndarray] | None = None,
) -> DetectedEvent:
    """The event of a region a reviewer marked by hand (store.create_manual_event): onset
    `start`, end `end`, exactly the sensors `pair_indices` (0-based) - its features
    (features.event_features) and scores (scoring.score) as one edge group with its onset at
    `start` on every sensor, on D without the daily cycle like detect(). ts/ep/wp: the rows from
    the lead before `start` (baseline, daily profile, noise) on; rows after `end` are left out,
    so the peak and the return are searched inside the region only. No threshold, no noise
    floor, no recruits - the reviewer chose the region; predicted is the class scoring highest,
    complete as features.event_features has it. Features that cannot be computed are NaN
    (daily_recurrence always: the region has no edge of its own to compare). The climate
    arguments as in detect(). ValueError: no rows in [start, end]."""
    params = dict(DEFAULT_PARAMS, **(params or {}))
    step, gap = params["step_min"], params["gap_hours"]
    ts = np.asarray(ts).astype("datetime64[us]")
    keep = ts <= np.datetime64(end, "us")
    ts, ep, wp = ts[keep], _as_values(ep)[keep], _as_values(wp)[keep]
    if not (ts >= np.datetime64(start, "us")).any():
        raise ValueError("no measurements in the region")
    sensors = [int(s) for s in pair_indices]
    width = max(sensors) + 1
    if ep.shape[1] < width:  # a pair the device has but did not measure in these rows: NaN
        ep, wp = (np.concatenate((values, np.full((len(values), width - values.shape[1]), np.nan, values.dtype)),
                                 axis=1) for values in (ep, wp))
    raw = resample(ts, np.abs(wp - ep), step, gap)
    ep_grid, wp_grid = resample(ts, ep, step, gap), resample(ts, wp, step, gap)
    grid = deseasonalise(raw, noise_scale(raw.med), params)
    noise = noise_scale(grid.med)
    onset = int((floor_to_step(np.datetime64(start, "m"), step) - grid.times[0]) // np.timedelta64(int(step), "m"))
    onset = min(max(onset, 0), len(grid.times) - 1)
    group = Group(onset, sensors, "edge", [onset] * len(sensors))
    rain_cells = None if rain_starts is None else _rain_cells(grid.times, rain_starts, step)
    quality = _quality_of(ts, ep, wp, raw, params, params["noise_floor"])
    features = event_features(grid, ep_grid, wp_grid, group, noise, params, rain_cells, positions, raw=raw,
                              quality=quality)
    # rules-6: the corrupt features of the whole region the reviewer marked
    last = len(grid.times) - 1
    features.update(quality_features(quality, sensors, [onset] * len(sensors), last, last))
    scores = score(features, group.kind, params)
    peak_at = _cell_time(grid.times, features["peak_cell"])
    event = DetectedEvent(
        onset_at=start,
        peak_at=min(max(peak_at, start), end) if peak_at is not None else start,
        end_at=end,
        pair_indices=sensors,
        features=features,
        scores=scores,
        predicted=max(scores, key=scores.get),
        magnitude=features["rise_height_sum"],
        complete=bool(features["complete"]),
    )
    if temp is not None or dew is not None or device_climate is not None:
        _climate_into([event], raw, params, *_climate_on_grid(raw, ts, params, temp, rh, climate_ts, dew, device_climate))
    return event


# ---------------------------------------------------------------------------- windows

@dataclass
class ScanWindow:
    """One calendar month of a history: the events with their onset in [core_from, core_to) are
    taken from detect() over the rows in [load_from, load_to] - with params also those up to
    group_cells cells across the core's edges (holds), so an event right at a month boundary is
    not lost when only one of the two windows finds it; dedupe() keeps one if both do."""

    core_from: datetime
    core_to: datetime
    load_from: datetime
    load_to: datetime

    def holds(self, at: datetime, params: dict | None = None) -> bool:
        margin = timedelta(0)
        if params is not None:
            margin = timedelta(minutes=params["group_cells"] * params["step_min"])
        return self.core_from - margin <= at < self.core_to + margin


def _month_start(at: datetime) -> datetime:
    return datetime(at.year, at.month, 1)


def _next_month(at: datetime) -> datetime:
    return datetime(at.year + at.month // 12, at.month % 12 + 1, 1)


def scan_windows(first: datetime, last: datetime, params: dict | None = None) -> list[ScanWindow]:
    """The calendar months holding [first, last] (the events' period), each read from
    chunk_lead_days before the month (the baseline, the daily profile) to chunk_post_days after
    it (the return within window_after_cells, the daily profile of those days). The windows
    depend on the months only, not on where a scan starts or ends: an incremental scan reads the
    same rows for a month as a full one and finds the same events there."""
    params = dict(DEFAULT_PARAMS, **(params or {}))
    lead, post = timedelta(days=params["chunk_lead_days"]), timedelta(days=params["chunk_post_days"])
    windows = []
    month = _month_start(first)
    while month <= last:
        following = _next_month(month)
        windows.append(ScanWindow(month, following, month - lead, following + post))
        month = following
    return windows


def dedupe(kept: list[DetectedEvent], found: list[DetectedEvent], params: dict | None = None) -> list[DetectedEvent]:
    """`found` without the events already in `kept` (from the previous window): one whose onset
    lies within group_cells cells of a kept one sharing at least match_overlap of the sensors
    (of the smaller event) - the same event, seen from both sides of a window boundary."""
    params = dict(DEFAULT_PARAMS, **(params or {}))
    reach = timedelta(minutes=params["group_cells"] * params["step_min"])
    if found:
        earliest = min(event.onset_at for event in found) - reach
        kept = [other for other in kept if other.onset_at >= earliest]
    out = []
    for event in found:
        sensors = set(event.pair_indices)
        twin = any(
            abs(other.onset_at - event.onset_at) <= reach
            and len(sensors & set(other.pair_indices)) >= params["match_overlap"] * min(len(sensors), len(other.pair_indices))
            for other in kept
        )
        if not twin:
            out.append(event)
    return out


def join_corrupt(kept: list[DetectedEvent], found: list[DetectedEvent], params: dict | None = None) -> list[DetectedEvent]:
    """`found` without its corrupt events that continue one of `kept` (the previous window's):
    sharing at least match_overlap of the sensors (of the smaller event) and starting no later
    than group_cells after its end - that kept event takes them in (end, sensors, duration).
    A long fault is reported by every window it reaches into (detect clip_from), joined here."""
    params = dict(DEFAULT_PARAMS, **(params or {}))
    reach = timedelta(minutes=params["group_cells"] * params["step_min"])
    out = []
    for event in found:
        twin = None
        if event.predicted == "corrupt":
            sensors = set(event.pair_indices)
            for other in kept:
                end = other.end_at or other.peak_at
                if other.predicted == "corrupt" and other.onset_at <= event.onset_at <= end + reach \
                        and len(sensors & set(other.pair_indices)) >= params["match_overlap"] * min(
                            len(sensors), len(other.pair_indices)):
                    twin = other
                    break
        if twin is None:
            out.append(event)
            continue
        twin.end_at = max(twin.end_at or twin.peak_at, event.end_at or event.peak_at)
        twin.pair_indices = sorted(set(twin.pair_indices) | set(event.pair_indices))
        twin.founder_pairs = sorted(set(twin.founder_pairs) | set(event.founder_pairs))
        twin.complete = bool(event.complete)
        hours = (twin.end_at - twin.onset_at).total_seconds() / 3600
        twin.features.update(duration_h=hours, duration_cells=round(hours * 60 / params["step_min"]),
                             complete=twin.complete, returned=twin.complete,
                             n_sensors=float(len(twin.pair_indices)))
    return out


def detect_windowed(ts: np.ndarray, ep: np.ndarray, wp: np.ndarray, params: dict | None = None,
                    start: datetime | None = None, end: datetime | None = None, **kwargs) -> list[DetectedEvent]:
    """detect() month by month (scan_windows) - what the scan does reading each window from the
    database (scan.py) - for the events with their onset in [start, end] (None: open). kwargs
    go to detect()."""
    ts = np.asarray(ts).astype("datetime64[us]")
    inside = np.ones(len(ts), dtype=bool)
    if start is not None:
        inside &= ts >= np.datetime64(start, "us")
    if end is not None:
        inside &= ts <= np.datetime64(end, "us")
    if not inside.any():
        return []
    period = ts[inside]
    params = dict(DEFAULT_PARAMS, **(params or {}))
    events = []
    for window in scan_windows(period[0].item(), period[-1].item(), params):
        rows = (ts >= np.datetime64(window.load_from, "us")) & (ts <= np.datetime64(window.load_to, "us"))
        clip = window.core_from if start is None else max(window.core_from, start)
        found = [event for event in detect(ts[rows], np.asarray(ep)[rows], np.asarray(wp)[rows], params,
                                           clip_from=clip, **kwargs)
                 if window.holds(event.onset_at, params)
                 and (start is None or event.onset_at >= start) and (end is None or event.onset_at <= end)]
        events += dedupe(events, join_corrupt(events, found, params), params)
    events.sort(key=lambda event: (event.onset_at, event.pair_indices))
    return events
