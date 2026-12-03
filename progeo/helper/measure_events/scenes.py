"""The training scenes of the leak model (phase 1 of docs/specs/measure_events_nn.md): one event window
with ALL sensors of its device - the neighbours outside the event tell a potential funnel (a
leak) from an area rising (rain, an overlay) - with their places on the plan, the product, the
corrupt-data flags, the climate and the ratings per sensor.

Written as scenes/<project>_<event>.npz (one per event: the number of sensors differs) and
scenes.jsonl (one line per scene: the scene's keys, product, rule features and scores, the
raw ratings, the evaluation-set flag - training.in_evaluation_set).

The arrays of a scene (S sensors = pairs of the device, T = 480 cells of 30 min, the window of
window.event_window: 3 days before to 7 days after the onset):

- x (S, 3, T) float32: EP, WP, D, each minus the sensor's baseline over the noise of D
  (window.event_window); NaN without data - `mask` (S, T) is authoritative.
- level (S, T) float32: log1p(D / noise floor), the absolute level (saturation, the floor).
- flags (S, 6, T) bool: the corrupt-data flags (quality.KINDS, quality.raw_quality on the rows
  of the window - window-wide parts like the ceiling are the window's, not the scan's month).
- climate (4, T) float32: window.CLIMATE_CHANNELS, raw; NaN where missing.
- rain (T,) bool: a rain event starts in the cell.
- evidence (S, 4) float32: rise, noise, founder_threshold, recruit_threshold at the event's
  onset (pipeline.sensor_evidence), for every sensor.
- role (S,) int8: 0 outside the event, 1 member (a recruit, or founders unknown), 2 founder.
- sensor_order (S,) int32: the sensor of each pair at the onset (-1: none wired).
- start / end (S, 2) float32: the point on the plan (image pixels, or nx/ny without image),
  a dm band from start to end; end NaN for a point sensor; both NaN when not placed.
- line (S,) int32: the measuring line (MPLE) of the point's name, -1 unknown.
- target / weight (S, 7) float32: the training target 0..1 and its weight per class
  (params.CLASSES order, training.sensor_target); NaN / 0 where nobody rated.
- reviewers (S,) int16: reviewers per sensor.

Scalars in scenes.jsonl: spacing (median nearest-neighbour distance of the placed sensors, the
unit of the edges), meters_per_pixel (None: plan not calibrated), noise_floor, pulldown_ohm,
product and product_source (product_of: "hardware", "project_type" or "unknown"), device_type."""

import json
import warnings
from datetime import timedelta
from pathlib import Path

import numpy as np

from progeo.helper.device_overview import device_model_of
from progeo.helper.project_dbs import release_connection
from progeo.v1.models import ProgeoMeasureEventIndex

from .export import _project_events, _ratings_of
from .funnel import _spacing
from .grid import anchored_medians, window_start
from .params import CLASSES, DEFAULT_PARAMS, DETECTOR_VERSION
from .pipeline import sensor_evidence
from .quality import KINDS, raw_quality
from .scan import line_of, noise_floor_of, plan_layout, rain_starts_of
from .store import FOUNDERS_KEY, events_db, load_climate, load_device_climate, load_device_series
from .training import in_evaluation_set, sensor_target
from .window import CLIMATE_CHANNELS, climate_window, event_window

SCENES_DIR = "scenes"
INDEX_FILE = "scenes.jsonl"
EVIDENCE_KEYS = ("rise", "noise", "founder_threshold", "recruit_threshold")
# The shape of the data a consumer has to know.
SCENE_FORMAT = {
    "version": 1,
    "x": ["ep", "wp", "d"],
    "flags": list(KINDS),
    "climate": list(CLIMATE_CHANNELS),
    "evidence": list(EVIDENCE_KEYS),
    "classes": list(CLASSES),
    "cells": DEFAULT_PARAMS["window_before_cells"] + DEFAULT_PARAMS["window_after_cells"],
    "step_min": DEFAULT_PARAMS["step_min"],
    "window_before_cells": DEFAULT_PARAMS["window_before_cells"],
}


def product_of(device) -> tuple[str, str]:
    """(product, where it comes from) of a device for the model: its model (device_model_of,
    from device.hardware - "hardware"), else the model of its location's project type, as the
    provisioning sets it (device_provisioning.default_model - "project_type"), else "unknown".
    Older smartboxes and the legacy controllers have no hardware: in the local copy of
    2026-12-01 78 % of the events, 70 % of them named by the project type."""
    from progeo.helper.device_provisioning import _LOCATION_TYPES, _NO_MODEL_TYPES, ascii_model

    model = device_model_of(device)
    if model:
        return model, "hardware"
    project_type = getattr(device.location, "project_type", None) if device.location_id else None
    if project_type in _LOCATION_TYPES.values and project_type not in _NO_MODEL_TYPES:
        return ascii_model(_LOCATION_TYPES(project_type).label), "project_type"
    return "unknown", "unknown"


