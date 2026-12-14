"""After a login the user's favorite locations are loaded in the background
(helper/login_warmup.py): the location answer lands in the per-user cache
the portal's request reads, the rest of the status page is computed once."""
import datetime

import pytest
from django.core.cache import cache
from rest_framework.test import APIClient

from progeo.helper import login_warmup
from progeo.tests import factories as f
from progeo.v1.models import ProgeoFavoriteLocation

PASSWORD = "Warm-up-Passwort-2026"
PERMS = ("module_locations_enabled", "module_measurements_enabled", "module_notifications_enabled")
LOCMEM = {"default": {"BACKEND": "django.core.cache.backends.locmem.LocMemCache"}}


@pytest.fixture
def warmup(settings, monkeypatch):
    """Warm-up on, a private cache, the queued task recorded instead of sent."""
    from progeo import tasks

    settings.LOGIN_WARMUP_ENABLED = True
    settings.LOGIN_WARMUP_INTERVAL_SECONDS = 600
    settings.CACHES = LOCMEM
    cache.clear()
    settings.LOGIN_WARMUP_DELAY_SECONDS = 3
    queued = []
    monkeypatch.setattr(tasks.warm_favorite_locations, "apply_async",
                        lambda args, countdown: queued.append((*args, countdown)))
    return queued


@pytest.fixture
def customer():
    account = f.make_account()
    user = f.make_user(perms=PERMS, accounts=[account], email=f"{f.unique('warm')}@progeo.com")
    user.set_password(PASSWORD)
    user.save(using=f.DB)
    location = f.make_location(account, project_id=984001)
    device = f.make_device(location)
    start = datetime.datetime(2026, 11, 1, 8, 0, tzinfo=datetime.UTC)
    for hours in range(0, 48, 6):
        f.make_measurement(device, pairs=(10, 20, 30), fetched_at=start + datetime.timedelta(hours=hours))
    ProgeoFavoriteLocation.objects.using(f.DB).create(user=user, location=location)
    return user, location


# -- when it runs -------------------------------------------------------------------

@pytest.mark.django_db(databases=["unit_tests", "default"])
def test_a_password_login_queues_the_warm_up_once(warmup, customer):
    user, _location = customer

    for _ in range(2):  # a second login (another tab) within the interval queues nothing
        answer = APIClient().post("/api/token/", {"username": user.email, "password": PASSWORD}, format="json")
        assert answer.status_code == 200, answer.content

    assert warmup == [(user.pk, 3)]  # after the page the login opens
    # Queued: the favorites bar knows a warm-up is on its way, nothing loaded yet.
    assert login_warmup.warm_status(user.pk) == {"warm": [], "warming": True}


@pytest.mark.django_db(databases=["unit_tests", "default"])
def test_no_warm_up_for_the_demo_or_when_switched_off(warmup, customer, settings):
    from progeo.helper.demo import DEMO_PERMISSION

    demo = f.make_user(perms=(DEMO_PERMISSION,), implied=False)  # the read-only demo user
    assert login_warmup.schedule(demo) is False
    settings.LOGIN_WARMUP_ENABLED = False
    assert login_warmup.schedule(customer[0]) is False
    assert warmup == []


@pytest.mark.django_db(databases=["unit_tests", "default"])
def test_a_broker_outage_never_refuses_the_login(warmup, customer, monkeypatch):
    from progeo import tasks

    def down(args, countdown):
        raise ConnectionError("broker down")

    monkeypatch.setattr(tasks.warm_favorite_locations, "apply_async", down)

    assert login_warmup.schedule(customer[0]) is False


# -- what it does --------------------------------------------------------------------

@pytest.mark.django_db(databases=["unit_tests", "default"])
def test_the_favorite_is_cached_as_the_portal_asks_for_it(warmup, customer, monkeypatch):
    user, location = customer
    asked = []
    get = login_warmup._get

    def recording(user, path, params=None):
        answer = get(user, path, params)
        asked.append((path.split("?")[0], answer is not None))
        return answer

    monkeypatch.setattr(login_warmup, "_get", recording)

    assert login_warmup.warm(user.pk) == {"locations": 1, "favorites": 1}

    assert asked == [
        (f"/v1/location/project/{location.project_id}/", True),
        (f"/v1/location/{location.pk}/measurement-range/", True),
        ("/v1/alarm/clusters/", True),
        ("/v1/alarm/computed-clusters/", True),
        (f"/v1/location/{location.pk}/heatmap/", True),
    ]
    # The portal's own request (favorites bar -> /project/<nr>/) is a cache hit with the same answer.
    key = f"/v1/location/project/{location.project_id}/@{user.pk}"
    assert cache.get(key) is not None
    client = APIClient()
    client.force_authenticate(user=user)
    answer = client.get(f"/v1/location/project/{location.project_id}/")
    assert answer.status_code == 200
    assert answer.json()["id"] == location.pk


@pytest.mark.django_db(databases=["unit_tests", "default"])
def test_a_location_the_user_may_not_see_is_skipped(warmup):
    stranger = f.make_user(perms=PERMS, accounts=[f.make_account()])
    hidden = f.make_location(f.make_account(), project_id=984002)
    ProgeoFavoriteLocation.objects.using(f.DB).create(user=stranger, location=hidden)

    assert login_warmup.warm(stranger.pk) == {"locations": 0, "favorites": 1}
    assert cache.get(f"/v1/location/project/984002/@{stranger.pk}") is None


