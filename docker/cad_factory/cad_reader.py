#!/usr/bin/env python3
"""
Measure points of a DWG/DXF plan - the progeo-cad_factory container. DWG is
read with ezdwg (no conversion to DXF), DXF with ezdxf.

    docker compose run --rm progeo-cad_factory media/uploads/plan.dwg [--coord-margin 0.2]

Progress goes to stderr as timestamped lines (elapsed time, memory), so the
backend can stream it to the frontend (progeo/helper/cad_import.py); stdout
carries only the points as one JSON list. Exit code 2: the plan can't be read
or has no measure points (the last stderr line says why, for the user).

Which entities are the measure points depends on the kind of plan:

1. Point sensors (MPLE): the smartex_Messabgriff block inserts on DKS_MPLE,
   in the order of the DKS_Visualisierung polylines (one per strand, a vertex
   on every tap); taps not on a polyline follow in drawing order.
2. smartex dm Breitband: one point per "dm NNN" label (MTEXT/TEXT) on
   DKS_MPLE, ordered by NNN, which is its pos (sensor order - a number left
   out in the plan stays unused). A dm sensor is its band on DKS_MPLE - a
   LINE, or an open LWPOLYLINE (first to last vertex): the
   point is the band's start, with its end in x_end/y_end/nx_end/ny_end; a
   label without a band stays at its own position, without an end.
   Every band belongs to one label: the closest label/band pairs are matched first.
3. Otherwise the polyline vertices of the first of POLYLINE_LAYERS that has
   polylines, in drawing order.

Coordinates are scaled by 10 to integers and normalised (normalize_points).

A PDF export of a plan becomes a Lageplan image instead:

    docker compose run --rm progeo-cad_factory media/uploads/plan.pdf --png-out out/plan.png

renders the first page with drawings on the plan's layers (PDF_PLAN_LAYERS,
exported from CAD as PDF layers) - else the first page - whole, as large as
the original: nothing is cut off, the user crops the Lageplan in the wizard
(helper/lageplan_edit.py). Only what the page shows counts: drawings its
clipping hides (the rest of a plan placed in a viewport of a sheet) are
left out (_visible_drawings).
On the way it reads the sensors drawn on the page and prints them as one
JSON object on stdout: smartex dm bands ("dm NNN", read_pdf_dm_bands) and
smartex mx-va sensors with their measuring fields ("mx NN" crossed boxes in
green outlines, read_pdf_mx_fields - keys "mx_...").

A Klemmliste PDF gives the sensor name per measuring position (klemmliste.py):

    docker compose run --rm progeo-cad_factory media/uploads/Klemmliste.pdf --klemmliste

prints {"rows": [{"sensor", "mux", "pin", "position", "page"}], "warnings",
"method"} as one JSON object on stdout; exit code 2 without any row.
"""
import argparse
import io
import itertools
import json
import math
import os
import re
import sys
import threading
import time
from contextlib import contextmanager, redirect_stdout
from dataclasses import dataclass
from datetime import UTC, datetime

MPLE_LAYER = "DKS_MPLE"
ROUTE_LAYER = "DKS_Visualisierung"
POLYLINE_LAYERS = ["DKS_MPLE", "DKS_Visualisierung", "DKS_Konstruktion", "DKS_Dachaufbauten"]
DM_LABEL_RE = re.compile(r"^\s*dm\s*0*(\d+)\s*$", re.IGNORECASE)
# A route vertex belongs to the tap at the same position (snapped in CAD, so
# only float noise apart).
ROUTE_MATCH_TOLERANCE = 0.01
HEARTBEAT_SECONDS = 15
# Layer name prefixes of the plan itself in a PDF export ("DKS_Konstruktion 2" too);
# "DKS_Kostruktion" is how some drawings misspell it.
PDF_PLAN_LAYERS = (
    "DKS_Konstruktion", "DKS_Kostruktion", "DKS_MPLE", "DKS_Vorlauf", "DKS_Entry", ROUTE_LAYER, "DKS_Dachaufbauten",
)
# Longer side of the rendered Lageplan (the whole page).
PDF_MAX_PIXELS = 5000
# A stroke this close (pt) outside the clipping still shows (its line width).
PDF_CLIP_TOLERANCE = 0.5
# The dm bands of a plan PDF are its orange strokes (RGB 0..1: e.g. 1/0.5/0) -
# not the red leads (DKS_Vorlauf, 1/0/0) or anything else.
PDF_ORANGE_MIN_RED = 0.8
PDF_ORANGE_GREEN = (0.3, 0.75)
PDF_ORANGE_MAX_BLUE = 0.3
# A band drawn in pieces: an unlabelled piece in line with a band (sideways at
# most PDF_JOIN_OFFSET pt) that starts at most PDF_JOIN_GAP pt after its end
# continues it.
PDF_JOIN_OFFSET = 0.5
PDF_JOIN_GAP = 2.0
# Lengths checked against the parallel neighbours: those starting within
# PDF_NEIGHBOUR_SPAN times the usual distance between band starts; a band
# PDF_LENGTH_TOLERANCE shorter or longer than their median is named.
PDF_NEIGHBOUR_SPAN = 2.5
PDF_LENGTH_TOLERANCE = 0.15

