"""The stored history of the heatmap v2 maxima (helper/heatmap_peak_history.py,
heatmap_peaks.py tracks, ProgeoHeatmapPeaks, the update_heatmap_peaks task)."""
from datetime import datetime

import numpy as np
import pytest

from progeo.helper import plan_meters
from progeo.helper.heatmap_field import Field, Limits
from progeo.helper.heatmap_peak_history import (
    block_start,
    completed_until,
    db_time,
    snapshot_times,
    surface_locations,
    update_all,
    update_plan,
)
from progeo.helper.heatmap_peaks import TRACK_GAP, assign_tracks, open_tracks
from progeo.tests import factories as f
from progeo.v1.models import Account, ProgeoHeatmapPeaks, ProgeoLageplan, ProgeoMeasurement

NOW = datetime(2026, 12, 10, 13, 0)


def test_blocks_of_six_hours_local_time():
    assert block_start(datetime(2026, 12, 10, 5, 59, 30)) == datetime(2026, 12, 10, 0, 0)
    assert block_start(datetime(2026, 12, 10, 6, 0)) == datetime(2026, 12, 10, 6, 0)
    assert completed_until(datetime(2026, 12, 10, 13, 0)) == datetime(2026, 12, 10, 12, 0)


# -- tracks ---------------------------------------------------------------------------------

# An L in metres: the band y 0..9 over the whole width, the column x 0..12 up to y 20.
L = np.array([[0, 0], [30, 0], [30, 9], [12, 9], [12, 20], [0, 20]], dtype=float)


def _field():
    sites = [(x, y, 1.0 + x / 10) for x in (2, 6, 10) for y in (2, 7, 12, 17)] + [(x, y, 2.0) for x in (16, 22, 28) for y in (2, 7)]
    return Field(sites, "cubic", 0.001, Limits(areas=[L], tolerance=0.3))


def _peak(x, y, value=1.0):
    return {"x_m": x, "y_m": y, "value": value}


def test_open_tracks_are_those_of_the_last_snapshots():
    snapshots = [[{**_peak(1, 1), "track": 4}], [{**_peak(2, 2), "track": 4}, {**_peak(5, 5), "track": 2}]]
    assert open_tracks(snapshots) == {4: (1, 1), 2: (5, 5)}  # the newest position of each
    old = [[]] * TRACK_GAP + [[{**_peak(9, 9), "track": 1}]]
    assert open_tracks(old) == {}


def test_a_maximum_continues_its_track_only_along_a_line_inside_the_area():
    field = _field()
    assert field.spacing > 4.1
    previous = [[{**_peak(11, 12), "track": 1}]]
    # 1 m away in the column: the same maximum.
    peaks = [_peak(10, 9.5)]
    assert assign_tracks(peaks, previous, field, counter=1) == 1 and peaks[0]["track"] == 1
    # 4 m away, but across the notch of the L: a new one.
    peaks = [_peak(13, 8.5)]
    assert assign_tracks(peaks, previous, field, counter=1) == 2 and peaks[0]["track"] == 2


def test_each_track_takes_one_maximum_the_highest_first():
    field = _field()
    previous = [[{**_peak(6, 7), "track": 3}]]
    peaks = [_peak(6.5, 7, 9.0), _peak(5.5, 7, 8.0)]
    assert assign_tracks(peaks, previous, field, counter=3) == 4
    assert [p["track"] for p in peaks] == [3, 4]


# -- snapshots of a location -----------------------------------------------------------------


@pytest.fixture
def surface(monkeypatch):
    monkeypatch.setattr(plan_meters, "image_size", lambda plan: (1000, 500))
    account = Account.objects.using(f.DB).get(pk=1)
    location = f.make_location(account, project_id=941003, project_type=7)
    plan = ProgeoLageplan.objects.using(f.DB).create(
        location=location, lageplan="lageplan/history.png", is_active=True,
        reference_x=0, reference_y=500, meters_per_pixel=0.1,
    )
    for nr, (nx, ny) in enumerate([(0.1, 0.1), (0.5, 0.1), (0.1, 0.9), (0.5, 0.9), (0.3, 0.5)], start=1):
        f.make_measure_point(location, nr, name=f"H-{nr}", nx=nx, ny=ny)
    device = f.make_device(location, raw_hash="941003-01")
    # Blocks 00-06 and 06-12 are over at 13:00; 12-18 is still running.
    for hour, minute in ((1, 0), (2, 0), (7, 0), (8, 0), (12, 30)):
        f.make_measurement(device, pairs=[1, 1, 1, 1, 9], fetched_at=db_time(datetime(2026, 12, 10, hour, minute)))
    queryset = ProgeoMeasurement.objects.using(f.DB).filter(device__location=location)
    return location, plan, device, queryset


def test_snapshot_times_are_the_last_run_of_each_block(surface):
    _location, _plan, device, queryset = surface
    until = completed_until(NOW)
    times = snapshot_times(queryset, {device.pk: False}, None, until)
    assert [block_start(t) for t in times] == [datetime(2026, 12, 10, 0, 0), datetime(2026, 12, 10, 6, 0)]
    assert [t.hour for t in times] == [2, 8]
    assert snapshot_times(queryset, {device.pk: False}, times[0], until) == times[1:]


def test_update_plan_stores_the_snapshots_once(surface):
    location, plan, _device, queryset = surface
    answer = update_plan(location, f.DB, plan, queryset, now=NOW)
    assert (answer["added"], answer["skipped"]) == (2, 0)
    rows = list(ProgeoHeatmapPeaks.objects.using(f.DB).filter(lageplan=plan).order_by("at"))
    assert [row.at.hour for row in rows] == [2, 8]
    first, second = rows
    assert first.config["count"] == 30 and first.unit == "mV" and first.runs == 2 and second.runs == 4
    assert first.peaks[0]["sensor"] == 5 and not first.peaks[0]["edge"]
    # The hill stays: the second snapshot continues track 1.
    assert first.peaks[0]["track"] == second.peaks[0]["track"] == 1 and second.tracks == 1
    # Nothing new: nothing added.
    assert update_plan(location, f.DB, plan, queryset, now=NOW)["added"] == 0
    # Rebuilt: the same two again.
    assert update_plan(location, f.DB, plan, queryset, now=NOW, days=2, rebuild=True)["added"] == 2
    assert ProgeoHeatmapPeaks.objects.using(f.DB).filter(lageplan=plan).count() == 2


def test_an_uncalibrated_plan_is_left_alone(surface):
    location, plan, _device, queryset = surface
    ProgeoLageplan.objects.using(f.DB).filter(pk=plan.pk).update(meters_per_pixel=None)
    plan.refresh_from_db(using=f.DB)
    answer = update_plan(location, f.DB, plan, queryset, now=NOW)
    assert answer["added"] == 0 and answer["skipped"] == 0 and answer["reason"] == "uncalibrated"
    assert answer["events"] == {"created": 0, "followed": 0, "completed": 0, "failed": 0}


def test_only_surface_locations_take_part(surface):
    location, _plan, _device, _queryset = surface
    account = Account.objects.using(f.DB).get(pk=1)
    dm = f.make_location(account, project_id=941004, project_type=1)
    found = {loc.pk for loc, _db in surface_locations()}
    assert location.pk in found and dm.pk not in found
    totals = update_all(location_id=location.pk, now=NOW)
    assert (totals["locations"], totals["plans"], totals["added"], totals["failed"]) == (1, 1, 2, [])
