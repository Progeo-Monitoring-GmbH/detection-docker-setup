"""Load of the measure-event scan (helper/measure_events/scan.py, rules-4):
float32 loading, month windows (chunked == the whole series), incremental
scans and the pause between devices/projects. No network: the test
locations have no coordinates, so no outdoor climate is asked for."""

from datetime import datetime, timedelta

import numpy as np
import pytest
from django.core.management import call_command
from django.core.management.base import CommandError

from progeo.helper.measure_events import DETECTOR_VERSION, scan, store
from progeo.helper.measure_events.pipeline import detect, detect_windowed
from progeo.helper.measure_events.store import data_span, load_device_series
from progeo.tests import test_measure_events_store as store_tests
from progeo.tests.factories import make_account, make_device, make_location
from progeo.tests.measure_events_synth import START, add_box, add_leak, add_step, flat
from progeo.v1.models import ProgeoDevice, ProgeoMeasureEvent, ProgeoMeasureEventScan, ProgeoMeasurement

DB = store_tests.DB
PROJECT = store_tests.PROJECT
day = store_tests.day


def long_series():
    """75 days from 1 Jan (three months): a leak, a step, a box and a leak late on 31 Jan."""
    ts, ep, wp = flat(days=75, sensors=8)
    add_leak(wp, ts, [1, 2], at=day(10) + np.timedelta64(3, "h"))
    add_step(wp, ts, [4], at=day(40) + np.timedelta64(3, "h"))
    add_box(wp, ts, [6], at=day(50) + np.timedelta64(9, "h"))
    add_leak(wp, ts, [3, 5], at=day(30) + np.timedelta64(20, "h"))
    return ts, ep, wp


def summary(events):
    return [(e.onset_at, e.predicted, e.pair_indices, e.scores) for e in events]


@pytest.fixture
def location():
    return make_location(make_account(), project_id=PROJECT)


@pytest.fixture
def long_device(location):
    device = make_device(location, type=ProgeoDevice.DeviceType.NODE, hardware="smartex mx")
    store_tests.write_series(device, *long_series())
    return device


@pytest.fixture
def leak_device(location):
    device = make_device(location, type=ProgeoDevice.DeviceType.NODE, hardware="smartex mx")
    store_tests.write_series(device, *store_tests.series())
    return device


def found(events_by_device):
    def progress(device, events, span):
        events_by_device.setdefault(device.pk, []).extend(events)
    return progress


# ---------------------------------------------------------------------------- loading

def test_load_device_series_fills_float32_arrays_chunk_by_chunk(location, monkeypatch):
    device = make_device(location, sensor_count=2)
    ts, ep, wp = flat(days=1, sensors=3)
    store_tests.write_series(device, ts, ep, wp)
    ProgeoMeasurement.objects.using(DB).filter(device=device, last_fetched=store_tests.naive(ts[5])).update(
        eigenpotenzial=[1, 2, 3, 4], wirkpotenzial=[5, 6, 7, 8, 9])  # wider than sensor_count and the rest
    ProgeoMeasurement.objects.using(DB).filter(device=device, last_fetched=store_tests.naive(ts[7])).update(
        eigenpotenzial=[])  # skipped
    monkeypatch.setattr(store, "LOAD_CHUNK_ROWS", 7)  # several chunks
    loaded_ts, loaded_ep, loaded_wp = load_device_series(DB, device, None, None)
    assert loaded_ep.dtype == loaded_wp.dtype == np.float32 and loaded_ts.dtype == np.dtype("datetime64[us]")
    assert loaded_ep.shape == loaded_wp.shape == (47, 5)
    keep = np.arange(48) != 7
    np.testing.assert_array_equal(loaded_ts, ts[keep].astype("datetime64[us]"))
    np.testing.assert_array_equal(loaded_wp[:5, :3], wp[:5])
    assert loaded_wp[5].tolist() == [5, 6, 7, 8, 9] and np.isnan(loaded_ep[5, 4])
    assert np.isnan(loaded_ep[:5, 3:]).all()


def test_load_without_lead_and_the_data_span(leak_device):
    start, end = datetime(2026, 1, 10), datetime(2026, 1, 12)
    assert load_device_series(DB, leak_device, start, end)[0][0] == np.datetime64("2026-01-07T00:00")  # baseline lead
    exact = load_device_series(DB, leak_device, start, end, lead_days=0)[0]
    assert exact[0] == np.datetime64(start) and exact[-1] == np.datetime64(end)
    assert data_span(DB, leak_device, start, end) == (start, end)
    assert data_span(DB, leak_device, None, None) == (datetime(2026, 1, 1), datetime(2026, 1, 20, 23, 30))
    assert data_span(DB, leak_device, datetime(2027, 1, 1), None) == (None, None)


# ---------------------------------------------------------------------------- windows