def _pulldown_ohm(device):
    from progeo.helper.device_provisioning import _PULLDOWN_OHM  # pull_resistance code -> ohm

    return _PULLDOWN_OHM.get(device.pull_resistance)


def _targets(event, reviews, orders):
    """(target, weight, reviewers) per pair: the reviewers' ratings of its sensor, else their
    whole-event review (sensor NULL, from before the rating per sensor) for the event's members."""
    members = {int(order) for order in event.sensor_orders}
    pairs = len(orders)
    target = np.full((pairs, len(CLASSES)), np.nan, dtype=np.float32)
    weight = np.zeros((pairs, len(CLASSES)), dtype=np.float32)
    reviewers = np.zeros(pairs, dtype=np.int16)
    for pair, order in enumerate(orders):
        if order < 0 or order not in members:
            continue
        by_user = {}
        for review in reviews:  # oldest first: a sensor's own rating replaces the whole-event one
            if review.sensor_order is None and (review.user_id, "own") not in by_user:
                by_user[(review.user_id, "whole")] = review.ratings
            elif review.sensor_order == order:
                by_user.pop((review.user_id, "whole"), None)
                by_user[(review.user_id, "own")] = review.ratings
        if not by_user:
            continue
        reviewers[pair] = len(by_user)
        for klass, (value, certainty) in sensor_target(list(by_user.values())).items():
            target[pair, CLASSES.index(klass)] = value
            weight[pair, CLASSES.index(klass)] = certainty
    return target, weight, reviewers


def _geometry(db, device, orders):
    """(start, end, line, spacing, meters_per_pixel) of the pairs (scan.plan_layout)."""
    pairs = len(orders)
    start = np.full((pairs, 2), np.nan, dtype=np.float32)
    end = np.full((pairs, 2), np.nan, dtype=np.float32)
    line = np.full(pairs, -1, dtype=np.int32)
    layout = plan_layout(db, device)
    for pair, order in enumerate(orders):
        known = line_of(layout.names.get(order))
        if known is not None:
            line[pair] = known
        point = layout.points.get(order)
        if point is None:
            continue
        start[pair] = (point.x, point.y)
        if point.x_end is not None and point.y_end is not None:
            end[pair] = (point.x_end, point.y_end)
    middle = np.where(np.isnan(end), start, (start + end) / 2)
    placed = middle[np.isfinite(middle).all(axis=1)].astype(np.float64)
    return start, end, line, _spacing(placed), layout.meters_per_pixel


