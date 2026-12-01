"""The training scenes of the leak model (helper/measure_events/scenes.py) and the evaluation set
in the exports."""

import json

import numpy as np
import pytest
from django.core.management import call_command
from django.core.management.base import CommandError

from progeo.helper.measure_events.export import export_dataset
from progeo.helper.measure_events.params import CLASSES
from progeo.helper.measure_events.scenes import INDEX_FILE, KINDS, export_scenes, product_of
from progeo.helper.measure_events.store import save_review
from progeo.helper.measure_events.training import in_evaluation_set
from progeo.tests import test_measure_events_export as export_tests
from progeo.tests import test_measure_events_store as store_tests
from progeo.tests.factories import make_device, make_measure_point
from progeo.v1.models import ProgeoDevice, ProgeoLocation

PROJECT = store_tests.PROJECT
DB = store_tests.DB
location = store_tests.location
leak_device = store_tests.leak_device
anna = export_tests.anna
ben = export_tests.ben
open_event = export_tests.open_event
labels = export_tests.labels

LEAK = CLASSES.index("leak")
BOX = CLASSES.index("box")


def read(out_dir):
    """(header, [(meta, arrays)]) of an export."""
    lines = (out_dir / INDEX_FILE).read_text(encoding="utf-8").splitlines()
    header, scenes = json.loads(lines[0]), []
    for line in lines[1:]:
        meta = json.loads(line)
        with np.load(out_dir / meta["file"]) as arrays:
            scenes.append((meta, {key: arrays[key] for key in arrays.files}))
    return header, scenes


@pytest.fixture
def placed(location):
    """The leak device's ten sensors in a row on measuring line 7 ("7-<position>")."""
    for order in range(1, 11):
        make_measure_point(location, order, name=f"7-{order}", nx=order / 20, ny=0.5)


def test_a_scene_holds_every_sensor_of_the_device_with_its_ratings(tmp_path, open_event, anna, ben, placed):
    first, second = open_event.sensor_orders[:2]
    save_review(DB, open_event, anna, {"leak": 100}, sensor_orders=[first])
    save_review(DB, open_event, ben, {"leak": 0, "box": 75}, sensor_orders=[first])
    save_review(DB, open_event, ben, {"leak": 100}, sensor_orders=[second])

    stats = export_scenes([PROJECT], tmp_path)
    assert stats == {"scenes": 1, "skipped": 0, "rated_sensors": 2,
                     "evaluation": int(in_evaluation_set(PROJECT, open_event.pk))}
    header, [(meta, scene)] = read(tmp_path)
    assert header["format"]["flags"] == list(KINDS) and header["format"]["classes"] == list(CLASSES)
    assert meta["sensors"] == 10 and meta["noise_floor"] > 0
    assert (meta["product"], meta["product_source"]) == ("smartex mx", "hardware")
    assert meta["evaluation"] == in_evaluation_set(PROJECT, open_event.pk)
    assert meta["predicted"] == open_event.predicted and meta["rated_sensors"] == 2

    # all ten sensors, not only the event's: the neighbours tell a funnel from an area
    assert scene["x"].shape == (10, 3, 480) and scene["mask"].shape == (10, 480)
    assert scene["level"].shape == (10, 480) and scene["flags"].shape == (10, len(KINDS), 480)
    assert scene["climate"].shape == (4, 480) and scene["evidence"].shape == (10, 4)
    members = set(open_event.pair_indices)
    assert {pair for pair in range(10) if scene["role"][pair] > 0} == members
    assert list(scene["sensor_order"]) == list(range(1, 11))

    # on the plan, all on line 7; the spacing is the unit of the edges
    assert np.isfinite(scene["start"]).all() and np.isnan(scene["end"]).all()
    assert (scene["line"] == 7).all() and meta["spacing"] == pytest.approx(0.05)

    # the targets: anna 100 / ben 0 on leak = no label; box 75 of ben alone; the second sensor sure
    pair_of = {int(order): pair for pair, order in enumerate(scene["sensor_order"])}
    one, two = pair_of[first], pair_of[second]
    assert scene["target"][one, LEAK] == 0.5 and scene["weight"][one, LEAK] == 0
    assert scene["target"][one, BOX] == 0.75 and scene["weight"][one, BOX] == 0.5
    assert scene["target"][two, LEAK] == 1 and scene["weight"][two, LEAK] == 1
    assert np.isnan(scene["target"][two, BOX]) and scene["weight"][two, BOX] == 0  # not rated: unknown
    assert list(scene["reviewers"][[one, two]]) == [2, 1] and scene["reviewers"].sum() == 3


def test_only_rated_scenes_by_default_and_no_overwrite(tmp_path, open_event, anna):
    assert export_scenes([PROJECT], tmp_path / "none")["scenes"] == 0
    save_review(DB, open_event, anna, {"leak": 75}, sensor_orders=[open_event.sensor_orders[0]])
    assert export_scenes([PROJECT], tmp_path)["scenes"] == 1
    with pytest.raises(FileExistsError):
        export_scenes([PROJECT], tmp_path)
    assert export_scenes([PROJECT], tmp_path, force=True)["scenes"] == 1


def test_unrated_scenes_on_request_up_to_a_limit(tmp_path, open_event):
    stats = export_scenes([PROJECT], tmp_path, include_unreviewed=True, limit=1)
    assert stats["scenes"] == 1 and stats["rated_sensors"] == 0
    _, [(meta, scene)] = read(tmp_path)
    assert np.isnan(scene["target"]).all() and meta["ratings"] == {}


def test_the_command_writes_scenes(tmp_path, open_event):
    call_command("export_measure_events", "--scenes", "--include-unreviewed", "--out", str(tmp_path))
    assert len(read(tmp_path)[1]) == 1
    with pytest.raises(CommandError):
        call_command("export_measure_events", "--limit", "5", "--out", str(tmp_path / "x"))


@pytest.mark.parametrize(("project_type", "expected"), [
    (ProgeoLocation.PROJECT_TYPE_CHOICES.SMARTEX_DM, ("smartex dm", "project_type")),
    (ProgeoLocation.PROJECT_TYPE_CHOICES.UNKNOWN, ("unknown", "unknown")),
    (ProgeoLocation.PROJECT_TYPE_CHOICES.VERSUCH, ("unknown", "unknown")),
])
def test_a_device_without_hardware_takes_the_product_of_its_project_type(location, project_type, expected):
    location.project_type = project_type
    location.save()
    device = make_device(location, type=ProgeoDevice.DeviceType.SMARTBOX, hardware="")
    assert product_of(ProgeoDevice.objects.using(DB).get(pk=device.pk)) == expected
    named = make_device(location, type=ProgeoDevice.DeviceType.NODE, hardware="smartex mx-va")
    assert product_of(named) == ("smartex mx-va", "hardware")  # the hardware wins


def test_labels_csv_marks_the_evaluation_set(tmp_path, open_event, anna):
    save_review(DB, open_event, anna, {"leak": 100}, sensor_orders=[open_event.sensor_orders[0]])
    export_dataset([PROJECT], tmp_path)
    [row] = labels(tmp_path)
    assert row["evaluation_set"] == str(in_evaluation_set(PROJECT, open_event.pk))
