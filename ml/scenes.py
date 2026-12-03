"""The scenes of the export (python manage.py export_measure_events --scenes) as the network's
input: per sensor its channels over the window, its static features, the device's context and
the graph of its sensors (docs/specs/measure_events_nn.md, "One sample: a scene").

numpy only - collate() turns a list of scenes into torch tensors (one disjoint graph).

Node channels per cell (NODE_CHANNELS):
  0-2   EP, WP, D (minus the baseline, over the noise), asinh-compressed, 0 without data
  3     data present (the export's mask)
  4     level: log1p(D / noise floor), 0 without data
  5-10  the corrupt-data flags (quality.KINDS)
  11-14 climate: outdoor temperature / 20, humidity / 100, dew point / 20, the device's dew
        point / 20 - 0 where missing; 15-18 their "present" masks
  19    a rain event starts in the cell
  20-23 time of day, day of year (sin, cos)
Sensor statics (STATIC_CHANNELS): asinh of rise / noise, log noise, asinh of rise over the
founder and the recruit threshold, "evidence known"; role (outside, member, founder); placed;
line known; a dm band's length in sensor spacings.
Device (GLOBAL_CHANNELS): log10 pulldown, "pulldown known", log10 sensors, "spacing known",
"plan calibrated"; the product as an index into PRODUCTS.

The graph (graph()): directed edges source -> target, each node with a self-loop; the k nearest
placed sensors on the plan (distances in sensor spacings - plans differ in scale and turn, so
nothing absolute), and the k nearest on the same measuring line (by distance where placed, else
by pair index). Edge features (EDGE_CHANNELS): distance in spacings (clipped, 0 unknown), both
placed, same line, self-loop. Unplaced sensors get their line edges and the self-loop only."""

import json
import math
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np

# The product models (device_provisioning.MODELS) and "unknown" - the export's product names.
PRODUCTS = ("unknown", "smartex mx", "M5 AIN4", "smartex dm", "geologger", "smartex is", "smartex mx-PEEL",
            "smartex mx-va", "smartex mx-al", "smartex io", "smartex vt")
NODE_CHANNELS = 24
STATIC_CHANNELS = 11
GLOBAL_CHANNELS = 5
EDGE_CHANNELS = 4
NEIGHBOURS = 8  # k of the plan and of the line
MAX_DISTANCE = 10.0  # spacings: farther edges count as this far


@dataclass
class Scene:
    nodes: np.ndarray  # (S, NODE_CHANNELS, T) float32
    signal: np.ndarray  # (S, 3, T) float32 - channels 0-2, what the pretraining reconstructs
    valid: np.ndarray  # (S, T) bool
    statics: np.ndarray  # (S, STATIC_CHANNELS) float32
    globals: np.ndarray  # (GLOBAL_CHANNELS,) float32
    product: int
    edges: np.ndarray  # (2, E) int64: source, target
    edge_attr: np.ndarray  # (E, EDGE_CHANNELS) float32
    target: np.ndarray  # (S, classes) float32, NaN unknown
    weight: np.ndarray  # (S, classes) float32
    meta: dict = field(default_factory=dict)

    @property
    def sensors(self) -> int:
        return len(self.nodes)


def _finite(values, fill=0.0):
    values = np.asarray(values, dtype=np.float32)
    return np.where(np.isfinite(values), values, np.float32(fill))


def product_index(name) -> int:
    return PRODUCTS.index(name) if name in PRODUCTS else 0


def _times(meta: dict, header: dict, cells: int) -> np.ndarray:
    """The cells' times (datetime64[m]): the onset's cell is window_before_cells."""
    step = int(header["step_min"])
    onset = np.datetime64(meta["onset_at"][:16], "m")
    first = onset - (onset - np.datetime64(0, "m")) % np.timedelta64(step, "m")
    first -= int(header["window_before_cells"]) * np.timedelta64(step, "m")
    return first + np.arange(cells) * np.timedelta64(step, "m")


def _calendar(times: np.ndarray) -> np.ndarray:
    """(4, T): time of day and day of year as sin, cos."""
    minutes = (times - times.astype("datetime64[D]")).astype(np.int64)
    day = (times.astype("datetime64[D]") - times.astype("datetime64[Y]")).astype(np.int64)
    angles = [2 * np.pi * minutes / 1440, 2 * np.pi * day / 365.25]
    return np.stack([f(a) for a in angles for f in (np.sin, np.cos)]).astype(np.float32)


