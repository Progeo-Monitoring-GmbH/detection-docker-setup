"""Heatmap v2 time slices (helper/heatmap_slices.py): the pure steps, checked
against the spec's examples (ProGeo_Heatmap_Spezifikation.md 3.1-3.3)."""
import math
from datetime import datetime, timedelta

import pytest
from django.utils import timezone

from progeo.helper import plan_meters
from progeo.helper.heatmap_slices import (
    QUALITY_RUNS,
    SliceBuilder,
    animation_indices,
    build_frames,
    detrended_sigma,
    drawing_of,
    quantity_values,
    ratio_values,
    sigma_scale,
)
from progeo.tests import factories as f
from progeo.v1.models import Account, ProgeoLageplan


def test_quantities_follow_the_legacy_channels():
    # ohne (sp) = eigen, mit (tp) = wirk: the legacy "WP" is mit - ohne.
    assert quantity_values([10, 20], [15, 18], "diff") == [5, -2]
    assert quantity_values([10, 20], [15, 18], "sum") == [25, 38]
    assert quantity_values([10, 20], [15, 18], "wp") == [15, 18]
    assert quantity_values([10, 20], [15, 18], "ep") == [10, 20]
    # geobase: µV -> mV, a missing electrode (stored 0, listed 1-based) is no value.
    assert quantity_values([0, 2000], [0, 5000], "diff", 0.001, missing=[1]) == [None, 3.0]


def test_ratio_per_run_before_the_mean():
    # Spec 3.1: runs (A, B) = (2, 6) and (12, 12) -> A 0.5 and 1, mean 0.75 (not 7/8).
    runs = [{"A": 2, "B": 6}, {"A": 12, "B": 12}]
    ratios = [ratio_values(run)["A"] for run in runs]
    assert sum(ratios) / len(ratios) == 0.75
    # A run with mean 0 gives no quotient.
    assert ratio_values({"A": 1, "B": -1}) == {}


def test_detrended_sigma_ignores_a_linear_trend():
    line = [(t * 60.0, 3 + 0.5 * t) for t in range(10)]
    assert detrended_sigma(line) == 0
    assert detrended_sigma(line[:4]) is None  # fewer than 5 values
    assert detrended_sigma([(0.0, v) for v in range(6)]) is None  # no spread in time
    noisy = [(t * 60.0, 3 + 0.5 * t + (1 if t % 2 else -1)) for t in range(10)]
    assert 0.9 < detrended_sigma(noisy) < 1.2


