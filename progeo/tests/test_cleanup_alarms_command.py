"""manage.py cleanup_alarms: overlapping alarms of a device are merged."""
from io import StringIO

from django.core.management import call_command

from progeo.tests import factories as f
from progeo.v1.models import ProgeoAlarm, ProgeoMeasurement


def test_alarms_without_any_time_are_sorted_first_not_crashed_on():
    """Regression: the sort's stand-in for a missing start was aware - next to
    the naive times of the servers (USE_TZ = False) the command crashed."""
    account = f.make_account()
    location = f.make_location(account)
    device = f.make_device(location)
    timeless = f.make_alarm(device, triggered_ago=f.minutes(30), normalized_ago=f.minutes(25))
    ProgeoAlarm.objects.using(f.DB).filter(pk=timeless.pk).update(triggered_at=None, last_fetched=None)
    ProgeoMeasurement.objects.using(f.DB).filter(pk=timeless.measurement_id).update(
        last_fetched=None, last_updated=None)
    first = f.make_alarm(device, triggered_ago=f.minutes(20), normalized_ago=f.minutes(10))
    overlapping = f.make_alarm(device, triggered_ago=f.minutes(15))
    out = StringIO()

    call_command("cleanup_alarms", "--dry-run", f"--db={f.DB}", stdout=out)

    output = out.getvalue()
    assert f"would merge alarm {overlapping.pk} " in output
    assert f"into {first.pk} " in output
    assert f"would merge alarm {first.pk} " not in output
