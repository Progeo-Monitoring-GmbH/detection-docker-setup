"""manage.py find_shared_device_hashes: a device fed by several controllers is listed."""
import json
from datetime import timedelta
from io import StringIO

from django.core.management import call_command
from django.utils import timezone

from progeo.management.commands.find_shared_device_hashes import group_controllers
from progeo.tests import factories as f
from progeo.v1.models import ProgeoMeasurement


def _sample(device, fetched_ago=timedelta(hours=1), **raw_data):
    measurement = ProgeoMeasurement.objects.using(f.DB).create(device=device, raw_data=raw_data)
    ProgeoMeasurement.objects.using(f.DB).filter(pk=measurement.pk).update(last_fetched=timezone.now() - fetched_ago)
    return measurement


def _run(*args):
    out = StringIO()
    call_command("find_shared_device_hashes", f"--db={f.DB}", "--json", *args, stdout=out)
    return json.loads(out.getvalue())


def test_device_with_two_controllers_is_listed_one_with_one_is_not():
    location = f.make_location(f.make_account())
    shared = f.make_device(location, raw_hash="7011-01", project_id=7011)
    alone = f.make_device(location, raw_hash="7011-02", project_id=7011)
    _sample(shared, chip_id=111, mac="AA:00:00:00:00:01")
    _sample(shared, chip_id=111, mac="AA:00:00:00:00:01")
    _sample(shared, chip_id=222, mac="AA:00:00:00:00:02")
    _sample(alone, chip_id=333, mac="AA:00:00:00:00:03")

    result = _run()

    listed = {item["device_id"]: item for item in result["devices"]}
    assert alone.pk not in listed
    controllers = listed[shared.pk]["controllers"]
    assert sorted((c["chip_id"], c["samples"]) for c in controllers) == [("111", 2), ("222", 1)]
    assert listed[shared.pk]["hash_is_project_id"] is False


def test_samples_outside_the_window_do_not_count():
    location = f.make_location(f.make_account())
    device = f.make_device(location, raw_hash="7012-01", project_id=7012)
    _sample(device, chip_id=111)
    _sample(device, fetched_ago=timedelta(days=10), chip_id=222)

    assert device.pk not in {item["device_id"] for item in _run("--days", "7")["devices"]}
    assert device.pk in {item["device_id"] for item in _run("--days", "30")["devices"]}


def test_device_filed_under_the_project_id_is_marked():
    location = f.make_location(f.make_account())
    device = f.make_device(location, raw_hash="7013", project_id=7013)
    _sample(device, chip_id=111)
    _sample(device, chip_id=222)

    item = next(item for item in _run()["devices"] if item["device_id"] == device.pk)
    assert item["hash_is_project_id"] is True


def test_row_without_chip_id_joins_the_controller_with_its_mac():
    now = timezone.now()
    controllers = group_controllers([
        (None, "aa:00:00:00:00:01", 3, now),
        (111, "AA:00:00:00:00:01", 2, now),
    ])
    assert len(controllers) == 1
    assert controllers[0]["samples"] == 5
