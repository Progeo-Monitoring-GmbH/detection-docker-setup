"""An alarm never spans archived and real measurements (helper/alarm_archive_split.py):
archiving splits it, the evaluation and cleanup_alarms keep the parts apart."""
from datetime import timedelta

import pytest
from django.core.management import CommandError, call_command
from django.utils import timezone

from progeo.helper.alarm_archive_split import split_alarms_at_archive
from progeo.management.commands.cleanup_alarms import Command as CleanupCommand
from progeo.tests import factories as f
from progeo.v1.creator import create_progeo_alarm_safe
from progeo.v1.models import Account, ProgeoAlarm


@pytest.fixture
def device():
    location = f.make_location(Account.objects.using(f.DB).get(pk=1), project_id=931201, alarm_threshold=100)
    return f.make_device(location)


def _days_ago(days):
    return timezone.now() - timedelta(days=days)


def _episode(device):
    """A leak from the test phase on (archived, days 10..8 ago, sensor 1) into
    the real data (days 7..5 ago, sensors 1 and 2) - one alarm, still open."""
    archived = [f.make_measurement(device, pairs=(200, 0), fetched_at=_days_ago(day), archived=True)
                for day in (10, 9, 8)]
    real = [f.make_measurement(device, pairs=(300, 400), fetched_at=_days_ago(day)) for day in (7, 6, 5)]
    alarm = ProgeoAlarm.objects.using(f.DB).create(
        measurement=archived[0], sensor_id=2, threshold=100, max_value=400,
        sensor_max_values=[{"sensor_id": 1, "max_value": 300}, {"sensor_id": 2, "max_value": 400}],
        max_values=[
            {"ts": m.last_fetched.isoformat(), "value": max(m.get_pairs()), "sensor_id": 1 if m.archived else 2}
            for m in archived + real
        ],
        triggered_at=archived[0].last_fetched, still_active_at=real[-1].last_fetched,
    )
    return alarm, archived, real


def test_archiving_splits_an_alarm_at_the_real_data(device):
    alarm, archived, real = _episode(device)

    assert split_alarms_at_archive(f.DB, {device.pk}) == 1

    test_part, real_part = ProgeoAlarm.objects.using(f.DB).filter(measurement__device=device).order_by("triggered_at")
    assert test_part.pk == alarm.pk
    assert test_part.measurement_id == archived[0].pk
    assert (test_part.triggered_at, test_part.normalized_at) == (archived[0].last_fetched, archived[-1].last_fetched)
    assert test_part.status == ProgeoAlarm.Status.GELOEST
    assert [entry["value"] for entry in test_part.max_values] == [200, 200, 200]
    assert test_part.sensor_max_values == [{"sensor_id": 1, "max_value": 200.0}]

    assert real_part.measurement_id == real[0].pk
    assert real_part.triggered_at == real[0].last_fetched
    assert real_part.normalized_at is None  # still open
    assert real_part.still_active_at == real[-1].last_fetched
    assert real_part.status == ProgeoAlarm.Status.NEU
    assert [entry["value"] for entry in real_part.max_values] == [400, 400, 400]
    assert sorted((p["sensor_id"], p["max_value"]) for p in real_part.sensor_max_values) == [(1, 300.0), (2, 400.0)]
    assert (real_part.max_value, real_part.sensor_id) == (400, 2)


def test_splitting_again_changes_nothing(device):
    _episode(device)
    split_alarms_at_archive(f.DB, {device.pk})

    assert split_alarms_at_archive(f.DB, {device.pk}) == 0
    assert ProgeoAlarm.objects.using(f.DB).filter(measurement__device=device).count() == 2


def test_an_acknowledged_alarm_stays_acknowledged_in_every_part(device):
    alarm, _archived, _real = _episode(device)
    member = f.make_user()
    ProgeoAlarm.objects.using(f.DB).filter(pk=alarm.pk).update(
        status=ProgeoAlarm.Status.QUITTIERT, evaluated_by=member, evaluated_at=_days_ago(6),
    )

    split_alarms_at_archive(f.DB, {device.pk})

    parts = ProgeoAlarm.objects.using(f.DB).filter(measurement__device=device)
    assert {(part.status, part.evaluated_by_id) for part in parts} == {(ProgeoAlarm.Status.QUITTIERT, member.pk)}


def test_cleanup_alarms_does_not_merge_the_parts_again(device):
    _episode(device)
    split_alarms_at_archive(f.DB, {device.pk})

    CleanupCommand()._cleanup_db(f.DB)

    assert ProgeoAlarm.objects.using(f.DB).filter(measurement__device=device).count() == 2


def test_real_data_does_not_prolong_an_alarm_of_the_test_phase(device):
    test_phase = f.make_measurement(device, pairs=(200,), fetched_at=_days_ago(2), archived=True)
    old, _created = create_progeo_alarm_safe(test_phase, sensor_id=1, max_value=200, threshold=100,
                                             triggered_at=test_phase.last_fetched, db=f.DB)
    real = f.make_measurement(device, pairs=(250,), fetched_at=_days_ago(1))

    alarm, created = create_progeo_alarm_safe(real, sensor_id=1, max_value=250, threshold=100,
                                              triggered_at=real.last_fetched, db=f.DB)

    assert created and alarm.pk != old.pk
    assert alarm.measurement_id == real.pk


def test_the_live_check_ends_a_test_phase_alarm_once_real_data_arrives(device):
    from progeo.helper.alarm_check import check_existing_alarms_db

    test_phase = f.make_measurement(device, pairs=(200,), fetched_at=_days_ago(0) - f.minutes(30), archived=True)
    alarm, _created = create_progeo_alarm_safe(test_phase, sensor_id=1, max_value=200, threshold=100,
                                               triggered_at=test_phase.last_fetched, db=f.DB)
    f.make_measurement(device, pairs=(250,), fetched_at=_days_ago(0) - f.minutes(10))  # real, still over

    check_existing_alarms_db(f.DB)

    alarm.refresh_from_db(using=f.DB)
    assert alarm.normalized_at == test_phase.last_fetched
    assert alarm.status == ProgeoAlarm.Status.GELOEST


def test_the_command_refuses_every_database_without_all():
    with pytest.raises(CommandError, match="--all"):
        call_command("split_archived_alarms", pause=0)


def test_the_command_dry_run_changes_nothing(device):
    _episode(device)

    call_command("split_archived_alarms", location=device.location_id, dry_run=True, pause=0)

    assert ProgeoAlarm.objects.using(f.DB).filter(measurement__device=device).count() == 1


def test_the_command_splits_only_alarms_overlapping_the_archived_span(device):
    _episode(device)
    later =f.make_measurement(device, pairs=(300,), fetched_at=_days_ago(2))
    unrelated = ProgeoAlarm.objects.using(f.DB).create(
        measurement=later, sensor_id=1, threshold=100, max_value=300,
        triggered_at=later.last_fetched, still_active_at=later.last_fetched,
    )

    call_command("split_archived_alarms", location=device.location_id, pause=0)

    assert ProgeoAlarm.objects.using(f.DB).filter(measurement__device=device).count() == 3
    unrelated.refresh_from_db(using=f.DB)
    assert unrelated.measurement_id == later.pk