def test_sigma_scale_is_the_90_percent_quantile():
    assert sigma_scale([None, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) == 9
    assert sigma_scale([None, 0]) is None


def test_animation_keeps_first_and_last_of_at_most_20():
    picked = animation_indices(25)
    assert len(picked) == 20 and picked[0] == 0 and picked[-1] == 24
    assert animation_indices(5) == [0, 1, 2, 3, 4]


def test_products():
    assert drawing_of(7) == "surface" and drawing_of(9) == "surface" and drawing_of(2) == "surface"
    assert drawing_of(3) == "circles" and drawing_of(11) == "circles"
    assert drawing_of(1) is None  # smartex dm keeps v1


class _Builder(SliceBuilder):
    """SliceBuilder on in-memory runs: {device: [(pk, time, [eigen], [wirk])]}."""

    def __init__(self, runs, **kwargs):
        super().__init__(None, {}, dict.fromkeys(runs, False), **kwargs)
        self._data = {pk: (device, at, eigen, wirk) for device, rows in runs.items() for pk, at, eigen, wirk in rows}

    def load_times(self, since, until):
        from progeo.helper.heatmap_slices import DeviceRuns

        by_device = {}
        for pk, (device, at, _e, _w) in self._data.items():
            by_device.setdefault(device, []).append((pk, at))
        self.timelines = {device: DeviceRuns(device, rows) for device, rows in by_device.items()}

    def _load_values(self, rows):
        from progeo.helper.heatmap_slices import Run

        for pk, at, device in rows:
            _device, _at, eigen, wirk = self._data[pk]
            values = quantity_values(eigen, wirk, self.quantity)
            self._runs[pk] = Run(pk, device, at, {1 + i: v for i, v in enumerate(values) if v is not None})


def _runs(device, start, values):
    return [(device * 1000 + i, start + timedelta(minutes=30 * i), [0, 0], list(v)) for i, v in enumerate(values)]


def test_window_per_device_and_difference():
    start = datetime(2026, 12, 1, 8, 0)
    runs = {1: _runs(1, start, [(2, 6), (12, 12), (4, 4)]), 2: _runs(2, start, [(1, 1), (3, 3), (5, 5)])}
    builder = _Builder(runs, quantity="wp", count=2)
    (frame,) = build_frames(builder, "average", [start + timedelta(minutes=30)])
    # Device 1 and 2 measure sensors 1-2 alike here: the window takes the last 2 runs of each.
    assert frame["meta"]["available_count"] == 4
    assert frame["meta"]["devices"] == {"1": 2, "2": 2}
    assert frame["values"][1]["dsp"] == (2 + 12 + 1 + 3) / 4
    assert frame["values"][1]["samples"] == 4

    builder = _Builder(runs, quantity="wp", count=1)
    (diff,) = build_frames(builder, "difference", [start, start + timedelta(hours=1)], direction="d+")
    assert diff["meta"]["mode"] == "difference"
    assert diff["values"][1]["dsp"] == (4 + 5) / 2 - (2 + 1) / 2
    builder = _Builder(runs, quantity="wp", count=1)
    (back,) = build_frames(builder, "difference", [start, start + timedelta(hours=1)], direction="d-")
    assert back["values"][1]["dsp"] == -diff["values"][1]["dsp"]


def test_ratio_frame_matches_the_spec_example():
    start = datetime(2026, 12, 1, 8, 0)
    runs = {1: [(1, start, [0, 0], [2, 6]), (2, start + timedelta(minutes=30), [0, 0], [12, 12])]}
    builder = _Builder(runs, quantity="wp", count=2, ratio=True)
    (frame,) = build_frames(builder, "average", [start + timedelta(hours=1)])
    assert frame["values"][1]["dsp"] == 0.75
    assert frame["meta"]["value_unit"] == "1"


def test_quality_window_and_reference():
    start = datetime(2026, 12, 1, 0, 0)
    values = [(t % 2 * 2, t % 2 * 2) for t in range(2 * QUALITY_RUNS)]  # sensor 1 alternates 0 / 2
    runs = {1: [(i, start + timedelta(minutes=30 * i), [0, 0], list(v)) for i, v in enumerate(values)]}
    builder = _Builder(runs, quantity="wp", count=1)
    (frame,) = build_frames(builder, "average", [start + timedelta(minutes=30 * (2 * QUALITY_RUNS - 1))])
    quality = frame["values"][1]["quality"]
    assert quality["samples"] == QUALITY_RUNS and quality["reference_samples"] == QUALITY_RUNS
    assert math.isclose(quality["sigma"], quality["reference_sigma"], rel_tol=0.05)
    assert frame["meta"]["quality"]["sigma_scale"] is not None


# -- the endpoints ---------------------------------------------------------------

PERMS = ("module_locations_enabled", "module_measurements_enabled")


@pytest.fixture
def v2_world(monkeypatch):
    # The plan's image isn't on disk in the tests: its size, read from the file header otherwise.
    monkeypatch.setattr(plan_meters, "image_size", lambda plan: (1000, 500))
    account = Account.objects.using(f.DB).get(pk=1)
    location = f.make_location(account, project_id=941001, project_type=7)
    plan = ProgeoLageplan.objects.using(f.DB).create(
        location=location, lageplan="lageplan/v2.png", is_active=True,
        reference_x=0, reference_y=500, meters_per_pixel=0.1,
    )
    for nr, (nx, ny) in enumerate([(0.1, 0.1), (0.5, 0.1), (0.1, 0.9), (0.5, 0.9)], start=1):
        f.make_measure_point(location, nr, nx=nx, ny=ny)
    device = f.make_device(location, raw_hash="941001-01")
    now = timezone.now()
    for minutes, pairs in ((90, [1, 2, 3, 4]), (60, [3, 4, 5, 6]), (30, [5, 6, 7, 8])):
        f.make_measurement(device, pairs=pairs, fetched_at=now - timedelta(minutes=minutes))
    user = f.make_user(perms=PERMS)
    f.make_access(location, user)
    return location, plan, user, now


def _ms(moment):
    if timezone.is_naive(moment):
        moment = timezone.make_aware(moment)
    return round(moment.timestamp() * 1000)


def test_heatmap_v2_average_window(api_client, v2_world):
    location, _plan, user, now = v2_world
    api_client.force_authenticate(user=user)
    body = api_client.get(f"/v1/location/{location.pk}/heatmap_v2/",
                          {"time": _ms(now - timedelta(minutes=45)), "count": 2, "quantity": "wp"}).json()
    assert body["drawing"] == "surface"
    assert body["lageplan"]["calibration"] == [0, 100, 0, 50]
    assert [p["nr"] for p in body["points"]] == [1, 2, 3, 4]
    # Point 1 at nx 0.1 / ny 0.1 of a 1000 x 500 image: 10 m right, 45 m up.
    assert body["points"][0]["x_m"] == pytest.approx(10) and body["points"][0]["y_m"] == pytest.approx(45)
    (frame,) = body["frames"]
    # The two runs up to T (90 and 60 minutes ago).
    assert frame["meta"]["available_count"] == 2
    assert frame["values"]["1"]["dsp"] == 2 and frame["values"]["4"]["dsp"] == 5
    assert body["lageplan"]["heat_limitations"] == []


def test_heatmap_v2_answers_the_plans_heat_limitations(api_client, v2_world):
    location, plan, user, now = v2_world
    plan.heat_limitations = [
        {"id": "a1", "name": "Feld A", "points": [[0, 0], [0.6, 0], [0.6, 1], [0, 1]]},
        {"id": "c1", "name": "", "kind": "cutout", "points": [[0.2, 0.2], [0.3, 0.2], [0.3, 0.3]]},
        {"id": "b1", "name": "Fuge", "kind": "barrier", "points": [[0.3, 0], [0.3, 1]]},
        # Incomplete or unknown: left out.
        {"id": "x1", "kind": "area", "points": [[0, 0], [1, 1]]},
        {"id": "x2", "kind": "wall", "points": [[0, 0], [1, 1], [1, 0]]},
        "not a limitation",
    ]
    plan.save(using=f.DB, update_fields=["heat_limitations"])
    api_client.force_authenticate(user=user)
    body = api_client.get(f"/v1/location/{location.pk}/heatmap_v2/", {"time": _ms(now)}).json()
    limits = body["lageplan"]["heat_limitations"]
    assert [(limit["id"], limit["kind"]) for limit in limits] == [("a1", "area"), ("c1", "cutout"), ("b1", "barrier")]
    assert limits[0] == {"id": "a1", "name": "Feld A", "kind": "area", "points": [[0, 0], [0.6, 0], [0.6, 1], [0, 1]]}


def test_heatmap_v2_refuses_without_time_scale_or_for_dm(api_client, v2_world):
    location, plan, user, now = v2_world
    api_client.force_authenticate(user=user)
    url = f"/v1/location/{location.pk}/heatmap_v2/"
    # No silent fallback to the newest run.
    assert api_client.get(url).json()["reason"].startswith("Missing parameter: time")
    assert api_client.get(url, {"time": _ms(now - timedelta(hours=5))}).json()["code"] == "no_data"
    ProgeoLageplan.objects.using(f.DB).filter(pk=plan.pk).update(meters_per_pixel=None)
    assert api_client.get(url, {"time": _ms(now)}).json()["code"] == "uncalibrated"
    type(location).objects.using(f.DB).filter(pk=location.pk).update(project_type=1)
    assert api_client.get(url, {"time": _ms(now)}).json()["code"] == "unsupported"


def test_heatmap_exclusions_version(api_client, v2_world):
    location, _plan, user, _now = v2_world
    url = f"/v1/location/{location.pk}/heatmap_exclusions/"
    api_client.force_authenticate(user=user)
    assert api_client.get(url).json()["points"] == []
    # Saving needs the advanced heatmap.
    assert api_client.post(url, {"version": 0, "points": [2]}, format="json").status_code == 403
    editor = f.make_user(perms=(*PERMS, "module_heatmap_advanced"))
    f.make_access(location, editor)
    api_client.force_authenticate(user=editor)
    saved = api_client.post(url, {"version": 0, "points": [3, 2, 3]}, format="json").json()
    assert (saved["version"], saved["points"]) == (1, [2, 3])
    stale = api_client.post(url, {"version": 0, "points": []}, format="json")
    assert stale.status_code == 409 and stale.json()["points"] == [2, 3]
    stored = api_client.get(url).json()
    assert (stored["version"], stored["points"]) == (1, [2, 3])
