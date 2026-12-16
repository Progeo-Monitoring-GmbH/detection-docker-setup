"""Overlapping measurements of different devices of one location:
helper/device_overview.measure_overlaps and manage.py find_measure_overlaps."""
from datetime import timedelta

from django.utils import timezone

from progeo.helper import device_overview
from progeo.management.commands import find_measure_overlaps as command
from progeo.tests import factories as f
from progeo.v1.models import Account


def test_measure_seconds_takes_3_s_per_mux_board():
    assert device_overview.measure_seconds(16) == 3
    assert device_overview.measure_seconds(64) == 12
    assert device_overview.measure_seconds(8) == 1.5


def test_measure_overlaps_pairs_only_different_devices():
    measurements = [
        (1, 10.0, 22.0),  # device 1
        (2, 20.0, 23.0),  # device 2: overlaps device 1 from 20 s to 22 s
        (1, 21.0, 24.0),  # device 1 again: overlaps itself and device 2
        (2, 24.0, 27.0),  # touches the last one only
    ]

    pairs = device_overview.measure_overlaps(measurements)

    assert sorted(pairs) == [(20.0, 22.0, 0, 1), (21.0, 23.0, 1, 2)]


def test_merged_seconds_counts_shared_time_once():
    assert device_overview.merged_seconds([(0, 10), (5, 12), (20, 21)]) == 13
    assert device_overview.merged_seconds([]) == 0


def test_delayed_flags_go_by_the_devices_usual_delay():
    now = timezone.now()
    rows = [
        # Device 1: its clock runs 2 h behind - always, so nothing is delayed.
        (1, now, 16, now - timedelta(hours=2)),
        (1, now + timedelta(hours=1), 16, now - timedelta(hours=1)),
        (1, now + timedelta(hours=2), 16, now),
        # Device 2: sent right away, then a buffered one 7 min late.
        (2, now, 16, now - timedelta(seconds=1)),
        (2, now + timedelta(hours=1), 16, now + timedelta(hours=1, seconds=-1)),
        (2, now + timedelta(hours=2), 16, now + timedelta(hours=2, minutes=-7)),
        # No device time: unknown, not delayed.
        (2, now + timedelta(hours=3), 16, None),
    ]

    assert command.delayed_flags(rows) == [False, False, False, False, False, True, False]


def test_minute_cluster_finds_a_fixed_schedule():
    minute, share = command._minute_cluster([24, 24, 25, 23, 24, 7])

    assert minute == 24
    assert share == 5 / 6


def test_database_overlaps_counts_real_and_buffered_overlaps():
    account = Account.objects.using(f.DB).get(pk=1)
    location = f.make_location(account, project_id=940101)
    first = f.make_device(location, raw_hash="940101-01")
    second = f.make_device(location, raw_hash="940101-02")
    lone = f.make_device(f.make_location(account, project_id=940102), raw_hash="940102-01")
    start = timezone.now() - timedelta(days=1)
    for hour in range(12):
        at = start + timedelta(hours=hour)
        # 64 sensors: 12 s. The second device's 16 sensors (3 s) end 3 s before:
        # inside the first one's measurement.
        f.make_measurement(first, pairs=[1] * 64, fetched_at=at, last_updated=at)
        f.make_measurement(second, pairs=[1] * 16, fetched_at=at - timedelta(seconds=3),
                           last_updated=at - timedelta(seconds=3))
        f.make_measurement(lone, pairs=[1] * 16, fetched_at=at, last_updated=at)
    # A buffer sent in one go: measured 10 min earlier, received next to the first device's.
    late = start + timedelta(hours=20)
    f.make_measurement(first, pairs=[1] * 64, fetched_at=late, last_updated=late)
    f.make_measurement(second, pairs=[1] * 16, fetched_at=late, last_updated=late - timedelta(minutes=10))

    result = command.database_overlaps(f.DB, None, pad=0)

    entry = next(item for item in result if item["project_id"] == 940101)
    assert not any(item["project_id"] == 940102 for item in result)
    assert (entry["measurements"], entry["overlapping"], entry["overlaps"]) == (26, 24, 12)
    assert entry["delayed_overlaps"] == 1
    assert entry["overlap_seconds"] == 36
    pair = entry["pairs"][0]
    assert (pair["count"], pair["systematic"], pair["median_seconds"]) == (12, True, 3)
