"""Export of the training data: one fixed window per reviewed event
(windows.npz) and the ratings and features of the events (labels.csv).

For the consumer:
- x (windows, 3, cells): EP, WP, D normalised by baseline and noise; cells
  without data are NaN. `mask` is authoritative for which cells hold data -
  fill or drop the NaN cells by it, never feed them to a model as they are.
- climate (events, 4, cells), channels window.CLIMATE_CHANNELS: outdoor
  temperature (°C), outdoor relative humidity (%), outdoor dew point (°C) at
  the location (Open-Meteo as stored, store.load_climate - the main source;
  hourly values fill the half-hour cells) and the dew point of the device's
  own sensor (°C, store.load_device_climate - the second source) in the same
  cells, raw (not normalised), one row per event like `mean`; NaN where a
  cell holds no plausible value (a location without coordinates or not
  scanned since: no outdoor values; the leak controllers have no climate
  sensor: no device dew point).
- The label features (retain_1d/3d/5d, fall_sharpness, max_step_frac,
  roughness, ...) are ratios to the rise height and unbounded: a small rise
  makes them large. Clip or robust-scale them before training. The climate
  features (dew_point_mean, dew_point_range_24h, dew_corr from the outdoor
  dew point, device_dew_point_mean, device_dew_corr from the device's own;
  detector rules-3 on - rules-2 took the device's own one) are NaN/null where
  that source has no data; diurnal_strength needs none. The corrupt features
  (quality.QUALITY_KEYS: corrupt_share, corrupt_<kind>, gap_share; detector
  rules-6 on) are NaN/null for events of an older detector; the class
  "corrupt" (Daten beschädigt) is rated like the others.
- origin: "detected" (a search run) or "manual" (a region a reviewer marked:
  onset/end as marked, the features of exactly that region); created_by: the
  username of the reviewer who marked it (empty for detected events,
  "deleted-user" when that user is gone).
- Ratings are given per sensor - the labels of a window are its sensor's:
  windows.npz `sensor_order` names each window's sensor (event_row its
  row); labels.csv `window_ratings` {sensor: {username: {class: level}}},
  `window_mean_ratings` {sensor: {class: mean}}, `window_review_count`
  {sensor: reviewers}, keyed by the sensor as text. A reviewer's rating of
  that sensor, else their whole-event review from before the rating per
  sensor. The event-level columns stay: `ratings` {username: {sensor or
  "all": {class: level}}}, `mean_ratings` over all review rows,
  `review_count` the distinct reviewers.
- evaluation_set: the event is in the fixed evaluation set (training.in_evaluation_set) -
  measure on it, never train on it."""

import csv
import json
from collections import defaultdict
from datetime import timedelta
from pathlib import Path

import numpy as np

from progeo.helper.project_dbs import release_connection
from progeo.v1.models import (
    EventOrigin,
    ProgeoDevice,
    ProgeoMeasureEvent,
    ProgeoMeasureEventIndex,
    ProgeoMeasureEventReview,
)

from .params import DEFAULT_PARAMS, DETECTOR_VERSION
from .store import events_db, load_climate, load_device_climate, load_device_series, reviewer_count
from .training import in_evaluation_set
from .window import CLIMATE_CHANNELS, climate_window, event_window

WINDOWS_FILE = "windows.npz"
LABELS_FILE = "labels.csv"
LABEL_COLUMNS = [
    "row", "project_id", "event_id", "device_id", "sensor_orders", "onset_at", "complete", "detector_version",
    "ratings", "mean_ratings", "review_count", "features", "scores", "export_params", "origin", "created_by",
    "window_ratings", "window_mean_ratings", "window_review_count", "evaluation_set",
]
# The parameters that shape the window (what the consumer needs to know).
PARAM_KEYS = ("step_min", "window_before_cells", "window_after_cells", "baseline_days")


def _json(value) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True)


def _name_of(review) -> str:
    return review.user.username if review.user else "deleted-user"


def _put(target: dict, name: str, value) -> None:
    """target[name] = value - a name taken already gets a number ("deleted-user#2")."""
    unique, n = name, 1
    while unique in target:
        n += 1
        unique = f"{name}#{n}"
    target[unique] = value


