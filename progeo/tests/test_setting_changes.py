"""History of the location's alarm threshold and the devices' pull
resistance (ProgeoSettingChange, helper/setting_changes.py) and
GET /v1/location/<pk>/setting-changes/ - the lines on the Zeitreihe and the
Analyse page."""

import pytest

from progeo.tests import factories as f
from progeo.v1.models import ProgeoDevice, ProgeoSettingChange

PERMS = ("module_locations_enabled", "module_measurements_enabled")
Field = ProgeoSettingChange.Field
Resistance = ProgeoDevice.Resistance


@pytest.fixture
def location():
    return f.make_location(f.make_account(), project_id=7311, alarm_threshold=100)


def _changes(location):
    return list(ProgeoSettingChange.objects.using(f.DB).filter(location=location).order_by("id"))


@pytest.mark.django_db
def test_a_threshold_change_through_the_api_is_recorded_with_its_user(api_client, location,
                                                                      django_capture_on_commit_callbacks):
    # Changing the location needs the edit permission on top.
    user = f.make_user(perms=(*PERMS, "module_locations_edit"), accounts=[location.account])
    api_client.force_authenticate(user=user)

    with django_capture_on_commit_callbacks(execute=True):
        response = api_client.patch(f"/v1/location/{location.pk}/", {"alarm_threshold": 180}, format="json")

    assert response.status_code == 200, response.content
    [change] = _changes(location)
    assert (change.field, change.old_value, change.new_value) == (Field.ALARM_THRESHOLD, 100.0, 180.0)
    assert change.device_id is None
    assert change.changed_by_id == user.pk


@pytest.mark.django_db
def test_saves_without_a_change_record_nothing(location, django_capture_on_commit_callbacks):
    device = f.make_device(location)
    with django_capture_on_commit_callbacks(execute=True):
        location.name = "Halle Süd"
        location.save(using=f.DB)
        location.save(using=f.DB, update_fields=["name"])
        device.data_interval = 7200
        device.save(using=f.DB)

    assert _changes(location) == []


@pytest.mark.django_db
def test_new_rows_are_no_change(django_capture_on_commit_callbacks):
    with django_capture_on_commit_callbacks(execute=True):
        location = f.make_location(f.make_account(), project_id=7312, alarm_threshold=250)
        f.make_device(location, pull_resistance=Resistance.RES_10K)

    assert _changes(location) == []


@pytest.mark.django_db
def test_a_pull_resistance_change_is_recorded_for_its_device(location, django_capture_on_commit_callbacks):
    device = f.make_device(location)
    with django_capture_on_commit_callbacks(execute=True):
        device.pull_resistance = Resistance.RES_1k
        device.save(using=f.DB, update_fields=["pull_resistance"])

    [change] = _changes(location)
    assert change.field == Field.PULL_RESISTANCE
    assert change.device_id == device.pk
    assert (change.old_value, change.new_value) == (float(Resistance.DEFAULT_100K), float(Resistance.RES_1k))
    assert change.changed_by_id is None


@pytest.mark.django_db
def test_a_rolled_back_save_records_nothing(location, django_capture_on_commit_callbacks):
    with django_capture_on_commit_callbacks(execute=False):
        location.alarm_threshold = 300
        location.save(using=f.DB)

    assert _changes(location) == []


@pytest.mark.django_db
def test_the_endpoint_lists_the_changes_oldest_first(api_client, location, django_capture_on_commit_callbacks):
    shown = f.make_device(location, mac="Kontroller Nord")
    other = f.make_device(location)
    with django_capture_on_commit_callbacks(execute=True):
        location.alarm_threshold = 140
        location.save(using=f.DB)
        shown.pull_resistance = Resistance.RES_10K
        shown.save(using=f.DB)
        other.pull_resistance = Resistance.OFF
        other.save(using=f.DB)
    api_client.force_authenticate(user=f.make_user(perms=PERMS, accounts=[location.account]))

    response = api_client.get(f"/v1/location/{location.pk}/setting-changes/")

    assert response.status_code == 200, response.content
    changes = response.json()["changes"]
    assert [(c["field"], c["device_id"]) for c in changes] == [
        ("alarm_threshold", None), ("pull_resistance", shown.pk), ("pull_resistance", other.pk),
    ]
    assert changes[1]["device_name"] == "Kontroller Nord"
    assert changes[0]["old_value"] == 100.0 and changes[0]["new_value"] == 140.0
    assert changes[0]["ts"] <= changes[1]["ts"] <= changes[2]["ts"]

    only_shown = api_client.get(f"/v1/location/{location.pk}/setting-changes/?device={shown.pk}").json()["changes"]
    assert [(c["field"], c["device_id"]) for c in only_shown] == [("alarm_threshold", None), ("pull_resistance", shown.pk)]


@pytest.mark.django_db
def test_the_endpoint_needs_access_to_the_location(api_client, location):
    api_client.force_authenticate(user=f.make_user(perms=PERMS, accounts=[f.make_account()]))

    response = api_client.get(f"/v1/location/{location.pk}/setting-changes/")

    # Like every location action: an unknown and a foreign location look the same.
    assert response.status_code == 400
    assert response.json().get("reason") == "Location not found"
