"""helper/heatmap_cache.py: the status page's whole history (stepped heatmap
frames) in blocks of a day - equal to step_frames, recomputed only where
the measurements changed, and never reached without access to the location."""
import random
from datetime import timedelta

import pytest
from django.utils import timezone

from progeo.helper import heatmap_cache, heatmap_frames
from progeo.tests import factories as f

PERMS = ("module_locations_enabled", "module_measurements_enabled")
DAY = timedelta(days=1)


@pytest.fixture(autouse=True)
def _fresh_generation():
    # Tests share the real Redis: nothing of an earlier run is read.
    heatmap_cache.forget_database(f.DB)


@pytest.fixture
def history():
    """Five days of a 40-sensor device (numpy path) and a 3-sensor one
    (dict path), the last measurements in today's (open) block."""
    rng = random.Random(11)
    account = f.make_account()
    location = f.make_location(account, project_id=4351)
    wide = f.make_device(location, first_sensor_order=1)
    narrow = f.make_device(location, first_sensor_order=41)
    now = timezone.now().replace(microsecond=0)
    start = now.replace(minute=0, second=0) - 5 * DAY
    at = start + timedelta(minutes=5)
    index = 0
    while at < now - timedelta(minutes=5):
        f.make_measurement(
            wide, fetched_at=at,
            eigenpotenzial=[rng.randint(0, 400) for _ in range(40)],
            wirkpotenzial=[rng.randint(0, 400) for _ in range(40)],
        )
        if index % 3 == 0:
            f.make_measurement(narrow, pairs=[rng.randint(0, 400) for _ in range(3)], fetched_at=at + timedelta(minutes=2))
        at += timedelta(minutes=97)
        index += 1
    # Always one in today's block (open - computed on every request).
    f.make_measurement(wide, fetched_at=now - timedelta(minutes=1), eigenpotenzial=[1] * 40, wirkpotenzial=[2] * 40)
    return {"account": account, "location": location, "wide": wide, "narrow": narrow, "start": start, "now": now}


def _queryset(history, archived=False):
    from progeo.v1.models import ProgeoMeasurement

    queryset = ProgeoMeasurement.objects.using(f.DB).filter(device__location=history["location"])
    return queryset if archived else queryset.filter(archived=False)


def _cached(history, time_from, step, profile="diff", queryset=None):
    starts = heatmap_frames.device_starts(history["location"], f.DB)
    return heatmap_cache.step_frames(
        _queryset(history) if queryset is None else queryset, time_from, history["now"], step, starts, profile,
        db_name=f.DB, location_id=history["location"].pk, kind=(None, None),
    )


def _plain(history, time_from, step, profile="diff", queryset=None):
    starts = heatmap_frames.device_starts(history["location"], f.DB)
    return heatmap_frames.step_frames(
        _queryset(history) if queryset is None else queryset, time_from, history["now"], step, starts, profile,
    )


@pytest.fixture
def fills(monkeypatch):
    """The measurements computed per request (cache misses)."""
    counted = []
    original = heatmap_frames.fill_frames

    def counting(rows, *args):
        counted.append(rows.count())
        return original(rows, *args)

    monkeypatch.setattr(heatmap_frames, "fill_frames", counting)
    return counted


@pytest.mark.parametrize("profile", ["diff", "wp", "sum"])
@pytest.mark.parametrize(("step", "late"), [(1800, 0), (3600, 0), (86400, 0), (1800, 7 * 60)])
def test_cached_frames_equal_the_computed_ones(history, fills, profile, step, late):
    """`late`: a window start off the step grid - blocks of its own."""
    time_from = history["start"] + timedelta(seconds=late)
    expected = _plain(history, time_from, step, profile)

    assert _cached(history, time_from, step, profile) == expected
    assert _cached(history, time_from, step, profile) == expected
    # _plain, the first request (everything), the second: only today's block.
    assert len(fills) == 3 and fills[2] < fills[1] / 3
    assert expected[2] == len(_queryset(history).filter(last_fetched__gte=time_from))


def test_a_moving_window_shares_the_days(history, fills):
    """The status page's recent window starts a little later each time:
    its whole days come from the blocks the earlier one stored."""
    _cached(history, history["start"], 1800)
    later = history["start"] + timedelta(hours=2)

    assert _cached(history, later, 1800) == _plain(history, later, 1800)
    today = _queryset(history).filter(last_fetched__gte=history["now"] - 2 * DAY).count()
    assert fills[1] < today  # fills: first window, second window, _plain


