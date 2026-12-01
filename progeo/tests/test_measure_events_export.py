"""Export of the training data (helper/measure_events/export.py)."""

import csv
import json

import numpy as np
import pytest
from django.core.management import call_command
from django.core.management.base import CommandError

from progeo.helper.measure_events.climate import dew_point
from progeo.helper.measure_events.export import export_dataset
from progeo.helper.measure_events.params import DETECTOR_VERSION
from progeo.helper.measure_events.store import load_device_series, save_review
from progeo.helper.measure_events.window import CLIMATE_CHANNELS, climate_window, event_window
from progeo.tests import test_measure_events_store as store_tests
from progeo.tests.factories import make_user
from progeo.v1.models import ProgeoOutdoorClimate

PROJECT = store_tests.PROJECT
DB = store_tests.DB
# The fixtures of the store tests (pytest finds them in this module).
location = store_tests.location
leak_device = store_tests.leak_device


@pytest.fixture
def anna():
    return make_user(username="anna.test", staff=True)


@pytest.fixture
def ben():
    return make_user(username="ben.test", staff=True)


@pytest.fixture
def open_event(leak_device):
    return store_tests.saved_event(leak_device)


def labels(path):
    with open(path / "labels.csv", encoding="utf-8", newline="") as handle:
        return list(csv.DictReader(handle))


def test_export_only_reviewed_by_default(tmp_path, open_event, anna):
    assert export_dataset([PROJECT], tmp_path / "none") == {"events": 0, "windows": 0}
    save_review(DB, open_event, anna, {"leak": 100}, sensor_orders=open_event.sensor_orders)
    stats = export_dataset([PROJECT], tmp_path)
    assert stats["events"] == 1 and stats["windows"] == len(open_event.pair_indices)
    data = np.load(tmp_path / "windows.npz")
    assert data["x"].shape == (stats["windows"], 3, 480) and data["x"].dtype == np.float32
    assert data["mask"].shape == (stats["windows"], 480) and data["mask"].dtype == bool
    assert data["mean"].shape == (1, 480) and data["event_row"].dtype == np.int32
    assert set(data["event_row"]) == {0} and data["mask"].any()
    assert data["climate"].shape == (1, 4, 480) and data["climate"].dtype == np.float32
    assert np.isnan(data["climate"]).all()  # no outdoor climate stored, the device measures none


def test_export_unreviewed_on_request(tmp_path, open_event):
    stats = export_dataset(None, tmp_path, include_unreviewed=True)
    row = labels(tmp_path)[0]
    assert stats["events"] == 1 and row["review_count"] == "0" and json.loads(row["ratings"]) == {}
    assert json.loads(row["mean_ratings"]) == {}
    assert json.loads(row["window_review_count"]) == {"3": 0, "4": 0, "5": 0}


def test_export_keeps_disagreeing_reviewers(tmp_path, open_event, anna, ben):
    save_review(DB, open_event, anna, {"leak": 100}, sensor_orders=[3])
    save_review(DB, open_event, ben, {"leak": 50, "box": 25}, sensor_orders=[3])
    export_dataset([PROJECT], tmp_path)
    row = labels(tmp_path)[0]
    assert json.loads(row["ratings"]) == {"anna.test": {"3": {"leak": 100}}, "ben.test": {"3": {"leak": 50, "box": 25}}}
    assert json.loads(row["mean_ratings"]) == {"leak": 75.0, "box": 25.0} and row["review_count"] == "2"
    assert row["project_id"] == str(PROJECT) and row["event_id"] == str(open_event.pk) and row["row"] == "0"
    assert json.loads(row["sensor_orders"]) == list(open_event.sensor_orders)
    assert row["complete"] == str(open_event.complete) and row["detector_version"] == open_event.detector_version
    assert json.loads(row["features"]) == open_event.features and json.loads(row["scores"]) == open_event.scores
    assert json.loads(row["export_params"]) == {
        "step_min": 30, "window_before_cells": 144, "window_after_cells": 336, "baseline_days": 3,
        "detector_version": DETECTOR_VERSION,
    }


def test_window_matches_event_window_of_the_series(tmp_path, open_event, anna, leak_device):
    save_review(DB, open_event, anna, {"leak": 100}, sensor_orders=open_event.sensor_orders)
    export_dataset([PROJECT], tmp_path)
    ts, ep, wp = load_device_series(DB, leak_device, None, None)
    x, mask, mean = event_window(ts, ep, wp, open_event.onset_at, open_event.pair_indices)
    data = np.load(tmp_path / "windows.npz")
    assert (data["mask"] == mask).all()
    assert np.allclose(data["x"], x, equal_nan=True) and np.allclose(data["mean"][0], mean, equal_nan=True)


def test_refuses_to_overwrite_without_force(tmp_path, open_event, anna):
    save_review(DB, open_event, anna, {"leak": 100}, sensor_orders=open_event.sensor_orders)
    export_dataset([PROJECT], tmp_path)
    with pytest.raises(FileExistsError):
        export_dataset([PROJECT], tmp_path)
    assert export_dataset([PROJECT], tmp_path, force=True)["events"] == 1