# smartex mx-va (read_pdf_mx_fields): every sensor ("Anschlussset") is a blue
# crossed box labelled "mx NN" on MX_MARKER_LAYER, lying inside its
# measuring field - a green outline on MX_FIELD_LAYERS (both spellings
# occur). The colours count as well (RGB 0..1): drawings often put a box
# on no layer, or the fields on another one (e.g. "DKS_F-120_Fleece").
MX_MARKER_LAYER = "DKS_MX_Anschlusset"
MX_FIELD_LAYERS = ("DKS_Messegmente", "DKS_Messsegmente")
MX_LABEL_RE = re.compile(r"^\s*mx\s*0*(\d+)\s*$", re.IGNORECASE)
MX_BLUE_MIN = 0.7          # blue at least, red at most MX_OTHER_MAX
MX_BLUE_MAX_GREEN = 0.6    # and green at most this - not the cyan counter electrodes (0/1/1)
MX_GREEN_MIN = 0.6         # green at least, red and blue at most MX_OTHER_MAX
MX_OTHER_MAX = 0.4
# Strokes closer than this (pt) touch - corners of a box, a glyph's strokes.
MX_TOUCH = 0.05
# A box: its two diagonals equally long and crossing in their middles, within
# this share of their length.
MX_BOX_TOLERANCE = 0.05
# Label strokes this many box diagonals apart (along the text) are one label;
# a label belongs to the closest box within MX_LABEL_REACH box diagonals.
MX_LABEL_GAP = 0.5
MX_LABEL_REACH = 3.0
# A glyph matches its template within MX_GLYPH_MAX text heights (mean stroke
# distance both ways), MX_GLYPH_MARGIN better than the next best.
MX_GLYPH_MAX = 0.12
MX_GLYPH_MARGIN = 0.008
MX_GLYPH_STEP = 0.04
# The single stroke CAD font of the "mx NN" labels when the export draws text
# as lines (no PDF text): per glyph its strokes [x1, y1, x2, y2] in text
# heights from its left edge and the baseline (y up) - taken from a real mx-va
# plan (Hospitalquartier, all 55 labels read).
MX_GLYPHS = {
    "0": [[0.17, 0.0, 0.0, 0.17], [0.0, 0.17, 0.0, 0.84], [0.0, 0.84, 0.17, 1.0], [0.17, 1.0, 0.33, 1.0],
          [0.33, 0.0, 0.17, 0.0], [0.33, 1.0, 0.5, 0.84], [0.5, 0.17, 0.33, 0.0], [0.5, 0.84, 0.5, 0.17]],
    "1": [[0.0, 0.84, 0.17, 1.0], [0.0, 0.0, 0.34, 0.0], [0.17, 1.0, 0.17, 0.0]],
    "2": [[0.0, 0.83, 0.16, 1.0], [0.16, 0.5, 0.0, 0.33], [0.0, 0.33, 0.0, 0.0], [0.0, 0.0, 0.66, 0.0],
          [0.16, 1.0, 0.49, 1.0], [0.49, 0.5, 0.16, 0.5], [0.49, 1.0, 0.66, 0.83], [0.66, 0.66, 0.49, 0.5],
          [0.66, 0.83, 0.66, 0.66]],
    "3": [[0.0, 0.83, 0.16, 1.0], [0.16, 0.0, 0.0, 0.17], [0.16, 1.0, 0.5, 1.0], [0.5, 0.0, 0.16, 0.0],
          [0.5, 0.5, 0.33, 0.5], [0.5, 1.0, 0.66, 0.83], [0.66, 0.66, 0.5, 0.5], [0.5, 0.5, 0.66, 0.33],
          [0.66, 0.17, 0.5, 0.0], [0.66, 0.83, 0.66, 0.66], [0.66, 0.33, 0.66, 0.17]],
    "4": [[0.67, 0.33, 0.0, 0.33], [0.0, 0.33, 0.5, 1.0], [0.5, 1.0, 0.5, 0.0]],
    "5": [[0.0, 0.17, 0.17, 0.0], [0.5, 0.67, 0.0, 0.67], [0.0, 0.67, 0.0, 1.0], [0.0, 1.0, 0.67, 1.0],
          [0.17, 0.0, 0.5, 0.0], [0.5, 0.0, 0.67, 0.17], [0.67, 0.5, 0.5, 0.67], [0.67, 0.17, 0.67, 0.5]],
    "6": [[0.0, 0.5, 0.5, 0.5], [0.16, 0.0, 0.0, 0.16], [0.0, 0.16, 0.0, 0.66], [0.0, 0.66, 0.33, 1.0],
          [0.5, 0.0, 0.16, 0.0], [0.33, 1.0, 0.5, 1.0], [0.5, 0.5, 0.66, 0.33], [0.66, 0.16, 0.5, 0.0],
          [0.66, 0.33, 0.66, 0.16]],
    "7": [[0.0, 1.0, 0.67, 1.0], [0.67, 1.0, 0.17, 0.0]],
    "8": [[0.17, 0.0, 0.0, 0.17], [0.0, 0.17, 0.0, 0.33], [0.0, 0.33, 0.17, 0.5], [0.17, 1.0, 0.0, 0.83],
          [0.0, 0.83, 0.0, 0.67], [0.0, 0.67, 0.17, 0.5], [0.5, 0.0, 0.17, 0.0], [0.17, 0.5, 0.5, 0.5],
          [0.5, 1.0, 0.17, 1.0], [0.5, 0.5, 0.67, 0.33], [0.67, 0.17, 0.5, 0.0], [0.5, 0.5, 0.67, 0.67],
          [0.67, 0.83, 0.5, 1.0], [0.67, 0.33, 0.67, 0.17], [0.67, 0.67, 0.67, 0.83]],
    "9": [[0.17, 1.0, 0.0, 0.84], [0.0, 0.84, 0.0, 0.67], [0.0, 0.67, 0.17, 0.49], [0.17, 0.0, 0.35, 0.0],
          [0.51, 1.0, 0.17, 1.0], [0.17, 0.49, 0.68, 0.49], [0.35, 0.0, 0.68, 0.33], [0.68, 0.84, 0.51, 1.0],
          [0.68, 0.33, 0.68, 0.84]],
    "m": [[0.0, 0.0, 0.0, 0.66], [0.0, 0.5, 0.17, 0.66], [0.17, 0.66, 0.33, 0.5], [0.33, 0.5, 0.33, 0.33],
          [0.33, 0.5, 0.5, 0.66], [0.5, 0.66, 0.67, 0.5], [0.67, 0.5, 0.67, 0.0]],
    "x": [[0.0, 0.0, 0.67, 0.66], [0.0, 0.66, 0.67, 0.0]],
}
_MX_TEXT_RE = re.compile(r"mx(\d{1,3})")

_DWG_TYPES = "INSERT LWPOLYLINE POLYLINE_2D POLYLINE_3D LINE MTEXT TEXT"
_DXF_TYPES = ["INSERT", "LWPOLYLINE", "POLYLINE", "LINE", "MTEXT", "TEXT"]
_POLYLINE_TYPES = {"LWPOLYLINE", "POLYLINE", "POLYLINE_2D", "POLYLINE_3D"}
_WANTED_LAYERS = {MPLE_LAYER, *POLYLINE_LAYERS}
_MTEXT_CODES_RE = re.compile(r"\\[A-Za-z][^;]*;|[{}]")
_STARTED = time.monotonic()


class CadReadError(Exception):
    """The plan can't be read, or has no measure points - the message is for the user."""


@dataclass
class Shape:
    """One entity of a wanted layer: "insert", "polyline", "line" or "text"."""

    kind: str
    layer: str
    points: list[tuple[float, float]]
    text: str = ""
    name: str = ""


@dataclass
class PlanPoints:
    points: list[dict]
    description: str


def _xy(point) -> tuple[float, float]:
    return float(point[0]), float(point[1])


def _shape(layer: str, dxftype: str, dxf: dict, text: str = "") -> Shape | None:
    """A Shape from an entity's type and attributes (ezdwg dicts and ezdxf values alike)."""
    if dxftype == "INSERT":
        return Shape("insert", layer, [_xy(dxf["insert"])], name=str(dxf.get("name") or ""))
    if dxftype in _POLYLINE_TYPES:
        return Shape("polyline", layer, [_xy(point) for point in dxf["points"]])
    if dxftype == "LINE":
        return Shape("line", layer, [_xy(dxf["start"]), _xy(dxf["end"])])
    if dxftype in ("MTEXT", "TEXT"):
        return Shape("text", layer, [_xy(dxf["insert"])], text=_MTEXT_CODES_RE.sub("", text).strip())
    return None


def _read_dwg(path: str) -> list[Shape]:
    import ezdwg

    try:
        doc = ezdwg.read(path)
        layer_names = {info["handle"]: name for name, info in doc.layers().items()}
        shapes = []
        for entity in doc.modelspace().query(_DWG_TYPES):
            layer = layer_names.get(entity.dxf.get("layer_handle"))
            if layer in _WANTED_LAYERS:
                shape = _shape(layer, entity.dxftype, entity.dxf, str(entity.dxf.get("text") or ""))
                if shape:
                    shapes.append(shape)
        return shapes
    except Exception as exc:  # any parser error means: not readable
        raise CadReadError(
            f"This DWG can't be read ({type(exc).__name__}: {exc}). Open it in AutoCAD, "
            "save it again (e.g. as DWG 2018) or export it as DXF, and upload that file."
        ) from exc


def _dxf_shapes(entities) -> list[Shape]:
    shapes = []
    for entity in entities:
        layer = entity.dxf.layer
        if layer not in _WANTED_LAYERS:
            continue
        dxftype = entity.dxftype()
        if dxftype == "LWPOLYLINE":
            dxf = {"points": list(entity.get_points("xy"))}
        elif dxftype == "POLYLINE":
            dxf = {"points": [vertex.dxf.location for vertex in entity.vertices]}
        else:
            dxf = entity.dxf.all_existing_dxf_attribs()
        text = ""
        if dxftype == "MTEXT":
            text = entity.plain_text()
        elif dxftype == "TEXT":
            text = entity.dxf.text
        shape = _shape(layer, dxftype, dxf, text)
        if shape:
            shapes.append(shape)
    return shapes