@pytest.mark.parametrize("change", ["added", "archived", "deleted", "moved"])
def test_changed_measurements_of_a_past_day_are_recomputed(history, change):
    from progeo.v1.models import ProgeoMeasurement

    time_from = history["start"]
    _cached(history, time_from, 3600)
    old = _queryset(history).filter(last_fetched__lt=time_from + 2 * DAY).order_by("pk")
    victim = old[3]
    if change == "added":
        # A forwarded measurement arriving late, into a stored day.
        f.make_measurement(history["wide"], fetched_at=victim.last_fetched + timedelta(minutes=1),
                           eigenpotenzial=[0] * 40, wirkpotenzial=[999] * 40)
    elif change == "archived":
        ProgeoMeasurement.objects.using(f.DB).filter(pk=victim.pk).update(archived=True)
    elif change == "deleted":
        ProgeoMeasurement.objects.using(f.DB).filter(pk=victim.pk).delete()
    else:
        ProgeoMeasurement.objects.using(f.DB).filter(pk=victim.pk).update(last_fetched=victim.last_fetched + DAY)

    assert _cached(history, time_from, 3600) == _plain(history, time_from, 3600)


def test_values_changed_in_place_need_forget_database(history):
    """What the counts don't show (the geobase import rewrites a stored
    run's values) - forget_database drops the location's blocks."""
    from progeo.v1.models import ProgeoMeasurement

    time_from = history["start"]
    _cached(history, time_from, 3600)
    victim = _queryset(history).filter(device=history["wide"]).order_by("pk")[2]
    ProgeoMeasurement.objects.using(f.DB).filter(pk=victim.pk).update(
        eigenpotenzial=[0] * 40, wirkpotenzial=[1234] * 40,
    )

    heatmap_cache.forget_database(f.DB)

    assert _cached(history, time_from, 3600) == _plain(history, time_from, 3600)


def test_a_lost_generation_never_brings_back_dropped_entries(history):
    """The generation key flushed or evicted after a forget_database(): a new
    generation starts - the entries forgotten before stay forgotten."""
    from django.core.cache import cache

    from progeo.v1.models import ProgeoMeasurement

    time_from = history["start"]
    cache.delete(heatmap_cache._generation_key(f.DB))
    _cached(history, time_from, 3600)  # stored under a first generation
    victim = _queryset(history).filter(device=history["wide"]).order_by("pk")[2]
    ProgeoMeasurement.objects.using(f.DB).filter(pk=victim.pk).update(wirkpotenzial=[1234] * 40)
    heatmap_cache.forget_database(f.DB)

    cache.delete(heatmap_cache._generation_key(f.DB))

    assert _cached(history, time_from, 3600) == _plain(history, time_from, 3600)


def test_noise_masks_and_raw_view_get_their_own_entries(history):
    from progeo.helper import noise_profiles

    time_from = history["start"]
    plain = _cached(history, time_from, 3600)
    mask = noise_profiles.NoiseMask([150] * 20, [90] * 20)
    with noise_profiles.noise_view(masks={history["wide"].pk: mask}):
        masked = _cached(history, time_from, 3600)
        assert masked == _plain(history, time_from, 3600)
    with noise_profiles.noise_view(raw=True):
        assert _cached(history, time_from, 3600) == _plain(history, time_from, 3600)

    assert masked != plain
    assert _cached(history, time_from, 3600) == plain


def test_archived_measurements_are_a_view_of_their_own(history):
    """Staff showing archived measurements and a customer read different
    sets - neither gets the other's frames."""
    from progeo.v1.models import ProgeoMeasurement

    time_from = history["start"]
    victim = _queryset(history).filter(device=history["wide"]).order_by("pk")[4]
    ProgeoMeasurement.objects.using(f.DB).filter(pk=victim.pk).update(
        archived=True, eigenpotenzial=[0] * 40, wirkpotenzial=[1300] * 40,
    )
    starts = heatmap_frames.device_starts(history["location"], f.DB)
    everything = _queryset(history, archived=True)
    staff = heatmap_cache.step_frames(
        everything, time_from, history["now"], 3600, starts, "diff",
        db_name=f.DB, location_id=history["location"].pk, kind=(None, None),
    )

    assert staff == _plain(history, time_from, 3600, queryset=everything)
    assert _cached(history, time_from, 3600) == _plain(history, time_from, 3600)
    assert staff != _cached(history, time_from, 3600)


