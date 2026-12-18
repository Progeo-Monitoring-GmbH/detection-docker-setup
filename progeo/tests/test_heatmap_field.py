"""Heatmap v2 in the backend (helper/heatmap_field.py, heatmap_peaks.py): the
port against the frontend's golden file, the rule that a maximum is only
traced back along a line inside the heat limitations, and the reference
configuration end to end."""
import json
import math
from datetime import timedelta
from pathlib import Path

import numpy as np
import pytest
from django.utils import timezone

from progeo.helper import plan_meters
from progeo.helper.heatmap_field import Field, Limits, find_peaks, limits_of
from progeo.helper.heatmap_peaks import ALGO_VERSION, REFERENCE, PeakConfig, config_hash, frame_sites, reference_peaks
from progeo.tests import factories as f
from progeo.v1.models import Account, ProgeoLageplan, ProgeoMeasurement

GOLDEN = json.loads((Path(__file__).parent / "fixtures" / "heatmap_v2_golden.json").read_text(encoding="utf-8"))


def _close(actual, expected, rel=1e-7):
    if expected is None or actual is None:
        return actual is expected
    return abs(actual - expected) <= rel * max(1.0, abs(expected))


@pytest.mark.parametrize("case", GOLDEN["cases"], ids=[c["name"] for c in GOLDEN["cases"]])
def test_port_matches_the_frontend(case):
    plan = case["plan"]
    sites = [(s["x"], s["y"], s["value"]) for s in case["sites"]]
    limits = limits_of(plan)
    want = case["expected"]

    field = Field(sites, case["method"], case["lambda"], limits)
    assert _close(field.spacing, want["spacing"])
    assert field.notes == want["notes"]
    probes = np.array([[x, y] for x, y, _v in want["probes"]])
    values, _coverage = field.sample(probes[:, 0], probes[:, 1])
    wrong = [(x, y, v, got) for (x, y, v), got in zip(want["probes"], values.tolist(), strict=True)
             if not _close(None if math.isnan(got) else got, v)]
    assert wrong == []

    coarse = field.raster(plan["calibration"], plan["width"], plan["height"], want["raster"]["width"], want["raster"]["height"])
    got = [float(v) if m else None for v, m in zip(coarse.values, coarse.mask, strict=True)]
    assert [i for i, (a, b) in enumerate(zip(got, want["raster"]["values"], strict=True)) if not _close(a, b)] == []

    _field, peaks = find_peaks(sites, plan["calibration"], plan["width"], plan["height"], case["method"], case["lambda"], limits)
    assert [(round(p.x, 6), round(p.y, 6), p.edge) for p in peaks] == [
        (round(p["x"], 6), round(p["y"], 6), p["edge"]) for p in want["peaks"]
    ]
    assert all(_close(p.value, w["value"]) for p, w in zip(peaks, want["peaks"], strict=True))


# -- tracing a place back to a measure point ---------------------------------------------

# An L in metres: the band y 0..9 over the whole width, the column x 0..12 up to y 20.
L = np.array([[0, 0], [30, 0], [30, 9], [12, 9], [12, 20], [0, 20]], dtype=float)


def _field(**limits):
    sites = [(x, y, 1.0 + x / 10) for x in (2, 6, 10) for y in (2, 7, 12, 17)] + [(x, y, 2.0) for x in (16, 22, 28) for y in (2, 7)]
    return Field(sites, "cubic", 0.001, Limits(**{"areas": [L], "tolerance": 0.3, **limits}))


def test_a_line_leaving_the_area_is_no_reference():
    field = _field()
    # (11, 12) is in the column; (14, 8.5) is nearer than (6, 12) but the line cuts through the notch.
    assert not field.sees((11, 12), (14, 8.5))
    assert field.sees((11, 12), (6, 12))
    near = {"nr": 1, "name": "band", "x_m": 14, "y_m": 8.5}
    far = {"nr": 2, "name": "column", "x_m": 6, "y_m": 12}
    point, distance = field.nearest_seen(11, 12, [near, far])
    assert point["nr"] == 2 and distance == pytest.approx(5)
    # Seen from the band, the band point is fine.
    assert field.nearest_seen(15, 5, [near, far])[0]["nr"] == 1