def test_command_writes_files_and_refuses_overwrite(tmp_path, open_event, anna):
    save_review(DB, open_event, anna, {"leak": 100}, sensor_orders=open_event.sensor_orders)
    out = tmp_path / "sub" / "dir"
    call_command("export_measure_events", "--project", str(PROJECT), "--out", str(out))
    assert (out / "windows.npz").exists() and (out / "labels.csv").exists()
    with pytest.raises(CommandError):
        call_command("export_measure_events", "--out", str(out))
    call_command("export_measure_events", "--out", str(out), "--force", "--include-unreviewed")


def test_project_named_twice_is_exported_once(tmp_path, open_event, anna):
    save_review(DB, open_event, anna, {"leak": 100}, sensor_orders=open_event.sensor_orders)
    stats = export_dataset([PROJECT, PROJECT], tmp_path)
    assert stats == {"events": 1, "windows": len(open_event.pair_indices)}
    assert [row["event_id"] for row in labels(tmp_path)] == [str(open_event.pk)]


def test_climate_channels_of_the_event(tmp_path, open_event, anna, leak_device, location):
    """Outdoor temperature, humidity, dew point (Open-Meteo, stored) and the device's own dew point."""
    ts, ep, wp = store_tests.series()
    hours = (ts - store_tests.START) / np.timedelta64(1, "h")
    temp, rh = 12 + 4 * np.sin(2 * np.pi * hours / 24), np.full(len(ts), 65.0)
    store_tests.write_series(leak_device, ts, ep, wp, temp=temp, rh=rh)
    hourly = store_tests.START + np.arange(20 * 24) * np.timedelta64(60, "m")
    outdoor_temp = 3 + 2 * np.sin(2 * np.pi * np.arange(len(hourly)) / 24)
    ProgeoOutdoorClimate.objects.using(DB).bulk_create([
        ProgeoOutdoorClimate(location=location, hour=store_tests.naive(hour), temperature=float(value),
                             humidity=85.0, dew_point=float(value) - 2.5)
        for hour, value in zip(hourly, outdoor_temp, strict=True)
    ])
    save_review(DB, open_event, anna, {"leak": 100}, sensor_orders=open_event.sensor_orders)
    export_dataset([PROJECT], tmp_path)
    climate = np.load(tmp_path / "windows.npz")["climate"]
    assert climate.shape == (1, 4, 480) and CLIMATE_CHANNELS == (
        "temperature", "humidity", "dew_point", "device_dew_point")
    expected = climate_window(hourly, outdoor_temp, np.full(len(hourly), 85.0), outdoor_temp - 2.5,
                              ts, dew_point(temp, rh), open_event.onset_at)
    np.testing.assert_allclose(climate[0], expected, equal_nan=True, rtol=1e-6)
    assert (climate[0, 1][~np.isnan(climate[0, 1])] == 85).all()
    assert np.nanmax(climate[0, 0]) < 5.01 and np.nanmin(climate[0, 2]) > -2.01  # outdoor
    assert np.nanmax(climate[0, 3]) < np.nanmax(temp)  # the device: dew point below its temperature at 65 %


def test_labels_per_window_take_the_ratings_of_its_sensor(tmp_path, open_event, anna, ben):
    """Each window is one sensor's: its labels are the ratings of that sensor
    (or a reviewer's whole-event review from before the rating per sensor)."""
    from progeo.v1.models import ProgeoMeasureEventReview

    assert open_event.sensor_orders == [3, 4, 5]
    save_review(DB, open_event, anna, {"leak": 100}, sensor_orders=[3, 4])
    save_review(DB, open_event, anna, {"step": 75}, sensor_orders=[5])
    # Ben rated the whole event before the rating per sensor, then sensor 4 on its own.
    ProgeoMeasureEventReview.objects.using(DB).create(event=open_event, user=ben, ratings={"box": 50})
    save_review(DB, open_event, ben, {"leak": 50}, sensor_orders=[4])
    export_dataset([PROJECT], tmp_path)

    data = np.load(tmp_path / "windows.npz")
    assert list(data["sensor_order"]) == [3, 4, 5] and data["sensor_order"].dtype == np.int32
    assert list(data["event_row"]) == [0, 0, 0]
    row = labels(tmp_path)[0]
    assert json.loads(row["window_ratings"]) == {
        "3": {"anna.test": {"leak": 100}, "ben.test": {"box": 50}},
        "4": {"anna.test": {"leak": 100}, "ben.test": {"leak": 50}},
        "5": {"anna.test": {"step": 75}, "ben.test": {"box": 50}},
    }
    assert json.loads(row["window_mean_ratings"]) == {
        "3": {"leak": 100.0, "box": 50.0}, "4": {"leak": 75.0}, "5": {"step": 75.0, "box": 50.0},
    }
    assert json.loads(row["window_review_count"]) == {"3": 2, "4": 2, "5": 2}
    # The event level: every review row, the distinct reviewers.
    assert json.loads(row["ratings"]) == {
        "anna.test": {"3": {"leak": 100}, "4": {"leak": 100}, "5": {"step": 75}},
        "ben.test": {"all": {"box": 50}, "4": {"leak": 50}},
    }
    assert row["review_count"] == "2"
    assert json.loads(row["mean_ratings"]) == {"leak": 250 / 3, "step": 75.0, "box": 50.0}