def _read_dxf(path: str) -> list[Shape]:
    """Streamed (ezdxf iterdxf - big files stay out of memory); a broken file
    again with ezdxf's recover mode, which loads it whole."""
    from ezdxf import recover
    from ezdxf.addons import iterdxf

    try:
        return _dxf_shapes(iterdxf.modelspace(path, types=_DXF_TYPES))
    except Exception:  # noqa: BLE001, S110 - read again with the tolerant reader
        pass
    try:
        doc, _auditor = recover.readfile(path)
        return _dxf_shapes(doc.modelspace().query(" ".join(_DXF_TYPES)))
    except Exception as exc:  # any parser error means: not readable
        raise CadReadError(f"This DXF can't be read ({type(exc).__name__}: {exc}).") from exc


def _near(a: tuple[float, float], b: tuple[float, float]) -> bool:
    return abs(a[0] - b[0]) <= ROUTE_MATCH_TOLERANCE and abs(a[1] - b[1]) <= ROUTE_MATCH_TOLERANCE


def _taps_in_route_order(taps: list[Shape], routes: list[Shape]) -> tuple[list[tuple[float, float]], int]:
    """Tap positions ordered along the routes; (points, how many were on a route)."""
    remaining = [tap.points[0] for tap in taps]
    ordered = []
    for route in routes:
        for vertex in route.points:
            index = next((i for i, tap in enumerate(remaining) if _near(tap, vertex)), None)
            if index is not None:
                ordered.append(remaining.pop(index))
    return ordered + remaining, len(ordered)


def _segment_distance(point, start, end) -> float:
    dx, dy = end[0] - start[0], end[1] - start[1]
    length_sq = dx * dx + dy * dy
    t = 0.0 if not length_sq else max(0.0, min(1.0, ((point[0] - start[0]) * dx + (point[1] - start[1]) * dy) / length_sq))
    return math.hypot(point[0] - (start[0] + t * dx), point[1] - (start[1] + t * dy))


def _band_distance(point, band: Shape) -> float:
    """Distance of `point` to a band (LINE, or polyline: its closest segment)."""
    return min(_segment_distance(point, start, end) for start, end in itertools.pairwise(band.points))


def _band_length(band: Shape) -> float:
    return sum(math.dist(start, end) for start, end in itertools.pairwise(band.points))


def _is_band(shape: Shape) -> bool:
    """A dm band on DKS_MPLE: a LINE, or an open polyline - some bands are
    drawn as LWPOLYLINE with extra vertices (e.g. split and joined again)."""
    if shape.kind == "line":
        return True
    return shape.kind == "polyline" and len(shape.points) >= 2 and math.dist(shape.points[0], shape.points[-1]) > 0


def _dm_points(labels: list[tuple[int, Shape]], lines: list[Shape]):
    """Per label (by number) the start of its band line and the band's end,
    None without a band; (points, ends, numbers, labels without a band).

    Label/band pairs are matched closest first, each band once: a label a bit
    off its band must not take the band of a neighbour that sits right on it.
    A band farther from the label than the band is long is not its band - such
    a label (e.g. its band was deleted from the plan) stays at its own position.
    """
    lengths = [_band_length(line) for line in lines]
    pairs = sorted(
        (distance, label_index, line_index)
        for label_index, (_number, label) in enumerate(labels)
        for line_index, line in enumerate(lines)
        if (distance := _band_distance(label.points[0], line)) <= lengths[line_index]
    )
    band_of, used = {}, set()
    for _distance, label_index, line_index in pairs:
        if label_index not in band_of and line_index not in used:
            band_of[label_index] = line_index
            used.add(line_index)

    points, ends, numbers, without_band = [], [], [], []
    for label_index, (number, label) in sorted(enumerate(labels), key=lambda item: item[1][0]):
        numbers.append(number)
        if label_index in band_of:
            band = lines[band_of[label_index]].points
            start, end = band[0], band[-1]
            points.append(start)
            ends.append(end)
        else:
            points.append(label.points[0])
            ends.append(None)
            without_band.append(label.text)
    return points, ends, numbers, without_band


def _shared_positions(points: list[tuple[float, float]], names: list[str]) -> list[str]:
    """"a + b" for points at the same position (e.g. a band drawn twice, labelled twice)."""
    by_position: dict[tuple[float, float], list[str]] = {}
    for point, name in zip(points, names, strict=True):  # one name per point (both per label)
        by_position.setdefault((round(point[0], 3), round(point[1], 3)), []).append(name)
    return [" + ".join(group) for group in by_position.values() if len(group) > 1]


def find_measure_points(shapes: list[Shape]):
    """The measure points of a plan (drawing units), how they were found and,
    for a dm plan, each point's band end or None and its dm number -
    (points, description, ends, numbers)."""
    on_mple = [shape for shape in shapes if shape.layer == MPLE_LAYER]

    taps = [shape for shape in on_mple if shape.kind == "insert"]
    if taps:
        routes = [shape for shape in shapes if shape.layer == ROUTE_LAYER and shape.kind == "polyline"]
        points, routed = _taps_in_route_order(taps, routes)
        names = sorted({tap.name for tap in taps})
        return points, (
            f"{len(taps)} taps ({', '.join(names)}) on {MPLE_LAYER}, {routed} of them ordered along "
            f"{len(routes)} {ROUTE_LAYER} polylines"
        ), None, None

    labels = [
        (int(match.group(1)), shape)
        for shape in on_mple
        if shape.kind == "text" and (match := DM_LABEL_RE.match(shape.text))
    ]
    if labels:
        lines = [shape for shape in on_mple if _is_band(shape)]
        points, ends, numbers, without_band = _dm_points(labels, lines)
        description = f"{len(labels)} dm labels on {MPLE_LAYER}, placed on {len(lines)} band lines"
        if without_band:
            description += f"; {len(without_band)} without a band, placed at the label: {', '.join(without_band)}"
        shared = _shared_positions(points, [label.text for _number, label in sorted(labels, key=lambda item: item[0])])
        if shared:
            description += f"; same position: {', '.join(shared)}"
        return points, description, ends, numbers

    for layer in POLYLINE_LAYERS:
        polylines = [shape for shape in shapes if shape.layer == layer and shape.kind == "polyline"]
        if polylines:
            points = [point for polyline in polylines for point in polyline.points]
            return points, f"{len(points)} vertices of {len(polylines)} polylines on {layer}", None, None

    raise CadReadError(
        f"No measure points found: no taps (block inserts) or 'dm NNN' labels on {MPLE_LAYER} "
        f"and no polylines on {', '.join(POLYLINE_LAYERS)}."
    )


def _cluster_axis_values(values: list[int], tolerance: int) -> tuple[list[int], dict[int, int]]:
    """Cluster close axis values and return representatives plus lookup mapping."""
    if not values:
        return [], {}

    unique_sorted = sorted(set(values))
    groups: list[list[int]] = [[unique_sorted[0]]]

    for value in unique_sorted[1:]:
        if abs(value - groups[-1][-1]) <= tolerance:
            groups[-1].append(value)
        else:
            groups.append([value])

    representatives: list[int] = []
    lookup: dict[int, int] = {}
    for group in groups:
        representative = round(sum(group) / len(group))
        representatives.append(representative)
        for item in group:
            lookup[item] = representative

    return representatives, lookup


def _scaled(point: tuple[float, float]) -> dict:
    return {"x": round(point[0] * 10), "y": round(point[1] * 10)}


