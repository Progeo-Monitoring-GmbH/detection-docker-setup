"""patch_live hardware_from_project_type: the product model (ProgeoDevice.hardware)
of the older pair devices, from their location's project type."""
from io import StringIO

import pytest
from django.core.management import call_command

from progeo.helper.project_dbs import project_alias
from progeo.management.commands.patch_live import (
    HARDWARE_LEFT_ALONE,
    _location_source,
    hardware_from_project_type,
)
from progeo.tests import factories as f
from progeo.v1.models import ProgeoDevice, ProgeoLocation

TYPES = ProgeoLocation.PROJECT_TYPE_CHOICES
SMARTBOX = ProgeoDevice.DeviceType.SMARTBOX
LEGACY = ProgeoDevice.DeviceType.LEGACY


@pytest.fixture(autouse=True)
def only_the_test_database(monkeypatch):
    """The patch walks every configured database; other test modules leave
    extra aliases registered (e.g. an account's) that this test may not use."""
    monkeypatch.setattr("progeo.tasks._task_databases", lambda *args, **kwargs: [f.DB])


@pytest.fixture
def account():
    return f.make_account()


@pytest.fixture
def baseline():
    """The counts of what the test database holds already (seed data) - the
    tests compare against them."""
    return hardware_from_project_type(apply=False)


def _location(account, project_type):
    return f.make_location(account, project_id=4711, project_type=project_type)


def _device(location, type=SMARTBOX, mac="Hall East", **fields):
    return f.make_device(location, project_id=4711, type=type, mac=mac, **fields)


def _hardware(device):
    return ProgeoDevice.objects.using(f.DB).get(pk=device.pk).hardware


def _filled(result, baseline, model):
    return result["filled"].get(model, 0) - baseline["filled"].get(model, 0)


def _left(result, baseline, reason):
    return result["left"][reason] - baseline["left"][reason]


def test_dry_run_changes_nothing(account, baseline):
    device = _device(_location(account, TYPES.SMARTEX_DM))

    result = hardware_from_project_type(apply=False)

    assert _filled(result, baseline, "smartex dm") == 1
    assert _hardware(device) is None


@pytest.mark.parametrize(("project_type", "model"), [
    (TYPES.SMARTEX_DM, "smartex dm"),
    (TYPES.SMARTEX_IS, "smartex is"),
    (TYPES.SMARTEX_MX_PEEL, "smartex mx-PEEL"),
    (TYPES.SMARTEX_MX_VA, "smartex mx-va"),
    (TYPES.SMARTEX_MX_AL, "smartex mx-al"),
    (TYPES.GEOLOGGER, "geologger"),
])
def test_apply_fills_the_model_of_the_project_type(account, project_type, model):
    location = _location(account, project_type)
    smartbox = _device(location)
    legacy = _device(location, type=LEGACY, mac="Roof West", hardware="  ")

    hardware_from_project_type(apply=True)

    assert _hardware(smartbox) == model
    assert _hardware(legacy) == model
    # The custom name stays the name.
    assert ProgeoDevice.objects.using(f.DB).get(pk=smartbox.pk).display_name == "Hall East"


def test_an_existing_hardware_is_kept(account):
    location = _location(account, TYPES.SMARTEX_DM)
    provisioned = _device(location, hardware="smartex mx")
    unknown_name = _device(location, hardware="controller 7")

    hardware_from_project_type(apply=True)

    assert _hardware(provisioned) == "smartex mx"
    assert _hardware(unknown_name) == "controller 7"


@pytest.mark.parametrize("project_type", [TYPES.UNKNOWN, TYPES.VERSUCH, TYPES.DEVELOPMENT, TYPES.SONSTIGE, None])
def test_a_project_type_without_model_is_left_alone(account, baseline, project_type):
    device = _device(_location(account, project_type))

    result = hardware_from_project_type(apply=True)

    assert _hardware(device) is None
    assert _left(result, baseline, "no_model_type") == 1


def test_a_device_without_location_is_left_alone(baseline):
    device = ProgeoDevice.objects.using(f.DB).create(raw_hash=f.unique("device"), type=SMARTBOX, mac="Hall East")

    result = hardware_from_project_type(apply=True)

    assert _hardware(device) is None
    assert _left(result, baseline, "no_location") == 1


def test_non_pair_devices_are_left_alone(account, baseline):
    location = _location(account, TYPES.SMARTEX_DM)
    climate = _device(location, type=ProgeoDevice.DeviceType.SMARTEX_IO)
    imei = _device(location, type=ProgeoDevice.DeviceType.IMEI)
    rs485 = _device(location, raw_hash="4711-01-RS2", type=None)

    result = hardware_from_project_type(apply=True)

    assert [_hardware(device) for device in (climate, imei, rs485)] == [None, None, None]
    assert _left(result, baseline, "not_pair") == 3


@pytest.mark.parametrize("mac", [None, ""])
def test_a_device_without_custom_name_is_left_alone(account, baseline, mac):
    """Its display_name would turn from its hash into "smartex dm"."""
    device = _device(_location(account, TYPES.SMARTEX_DM), mac=mac)

    result = hardware_from_project_type(apply=True)

    assert _hardware(device) is None
    assert _left(result, baseline, "no_custom_name") == 1
    assert result["unnamed_models"]["smartex dm"] - baseline["unnamed_models"].get("smartex dm", 0) == 1
    assert ProgeoDevice.objects.using(f.DB).get(pk=device.pk).display_name == device.raw_hash


def test_a_pair_device_on_a_smartex_io_location_is_left_alone(account, baseline):
    """smartex io is the climate sensors - no model of a pair controller."""
    device = _device(_location(account, TYPES.SMARTEX_IO))

    result = hardware_from_project_type(apply=True)

    assert _hardware(device) is None
    assert _left(result, baseline, "climate_type") == 1


def test_the_summary_counts(account, baseline):
    dm = _location(account, TYPES.SMARTEX_DM)
    peel = _location(account, TYPES.SMARTEX_MX_PEEL)
    for _ in range(2):
        _device(dm)
    _device(peel, type=LEGACY)
    _device(dm, hardware="smartex dm")  # has one - not counted at all
    _device(dm, mac=None)
    _device(_location(account, TYPES.VERSUCH))
    _device(dm, type=ProgeoDevice.DeviceType.SMARTEX_IO)

    result = hardware_from_project_type(apply=False)

    assert _filled(result, baseline, "smartex dm") == 2
    assert _filled(result, baseline, "smartex mx-PEEL") == 1
    assert {reason: _left(result, baseline, reason) for reason in HARDWARE_LEFT_ALONE} == {
        "not_pair": 1, "no_location": 0, "no_model_type": 1, "climate_type": 0, "no_custom_name": 1,
    }
    assert result["mismatches"] == baseline["mismatches"]

    applied = hardware_from_project_type(apply=True)
    assert applied["filled"] == result["filled"]
    # Applied: nothing left to fill.
    assert hardware_from_project_type(apply=False)["filled"] == {}


def test_the_location_comes_from_default_for_a_project_database():
    assert _location_source(project_alias(4711)) == "default"
    assert _location_source(project_alias(None)) == "default"
    assert _location_source("default") == "default"
    assert _location_source("demo") == "demo"


def test_runs_as_patch_live_patch(account):
    device = _device(_location(account, TYPES.GEOLOGGER))

    call_command("patch_live", "--patch", "hardware_from_project_type", stdout=StringIO())
    assert _hardware(device) is None

    call_command("patch_live", "--patch", "hardware_from_project_type", "--apply", stdout=StringIO())
    assert _hardware(device) == "geologger"