def middles(start: np.ndarray, end: np.ndarray) -> np.ndarray:
    """A sensor's place: a point's, a dm band's middle."""
    start, end = start.astype(np.float64), end.astype(np.float64)
    return np.where(np.isnan(end), start, (start + end) / 2)


def _nearest(distance: np.ndarray, k: int) -> list[tuple[int, int]]:
    """(source, target) pairs: each row's k smallest finite distances (not itself)."""
    pairs = []
    count = len(distance)
    if count < 2:
        return pairs
    k = min(k, count - 1)
    for target in range(count):
        row = distance[target].copy()
        row[target] = np.inf
        order = np.argsort(row, kind="stable")[:k]
        pairs.extend((int(source), target) for source in order if np.isfinite(row[source]))
    return pairs


def graph(start: np.ndarray, end: np.ndarray, line: np.ndarray, spacing, k: int = NEIGHBOURS):
    """(edges (2, E) int64, edge_attr (E, EDGE_CHANNELS) float32) - module docstring."""
    sensors = len(start)
    place = middles(start, end)
    placed = np.isfinite(place).all(axis=1)
    unit = float(spacing) if spacing and math.isfinite(float(spacing)) and float(spacing) > 0 else None
    distance = np.full((sensors, sensors), np.inf)
    if unit is not None and placed.any():
        delta = place[:, None, :] - place[None, :, :]
        within = placed[:, None] & placed[None, :]
        distance[within] = np.hypot(delta[..., 0], delta[..., 1])[within] / unit
    edges = set()
    if unit is not None:
        index = np.flatnonzero(placed)
        for source, target in _nearest(distance[np.ix_(index, index)], k):
            edges.add((int(index[source]), int(index[target])))
            edges.add((int(index[target]), int(index[source])))  # both ways: a neighbour's neighbour too
    for number in np.unique(line[line >= 0]):
        members = np.flatnonzero(line == number)
        local = distance[np.ix_(members, members)].copy()
        # unplaced on the line: by pair index (the wiring order), behind any placed neighbour
        by_index = np.abs(members[:, None] - members[None, :]).astype(np.float64) + 1e6
        local = np.where(np.isfinite(local), local, by_index)
        for source, target in _nearest(local, k):
            edges.add((int(members[source]), int(members[target])))
            edges.add((int(members[target]), int(members[source])))
    edges.update((node, node) for node in range(sensors))
    pairs = np.array(sorted(edges), dtype=np.int64).reshape(-1, 2)
    source, target = pairs[:, 0], pairs[:, 1]
    known = np.isfinite(distance[source, target])
    attr = np.stack([
        np.where(known, np.minimum(distance[source, target], MAX_DISTANCE), 0.0),
        placed[source] & placed[target],
        (line[source] >= 0) & (line[source] == line[target]),
        source == target,
    ], axis=1).astype(np.float32)
    return np.ascontiguousarray(pairs.T), attr