def _sensor_key(review) -> str:
    return "all" if review.sensor_order is None else str(review.sensor_order)


def _ratings_of(reviews) -> dict:
    """{username: {sensor ("12", or "all" for a whole-event review from before
    the rating per sensor): {class: level}}} of all the event's review rows;
    the rows of deleted users are "deleted-user", each on its own (numbered)."""
    ratings, by_user = {}, {}
    for review in reviews:
        if review.user_id is None:
            _put(ratings, _name_of(review), {_sensor_key(review): review.ratings})
            continue
        if review.user_id not in by_user:
            by_user[review.user_id] = {}
            _put(ratings, _name_of(review), by_user[review.user_id])
        by_user[review.user_id][_sensor_key(review)] = review.ratings
    return ratings


def _window_ratings(reviews, sensor_order) -> dict:
    """{username: {class: level}} of one window (sensor `sensor_order`): each
    reviewer's rating of that sensor, else their whole-event review (sensor
    NULL, from before the rating per sensor)."""
    chosen, whole = {}, []
    for review in reviews:
        if review.sensor_order == sensor_order:
            chosen[review.user_id if review.user_id is not None else ("deleted", review.pk)] = review
        elif review.sensor_order is None:
            whole.append(review)
    for review in whole:
        chosen.setdefault(review.user_id if review.user_id is not None else ("deleted", review.pk), review)
    ratings = {}
    for review in sorted(chosen.values(), key=lambda review: (review.created_at, review.pk)):
        _put(ratings, _name_of(review), review.ratings)
    return ratings


def _reviewer_count(reviews) -> int:
    return reviewer_count(review.user_id for review in reviews)


def _created_by(event) -> str:
    """The username of the reviewer who marked a manual event ("" for a detected one)."""
    if event.origin != EventOrigin.MANUAL:
        return ""
    return event.created_by.username if event.created_by else "deleted-user"


def _complete(event) -> bool:
    """A manual event is complete: the reviewer set its end."""
    return bool(event.complete or event.origin == EventOrigin.MANUAL)


def _mean_ratings(ratings) -> dict:
    """{class: mean over the ratings (iterable of {class: level}) that rated that
    class} - like the index (over all review rows)."""
    levels = defaultdict(list)
    for given in ratings:
        for klass, level in given.items():
            levels[klass].append(level)
    return {klass: sum(values) / len(values) for klass, values in levels.items()}


def _window_sensors(event, windows: int) -> list[int]:
    """The sensor of each of the event's windows (one per pair, in the order
    of pair_indices - sensor_orders runs alongside); -1 where none."""
    orders = list(event.sensor_orders)[:windows]
    return orders + [-1] * (windows - len(orders))


def _project_events(project_id: int, include_unreviewed: bool):
    """[(event, reviews, device)] of the project's indexed events, by event id."""
    event_ids = list(
        ProgeoMeasureEventIndex.objects.filter(project_id=project_id).values_list("event_id", flat=True)
    )
    db = events_db(project_id)
    try:
        events = ProgeoMeasureEvent.objects.using(db).filter(pk__in=event_ids).select_related("created_by") \
            .order_by("pk")
        if not include_unreviewed:
            events = events.filter(review_count__gt=0)
        events = list(events)
        reviews = defaultdict(list)
        for review in (
            ProgeoMeasureEventReview.objects.using(db)
            .filter(event__in=events).select_related("user").order_by("created_at", "pk")
        ):
            reviews[review.event_id].append(review)
        devices = ProgeoDevice.objects.using(db).in_bulk({event.device_id for event in events})
    finally:
        release_connection(db)
    return [(event, reviews[event.pk], devices[event.device_id]) for event in events]