def test_scan_reads_month_by_month_and_finds_what_the_whole_series_gives(long_device, monkeypatch):
    """Chunked (each month read from the database with its lead and post days) == unchunked
    (the whole series in memory, detect_windowed) == one detect() over all of it here."""
    reads = []
    real = store.SeriesWindows.load

    def spy(self, start, end):
        loaded = real(self, start, end)
        plain = load_device_series(DB, self.device, start, end, lead_days=0)  # what each window needs
        reads.append((start, len(loaded[0]), all(np.array_equal(a, b, equal_nan=True)
                                                 for a, b in zip(loaded, plain, strict=True))))
        return loaded

    monkeypatch.setattr(store.SeriesWindows, "load", spy)
    events = {}
    scan.run_scan(PROJECT, dry_run=True, progress=found(events))
    chunked = events[long_device.pk]
    ts, ep, wp = load_device_series(DB, long_device, None, None)
    # January, February, March - each from a month (chunk_lead_days) before
    assert [start for start, *_ in reads] == [datetime(2025, 12, 1), datetime(2026, 1, 1), datetime(2026, 1, 29)]
    assert all(same for *_, same in reads) and max(rows for _, rows, _ in reads) < len(ts)
    assert len(chunked) == 4
    assert summary(chunked) == summary(detect_windowed(ts, ep, wp)) == summary(detect(ts, ep, wp))


def test_saved_events_of_a_monthly_scan_are_the_unchunked_ones(long_device):
    scan.run_scan(PROJECT)
    saved = ProgeoMeasureEvent.objects.using(DB).filter(device=long_device).order_by("onset_at")
    ts, ep, wp = load_device_series(DB, long_device, None, None)
    expected = detect(ts, ep, wp)
    assert [(e.onset_at, e.predicted, e.pair_indices) for e in saved] == \
        [(e.onset_at, e.predicted, e.pair_indices) for e in expected]


# ---------------------------------------------------------------------------- incremental

def last_scan():
    return ProgeoMeasureEventScan.objects.using(DB).order_by("-pk").first()


def test_a_scan_without_start_goes_on_from_the_last_one(leak_device):
    first = scan.run_scan(PROJECT)
    assert first["incremental"] == {leak_device.pk: None}  # no scan before: the whole history
    row = last_scan()
    assert row.stats["device_to"] == {str(leak_device.pk): "2026-01-20T23:30:00"}

    again = scan.run_scan(PROJECT)
    since = datetime(2026, 1, 20, 23, 30) - timedelta(days=scan.DEFAULT_PARAMS["chunk_post_days"])
    assert again["incremental"] == {leak_device.pk: since}
    assert last_scan().period_from >= since
    assert again["events"]["leak"] == 1  # the leak (9 Jan) lies in the 14 days judged again: matched, not doubled
    assert ProgeoMeasureEvent.objects.using(DB).filter(device=leak_device).count() == 1

    full = scan.run_scan(PROJECT, full=True)
    assert full["incremental"] == {} and full["events"]["leak"] == 1
    assert last_scan().period_from == datetime(2026, 1, 1)


def test_another_detector_version_or_a_new_device_scans_the_whole_history(leak_device, location):
    scan.run_scan(PROJECT)
    ProgeoMeasureEventScan.objects.using(DB).update(detector_version="rules-3")
    assert scan.run_scan(PROJECT, dry_run=True)["incremental"] == {leak_device.pk: None}
    ProgeoMeasureEventScan.objects.using(DB).update(detector_version=DETECTOR_VERSION)
    newcomer = make_device(location, type=ProgeoDevice.DeviceType.NODE, hardware="smartex mx")
    store_tests.write_series(newcomer, *store_tests.series())
    result = scan.run_scan(PROJECT, dry_run=True)
    assert result["incremental"][newcomer.pk] is None and result["incremental"][leak_device.pk] is not None


def test_dry_runs_and_failed_scans_do_not_count_as_the_last_scan(leak_device, monkeypatch):
    scan.run_scan(PROJECT, dry_run=True)
    assert not ProgeoMeasureEventScan.objects.using(DB).exists()
    scan.run_scan(PROJECT)
    ProgeoMeasureEventScan.objects.using(DB).update(status=ProgeoMeasureEventScan.Status.FAILED)
    assert scan.run_scan(PROJECT, dry_run=True)["incremental"] == {leak_device.pk: None}


def test_a_device_scan_counts_for_that_device_only(leak_device, location):
    other = make_device(location, type=ProgeoDevice.DeviceType.NODE, hardware="smartex mx")
    store_tests.write_series(other, *store_tests.series())
    scan.run_scan(PROJECT, device_id=leak_device.pk)
    result = scan.run_scan(PROJECT, dry_run=True)
    assert result["incremental"][leak_device.pk] is not None and result["incremental"][other.pk] is None


def test_command_full_and_from_exclude_each_other_and_pause_is_not_negative(leak_device):
    with pytest.raises(CommandError, match="--full"):
        call_command("detect_measure_events", str(PROJECT), "--full", "--from", "2026-01-05")
    with pytest.raises(CommandError, match="--pause"):
        call_command("detect_measure_events", str(PROJECT), "--pause", "-1")


def test_command_full_scans_everything(leak_device, capsys):
    call_command("detect_measure_events", str(PROJECT))
    call_command("detect_measure_events", str(PROJECT), "--full")
    assert last_scan().period_from == datetime(2026, 1, 1) and last_scan().stats["incremental"] == {}