@pytest.mark.django_db(databases=["unit_tests", "default"])
def test_at_most_ten_favorites_the_last_visited_first(warmup, monkeypatch):
    from progeo.v1.models import ProgeoRecentLocation

    account = f.make_account()
    user = f.make_user(staff=True)
    start = datetime.datetime(2026, 11, 1, 8, 0)
    locations = [f.make_location(account) for _ in range(14)]
    for minutes, location in enumerate(locations):  # pinned in this order
        ProgeoFavoriteLocation.objects.using(f.DB).create(
            user=user, location=location, created=start + datetime.timedelta(minutes=minutes))
    # Visited: the 13th last, the 5th before it, the 9th long ago; another user's visit doesn't count.
    for location, days in ((locations[12], 3), (locations[4], 2), (locations[8], 1)):
        ProgeoRecentLocation.objects.using(f.DB).create(
            user=user, location=location, visited=start + datetime.timedelta(days=days))
    ProgeoRecentLocation.objects.using(f.DB).create(
        user=f.make_user(staff=True), location=locations[13], visited=start + datetime.timedelta(days=9))
    warmed = []
    monkeypatch.setattr(login_warmup, "_warm_location",
                        lambda user, location_id, project_id: warmed.append(location_id) or 1)

    assert login_warmup.warm(user.pk) == {"locations": 10, "favorites": 10}

    visited = [locations[12], locations[4], locations[8]]
    rest = [location for location in locations if location not in visited][:7]
    assert warmed == [location.pk for location in visited + rest]


# -- its progress, for the favorites bar ----------------------------------------------

@pytest.mark.django_db(databases=["unit_tests", "default"])
def test_the_bar_learns_which_favorites_are_loaded(warmup, customer, api_client):
    user, location = customer
    api_client.force_authenticate(user=user)

    assert api_client.get("/v1/favorite/warm/").json() == {"warm": [], "warming": False, "success": True}
    login_warmup.warm(user.pk)

    assert api_client.get("/v1/favorite/warm/").json()["warm"] == [location.pk]
    listed = api_client.get("/v1/favorite/").json()
    assert (listed["warm"], listed["warming"]) == ([location.pk], False)
    # A change of the location drops its cached answer: no longer loaded.
    cache.delete(f"/v1/location/project/{location.project_id}/@{user.pk}")
    assert api_client.get("/v1/favorite/warm/").json()["warm"] == []


@pytest.mark.django_db(databases=["unit_tests", "default"])
def test_a_warm_up_that_never_ran_stops_counting_as_running(warmup, customer, monkeypatch):
    user, _location = customer
    login_warmup._set_state(user.pk, running=True, done=[])
    assert login_warmup.warm_status(user.pk)["warming"] is True

    later = login_warmup.time.time() + login_warmup.RUNNING_MAX_SECONDS + 1
    monkeypatch.setattr(login_warmup.time, "time", lambda: later)
    assert login_warmup.warm_status(user.pk)["warming"] is False


# -- the heatmap window, as the frontend computes it (heatmapSteps.ts historyWindow) --

def test_history_window_follows_the_frontend():
    window = login_warmup.history_window({"first": "2026-11-01T10:17:00Z", "last": "2026-11-27T09:05:00Z"})
    start, end, step = window
    assert step == 30 * 60
    assert login_warmup._iso(start) == "2026-11-01T10:00:00Z"
    assert login_warmup._iso(end) == "2026-11-27T09:30:00Z"


def test_naive_times_are_berlin_time_like_in_the_browser():
    """The servers (USE_TZ = False) send the range without an offset: Berlin
    wall-clock time, which the browser in Berlin reads as its own."""
    naive = login_warmup.history_window({"first": "2026-11-01T11:17:00", "last": "2026-11-27T10:05:00"})
    aware = login_warmup.history_window({"first": "2026-11-01T10:17:00Z", "last": "2026-11-27T09:05:00Z"})
    assert naive == aware


def test_a_day_step_starts_at_midnight_in_berlin():
    start, _end, step = login_warmup.history_window({"first": "2019-01-15T10:00:00Z", "last": "2026-11-27T09:00:00Z"})
    assert step == 24 * 60 * 60
    assert login_warmup._iso(start) == "2019-01-14T23:00:00Z"  # 00:00 CET


def test_no_window_without_measurements():
    assert login_warmup.history_window({"first": None, "last": None}) is None
    assert login_warmup.history_window(None) is None


@pytest.mark.django_db(databases=["unit_tests", "default"])
def test_warmup_asks_for_the_leak_range_of_a_mixed_location(warmup, customer, monkeypatch):
    """A location with leak devices and climate sensors: the status page asks
    for the leak tab's range and heatmap (?kind=leak) - a pure leak location
    as before, without it."""
    from progeo.v1.models import ProgeoDevice

    user, location = customer
    asked = []
    get = login_warmup._get

    def recording(user, path, params=None):
        asked.append((path, dict(params or {})))
        return get(user, path, params)

    monkeypatch.setattr(login_warmup, "_get", recording)
    login_warmup.warm(user.pk)
    plain = [entry for entry in asked if "measurement-range" in entry[0] or "heatmap" in entry[0]]
    assert plain and all("kind" not in path and "kind" not in params for path, params in plain)

    f.make_device(location, type=ProgeoDevice.DeviceType.SMARTEX_IO)
    cache.clear()
    asked.clear()
    login_warmup.warm(user.pk)
    mixed = [entry for entry in asked if "measurement-range" in entry[0] or "heatmap" in entry[0]]
    assert [path for path, _ in mixed] == [
        f"/v1/location/{location.pk}/measurement-range/?kind=leak",
        f"/v1/location/{location.pk}/heatmap/",
    ]
    assert mixed[1][1]["kind"] == "leak"