def load_scene(directory: Path, meta: dict, header: dict) -> Scene:
    with np.load(directory / meta["file"]) as arrays:
        a = {key: arrays[key] for key in arrays.files}
    sensors, _, cells = a["x"].shape
    valid = a["mask"].astype(bool)
    signal = np.where(valid[:, None, :], np.arcsinh(_finite(a["x"])), 0).astype(np.float32)
    climate = a["climate"].astype(np.float32)
    present = np.isfinite(climate)
    scaled = _finite(climate / np.array([20, 100, 20, 20], np.float32)[:, None])
    shared = np.concatenate([scaled, present.astype(np.float32), a["rain"][None].astype(np.float32),
                             _calendar(_times(meta, header, cells))])
    nodes = np.concatenate([
        signal, valid[:, None].astype(np.float32),
        np.where(valid, _finite(a["level"]), 0)[:, None],
        a["flags"].astype(np.float32),
        np.broadcast_to(shared, (sensors, *shared.shape)),
    ], axis=1).astype(np.float32)
    assert nodes.shape[1] == NODE_CHANNELS, nodes.shape

    rise, noise, founder, recruit = (a["evidence"][:, i].astype(np.float64) for i in range(4))
    with np.errstate(divide="ignore", invalid="ignore"):
        evidence = [np.arcsinh(rise / noise), np.log(np.maximum(noise, 1e-3)),
                    np.arcsinh(rise / founder), np.arcsinh(rise / recruit)]
    known = np.isfinite(rise) & np.isfinite(noise)
    spacing = meta.get("spacing")
    place = middles(a["start"], a["end"])
    placed = np.isfinite(place).all(axis=1)
    band = np.hypot(*(a["end"].astype(np.float64) - a["start"]).T)
    band = np.where(np.isfinite(band), band / spacing, 0) if spacing else np.zeros(sensors)
    statics = np.column_stack([
        *[_finite(values) for values in evidence], known,
        a["role"] == 0, a["role"] == 1, a["role"] == 2,
        placed, a["line"] >= 0, _finite(band),
    ]).astype(np.float32)
    assert statics.shape[1] == STATIC_CHANNELS, statics.shape

    pulldown = meta.get("pulldown_ohm")
    globals_ = np.array([
        math.log10(pulldown) if pulldown else 0.0, float(bool(pulldown)),
        math.log10(max(sensors, 1)), float(bool(spacing)), float(meta.get("meters_per_pixel") is not None),
    ], dtype=np.float32)
    edges, edge_attr = graph(a["start"], a["end"], a["line"], spacing)
    return Scene(nodes, signal, valid, statics, globals_, product_index(meta.get("product")), edges, edge_attr,
                 a["target"].astype(np.float32), a["weight"].astype(np.float32), meta)


class SceneDataset:
    """The scenes of an export directory; `keep(meta)` chooses them (default: all but the
    evaluation set - never trained on)."""

    def __init__(self, directory, keep=None):
        self.directory = Path(directory)
        lines = (self.directory / "scenes.jsonl").read_text(encoding="utf-8").splitlines()
        self.header = json.loads(lines[0])["format"]
        keep = keep or (lambda meta: not meta.get("evaluation"))
        self.metas = [meta for meta in map(json.loads, lines[1:]) if keep(meta)]

    def __len__(self):
        return len(self.metas)

    def __getitem__(self, index) -> Scene:
        return load_scene(self.directory, self.metas[index], self.header)

    def split(self, share: float = 0.15, seed: int = 0) -> tuple[list[int], list[int]]:
        """(train, validation) indices: whole locations go to validation (about `share`)."""
        groups = sorted({str(meta.get("location_id") or meta["project_id"]) for meta in self.metas})
        rng = np.random.default_rng(seed)
        held = set(rng.permutation(groups)[:max(1, round(share * len(groups)))]) if len(groups) > 1 else set()
        train, validation = [], []
        for index, meta in enumerate(self.metas):
            (validation if str(meta.get("location_id") or meta["project_id"]) in held else train).append(index)
        return train, validation


def batches(sizes: list[int], budget: int, order) -> list[list[int]]:
    """Indices (in `order`) grouped so each batch holds at most `budget` sensors - a scene
    larger than that alone."""
    out, current, used = [], [], 0
    for index in order:
        if current and used + sizes[index] > budget:
            out.append(current)
            current, used = [], 0
        current.append(int(index))
        used += sizes[index]
    if current:
        out.append(current)
    return out


def collate(scenes: list[Scene]):
    """One disjoint graph of the scenes as torch tensors (a dict)."""
    import torch

    offsets = np.cumsum([0] + [scene.sensors for scene in scenes])
    cat = np.concatenate
    return {
        "nodes": torch.from_numpy(cat([scene.nodes for scene in scenes])),
        "signal": torch.from_numpy(cat([scene.signal for scene in scenes])),
        "valid": torch.from_numpy(cat([scene.valid for scene in scenes])),
        "statics": torch.from_numpy(cat([scene.statics for scene in scenes])),
        "globals": torch.from_numpy(np.stack([scene.globals for scene in scenes])),
        "product": torch.tensor([scene.product for scene in scenes], dtype=torch.long),
        "scene": torch.from_numpy(np.repeat(np.arange(len(scenes)), [scene.sensors for scene in scenes])),
        "edges": torch.from_numpy(cat([scene.edges + offset for scene, offset in zip(scenes, offsets, strict=False)],
                                      axis=1)),
        "edge_attr": torch.from_numpy(cat([scene.edge_attr for scene in scenes])),
        "target": torch.from_numpy(cat([scene.target for scene in scenes])),
        "weight": torch.from_numpy(cat([scene.weight for scene in scenes])),
    }