# ---------------------------------------------------------------------------- throttling

def test_pause_between_the_devices(leak_device, location, monkeypatch):
    store_tests.write_series(make_device(location, type=ProgeoDevice.DeviceType.NODE), *store_tests.series(sensors=None))
    slept = []
    monkeypatch.setattr(scan.time, "sleep", slept.append)
    scan.run_scan(PROJECT, dry_run=True, pause=2.5)
    assert slept == [2.5]  # between the two devices, not before the first or after the last
    slept.clear()
    scan.run_scan(PROJECT, dry_run=True)
    assert slept == []


def test_command_pauses_between_the_projects(leak_device, monkeypatch, capsys):
    from progeo.management.commands import detect_measure_events as command

    other = make_location(make_account(), project_id=PROJECT + 1)
    store_tests.write_series(make_device(other, type=ProgeoDevice.DeviceType.NODE), *store_tests.series(sensors=None))
    slept = []
    monkeypatch.setattr(command.time, "sleep", slept.append)
    monkeypatch.setattr(scan.time, "sleep", slept.append)
    call_command("detect_measure_events", "--all", "--dry-run", "--pause", "4")
    assert slept == [4.0]  # one device per project: only between the two projects
    assert "2 projects scanned" in capsys.readouterr().out


def test_start_of_the_series_is_kept_on_the_grid(location):
    """A series not starting on the half hour: the cells are anchored at the step all the same."""
    device = make_device(location, type=ProgeoDevice.DeviceType.NODE, hardware="smartex mx")
    ts, ep, wp = store_tests.series()
    store_tests.write_series(device, ts + np.timedelta64(7, "m"), ep, wp)
    events = {}
    scan.run_scan(PROJECT, dry_run=True, progress=found(events))
    (event,) = events[device.pk]
    assert event.onset_at.minute in (0, 30) and event.predicted == "leak"
    assert START.astype(datetime) < event.onset_at


def test_the_staff_task_goes_on_from_the_last_scan_and_answers_json(leak_device):
    import json

    from progeo.tasks import run_measure_event_scan

    assert run_measure_event_scan(PROJECT)["incremental"] == {str(leak_device.pk): None}
    result = run_measure_event_scan(PROJECT)
    assert result["incremental"] == {str(leak_device.pk): "2026-01-06T23:30:00"}
    json.dumps(result)


def test_a_scan_of_an_explicit_period_does_not_move_the_incremental_cursor(location):
    """Full scan up to 20 Jan (say: June), more data comes, a scan from 1 Mar on (say: October):
    the next incremental scan still goes on from 20 Jan - February is not skipped."""
    device = make_device(location, type=ProgeoDevice.DeviceType.NODE, hardware="smartex mx")
    ts, ep, wp = flat(days=80, sensors=8)
    add_leak(wp, ts, [1, 2], at=day(45))  # 15 Feb: between the two scans
    early = ts < day(20)
    store_tests.write_series(device, ts[early], ep[early], wp[early])
    scan.run_scan(PROJECT)
    assert last_scan().stats["chain"] is True
    assert last_scan().stats["device_from"] == {str(device.pk): None}
    store_tests.write_series(device, ts, ep, wp)  # the data came in since
    scan.run_scan(PROJECT, start=datetime(2026, 3, 1))
    explicit = last_scan()
    assert explicit.stats["chain"] is False and explicit.stats["device_to"][str(device.pk)] == "2026-03-21T23:30:00"
    assert explicit.stats["device_from"] == {str(device.pk): "2026-03-01T00:00:00"}
    scan.run_scan(PROJECT, end=datetime(2026, 3, 10))  # an explicit end does not count either
    result = scan.run_scan(PROJECT)
    since = datetime(2026, 1, 20, 23, 30) - timedelta(days=scan.DEFAULT_PARAMS["chunk_post_days"])
    assert result["incremental"] == {device.pk: since}
    assert result["events"]["leak"] == 1  # the February leak is found
    assert scan.run_scan(PROJECT, dry_run=True)["incremental"] == {
        device.pk: datetime(2026, 3, 21, 23, 30) - timedelta(days=scan.DEFAULT_PARAMS["chunk_post_days"])}



@pytest.mark.parametrize("pulldown, floor", [(136, 25.0), (72, 15.0), (40, 15.0), (24, 15.0), (8, 25.0)])
def test_the_scan_hands_the_noise_floor_of_the_devices_pulldown_to_the_detector(location, monkeypatch, pulldown, floor):
    device = make_device(location, type=ProgeoDevice.DeviceType.NODE, hardware="smartex mx", pull_resistance=pulldown)
    store_tests.write_series(device, *store_tests.series())
    seen = []
    real = scan.detect

    def spy(*args, noise_floor=None, **kwargs):
        seen.append(noise_floor)
        return real(*args, noise_floor=noise_floor, **kwargs)

    monkeypatch.setattr(scan, "detect", spy)
    scan.run_scan(PROJECT, dry_run=True)
    assert seen and all(value == pytest.approx(floor, abs=0.01) for value in seen)
