"""Synthetic scene exports for the tests of ml/ (the format of scenes.py in the backend)."""

import json
import sys
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).parent))

CLASSES = ["leak", "step", "box", "spike", "overlay", "none", "corrupt"]
HEADER = {"format": {"version": 1, "x": ["ep", "wp", "d"], "classes": CLASSES, "cells": 480, "step_min": 30,
                     "window_before_cells": 144,
                     "flags": ["frozen", "stuck_ceiling", "glitch", "range", "identical", "length"],
                     "climate": ["temperature", "humidity", "dew_point", "device_dew_point"],
                     "evidence": ["rise", "noise", "founder_threshold", "recruit_threshold"]},
          "detector_version": "test"}


def scene_arrays(rng, sensors: int, funnel: bool, cells: int = 480):
    """A device with `sensors` sensors on a grid (the last one unplaced, the first row on line 3);
    with `funnel` a leak-like rise around one sensor, falling with the distance."""
    side = int(np.ceil(np.sqrt(sensors)))
    grid = np.array([(i % side, i // side) for i in range(sensors)], dtype=np.float32) * 10.0
    grid[-1] = np.nan  # not placed
    t = np.arange(cells)
    base = rng.normal(0, 1, (sensors, cells))
    if funnel:
        centre = grid[rng.integers(0, sensors - 1)]
        distance = np.hypot(*(grid - centre).T) / 10.0
        height = 30 * np.exp(-np.nan_to_num(distance, nan=99) / 1.2)
        rise = np.where(t >= 150, np.exp(-(t - 150) / 120.0), 0)
        base = base + height[:, None] * rise[None, :]
    d = base.astype(np.float32)
    x = np.stack([np.zeros_like(d), d, d], axis=1)
    mask = rng.random((sensors, cells)) > 0.05
    x[~mask[:, None, :].repeat(3, axis=1)] = np.nan
    line = np.full(sensors, -1, np.int32)
    line[:side] = 3
    climate = rng.normal(10, 5, (4, cells)).astype(np.float32)
    climate[3] = np.nan
    return {
        "x": x, "mask": mask, "level": np.log1p(np.abs(d)).astype(np.float32),
        "flags": np.zeros((sensors, 6, cells), bool), "climate": climate,
        "rain": rng.random(cells) < 0.01,
        "evidence": np.column_stack([rng.uniform(1, 30, sensors), np.ones(sensors), np.full(sensors, 6.0),
                                     np.full(sensors, 3.0)]).astype(np.float32),
        "role": np.where(np.arange(sensors) < 3, 2, 0).astype(np.int8),
        "sensor_order": np.arange(1, sensors + 1, dtype=np.int32),
        "start": grid, "end": np.full((sensors, 2), np.nan, np.float32), "line": line,
        "target": np.full((sensors, 7), np.nan, np.float32), "weight": np.zeros((sensors, 7), np.float32),
        "reviewers": np.zeros(sensors, np.int16),
    }


def write_export(directory: Path, count: int = 12, seed: int = 0, sizes=(6, 9, 14, 20)):
    rng = np.random.default_rng(seed)
    (directory / "scenes").mkdir(parents=True)
    lines = [json.dumps(HEADER)]
    for n in range(count):
        sensors = sizes[n % len(sizes)]
        np.savez_compressed(directory / f"scenes/{n}.npz", **scene_arrays(rng, sensors, funnel=n % 2 == 0))
        lines.append(json.dumps({
            "file": f"scenes/{n}.npz", "project_id": 1 + n % 3, "event_id": n, "location_id": 100 + n % 4,
            "device_id": n, "onset_at": "2026-09-14T13:47:00", "month": "2026-09",
            "product": ["smartex dm", "smartex mx", "something else"][n % 3], "product_source": "hardware",
            "pulldown_ohm": 100000 if n % 2 else None, "noise_floor": 25.0, "sensors": sensors,
            "spacing": 10.0, "meters_per_pixel": None, "predicted": "leak", "scores": {}, "features": {},
            "evaluation": n == count - 1, "rated_sensors": 0,
        }))
    (directory / "scenes.jsonl").write_text("\n".join(lines) + "\n", encoding="utf-8")
    return directory


@pytest.fixture
def export(tmp_path):
    return write_export(tmp_path / "export")