def normalize_points(points: list[tuple[float, float]], coord_margin: float, ends=None, numbers=None) -> list[dict]:
    """Points scaled by 10 to integers, relative to the minimum x/y corner, with
    nx/ny (0..1), grid indices gx/gy (x/y values within coord_margin share one),
    one reference point and pos - 1, 2, ... or the given numbers.

    ends: per point the end of its dm band (the point is the start) or None -
    x_end/y_end/nx_end/ny_end in the same frame, which then spans the ends too.
    """
    raw_points = [_scaled(point) for point in points]
    if not raw_points:
        return []
    raw_ends = [None if end is None else _scaled(end) for end in (ends or [None] * len(points))]
    extent = raw_points + [end for end in raw_ends if end]

    # Origin: the minimum x/y corner, so all offsets are >= 0 and nx/ny within 0..1.
    ref_x = min(point["x"] for point in extent)
    ref_y = min(point["y"] for point in extent)

    # Reference point: the one on that corner, else the lowest-x (then lowest-y) one.
    reference = next(
        (point for point in raw_points if point["x"] == ref_x and point["y"] == ref_y),
        min(raw_points, key=lambda point: (point["x"], point["y"])),
    )

    tolerance = max(0, round(float(coord_margin) * 10))
    offset_x_values = [point["x"] - ref_x for point in raw_points]
    offset_y_values = [point["y"] - ref_y for point in raw_points]

    max_x_offset = max(point["x"] - ref_x for point in extent)
    max_y_offset = max(point["y"] - ref_y for point in extent)

    def nx_of(x_offset):
        return 0.0 if max_x_offset <= 0 else round(x_offset / max_x_offset, 6)

    def ny_of(y_offset):
        return 0.0 if max_y_offset <= 0 else round(y_offset / max_y_offset, 6)

    x_representatives, x_lookup = _cluster_axis_values(offset_x_values, tolerance)
    y_representatives, y_lookup = _cluster_axis_values(offset_y_values, tolerance)

    gx_by_rep = {value: index for index, value in enumerate(x_representatives)}
    gy_by_rep = {value: index for index, value in enumerate(y_representatives)}

    result = []
    for index, (point, end) in enumerate(zip(raw_points, raw_ends, strict=True), start=1):  # ends: one per point
        x_offset = point["x"] - ref_x
        y_offset = point["y"] - ref_y
        entry = {
            "pos": numbers[index - 1] if numbers else index,
            "x": x_offset,
            "y": y_offset,
            "nx": nx_of(x_offset),
            "ny": ny_of(y_offset),
            "gx": gx_by_rep[x_lookup[x_offset]],
            "gy": gy_by_rep[y_lookup[y_offset]],
            "reference": point is reference,
        }
        if end:
            entry.update({
                "x_end": end["x"] - ref_x,
                "y_end": end["y"] - ref_y,
                "nx_end": nx_of(end["x"] - ref_x),
                "ny_end": ny_of(end["y"] - ref_y),
            })
        result.append(entry)
    return result


def read_measure_points(path: str, coord_margin: float = 0.2, log=None) -> PlanPoints:
    """Measure points of a .dwg/.dxf file; log(text) gets the progress.
    Raises CadReadError with a message for the user."""
    log = log or (lambda _text: None)
    suffix = os.path.splitext(path)[1].lower()
    started = time.monotonic()
    log(f"Reading the {suffix[1:].upper()} ({os.path.getsize(path) / 1024 / 1024:.1f} MB)")
    shapes = _read_dwg(path) if suffix == ".dwg" else _read_dxf(path)
    log(f"Read {len(shapes)} entities on the DKS layers in {time.monotonic() - started:.1f}s")

    points, description, ends, numbers = find_measure_points(shapes)
    log(f"Measure points: {description}")
    return PlanPoints(points=normalize_points(points, coord_margin, ends, numbers), description=description)


def _is_pdf_orange(color) -> bool:
    if not color or len(color) < 3:
        return False
    red, green, blue = color[:3]
    return (red >= PDF_ORANGE_MIN_RED and PDF_ORANGE_GREEN[0] <= green <= PDF_ORANGE_GREEN[1]
            and blue <= PDF_ORANGE_MAX_BLUE)


def _pdf_bands(page) -> list[list[tuple[float, float]]]:
    """The orange strokes of a PDF page as polylines (unrotated page
    coordinates) - a drawing's connected line pieces are one band; a curve
    counts from its start to its end. Drawings the page's clipping hides
    are left out (_visible_drawings)."""
    bands = []
    for drawing, _clip in _visible_drawings(page):
        if not _is_pdf_orange(drawing.get("color")):
            continue
        chain = []
        for item in drawing["items"]:
            if item[0] not in ("l", "c"):
                continue
            start, end = (item[1].x, item[1].y), (item[-1].x, item[-1].y)
            if chain and math.dist(chain[-1], start) > 1e-3:
                bands.append(chain)
                chain = []
            if not chain:
                chain.append(start)
            chain.append(end)
        if chain:
            bands.append(chain)
    return [band for band in bands if len(band) >= 2 and math.dist(band[0], band[-1]) > 0]


def _pdf_dm_labels(page) -> list[tuple[int, tuple[float, float], str]]:
    """The "dm NNN" texts of a PDF page - also rotated ones: (NNN, centre in
    unrotated page coordinates, text). "dm" and its number may be one word or
    two following each other on a text line."""
    return _pdf_word_labels(page, "dm", DM_LABEL_RE)


def _pdf_word_labels(page, prefix: str, pattern: re.Pattern) -> list[tuple[int, tuple[float, float], str]]:
    """The "<prefix> NNN" texts of a PDF page (`pattern` reads NNN) - also
    rotated ones: (NNN, centre in unrotated page coordinates, text). The
    prefix and its number may be one word or two following each other on a
    text line."""
    lines: dict[tuple[int, int], list] = {}
    for word in page.get_text("words"):
        lines.setdefault((word[5], word[6]), []).append(word)
    labels = []
    for words in lines.values():
        words.sort(key=lambda word: word[7])
        index = 0
        while index < len(words):
            word = words[index]
            parts = [word]
            match = pattern.match(word[4])
            if not match and word[4].lower() == prefix and index + 1 < len(words):
                match = pattern.match(f"{prefix} {words[index + 1][4]}")
                if match:
                    parts.append(words[index + 1])
            if match:
                x0, y0 = min(part[0] for part in parts), min(part[1] for part in parts)
                x1, y1 = max(part[2] for part in parts), max(part[3] for part in parts)
                labels.append((int(match.group(1)), ((x0 + x1) / 2, (y0 + y1) / 2),
                               " ".join(part[4] for part in parts)))
            index += len(parts)
    return labels


def _unit(start, end):
    length = math.dist(start, end)
    return ((end[0] - start[0]) / length, (end[1] - start[1]) / length) if length else (0.0, 0.0)


def _join_pieces(rows: list, pieces: list) -> list:
    """Unlabelled orange pieces continuing a band (in line with it, right
    after its end - a band the export drew in two) appended to it: its end
    moves to the piece's far end. rows: [number, start, end] (changed in
    place); returns the numbers that were joined."""
    joined = []
    remaining = list(pieces)
    changed = True
    while changed and remaining:
        changed = False
        for row in rows:
            _number, start, end = row
            if end is None:
                continue
            direction = _unit(start, end)
            length = math.dist(start, end)
            for piece in remaining:
                near, far = sorted((piece[0], piece[-1]), key=lambda point: math.dist(point, end))
                along = (far[0] - start[0]) * direction[0] + (far[1] - start[1]) * direction[1]
                sideways = [abs((point[0] - start[0]) * direction[1] - (point[1] - start[1]) * direction[0])
                            for point in (near, far)]
                if (max(sideways) <= PDF_JOIN_OFFSET and math.dist(near, end) <= PDF_JOIN_GAP
                        and along > length):
                    row[2] = far
                    joined.append(row[0])
                    remaining.remove(piece)
                    changed = True
                    break
    return joined