def test_without_archived_measurements_staff_and_customers_share_the_days(history, fills):
    """The same rows - the blocks a staff member's visit stored serve the customer."""
    starts = heatmap_frames.device_starts(history["location"], f.DB)
    heatmap_cache.step_frames(
        _queryset(history, archived=True), history["start"], history["now"], 3600, starts, "diff",
        db_name=f.DB, location_id=history["location"].pk, kind=(None, None),
    )

    assert _cached(history, history["start"], 3600) == _plain(history, history["start"], 3600)
    # fills: staff (everything), the customer (today's block only), _plain.
    assert fills[1] < fills[0] / 3


def test_steps_that_dont_divide_a_day_are_not_cached():
    assert heatmap_cache.block_seconds(1800) == 86400
    assert heatmap_cache.block_seconds(86400) == 86400
    assert heatmap_cache.block_seconds(7 * 86400) == 7 * 86400
    assert heatmap_cache.block_seconds(7000) is None


def test_open_blocks_are_not_stored(history, monkeypatch):
    stored = []
    monkeypatch.setattr(heatmap_cache, "cache_set_many", lambda values, ttl: stored.extend(values))

    _cached(history, history["start"], 3600)

    # Whole hours lie on the 3600 s grid: day blocks from 2000-01-01.
    origin, own = heatmap_cache._origin(history["start"], 3600)
    assert not own
    stored_days = {int(key.split(":")[-4]) for key in stored}
    with_data = {
        int((fetched - origin).total_seconds() // 86400)
        for fetched in _queryset(history).values_list("last_fetched", flat=True)
    }
    closed = {day for day in with_data if origin + (day + 1) * DAY <= history["now"] - timedelta(minutes=15)}
    assert stored_days == closed
    assert int((history["now"] - origin).total_seconds() // 86400) not in stored_days


# -- API: the cache is only reached with access to the location ---------------

def _step_url(history, step=3600):
    time_from = history["start"].isoformat().replace("+00:00", "Z")
    return f"/v1/location/{history['location'].id}/heatmap/?from={time_from}&step={step}"


def test_heatmap_with_step_goes_through_the_cache(api_client, history, monkeypatch):
    calls = []
    original = heatmap_cache.step_frames
    monkeypatch.setattr(heatmap_cache, "step_frames", lambda *args, **kwargs: calls.append(kwargs) or original(*args, **kwargs))
    api_client.force_authenticate(f.make_user(perms=PERMS, accounts=[history["account"]]))

    first = api_client.get(_step_url(history))
    second = api_client.get(_step_url(history))

    assert first.status_code == 200, first.content
    assert first.json()["data"] == second.json()["data"] and first.json()["data"]
    assert len(calls) == 2 and calls[0]["location_id"] == history["location"].pk


@pytest.mark.parametrize("query", ["latest=1", "latest=1&kind=leak", "step", "limit=50"])
def test_a_heatmap_request_reads_the_sensor_mappings_once(api_client, history, monkeypatch, query):
    # The frames and the sensor points (pair, pulldown) share one
    # device_starts - live, each extra read cost every heatmap request ~10 ms.
    reads = []
    original = heatmap_frames.load_maps
    monkeypatch.setattr(heatmap_frames, "load_maps", lambda *args: reads.append(args) or original(*args))
    api_client.force_authenticate(f.make_user(perms=PERMS, accounts=[history["account"]]))
    url = _step_url(history) if query == "step" else f"/v1/location/{history['location'].id}/heatmap/?{query}"

    response = api_client.get(url)

    assert response.status_code == 200, response.content
    assert response.json()["data"]
    assert len(reads) == 1


@pytest.mark.parametrize("who", ["other account", "no permission", "anonymous"])
def test_heatmap_cache_is_not_reached_without_access(api_client, history, monkeypatch, who):
    api_client.force_authenticate(f.make_user(perms=PERMS, accounts=[history["account"]]))
    assert api_client.get(_step_url(history)).status_code == 200  # the blocks are stored now

    def refuse(*args, **kwargs):
        raise AssertionError("cache read without access")

    monkeypatch.setattr(heatmap_cache, "step_frames", refuse)
    api_client.force_authenticate(None)
    if who == "other account":
        api_client.force_authenticate(f.make_user(perms=PERMS, accounts=[f.make_account()]))
    elif who == "no permission":
        api_client.force_authenticate(f.make_user(perms=(), accounts=[history["account"]]))

    response = api_client.get(_step_url(history))

    assert response.status_code in (400, 401, 403, 404)
    assert "data" not in response.json()