def build_scene(db, project_id, event, reviews, device, params=None):
    """(arrays, meta) of one event - None without rows in its window."""
    p = dict(DEFAULT_PARAMS, **(params or {}))
    step, before = p["step_min"], p["window_before_cells"]
    cells = before + p["window_after_cells"]
    period = (event.onset_at - timedelta(minutes=step * before),
              event.onset_at + timedelta(minutes=step * p["window_after_cells"]))
    ts, ep, wp = load_device_series(db, device, *period)
    if not len(ts):
        return None
    pairs = ep.shape[1]
    floor = noise_floor_of(device, p)
    origin = window_start(event.onset_at, step, before)

    x, mask, _mean = event_window(ts, ep, wp, event.onset_at, range(pairs), p)
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)
        d = anchored_medians(ts, np.abs(wp.astype(np.float64) - ep), origin, cells, step).T
        level = np.log1p(np.maximum(d, 0) / floor).astype(np.float32)
    quality = raw_quality(ts, ep, wp, origin, cells, p, np.full(pairs, floor), device.sensor_count)
    flags = np.stack([quality.flags[kind].T for kind in KINDS], axis=1)
    outdoor = load_climate(db, device, *period)
    device_ts, _, _, device_dew = load_device_climate(db, device, *period)
    climate = climate_window(*outdoor, device_ts, device_dew, event.onset_at, p)
    rain = np.zeros(cells, dtype=bool)
    for start in rain_starts_of(db, device):
        cell = int((np.datetime64(start, "m") - origin) // np.timedelta64(step, "m"))
        if 0 <= cell < cells:
            rain[cell] = True
    evidence = sensor_evidence(ts, ep, wp, event.onset_at, list(range(pairs)), p)

    orders = [device.sensor_order_of(pair, event.onset_at) for pair in range(pairs)]
    orders = [-1 if order is None else int(order) for order in orders]
    role = np.zeros(pairs, dtype=np.int8)
    founders = event.features.get(FOUNDERS_KEY)
    for pair in event.pair_indices:
        if 0 <= pair < pairs:
            role[pair] = 2 if founders is not None and pair in founders else 1
    start, end, line, spacing, meters_per_pixel = _geometry(db, device, orders)
    target, weight, reviewers = _targets(event, reviews, orders)

    arrays = {
        "x": x, "mask": mask, "level": level, "flags": flags, "climate": climate, "rain": rain,
        "evidence": np.array([[np.nan if row[key] is None else row[key] for key in EVIDENCE_KEYS]
                              for row in evidence], dtype=np.float32).reshape(pairs, len(EVIDENCE_KEYS)),
        "role": role, "sensor_order": np.array(orders, dtype=np.int32),
        "start": start, "end": end, "line": line,
        "target": target, "weight": weight, "reviewers": reviewers,
    }
    meta = {
        "project_id": project_id, "event_id": event.pk, "device_id": device.pk,
        "location_id": device.location_id, "onset_at": event.onset_at.isoformat(),
        "month": event.onset_at.strftime("%Y-%m"),
        **dict(zip(("product", "product_source"), product_of(device), strict=True)),
        "device_type": device.type, "pulldown_ohm": _pulldown_ohm(device),
        "noise_floor": floor, "sensors": pairs, "spacing": None if not np.isfinite(spacing) else spacing,
        "meters_per_pixel": meters_per_pixel,
        "predicted": event.predicted, "scores": event.scores, "features": event.features,
        "origin": event.origin, "detector_version": event.detector_version,
        "review_count": event.review_count, "rated_sensors": int((reviewers > 0).sum()),
        "ratings": _ratings_of(reviews),
        "evaluation": in_evaluation_set(project_id, event.pk),
    }
    return arrays, meta


def _jsonable(value):
    """NaN / infinities as null (JSON has none)."""
    if isinstance(value, float) and not np.isfinite(value):
        return None
    if isinstance(value, dict):
        return {key: _jsonable(item) for key, item in value.items()}
    if isinstance(value, list | tuple):
        return [_jsonable(item) for item in value]
    return value


def export_scenes(project_ids: list[int] | None, out_dir: Path, include_unreviewed: bool = False,
                  force: bool = False, limit: int | None = None) -> dict:
    """Write scenes/ and scenes.jsonl into out_dir (module docstring): only events with a rating
    unless include_unreviewed (the unrated ones are for the pretraining); at most `limit`
    scenes. Refuses to overwrite an earlier index without force (FileExistsError). Returns
    {"scenes", "skipped", "rated_sensors", "evaluation"}."""
    out_dir = Path(out_dir)
    index = out_dir / INDEX_FILE
    if index.exists() and not force:
        raise FileExistsError(f"{INDEX_FILE} already in {out_dir} (use force to overwrite)")
    if project_ids is None:
        project_ids = sorted(ProgeoMeasureEventIndex.objects.values_list("project_id", flat=True).distinct())
    (out_dir / SCENES_DIR).mkdir(parents=True, exist_ok=True)
    stats = {"scenes": 0, "skipped": 0, "rated_sensors": 0, "evaluation": 0}
    with open(index, "w", encoding="utf-8") as handle:
        handle.write(json.dumps({"format": SCENE_FORMAT, "detector_version": DETECTOR_VERSION}) + "\n")
        for project_id in sorted(set(project_ids)):
            if limit is not None and stats["scenes"] >= limit:
                break
            entries = _project_events(project_id, include_unreviewed)
            db = events_db(project_id)
            try:
                for event, reviews, device in entries:
                    if limit is not None and stats["scenes"] >= limit:
                        break
                    scene = build_scene(db, project_id, event, reviews, device)
                    if scene is None:
                        stats["skipped"] += 1
                        continue
                    arrays, meta = scene
                    name = f"{SCENES_DIR}/{project_id}_{event.pk}.npz"
                    np.savez_compressed(out_dir / name, **arrays)
                    handle.write(json.dumps(_jsonable({"file": name, **meta}), ensure_ascii=False,
                                            sort_keys=True) + "\n")
                    stats["scenes"] += 1
                    stats["rated_sensors"] += meta["rated_sensors"]
                    stats["evaluation"] += int(meta["evaluation"])
            finally:
                release_connection(db)
    return stats