def _length_outliers(rows: list) -> list:
    """[{pos, length, expected}] of the bands whose length differs from the
    median of their parallel neighbours (bands running the same way, starting
    close by) by more than PDF_LENGTH_TOLERANCE - most off first."""
    bands = [(number, start, end, math.dist(start, end), _unit(start, end))
             for number, start, end in rows if end is not None and math.dist(start, end) > 0]
    gaps = sorted(min((math.dist(a[1], b[1]) for b in bands if b is not a), default=0) for a in bands)
    usual = gaps[len(gaps) // 2] if gaps else 0
    if not usual:
        return []
    outliers = []
    for number, start, _end, length, direction in bands:
        neighbours = sorted(
            other[3] for other in bands
            if other[0] != number and math.dist(other[1], start) <= PDF_NEIGHBOUR_SPAN * usual
            and other[4][0] * direction[0] + other[4][1] * direction[1] > 0.995
        )
        if len(neighbours) < 2:
            continue
        expected = neighbours[len(neighbours) // 2]
        if expected and abs(length - expected) / expected > PDF_LENGTH_TOLERANCE:
            outliers.append({"pos": number, "length": round(length, 1), "expected": round(expected, 1)})
    return sorted(outliers, key=lambda row: -abs(row["length"] - row["expected"]) / row["expected"])


def read_pdf_dm_bands(page, clip) -> dict | None:
    """The dm sensors of a plan PDF page: per "dm NNN" label its orange band
    (closest label/band pairs first, _dm_points) - the band's start is the end
    at its label (the drawing's direction is arbitrary in a PDF export), the
    red leads (DKS_Vorlauf) are ignored. Positions are fractions of the image
    render_pdf_plan writes for `clip` (0..1, x right, y down).

    A band the export drew in pieces gets its unlabelled continuation
    appended (_join_pieces); bands much shorter or longer than their parallel
    neighbours are named for a check (_length_outliers).

    {"dm_bands": [{"pos", "sx", "sy", "ex", "ey"}] by NNN (ex/ey None for a
    label without a band), "labels", "bands", "without_band", "unlabelled_bands",
    "outside", "joined" (dm NNN), "length_outliers" ([{pos, length, expected}],
    PDF points)} - None without dm labels (no dm plan)."""
    import pymupdf

    labels = _pdf_dm_labels(page)
    if not labels:
        return None
    bands = _pdf_bands(page)
    label_shapes = [(number, Shape("text", MPLE_LAYER, [centre], text=text)) for number, centre, text in labels]
    points, ends, numbers, without_band = _dm_points(label_shapes, [Shape("polyline", MPLE_LAYER, band) for band in bands])

    matrix = page.rotation_matrix

    def fraction(point):
        turned = pymupdf.Point(point) * matrix
        return round((turned.x - clip.x0) / clip.width, 6), round((turned.y - clip.y0) / clip.height, 6)

    centres = [centre for _number, centre, _text in sorted(labels, key=lambda label: label[0])]
    oriented = []
    for number, start, end, centre in zip(numbers, points, ends, centres, strict=True):  # all four per label
        if end is not None and math.dist(centre, end) < math.dist(centre, start):
            start, end = end, start
        oriented.append([number, start, end])
    # The bands no label took: pieces of a band drawn in two, or stray lines.
    taken = {frozenset((tuple(start), tuple(end))) for _number, start, end in oriented if end is not None}
    pieces = [band for band in bands if frozenset((tuple(band[0]), tuple(band[-1]))) not in taken]
    joined = _join_pieces(oriented, pieces)
    outliers = _length_outliers(oriented)

    rows, outside = [], []
    for number, start, end in oriented:
        sx, sy = fraction(start)
        ex, ey = fraction(end) if end is not None else (None, None)
        if not (0 <= sx <= 1 and 0 <= sy <= 1):
            outside.append(f"dm {number:03d}")
            continue
        rows.append({"pos": number, "sx": sx, "sy": sy, "ex": ex, "ey": ey})
    return {
        "dm_bands": rows,
        "labels": len(labels),
        "bands": len(bands),
        "without_band": without_band,
        "unlabelled_bands": len(bands) - (len(labels) - len(without_band)) - len(joined),
        "outside": outside,
        "joined": [f"dm {number:03d}" for number in sorted(joined)],
        "length_outliers": outliers,
    }


# -- smartex mx-va -------------------------------------------------------------------

def _is_mx_blue(color) -> bool:
    return (bool(color) and len(color) >= 3 and color[2] >= MX_BLUE_MIN and color[0] <= MX_OTHER_MAX
            and color[1] <= MX_BLUE_MAX_GREEN)


def _is_mx_green(color) -> bool:
    return (bool(color) and len(color) >= 3 and color[1] >= MX_GREEN_MIN
            and color[0] <= MX_OTHER_MAX and color[2] <= MX_OTHER_MAX)


def _shows_in(rect, clip) -> bool:
    """Whether `rect` (a drawing's, empty for a straight horizontal or
    vertical line) reaches into `clip` (None: no clipping)."""
    if clip is None:
        return True
    if clip.x0 >= clip.x1 or clip.y0 >= clip.y1:
        return False  # an empty clipping shows nothing
    tolerance = PDF_CLIP_TOLERANCE
    return (rect.x1 >= clip.x0 - tolerance and rect.x0 <= clip.x1 + tolerance
            and rect.y1 >= clip.y0 - tolerance and rect.y0 <= clip.y1 + tolerance)


def _visible_drawings(page) -> list:
    """The page's drawn paths with the clipping they show in: [(drawing,
    clip)] - clip the rect of the innermost clipping around it (PyMuPDF's
    "scissor" is already cut to the ones outside it), None without one.
    Paths the clipping hides entirely are left out: a sheet showing a plan
    in a viewport (a PDF placed with a clipping) still holds the rest of
    that plan - invisible lines that would cut the fields apart."""
    clips: dict[int, object] = {}  # nesting level -> scissor of the clipping
    visible = []
    for drawing in page.get_drawings(extended=True):
        level = drawing.get("level", 0)
        # A clipping ends where the nesting returns to its level.
        for ended in [key for key in clips if key >= level]:
            del clips[ended]
        kind = drawing.get("type") or ""
        if kind.startswith("clip"):
            clips[level] = drawing["scissor"]
            continue
        if kind == "group":
            continue
        clip = clips[max(clips)] if clips else None
        if _shows_in(drawing["rect"], clip):
            visible.append((drawing, clip))
    return visible


def _clipped(segment, clip):
    """`segment` ((x, y), (x, y)) cut to the rect `clip` (PDF_CLIP_TOLERANCE
    wider) - None when nothing of it shows (Liang-Barsky)."""
    if clip is None:
        return segment
    (x0, y0), (x1, y1) = segment
    dx, dy = x1 - x0, y1 - y0
    tolerance = PDF_CLIP_TOLERANCE
    t0, t1 = 0.0, 1.0
    for p, q in ((-dx, x0 - clip.x0 + tolerance), (dx, clip.x1 + tolerance - x0),
                 (-dy, y0 - clip.y0 + tolerance), (dy, clip.y1 + tolerance - y0)):
        if p == 0:
            if q < 0:
                return None  # parallel to this edge and outside it
            continue
        t = q / p
        if p < 0:
            t0 = max(t0, t)
        else:
            t1 = min(t1, t)
        if t0 > t1:
            return None
    if t0 == 0.0 and t1 == 1.0:
        return segment
    return (x0 + t0 * dx, y0 + t0 * dy), (x0 + t1 * dx, y0 + t1 * dy)


def _drawing_segments(drawing, clip=None) -> list:
    """The straight pieces of a PDF drawing, ((x, y), (x, y)) in unrotated page
    coordinates - rectangles and quads by their sides, a curve from its start
    to its end - cut to `clip` (_visible_drawings), hidden pieces left out."""
    segments = []
    for item in drawing["items"]:
        if item[0] == "l":
            corners = [item[1], item[2]]
        elif item[0] == "c":
            corners = [item[1], item[-1]]
        elif item[0] == "re":
            corners = [item[1].tl, item[1].tr, item[1].br, item[1].bl, item[1].tl]
        elif item[0] == "qu":
            corners = [item[1].ul, item[1].ur, item[1].lr, item[1].ll, item[1].ul]
        else:
            continue
        for a, b in itertools.pairwise(corners):
            if (a.x, a.y) == (b.x, b.y):
                continue
            segment = _clipped(((a.x, a.y), (b.x, b.y)), clip)
            if segment is not None:
                segments.append(segment)
    return segments


def _on_layer(drawing, layers) -> bool:
    return (drawing.get("layer") or "").startswith(layers)


def _mx_layer_segments(visible, layers, colour, *, other_layers: bool = True) -> list:
    """The visible segments (_visible_drawings: [(drawing, clip)]) of the
    drawings on `layers` (a name or a tuple of names) and of those whose
    stroke passes `colour` - a CAD export puts a box on no layer now and
    then, the fields on a layer of their own. Without `other_layers` only
    those on no layer pass by their colour."""
    def chosen(drawing):
        if _on_layer(drawing, layers):
            return True
        if not other_layers and drawing.get("layer"):
            return False
        return colour(drawing.get("color"))

    return [segment for drawing, clip in visible if chosen(drawing)
            for segment in _drawing_segments(drawing, clip)]


def _crossing(a, b) -> bool:
    """Whether segments a and b cross (not just touch)."""
    def side(p, q, r):
        return (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])
    return (side(b[0], b[1], a[0]) * side(b[0], b[1], a[1]) < 0
            and side(a[0], a[1], b[0]) * side(a[0], a[1], b[1]) < 0)


def _touching_groups(segments: list) -> list[list[int]]:
    """Indexes of the segments, grouped by touching: ends within MX_TOUCH or crossing."""
    parent = list(range(len(segments)))

    def root(index):
        while parent[index] != index:
            parent[index] = parent[parent[index]]
            index = parent[index]
        return index

    # Each segment in every cell its reach (MX_TOUCH around it) covers -
    # segments that may touch share a cell.
    cell = 10.0
    buckets: dict[tuple[int, int], list[int]] = {}
    for index, (a, b) in enumerate(segments):
        for bx in range(int((min(a[0], b[0]) - MX_TOUCH) // cell), int((max(a[0], b[0]) + MX_TOUCH) // cell) + 1):
            for by in range(int((min(a[1], b[1]) - MX_TOUCH) // cell), int((max(a[1], b[1]) + MX_TOUCH) // cell) + 1):
                buckets.setdefault((bx, by), []).append(index)
    for members in buckets.values():
        for position, i in enumerate(members):
            for j in members[position + 1:]:
                if root(i) == root(j):
                    continue
                if (min(math.dist(p, q) for p in segments[i] for q in segments[j]) <= MX_TOUCH
                        or _crossing(segments[i], segments[j])):
                    parent[root(j)] = root(i)
    groups: dict[int, list[int]] = {}
    for index in range(len(segments)):
        groups.setdefault(root(index), []).append(index)
    return list(groups.values())


def _mx_box(members: list) -> dict | None:
    """The crossed box among touching segments: two diagonals as long as each
    other, crossing in their middles, every other stroke within their reach.
    {centre, diagonal, angle (degrees, the long side's reading direction)}."""
    ends = [point for segment in members for point in segment]
    for position, a in enumerate(members):
        length = math.dist(*a)
        if not length:
            continue
        middle = ((a[0][0] + a[1][0]) / 2, (a[0][1] + a[1][1]) / 2)
        for b in members[position + 1:]:
            if abs(math.dist(*b) - length) > MX_BOX_TOLERANCE * length:
                continue
            if math.dist(middle, ((b[0][0] + b[1][0]) / 2, (b[0][1] + b[1][1]) / 2)) > MX_BOX_TOLERANCE * length:
                continue
            if not _crossing(a, b):
                continue
            if any(math.dist(point, middle) > length / 2 * (1 + MX_BOX_TOLERANCE) + MX_TOUCH for point in ends):
                continue
            # Each corner of one diagonal is joined to both of the other's: the longer side reads along.
            sides = [(b[0][0] - a[0][0], b[0][1] - a[0][1]), (b[1][0] - a[0][0], b[1][1] - a[0][1])]
            dx, dy = max(sides, key=lambda side: math.hypot(*side))
            # Text reads left to right, a vertical one upwards (PDF y runs down).
            if dx < -1e-6 or (abs(dx) <= 1e-6 and dy > 0):
                dx, dy = -dx, -dy
            return {"centre": middle, "diagonal": length, "angle": round(math.degrees(math.atan2(dy, dx)))}
    return None


def _mx_samples(strokes) -> list:
    points = []
    for x1, y1, x2, y2 in strokes:
        count = max(1, int(math.dist((x1, y1), (x2, y2)) / MX_GLYPH_STEP))
        points += [(x1 + (x2 - x1) * i / count, y1 + (y2 - y1) * i / count) for i in range(count + 1)]
    return points


_MX_TEMPLATE_SAMPLES: dict = {}


def _mx_one_way(points, strokes) -> float:
    return sum(min(_segment_distance(point, (x1, y1), (x2, y2)) for x1, y1, x2, y2 in strokes)
               for point in points) / len(points)


def _mx_glyph(strokes) -> str:
    """The template character of a glyph (strokes in text heights, see
    MX_GLYPHS) - "?" when none fits well and clearly."""
    if not _MX_TEMPLATE_SAMPLES:
        _MX_TEMPLATE_SAMPLES.update({char: _mx_samples(template) for char, template in MX_GLYPHS.items()})
    samples = _mx_samples(strokes)
    ranked = sorted(
        (max(_mx_one_way(samples, template), _mx_one_way(_MX_TEMPLATE_SAMPLES[char], strokes)), char)
        for char, template in MX_GLYPHS.items()
    )
    best, second = ranked[0], ranked[1]
    return best[1] if best[0] <= MX_GLYPH_MAX and second[0] - best[0] >= MX_GLYPH_MARGIN else "?"


def _mx_read_strokes(strokes: list) -> list[tuple[str, tuple[float, float]]]:
    """The "mx NN" labels in one line of stroked text: strokes ((u, v), (u,
    v)) in the text's frame (u along it, v down). Glyphs are the strokes
    overlapping along u; each is matched against MX_GLYPHS. Returns [(NN or
    None for a label that can't be read, centre (u, v))]."""
    top = min(min(a[1], b[1]) for a, b in strokes)
    base = max(max(a[1], b[1]) for a, b in strokes)
    height = base - top
    if height <= 0:
        return []
    glyphs: list[list] = []
    right = None
    for a, b in sorted(strokes, key=lambda stroke: min(stroke[0][0], stroke[1][0])):
        if right is not None and min(a[0], b[0]) <= right + 0.05 * height:
            glyphs[-1].append((a, b))
            right = max(right, a[0], b[0])
        else:
            glyphs.append([(a, b)])
            right = max(a[0], b[0])
    text = ""
    for glyph in glyphs:
        left = min(min(a[0], b[0]) for a, b in glyph)
        text += _mx_glyph([((a[0] - left) / height, (base - a[1]) / height, (b[0] - left) / height,
                            (base - b[1]) / height) for a, b in glyph])

    def centre(first, last):
        span = [point for glyph in glyphs[first:last] for stroke in glyph for point in stroke]
        return ((min(p[0] for p in span) + max(p[0] for p in span)) / 2,
                (min(p[1] for p in span) + max(p[1] for p in span)) / 2)

    labels = [(int(match.group(1)), centre(match.start(), match.end())) for match in _MX_TEXT_RE.finditer(text)]
    return labels or [(None, centre(0, len(glyphs)))]


def _mx_stroke_labels(ink: list, boxes: list[dict]) -> list[tuple[int | None, tuple[float, float]]]:
    """The "mx NN" labels the export drew as lines: the strokes that aren't a
    box, turned into the reading direction of their closest box, grouped into
    lines of text (MX_LABEL_GAP) and read glyph by glyph. [(NN or None,
    centre in page coordinates)]."""
    if not ink:
        return []
    gap = MX_LABEL_GAP * sorted(box["diagonal"] for box in boxes)[len(boxes) // 2]
    by_angle: dict[int, list] = {}
    for stroke in ink:
        middle = ((stroke[0][0] + stroke[1][0]) / 2, (stroke[0][1] + stroke[1][1]) / 2)
        closest = min(boxes, key=lambda box: math.dist(box["centre"], middle))
        by_angle.setdefault(closest["angle"], []).append(stroke)
    return [label for angle, strokes in by_angle.items() for label in _mx_labels_at(strokes, angle, gap)]


def _mx_labels_at(strokes: list, angle: int, gap: float) -> list[tuple[int | None, tuple[float, float]]]:
    """The labels among `strokes` written at `angle` (degrees): turned into
    the text's frame (u along it, v down), grouped into lines of text - an
    overlap across, at most `gap` along - and read (_mx_read_strokes)."""
    cos, sin = math.cos(math.radians(angle)), math.sin(math.radians(angle))
    turned = [((a[0] * cos + a[1] * sin, -a[0] * sin + a[1] * cos), (b[0] * cos + b[1] * sin, -b[0] * sin + b[1] * cos))
              for a, b in strokes]
    boxes_of = [(min(a[0], b[0]), min(a[1], b[1]), max(a[0], b[0]), max(a[1], b[1])) for a, b in turned]
    parent = list(range(len(turned)))

    def root(index):
        while parent[index] != index:
            parent[index] = parent[parent[index]]
            index = parent[index]
        return index

    # Each stroke in every cell its reach (gap along, MX_TOUCH across) covers -
    # strokes that may join share a cell.
    buckets: dict[tuple[int, int], list[int]] = {}
    for index, (u0, v0, u1, v1) in enumerate(boxes_of):
        for bu in range(int((u0 - gap) // gap), int((u1 + gap) // gap) + 1):
            for bv in range(int((v0 - MX_TOUCH) // gap), int((v1 + MX_TOUCH) // gap) + 1):
                buckets.setdefault((bu, bv), []).append(index)
    for members in buckets.values():
        for position, i in enumerate(members):
            for j in members[position + 1:]:
                a, b = boxes_of[i], boxes_of[j]
                # One line of text: overlapping across it, a small gap along it.
                if (root(i) != root(j) and max(a[1], b[1]) <= min(a[3], b[3]) + MX_TOUCH
                        and max(a[0], b[0]) - min(a[2], b[2]) <= gap):
                    parent[root(j)] = root(i)
    lines: dict[int, list] = {}
    for index, stroke in enumerate(turned):
        lines.setdefault(root(index), []).append(stroke)
    # The centres back in page coordinates.
    return [(number, (u * cos - v * sin, u * sin + v * cos))
            for line in lines.values() for number, (u, v) in _mx_read_strokes(line)]


def read_pdf_mx_fields(page, clip) -> dict | None:
    """The smartex mx-va sensors of a plan PDF page and their measuring fields.

    A sensor is a crossed box (MX_MARKER_LAYER or blue strokes) - its
    position the box's middle - labelled "mx NN" next to it: PDF text, or
    the label drawn as lines in the CAD's single stroke font (read by
    MX_GLYPHS). Every label goes to the closest box (closest pairs first).
    The fields are the green outlines (MX_FIELD_LAYERS or green strokes),
    only as far as the page shows them (_visible_drawings),
    handed on as plain segments - the backend finds the field around each
    sensor (helper/mx_va_plan.py). Positions are fractions of the image
    render_pdf_plan writes for `clip` (0..1, x right, y down).

    {"mx_markers": [{"pos", "x", "y"}] by NN, "mx_fields": [[x1, y1, x2,
    y2], ...], "mx_boxes", "mx_labels" (counts), "mx_method" ("text" |
    "strokes"), "mx_unread" (labels that couldn't be read), "mx_without_label"
    (boxes, [x, y]), "mx_duplicates" (NN read twice - the first counts),
    "mx_outside" ("mx NN" off the rendered plan)} - None without crossed
    boxes, or with neither the marker layer nor a readable label (no mx-va plan)."""
    import pymupdf

    visible = _visible_drawings(page)
    has_layer = any(_on_layer(drawing, MX_MARKER_LAYER) for drawing, _clip in visible)
    # With the marker layer, a blue stroke on another layer is something
    # else (a lead, a label) - one on no layer is a box the export left out.
    blue = _mx_layer_segments(visible, MX_MARKER_LAYER, _is_mx_blue, other_layers=not has_layer)
    boxes, in_boxes = [], set()
    for group in _touching_groups(blue):
        box = _mx_box([blue[index] for index in group]) if len(group) >= 6 else None
        if box:
            boxes.append(box)
            in_boxes.update(group)
    if not boxes:
        return None
    words = _pdf_word_labels(page, "mx", MX_LABEL_RE)
    if words:
        method, labels = "text", [(number, centre) for number, centre, _text in words]
    else:
        method = "strokes"
        labels = _mx_stroke_labels([segment for index, segment in enumerate(blue) if index not in in_boxes], boxes)
    if not has_layer and not any(number is not None for number, _centre in labels):
        return None

    matrix = page.rotation_matrix

    def fraction(point):
        turned = pymupdf.Point(point) * matrix
        return round((turned.x - clip.x0) / clip.width, 6), round((turned.y - clip.y0) / clip.height, 6)

    reach = MX_LABEL_REACH * sorted(box["diagonal"] for box in boxes)[len(boxes) // 2]
    pairs = sorted(
        (math.dist(centre, box["centre"]), label_index, box_index)
        for label_index, (_number, centre) in enumerate(labels)
        for box_index, box in enumerate(boxes)
        if math.dist(centre, box["centre"]) <= reach
    )
    label_of: dict[int, int] = {}
    taken = set()
    for _distance, label_index, box_index in pairs:
        if label_index in taken or box_index in label_of:
            continue
        label_of[box_index] = label_index
        taken.add(label_index)

    markers, duplicates, outside, unread, without_label = {}, [], [], [], []
    for box_index, box in enumerate(boxes):
        x, y = fraction(box["centre"])
        if box_index not in label_of:
            without_label.append([x, y])
            continue
        number = labels[label_of[box_index]][0]
        if number is None:
            unread.append([x, y])
        elif number in markers:
            duplicates.append(number)
        elif not (0 <= x <= 1 and 0 <= y <= 1):
            outside.append(f"mx {number:02d}")
        else:
            markers[number] = {"pos": number, "x": x, "y": y}
    fields = []
    for a, b in _mx_layer_segments(visible, MX_FIELD_LAYERS, _is_mx_green):
        (x1, y1), (x2, y2) = fraction(a), fraction(b)
        fields.append([round(x1, 5), round(y1, 5), round(x2, 5), round(y2, 5)])
    return {
        "mx_markers": [markers[number] for number in sorted(markers)],
        "mx_fields": fields,
        "mx_boxes": len(boxes),
        "mx_labels": sum(1 for number, _centre in labels if number is not None),
        "mx_method": method,
        "mx_unread": unread,
        "mx_without_label": without_label,
        "mx_duplicates": sorted(set(duplicates)),
        "mx_outside": outside,
    }


def render_pdf_plan(path: str, png_out: str, max_pixels: int = PDF_MAX_PIXELS, log=None) -> str:
    """Renders a plan PDF as Lageplan PNG to png_out (see the module docstring);
    returns what was rendered. Raises CadReadError with a message for the user."""
    description, _sensors = render_pdf_plan_with_sensors(path, png_out, max_pixels, log)
    return description


def render_pdf_plan_with_dm(path: str, png_out: str, max_pixels: int = PDF_MAX_PIXELS, log=None):
    """render_pdf_plan, and the dm sensors of the rendered page
    (read_pdf_dm_bands, None on a plan without dm labels): (description, dm)."""
    description, sensors = render_pdf_plan_with_sensors(path, png_out, max_pixels, log)
    dm = {key: value for key, value in (sensors or {}).items() if not key.startswith("mx_")}
    return description, dm or None


def render_pdf_plan_with_sensors(path: str, png_out: str, max_pixels: int = PDF_MAX_PIXELS, log=None):
    """render_pdf_plan, and the sensors read on the rendered page: the dm
    bands (read_pdf_dm_bands) and the mx-va sensors with their fields
    (read_pdf_mx_fields, its keys start with "mx_") in one dict - None on a
    plan with neither: (description, sensors)."""
    import pymupdf

    log = log or (lambda _text: None)
    log(f"Reading the PDF ({os.path.getsize(path) / 1024 / 1024:.1f} MB)")
    try:
        doc = pymupdf.open(path)
    except Exception as exc:  # any parser error means: not readable
        raise CadReadError(f"This PDF can't be read ({type(exc).__name__}: {exc}).") from exc
    with doc:
        if not doc.page_count:
            raise CadReadError("The PDF has no pages.")
        page, count, layers = doc[0], 0, set()
        for candidate in doc:
            count, layers = 0, set()
            for drawing in candidate.get_drawings():
                layer = drawing.get("layer") or ""
                if layer.startswith(PDF_PLAN_LAYERS):
                    count += 1
                    layers.add(layer)
            if count:
                page = candidate
                break

        # The whole page, as large as the original - nothing is cut off, the
        # user crops the Lageplan in the wizard.
        clip = page.rect
        if count:
            what = (f"page {page.number + 1} of {doc.page_count}, the whole page with {count} drawings "
                    f"on the plan layers {', '.join(sorted(layers))}")
        else:
            what = f"page 1 of {doc.page_count} (no plan layers {', '.join(PDF_PLAN_LAYERS)} - the whole page)"

        zoom = max_pixels / max(clip.width, clip.height)
        pixmap = page.get_pixmap(matrix=pymupdf.Matrix(zoom, zoom), clip=clip, alpha=False)
        pixmap.save(png_out)
        try:
            dm = read_pdf_dm_bands(page, clip)
        except Exception as exc:  # noqa: BLE001 - the Lageplan stands without its dm sensors
            log(f"Warning: the dm sensors could not be read ({type(exc).__name__}: {exc})")
            dm = None
        if dm is not None:
            log(f"dm sensors: {dm['labels']} labels, {dm['bands']} orange bands, "
                f"{len(dm['without_band'])} label(s) without a band, {dm['unlabelled_bands']} band(s) without a label")
            if dm["joined"]:
                log(f"dm sensors drawn in pieces, joined: {', '.join(dm['joined'])}")
            if dm["length_outliers"]:
                log("dm sensors unlike their neighbours in length: " + ", ".join(
                    f"dm {row['pos']:03d} ({row['length']:.0f} instead of ~{row['expected']:.0f})"
                    for row in dm["length_outliers"][:20]))
        try:
            mx = read_pdf_mx_fields(page, clip)
        except Exception as exc:  # noqa: BLE001 - the Lageplan stands without its mx-va sensors
            log(f"Warning: the mx-va sensors could not be read ({type(exc).__name__}: {exc})")
            mx = None
        if mx is not None:
            log(f"mx-va sensors: {mx['mx_boxes']} sensor boxes, {mx['mx_labels']} labels read "
                f"({mx['mx_method']}), {len(mx['mx_fields'])} field lines")
            if mx["mx_unread"] or mx["mx_without_label"]:
                log(f"mx-va sensors: {len(mx['mx_unread'])} label(s) unreadable, "
                    f"{len(mx['mx_without_label'])} box(es) without a label")
            if mx["mx_duplicates"]:
                log("mx-va sensors read twice (the first counts): "
                    + ", ".join(f"mx {number:02d}" for number in mx["mx_duplicates"]))
        sensors = {**(dm or {}), **(mx or {})}
        return f"{what}: {pixmap.width} x {pixmap.height} px", sensors or None


# -- command line ------------------------------------------------------------------

def _rss_mb() -> int | None:
    """Resident memory of this process in MB (Linux /proc), None if unknown."""
    try:
        with open("/proc/self/status", encoding="ascii") as handle:
            for line in handle:
                if line.startswith("VmRSS:"):
                    return int(line.split()[1]) // 1024
    except (OSError, ValueError, IndexError):
        pass
    return None


def log(message: str) -> None:
    rss = _rss_mb()
    memory = f" {rss} MB" if rss is not None else ""
    elapsed = time.monotonic() - _STARTED
    print(f"[{datetime.now(UTC):%H:%M:%S} +{elapsed:.1f}s{memory}] {message}", file=sys.stderr, flush=True)


@contextmanager
def heartbeat(task: str):
    """Logs "Still <task>" every HEARTBEAT_SECONDS while the block runs - a
    long silent read would otherwise look like a hung container."""
    stop = threading.Event()
    started = time.monotonic()

    def beat():
        while not stop.wait(HEARTBEAT_SECONDS):
            log(f"Still {task} ({time.monotonic() - started:.0f}s)")

    thread = threading.Thread(target=beat, daemon=True)
    thread.start()
    try:
        yield
    finally:
        stop.set()
        thread.join(timeout=1)


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Print the measure points of a DWG/DXF plan as JSON, render a plan PDF as PNG, "
                    "or read the sensor names of a Klemmliste PDF."
    )
    parser.add_argument("input", help="Path of the .dwg, .dxf or .pdf file.")
    parser.add_argument(
        "--coord-margin",
        type=float,
        default=0.2,
        help="Merge close X/Y values within this margin before assigning row/column indices (default: 0.2).",
    )
    parser.add_argument("--png-out", help="PDF only: where the Lageplan PNG is written.")
    parser.add_argument("--klemmliste", action="store_true",
                        help="PDF only: print the sensor names of a Klemmliste as JSON.")
    args = parser.parse_args()

    if not os.path.isfile(args.input):
        log(f"Input file does not exist: {args.input}")
        return 2
    if args.klemmliste:
        # klemmliste.py lies next to this script (also in the image) - found from any working directory.
        sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
        from klemmliste import read_klemmliste

        try:
            # PyMuPDF's table finder prints tips ("Consider using the pymupdf_layout
            # package ...") to stdout, which carries only the JSON - dropped.
            with heartbeat("reading the Klemmliste"), redirect_stdout(io.StringIO()):
                result = read_klemmliste(args.input, log=log)
        except Exception as exc:  # noqa: BLE001 - a broken PDF: the reason is for the user
            log(f"The Klemmliste can't be read: {type(exc).__name__}: {exc}")
            return 2
        for warning in result["warnings"]:
            log(f"Warning: {warning}")
        print(json.dumps(result), flush=True)
        if not result["rows"]:
            log(result["warnings"][-1] if result["warnings"] else "No sensors found")
            return 2
        log(f"Done: {len(result['rows'])} sensors")
        return 0
    if os.path.splitext(args.input)[1].lower() == ".pdf":
        if not args.png_out:
            parser.error("a PDF needs --png-out")
        try:
            with heartbeat("rendering the plan"):
                description, sensors = render_pdf_plan_with_sensors(args.input, args.png_out, log=log)
        except CadReadError as exc:
            log(str(exc))
            return 2
        if sensors is not None:
            # A dm or mx-va plan: its sensors as one JSON object on stdout (the
            # backend places them on the new Lageplan of a smartex dm / mx-va location).
            print(json.dumps(sensors), flush=True)
        log(f"Done: Lageplan from {description}")
        return 0
    try:
        with heartbeat("reading the plan"):
            result = read_measure_points(args.input, coord_margin=args.coord_margin, log=log)
    except CadReadError as exc:
        log(str(exc))
        return 2
    print(json.dumps(result.points), flush=True)
    log(f"Done: {len(result.points)} measure points")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
