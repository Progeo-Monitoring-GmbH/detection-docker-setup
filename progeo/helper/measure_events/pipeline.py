"""detect(): grid -> candidates -> groups -> features -> scores for one device."""

from dataclasses import dataclass
from datetime import datetime

import numpy as np

from .candidates import edge_steps, find_edges, find_spikes, group_edges, recruit_members
from .climate import dew_point, on_grid
from .features import event_features
from .grid import noise_scale, resample
from .params import DEFAULT_PARAMS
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


# Features describing which sensors an event covers: taken from all members, recruited ones included.
SCOPE_KEYS = ("n_sensors", "sensor_fraction", "onset_spread_h", "spatial_spread", "rise_height_sum", "saturated")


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


def _high_enough(features, params):
    """The height measured for the features clears the edge threshold (median over the sensors)."""
    return features["rise_height"] >= params["min_height"] and features["rise_snr"] >= params["k_noise"]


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
) -> list[DetectedEvent]:
    """Events of one device. ts: N timestamps, ep/wp: N x S raw values (without disturbance profile).

    rain_starts: naive datetimes of rain event starts (None = unknown); positions: S x 2 (NaN where unknown).
    temp/rh: outdoor temperatures (°C) and relative humidities (%) at `climate_ts` (None: the rows of
    `ts`), NaN where missing (implausible values count as missing, climate.plausible); dew: the dew
    points at `climate_ts` (None: from temp/rh, climate.dew_point) - the main climate source.
    device_climate: (timestamps, dew points) of the device's own climate sensor, the second source.
    The climate features (climate.CLIMATE_KEYS) of a source missing are NaN; diurnal_strength needs
    none. Hourly values fill the half-hour cells between them (climate.on_grid).
    Groups whose measured height (median over the sensors) is below max(min_height, k_noise * noise) are dropped;
    the surviving edge groups then take in the sensors that rise moderately at the same time (recruit_members):
    they count for the scope (SCOPE_KEYS, magnitude, pair_indices), not for the shape features and scores.
    Datetimes in the result are naive and in the time zone of `ts`, sorted by onset.
    """
    params = dict(DEFAULT_PARAMS, **(params or {}))
    step, gap = params["step_min"], params["gap_hours"]
    ep = np.asarray(ep, dtype=np.float64)
    wp = np.asarray(wp, dtype=np.float64)
    grid = resample(ts, np.abs(wp - ep), step, gap)
    ep_grid, wp_grid = resample(ts, ep, step, gap), resample(ts, wp, step, gap)
    noise = noise_scale(grid.med)
    steps = edge_steps(grid, params)
    groups = group_edges(find_edges(grid, noise, params, steps), params)
    groups += group_edges(find_spikes(grid, noise, params), params, kind="spike")
    rain_cells = None if rain_starts is None else _rain_cells(grid.times, rain_starts, step)
    outdoor_dew = device_dew = None
    if len(grid.times):
        # On the cells of the D grid, wherever the climate's own timestamps lie.
        if dew is None and temp is not None and rh is not None:
            dew = dew_point(temp, rh)
        if dew is not None:
            outdoor_dew = on_grid(ts if climate_ts is None else climate_ts, dew, grid.times[0],
                                  len(grid.times), step)
        if device_climate is not None:
            device_dew = on_grid(*device_climate, grid.times[0], len(grid.times), step)

    events = []
    for group in groups:
        features = event_features(grid, ep_grid, wp_grid, group, noise, params, rain_cells, positions,
                                  outdoor_dew, device_dew)
        if not _high_enough(features, params):
            continue  # tiny against the baseline: ratio features would be meaningless
        # Moderately rising sensors join only now and widen the event's scope; the shape features
        # (and so the scores) stay those of the founding sensors - low-SNR members would blur them.
        founders = len(group.sensors)
        if group.kind == "edge" and len(recruit_members(grid, noise, [group], params, steps)[0].sensors) > founders:
            # Climate left out: only the SCOPE_KEYS are taken from the widened features.
            widened = event_features(grid, ep_grid, wp_grid, group, noise, params, rain_cells, positions)
            features.update({key: widened[key] for key in SCOPE_KEYS})
        scores = score(features, group.kind)
        onset_at = _cell_time(grid.times, group.onset)
        events.append(DetectedEvent(
            onset_at=onset_at,
            peak_at=_cell_time(grid.times, features["peak_cell"]) or onset_at,
            end_at=_cell_time(grid.times, features["end_cell"]),
            pair_indices=[int(s) for s in group.sensors],
            features=features,
            scores=scores,
            predicted=max(scores, key=scores.get),
            magnitude=features["rise_height_sum"],
            complete=bool(features["complete"]),
        ))
    events.sort(key=lambda event: (event.onset_at, event.pair_indices))
    return events