def test_cutouts_borders_and_points_beside_the_outline():
    cutout = np.array([[18, 2], [20, 2], [20, 6], [18, 6]], dtype=float)
    border = np.array([[8, 9.5], [8, 20]], dtype=float)
    field = _field(cutouts=[cutout], barriers=[border])
    assert not field.sees((16, 4), (22, 4))  # across the cut-out
    assert field.sees((16, 7), (22, 7))  # above it
    assert not field.sees((6, 15), (10, 15))  # across the hard border
    # A point 0.2 m beside the column's outline still belongs to it (tolerance 0.3 m) ...
    assert field.sees((10, 15), (12.2, 15))
    # ... one 1 m beside it doesn't.
    assert not field.sees((10, 15), (13, 15))
    # Nothing in the cut-out itself.
    assert not field.sees((16, 4), (19, 4))


def test_without_limits_every_point_counts():
    sites = [(0, 0, 1.0), (10, 0, 2.0), (0, 10, 3.0), (10, 10, 4.0), (5, 5, 9.0)]
    field = Field(sites)
    assert field.sees((5, 5), (0, 0)) and field.sees((1, 9), (10, 0))


# -- the reference configuration ---------------------------------------------------------------


def test_reference_configuration():
    assert PeakConfig(method="cubic", quantity="diff", ratio=False, count=30, lam=0.001) == REFERENCE
    assert ALGO_VERSION == 2


def test_frame_sites_merge_places_and_skip_exclusions():
    points = [
        {"nr": 1, "x_m": 0.0, "y_m": 0.0}, {"nr": 2, "x_m": 0.0, "y_m": 0.0},
        {"nr": 3, "x_m": 5.0, "y_m": 0.0}, {"nr": 4, "x_m": 9.0, "y_m": 1.0},
    ]
    assert frame_sites({1: 2.0, 2: 4.0, 3: 7.0, 4: None}, points) == [(0.0, 0.0, 3.0), (5.0, 0.0, 7.0)]
    assert frame_sites({1: 2.0, 2: 4.0, 3: 7.0}, points, excluded=[2, 3]) == [(0.0, 0.0, 2.0)]


def test_config_hash_follows_what_the_maxima_depend_on():
    geometry = {"calibration": [0, 30, 0, 20], "width": 600, "height": 400, "heat_limitations": []}
    points = [{"nr": 1, "x_m": 1.0, "y_m": 2.0}]
    base = config_hash(REFERENCE, geometry, points, [])
    assert base == config_hash(REFERENCE, geometry, points, [])
    # A plan in memory (0) and the same one from the database (-0.0): one history.
    as_stored = {**geometry, "calibration": [-0.0, 30.0, 0.0, 20.0], "width": 600.0}
    assert base == config_hash(REFERENCE, as_stored, points, [])
    assert base != config_hash(REFERENCE, geometry, points, [1])
    assert base != config_hash(PeakConfig(count=10), geometry, points, [])
    assert base != config_hash(REFERENCE, {**geometry, "heat_limitations": [{"kind": "area", "points": [[0, 0]]}]}, points, [])


@pytest.fixture
def peak_world(monkeypatch):
    monkeypatch.setattr(plan_meters, "image_size", lambda plan: (1000, 500))
    account = Account.objects.using(f.DB).get(pk=1)
    location = f.make_location(account, project_id=941002, project_type=7)
    plan = ProgeoLageplan.objects.using(f.DB).create(
        location=location, lageplan="lageplan/peaks.png", is_active=True,
        reference_x=0, reference_y=500, meters_per_pixel=0.1,
    )
    corners = [(0.1, 0.1), (0.5, 0.1), (0.1, 0.9), (0.5, 0.9), (0.3, 0.5)]
    for nr, (nx, ny) in enumerate(corners, start=1):
        f.make_measure_point(location, nr, name=f"P-{nr}", nx=nx, ny=ny)
    device = f.make_device(location, raw_hash="941002-01")
    now = timezone.now()
    for minutes in (90, 60, 30):
        f.make_measurement(device, pairs=[1, 1, 1, 1, 9], fetched_at=now - timedelta(minutes=minutes))
    return location, plan, now


def test_reference_peaks_of_a_location(peak_world):
    location, plan, now = peak_world
    queryset = ProgeoMeasurement.for_account(location.account, using=f.DB).filter(device__location=location)
    result = reference_peaks(location, f.DB, plan, now, queryset)
    assert result["config"]["count"] == 30 and result["algo_version"] == ALGO_VERSION
    assert result["frame"]["runs"] == 3  # all there are, up to 30
    top = result["peaks"][0]
    # The middle point (30 m, 25 m) is the hill; it is traced back to it.
    assert top["rank"] == 1 and not top["edge"]
    assert top["x_m"] == pytest.approx(30, abs=0.2) and top["y_m"] == pytest.approx(25, abs=0.2)
    assert (top["sensor"], top["sensor_name"]) == (5, "P-5")
    assert top["value"] == pytest.approx(9, abs=0.05)