def export_dataset(project_ids: list[int] | None, out_dir: Path, include_unreviewed: bool = False,
                   force: bool = False) -> dict:
    """Write windows.npz and labels.csv into out_dir. Without project_ids all
    projects with rows in the index; only reviewed events unless
    include_unreviewed. Refuses to overwrite earlier files without force
    (FileExistsError). Returns {"events": n, "windows": n}."""
    out_dir = Path(out_dir)
    existing = [name for name in (WINDOWS_FILE, LABELS_FILE) if (out_dir / name).exists()]
    if existing and not force:
        raise FileExistsError(f"{', '.join(existing)} already in {out_dir} (use force to overwrite)")

    if project_ids is None:
        project_ids = sorted(ProgeoMeasureEventIndex.objects.values_list("project_id", flat=True).distinct())
    entries = []  # (project_id, event, reviews, device)
    for project_id in sorted(set(project_ids)):  # a project named twice is exported once
        entries.extend((project_id, *entry) for entry in _project_events(project_id, include_unreviewed))

    windows = _build_windows(entries)

    params = {key: DEFAULT_PARAMS[key] for key in PARAM_KEYS} | {"detector_version": DETECTOR_VERSION}
    out_dir.mkdir(parents=True, exist_ok=True)
    xs, masks, rows, means, climates, sensor_orders = [], [], [], [], [], []
    with open(out_dir / LABELS_FILE, "w", newline="", encoding="utf-8") as handle:
        writer = csv.writer(handle)
        writer.writerow(LABEL_COLUMNS)
        for row, (project_id, event, reviews, _device) in enumerate(entries):
            x, mask, mean, climate = windows[(project_id, event.pk)]
            xs.append(x)
            masks.append(mask)
            rows.extend([row] * len(x))
            means.append(mean)
            climates.append(climate)
            sensors_of_windows = _window_sensors(event, len(x))
            sensor_orders.extend(sensors_of_windows)
            windows_ratings = {str(order): _window_ratings(reviews, order) for order in sensors_of_windows}
            writer.writerow([
                row, project_id, event.pk, event.device_id, _json(list(event.sensor_orders)),
                event.onset_at.isoformat(), _complete(event), event.detector_version,
                _json(_ratings_of(reviews)), _json(_mean_ratings(review.ratings for review in reviews)),
                _reviewer_count(reviews),
                _json(event.features), _json(event.scores), _json(params),
                event.origin, _created_by(event),
                _json(windows_ratings),
                _json({key: _mean_ratings(given.values()) for key, given in windows_ratings.items()}),
                _json({key: len(given) for key, given in windows_ratings.items()}),
                in_evaluation_set(project_id, event.pk),
            ])
    cells = DEFAULT_PARAMS["window_before_cells"] + DEFAULT_PARAMS["window_after_cells"]
    np.savez_compressed(
        out_dir / WINDOWS_FILE,
        x=np.concatenate(xs).astype(np.float32) if xs else np.empty((0, 3, cells), np.float32),
        mask=np.concatenate(masks) if masks else np.empty((0, cells), bool),
        event_row=np.array(rows, dtype=np.int32),
        sensor_order=np.array(sensor_orders, dtype=np.int32),
        mean=np.stack(means).astype(np.float32) if means else np.empty((0, cells), np.float32),
        climate=np.stack(climates).astype(np.float32) if climates else np.empty((0, len(CLIMATE_CHANNELS), cells), np.float32),
    )
    return {"events": len(entries), "windows": len(rows)}


def _build_windows(entries) -> dict:
    """{(project_id, event id): (x, mask, mean, climate)}; each device's series is loaded once."""
    per_device = defaultdict(list)
    for project_id, event, _reviews, device in entries:
        per_device[(project_id, device.pk)].append((event, device))
    before = timedelta(minutes=DEFAULT_PARAMS["step_min"] * DEFAULT_PARAMS["window_before_cells"])
    after = timedelta(minutes=DEFAULT_PARAMS["step_min"] * DEFAULT_PARAMS["window_after_cells"])
    windows = {}
    for (project_id, _device_id), items in per_device.items():
        device = items[0][1]
        onsets = [event.onset_at for event, _ in items]
        db = events_db(project_id)
        try:
            period = (min(onsets) - before, max(onsets) + after)
            ts, ep, wp = load_device_series(db, device, *period)
            outdoor = load_climate(db, device, *period)
            device_ts, _, _, device_dew = load_device_climate(db, device, *period)
        finally:
            release_connection(db)
        for event, _ in items:
            windows[(project_id, event.pk)] = (*event_window(ts, ep, wp, event.onset_at, event.pair_indices),
                                               climate_window(*outdoor, device_ts, device_dew, event.onset_at))
    return windows
