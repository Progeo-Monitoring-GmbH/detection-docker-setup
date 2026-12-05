"""Staff API of the measure events (/v1/measure-events/) and its scan task."""

from datetime import datetime
from unittest import mock
from urllib.parse import urlencode

import pytest
from rest_framework.test import APIClient

from progeo.tests import test_measure_events_store as store_tests
from progeo.tests.factories import make_account, make_user
from progeo.v1.models import ProgeoMeasureEvent, ProgeoMeasureEventIndex

URL = "/v1/measure-events/"
PROJECT = store_tests.PROJECT
# The fixtures of the store tests (pytest finds them in this module).
location = store_tests.location
leak_device = store_tests.leak_device
staff_a = store_tests.staff_a
staff_b = store_tests.staff_b


def call(user, method, path="", data=None, **query):
    client = APIClient()
    if user is not None:
        client.force_authenticate(user=user)
    if method == "get":
        return client.get(URL + path, query)
    if method == "delete":
        return client.delete(URL + path)
    url = URL + path + (f"?{urlencode(query)}" if query else "")
    return client.post(url, {} if data is None else data, format="json")


def get(user, path="", **query):
    return call(user, "get", path, **query)


def post(user, path, data=None, **query):
    return call(user, "post", path, data, **query)


def ids(response):
    return [row["id"] for row in response.json()["elements"]]


@pytest.fixture
def index(leak_device):
    store_tests.saved_event(leak_device)
    return ProgeoMeasureEventIndex.objects.get(project_id=PROJECT)


@pytest.fixture
def staff_c():
    return make_user(username="uma-reviewer", staff=True)


def make_rows(count, **fields):
    rows = [
        ProgeoMeasureEventIndex(
            project_id=PROJECT + 1, event_id=n, device_id=n, device_label="smartex mx", predicted="leak",
            onset_at=datetime(2026, 1, 1 + n % 20), **fields
        )
        for n in range(1, count + 1)
    ]
    return ProgeoMeasureEventIndex.objects.bulk_create(rows)


def test_list_is_staff_and_superuser_only(index):
    customer = make_user(accounts=[make_account()])
    assert get(customer).status_code == 403
    assert get(make_user(staff=True)).status_code == 200
    assert get(make_user(is_superuser=True)).status_code == 200
    assert get(None).status_code == 401


def test_list_row_format(index, staff_a):
    body = get(staff_a).json()
    assert body["count"] == 1 and body["pages"] == 1
    row = body["elements"][0]
    assert row["id"] == index.pk and row["project_id"] == PROJECT and row["reviewed_by_me"] is False
    assert row["location_name"] == index.location.name and row["predicted"] == "leak"
    assert set(row) == {
        "id", "project_id", "event_id", "location_id", "location_name", "device_id", "device_label",
        "onset_at", "sensor_count", "predicted", "predicted_score", "magnitude", "complete",
        "origin", "review_count", "mean_ratings", "reviewed_by_me",
    }
    assert row["origin"] == "detected"


def test_default_list_hides_events_i_already_reviewed(index, staff_a, staff_b):
    assert post(staff_a, f"{index.pk}/review/", {"sensor_orders": [3], "ratings": {"leak": 100}}).status_code == 200
    assert index.pk not in ids(get(staff_a))
    assert index.pk in ids(get(staff_b))
    mine = get(staff_a, mine="all").json()["elements"]
    assert [row["id"] for row in mine] == [index.pk] and mine[0]["reviewed_by_me"] is True


def test_order_is_random_per_user_but_stable(db, staff_a, staff_b):
    make_rows(30)
    a1, a2, b = ids(get(staff_a)), ids(get(staff_a)), ids(get(staff_b))
    assert a1 == a2 and a1 != b and sorted(a1) == sorted(b) and len(a1) == 30


def test_less_reviewed_events_come_first(db, staff_c):
    for count, row in zip([2, 0, 1, 0, 3], make_rows(5), strict=True):
        row.review_count = count
        row.save()
    counts = [row["review_count"] for row in get(staff_c, mine="all").json()["elements"]]
    assert counts == sorted(counts) == [0, 0, 1, 2, 3]


def test_explicit_ordering_overrides_random(db, staff_c):
    for magnitude, row in zip([5, 9, 1, 7], make_rows(4), strict=True):
        row.magnitude = magnitude
        row.save()
    rows = get(staff_c, ordering="-magnitude").json()["elements"]
    assert [row["magnitude"] for row in rows] == [9, 7, 5, 1]
    assert get(staff_c, ordering="id; drop").status_code == 400


def test_filters(db, staff_c):
    first, second, _ = make_rows(3)
    second.predicted, second.complete = "box", True
    second.save()
    assert ids(get(staff_c, predicted="box")) == [second.pk]
    assert ids(get(staff_c, complete="1")) == [second.pk]
    assert sorted(ids(get(staff_c, complete="0"))) == sorted([first.pk, first.pk + 2])
    assert get(staff_c, project=PROJECT + 1).json()["count"] == 3
    assert get(staff_c, project=1).json()["count"] == 0


def test_search_matches_location_name_and_project_id(index, staff_a):
    other = make_rows(2)
    name = index.location.name
    assert ids(get(staff_a, search=name[:-1].upper())) == [index.pk]
    assert ids(get(staff_a, search=str(PROJECT))) == [index.pk]
    assert sorted(ids(get(staff_a, search=str(PROJECT + 1)))) == sorted(row.pk for row in other)
    assert ids(get(staff_a, search="no-such-place")) == []


def test_detail_returns_window_series_and_hides_others_until_own_review(index, staff_a, staff_b):
    assert post(staff_a, f"{index.pk}/review/", {"sensor_orders": [3], "ratings": {"leak": 75}, "comment": "clear"}).status_code == 200
    body = get(staff_b, f"{index.pk}/").json()
    series = body["series"]
    # Every reading of the 10-day window (30-min data here): onset-3d .. onset+7d, both ends included.
    rows = len(series["times"])
    assert rows == 10 * 48 + 1 and len(series["mean"]) == rows
    assert series["sensors"][0]["sensor_order"] == 3
    assert all(len(series["sensors"][0][key]) == rows for key in ("d", "ep", "wp"))
    assert body["reviews"] == [] and body["index"]["review_count"] == 1 and body["my_reviews"] == []
    assert body["event"]["detector_version"] and "features" in body["event"] and "scores" in body["event"]

    event = ProgeoMeasureEvent.objects.get(pk=index.event_id)
    onset = series["times"].index(event.onset_at.replace(minute=event.onset_at.minute // 30 * 30).isoformat())
    assert onset == 144
    # the leak raises D after the onset, the mean of all sensors too
    first = series["sensors"][0]["d"]
    assert max(v for v in first[144:200] if v is not None) > 20 > (first[100] or 0)
    assert all(v is not None for v in series["mean"])  # no gap: every reading has values

    own = get(staff_a, f"{index.pk}/").json()
    assert [(r["sensor_order"], r["ratings"], r["comment"]) for r in own["my_reviews"]] == [(3, {"leak": 75}, "clear")]
    assert [r["user"] for r in own["reviews"]] == [staff_a.username]


def test_detail_marks_event_sensors_and_lists_the_device_sensors(index, staff_a):
    series = get(staff_a, f"{index.pk}/").json()["series"]
    assert [s["sensor_order"] for s in series["sensors"]] == [3, 4, 5]
    assert all(set(s) == {"sensor_order", "name", "line", "role", "rise", "noise", "threshold", "d", "ep", "wp"}
               for s in series["sensors"])
    # The device measures 10 pairs, first_sensor_order 1: sensors 1-10 (what a marked region may take).
    assert series["available_sensors"] == list(range(1, 11))


def test_detail_unknown_index_is_404(db, staff_a):
    assert get(staff_a, "999999/").status_code == 404
    assert post(staff_a, "999999/review/", {"sensor_orders": [3], "ratings": {"leak": 50}}).status_code == 404


def test_two_reviewers_both_kept_and_mean_in_index(index, staff_a, staff_b):
    post(staff_a, f"{index.pk}/review/", {"sensor_orders": [3], "ratings": {"leak": 100}})
    response = post(staff_b, f"{index.pk}/review/", {"sensor_orders": [3], "ratings": {"leak": 50, "box": 25}})
    index.refresh_from_db()
    event = ProgeoMeasureEvent.objects.get(pk=index.event_id)
    assert event.reviews.count() == 2 and index.mean_ratings == {"leak": 75.0, "box": 25.0}
    body = response.json()
    assert body["review_count"] == 2 and body["reviewed_by_me"] is True and len(body["reviews"]) == 2


@pytest.mark.parametrize("ratings", [{"leak": 30}, {}, {"bogus": 50}, "leak", None])
def test_review_rejects_invalid_ratings(index, staff_a, ratings):
    response = post(staff_a, f"{index.pk}/review/", {"sensor_orders": [3], "ratings": ratings})
    assert response.status_code == 400 and response.json()["reason"]
    assert ProgeoMeasureEvent.objects.get(pk=index.event_id).review_count == 0


def test_review_takes_the_class_corrupt_data(index, staff_a, staff_b):
    """rules-6: "Daten beschädigt" is a class like the others - rated, averaged, filtered."""
    response = post(staff_a, f"{index.pk}/review/", {"sensor_orders": [3], "ratings": {"corrupt": 100, "leak": 0}})
    assert response.status_code == 200
    post(staff_b, f"{index.pk}/review/", {"sensor_orders": [3], "ratings": {"corrupt": 50}})
    index.refresh_from_db()
    assert index.mean_ratings == {"corrupt": 75.0, "leak": 0.0}
    detail = get(staff_a, f"{index.pk}/").json()
    assert {"corrupt": 100, "leak": 0} in [review["ratings"] for review in detail["my_reviews"]]
    index.predicted = "corrupt"
    index.save()
    assert ids(get(staff_a, predicted="corrupt", mine="all")) == [index.pk]
    assert ids(get(staff_a, predicted="leak", mine="all")) == []


def test_review_is_staff_and_superuser_only(index):
    customer = make_user(accounts=[make_account()])
    assert post(customer, f"{index.pk}/review/", {"sensor_orders": [3], "ratings": {"leak": 50}}).status_code == 403
    assert get(customer, f"{index.pk}/").status_code == 403
    assert post(make_user(is_superuser=True), f"{index.pk}/review/", {"sensor_orders": [3], "ratings": {"leak": 50}}).status_code == 200


def test_scan_is_superuser_only(db, staff_a):
    superuser = make_user(is_superuser=True)
    body = {"project_id": 7, "from": "2026-01-01", "to": "2026-02-01T10:00:00"}
    with mock.patch("progeo.v1.viewsets.measure_events_viewset.run_measure_event_scan.delay") as delay:
        assert post(staff_a, "scan/", body).status_code == 403
        assert post(make_user(accounts=[make_account()]), "scan/", body).status_code == 403
        delay.assert_not_called()
        response = post(superuser, "scan/", body)
        assert response.status_code == 202 and response.json()["queued"] is True
        delay.assert_called_once_with(7, "2026-01-01", "2026-02-01T10:00:00", superuser.id, False)
        assert post(superuser, "scan/", {"project_id": "x"}).status_code == 400
        assert post(superuser, "scan/", {"project_id": 7, "from": "nonsense"}).status_code == 400
        assert delay.call_count == 1


def test_scan_task_runs_the_scan_with_parsed_dates(db):
    from progeo.tasks import run_measure_event_scan

    user = make_user(is_superuser=True)
    with mock.patch("progeo.helper.measure_events.scan.run_scan", return_value={"scan_id": 1}) as run:
        assert run_measure_event_scan(7, "2026-01-01T00:00:00", None, user.id) == {"scan_id": 1}
        run.assert_called_once_with(7, start=datetime(2026, 1, 1), end=None, user=user, full=False)
        run.reset_mock()
        run_measure_event_scan(7)
        run.assert_called_once_with(7, start=None, end=None, user=None, full=False)
        run.reset_mock()
        run_measure_event_scan(7, None, None, None, True)
        run.assert_called_once_with(7, start=None, end=None, user=None, full=True)


def test_scan_full_flag_reaches_the_task(db):
    superuser = make_user(is_superuser=True)
    with mock.patch("progeo.v1.viewsets.measure_events_viewset.run_measure_event_scan.delay") as delay:
        assert post(superuser, "scan/", {"project_id": 7, "full": True}).status_code == 202
        delay.assert_called_once_with(7, None, None, superuser.id, True)
        assert post(superuser, "scan/", {"project_id": 7, "full": "yes"}).status_code == 400
        assert post(superuser, "scan/", {"project_id": 7, "full": True, "from": "2026-01-01"}).status_code == 400
        assert delay.call_count == 1


def test_others_mean_ratings_hidden_until_own_review(index, staff_a, staff_b):
    post(staff_a, f"{index.pk}/review/", {"sensor_orders": [3], "ratings": {"leak": 100}})
    assert get(staff_b, mine="all").json()["elements"][0]["mean_ratings"] == {}
    assert get(staff_b, f"{index.pk}/").json()["index"]["mean_ratings"] == {}
    assert get(staff_b, mine="all").json()["elements"][0]["review_count"] == 1
    assert post(staff_b, f"{index.pk}/review/", {"sensor_orders": [3], "ratings": {"leak": 50}}).json()["mean_ratings"] == {"leak": 75.0}
    assert get(staff_b, mine="all").json()["elements"][0]["mean_ratings"] == {"leak": 75.0}
    assert get(staff_b, f"{index.pk}/").json()["index"]["mean_ratings"] == {"leak": 75.0}


@pytest.mark.parametrize("query", [
    {"ordering": "--magnitude"}, {"ordering": "-"}, {"ordering": "id"}, {"project": "x"}, {"project": "1.5"},
])
def test_crafted_query_gives_400(db, staff_a, query):
    assert get(staff_a, **query).status_code == 400


def test_crafted_search_is_no_error(db, staff_a):
    assert get(staff_a, search="٣").status_code == 200


@pytest.mark.parametrize("body", [
    [], "text", {"project_id": 0}, {"project_id": -3}, {"project_id": 7, "from": "2026-01-01T00:00:00+02:00"},
    {"project_id": 7, "to": "2026-01-01T00:00:00Z"},
])
def test_scan_rejects_crafted_body(db, body):
    with mock.patch("progeo.v1.viewsets.measure_events_viewset.run_measure_event_scan.delay") as delay:
        assert post(make_user(is_superuser=True), "scan/", body).status_code == 400
        delay.assert_not_called()


@pytest.mark.parametrize("body", [[], "text", 5])
def test_review_rejects_non_object_body(index, staff_a, body):
    assert post(staff_a, f"{index.pk}/review/", body).status_code == 400


def _detail_of_rows(index, staff_a, ts):
    """The detail's series for readings at `ts` (D of pair p at row i: i + p) - and the event."""
    import numpy as np

    ep = np.zeros((len(ts), 10))
    wp = np.arange(len(ts), dtype=float)[:, None] + np.arange(10)[None, :]
    with mock.patch("progeo.v1.viewsets.measure_events_viewset.load_device_series",
                    return_value=(ts.astype("datetime64[us]"), ep, wp)):
        return get(staff_a, f"{index.pk}/").json()["series"]


def test_detail_shows_every_reading_of_the_window_at_full_resolution(index, staff_a):
    """Each measurement of the window as it is - not the detector's 30-min
    cells: hourly readings off the grid (7 min past) and a short, uneven
    stretch left every other cell empty there and the chart drew the event in pieces."""
    import numpy as np

    event = ProgeoMeasureEvent.objects.get(pk=index.event_id)
    onset = np.datetime64(event.onset_at, "m")
    hourly = onset - np.timedelta64(4, "D") + np.timedelta64(7, "m") + np.arange(12 * 24) * np.timedelta64(60, "m")
    uneven = onset + np.array([20, 31, 47, 95, 101], dtype="timedelta64[m]")
    ts = np.sort(np.concatenate([hourly, uneven]))
    series = _detail_of_rows(index, staff_a, ts)

    inside = ts[(ts >= onset - np.timedelta64(3, "D")) & (ts <= onset + np.timedelta64(7, "D"))]
    assert series["times"] == [str(at) for at in inside.astype("datetime64[s]")]
    first_row = int(np.flatnonzero(ts == inside[0])[0])
    pair = event.pair_indices[0]
    assert series["sensors"][0]["d"] == [float(first_row + i + pair) for i in range(len(inside))]
    assert None not in series["mean"]


def test_detail_breaks_the_lines_at_an_outage(index, staff_a):
    """Silent far longer than usual (here 6 h of 10-min data): a row without values
    after the last and before the first reading around it - the lines break there,
    the heat strip shows nothing; a missed reading (20 min) is no outage."""
    import numpy as np

    event = ProgeoMeasureEvent.objects.get(pk=index.event_id)
    onset = np.datetime64(event.onset_at, "m")
    ts = onset - np.timedelta64(1, "D") + np.arange(2 * 24 * 6) * np.timedelta64(10, "m")
    ts = np.delete(ts, [10, *range(100, 136)])  # one reading missed, then 6 h + 10 min silent
    series = _detail_of_rows(index, staff_a, ts)

    times, d = series["times"], series["sensors"][0]["d"]
    gaps = [i for i, value in enumerate(d) if value is None]
    assert len(times) == len(ts) + 2 and len(gaps) == 2
    last, first = np.datetime64(times[gaps[0] - 1]), np.datetime64(times[gaps[1] + 1])
    assert first - last == np.timedelta64(370, "m")
    assert np.datetime64(times[gaps[0]]) == last + np.timedelta64(10, "m")
    assert np.datetime64(times[gaps[1]]) == first - np.timedelta64(10, "m")
    assert series["mean"][gaps[0]] is None and series["temperature"][gaps[0]] is None


def test_review_of_an_event_deleted_meanwhile_is_404(index, staff_a):
    """A search run deletes the unreviewed event between the lookup and the save."""
    from progeo.helper.measure_events.store import save_review

    def deleted_first(db, event, *args, **kwargs):
        ProgeoMeasureEvent.objects.using(db).filter(pk=event.pk).delete()
        return save_review(db, event, *args, **kwargs)

    with mock.patch("progeo.v1.viewsets.measure_events_viewset.save_review", side_effect=deleted_first):
        response = post(staff_a, f"{index.pk}/review/", {"sensor_orders": [3], "ratings": {"leak": 50}})
    assert response.status_code == 404 and "no longer exists" in response.json()["reason"]


def test_review_comment_is_limited_to_2000_characters(index, staff_a):
    assert post(staff_a, f"{index.pk}/review/", {"sensor_orders": [3], "ratings": {"leak": 50}, "comment": "x" * 2000}).status_code == 200
    response = post(staff_a, f"{index.pk}/review/", {"sensor_orders": [3], "ratings": {"leak": 50}, "comment": "x" * 2001})
    assert response.status_code == 400 and "2000" in response.json()["reason"]
    assert ProgeoMeasureEvent.objects.get(pk=index.event_id).reviews.get().comment == "x" * 2000


def test_review_mirrors_the_user_into_the_events_database_first(index, staff_a):
    """A staff user not yet mirrored into the project database must not break the review's foreign key."""
    from progeo.helper.measure_events.store import events_db

    calls = []

    def spy(alias, user_ids):
        calls.append((alias, list(user_ids), ProgeoMeasureEvent.objects.get(pk=index.event_id).reviews.count()))

    with mock.patch("progeo.helper.project_db_signals.ensure_users_in", side_effect=spy):
        assert post(staff_a, f"{index.pk}/review/", {"sensor_orders": [3], "ratings": {"leak": 50}}).status_code == 200
    assert calls == [(events_db(PROJECT), [staff_a.pk], 0)]  # before the review row was written


def test_scan_to_day_includes_the_whole_day(db):
    superuser = make_user(is_superuser=True)
    with mock.patch("progeo.v1.viewsets.measure_events_viewset.run_measure_event_scan.delay") as delay:
        assert post(superuser, "scan/", {"project_id": 7, "from": "2026-01-01", "to": "2026-02-01"}).status_code == 202
        delay.assert_called_once_with(7, "2026-01-01", "2026-02-01T23:59:59.999999", superuser.id, False)
        delay.reset_mock()
        post(superuser, "scan/", {"project_id": 7, "to": "2026-02-01T10:00:00"})  # an explicit time stays
        delay.assert_called_once_with(7, None, "2026-02-01T10:00:00", superuser.id, False)


def test_detail_returns_the_outdoor_and_the_device_climate_on_the_same_cells(index, staff_a, leak_device, location):
    import numpy as np

    from progeo.helper.measure_events.climate import dew_point
    from progeo.v1.models import ProgeoOutdoorClimate

    ts, ep, wp = store_tests.series()
    temp = np.where(ts < store_tests.day(8), 20.0, 10.0)
    rh = np.full(len(ts), 50.0)
    rh[ts >= store_tests.day(9)] = np.nan  # a day without humidity, then none
    store_tests.write_series(leak_device, ts, ep, wp, temp=temp, rh=rh)
    hourly = store_tests.START + np.arange(20 * 24) * np.timedelta64(60, "m")
    ProgeoOutdoorClimate.objects.bulk_create([
        ProgeoOutdoorClimate(location=location, hour=store_tests.naive(hour), temperature=4.0 if n < 8 * 24 else 6.0,
                             humidity=90.0, dew_point=2.5)
        for n, hour in enumerate(hourly)
    ])
    with mock.patch("requests.get", side_effect=AssertionError("the API must not call Open-Meteo")):
        series = get(staff_a, f"{index.pk}/").json()["series"]
    assert all(len(series[key]) == len(series["times"])
               for key in ("temperature", "humidity", "dew_point", "device_dew_point"))
    assert series["climate_source"] == "open-meteo"
    first_cold = series["times"].index(datetime(2026, 1, 9).isoformat())
    # The outdoor climate, hourly: interpolated at the readings between (30-min data here).
    assert series["temperature"][first_cold - 2:first_cold + 1] == [4, 5, 6]  # 23:00, 23:30 (between), 00:00
    assert set(series["humidity"]) == {90} and set(series["dew_point"]) == {2.5}
    # The device's own dew point: per row, None without humidity.
    assert series["device_dew_point"][first_cold] == round(float(dew_point(10, 50)), 3)
    assert series["device_dew_point"][first_cold - 1] == round(float(dew_point(20, 50)), 3)
    assert series["device_dew_point"][first_cold + 48] is None


def test_detail_climate_is_null_without_outdoor_climate_and_device_sensor(index, staff_a, leak_device):
    from progeo.v1.models import ProgeoMeasurement

    # like the real leak controllers: the scaling of empty fields, no climate sensor
    ProgeoMeasurement.objects.filter(device=leak_device).update(temperature=150.3, humidity=1387.5)
    series = get(staff_a, f"{index.pk}/").json()["series"]
    assert all(set(series[key]) == {None} for key in ("temperature", "humidity", "dew_point", "device_dew_point"))
    assert series["climate_source"] is None


# ---------------------------------------------------------------------------- paging, seed, summary

def test_list_pages_with_page_size_up_to_200(db, staff_c):
    make_rows(60)
    first = get(staff_c)
    assert first.json()["count"] == 60 and first.json()["pages"] == 2 and len(ids(first)) == 50
    second = ids(get(staff_c, page=2))
    assert len(second) == 10 and not set(second) & set(ids(first))
    assert len(ids(get(staff_c, page_size=25))) == 25
    assert get(staff_c, page_size=500).json()["pages"] == 1  # capped at 200


def test_page_past_the_last_is_the_last_page(db, staff_c):
    make_rows(60)
    assert ids(get(staff_c, page=9)) == ids(get(staff_c, page=2))
    assert get(staff_c, page="x").status_code == 404


def test_seed_draws_another_order_and_keeps_it(db, staff_c):
    make_rows(30)
    default, zero = ids(get(staff_c)), ids(get(staff_c, seed=0))
    first, again, other = ids(get(staff_c, seed=17)), ids(get(staff_c, seed=17)), ids(get(staff_c, seed=18))
    assert default == zero and first == again
    assert first != other and first != default and sorted(first) == sorted(other) == sorted(default)
    # Paging keeps the order of the seed.
    paged = ids(get(staff_c, seed=17, page_size=25)) + ids(get(staff_c, seed=17, page_size=25, page=2))
    assert paged == first


def test_seed_still_puts_less_reviewed_events_first(db, staff_c):
    for count, row in zip([2, 0, 1, 0, 3], make_rows(5), strict=True):
        row.review_count = count
        row.save()
    counts = [row["review_count"] for row in get(staff_c, mine="all", seed=99).json()["elements"]]
    assert counts == [0, 0, 1, 2, 3]


@pytest.mark.parametrize("seed", ["-1", "x", "1.5", "٣", "1" * 19])
def test_invalid_seed_gives_400(db, staff_c, seed):
    response = get(staff_c, seed=seed)
    assert response.status_code == 400 and "seed" in response.json()["reason"]


def test_summary_counts_by_class_for_the_filters(db, staff_c):
    rows = make_rows(6)
    predictions = ["leak", "box", "box", "none", "leak", "corrupt"]
    for row, predicted, reviews in zip(rows, predictions, [0, 1, 0, 2, 0, 0], strict=True):
        row.predicted, row.review_count = predicted, reviews
        row.save()
    rows[0].complete = True
    rows[0].save()
    body = get(staff_c, "summary/").json()
    assert body["total"] == 6 and body["reviewed"] == 2
    assert body["by_class"] == {"leak": 2, "step": 0, "box": 2, "spike": 0, "overlay": 0, "none": 1, "corrupt": 1}
    assert get(staff_c, "summary/", complete="1").json()["by_class"]["leak"] == 1
    assert get(staff_c, "summary/", project=1).json()["total"] == 0
    assert get(staff_c, "summary/", project="x").status_code == 400


def test_summary_is_staff_and_superuser_only(db):
    assert get(make_user(accounts=[make_account()]), "summary/").status_code == 403
    assert get(make_user(staff=True), "summary/").status_code == 200
    assert get(make_user(is_superuser=True), "summary/").status_code == 200
    assert get(None, "summary/").status_code == 401


# ---------------------------------------------------------------------------- delete (superuser)

@pytest.fixture
def two_projects(location, staff_a):
    """Index rows of two events of PROJECT (the first reviewed) and one of a second project."""
    other_location = store_tests.make_location(make_account(), project_id=PROJECT + 1)
    device = store_tests.make_device(location, hardware="smartex mx")
    other_device = store_tests.make_device(other_location, hardware="smartex mx")
    reviewed = store_tests.plain_event(device, PROJECT, hour=0)
    plain = store_tests.plain_event(device, PROJECT, predicted="box", hour=1)
    other = store_tests.plain_event(other_device, PROJECT + 1, hour=2)
    store_tests.save_review("default", reviewed, staff_a, {"leak": 100}, sensor_orders=reviewed.sensor_orders)
    return [store_tests.index_of(project, event)
            for project, event in ((PROJECT, reviewed), (PROJECT, plain), (PROJECT + 1, other))]


def remaining():
    return ProgeoMeasureEventIndex.objects.count(), ProgeoMeasureEvent.objects.count()


@pytest.mark.parametrize("method, path", [("delete", "{id}/"), ("post", "bulk-delete/"), ("post", "delete-matching/")])
def test_delete_is_superuser_only(two_projects, staff_a, method, path):
    target = two_projects[1].pk
    path = path.format(id=target)
    data = {"ids": [target]} if path == "bulk-delete/" else {"confirm_count": 3}
    query = {"mine": "all"} if path == "delete-matching/" else {}
    customer = make_user(accounts=[make_account()])
    assert call(None, method, path, data, **query).status_code == 401
    assert call(customer, method, path, data, **query).status_code == 403
    assert call(staff_a, method, path, data, **query).status_code == 403
    assert remaining() == (3, 3)
    response = call(make_user(is_superuser=True), method, path, data, **query)
    assert response.status_code == 200 and response.json()["deleted"] >= 1


def test_delete_one_returns_counts_and_404_for_unknown(two_projects):
    superuser = make_user(is_superuser=True)
    reviewed = two_projects[0]
    body = call(superuser, "delete", f"{reviewed.pk}/").json()
    assert body["deleted"] == 1 and body["deleted_reviewed"] == 1
    assert not ProgeoMeasureEventIndex.objects.filter(pk=reviewed.pk).exists()
    assert not ProgeoMeasureEvent.objects.filter(pk=reviewed.event_id).exists()
    assert call(superuser, "delete", f"{reviewed.pk}/").status_code == 404


def test_bulk_delete_across_two_projects(two_projects):
    reviewed, plain, other = two_projects
    response = post(make_user(is_superuser=True), "bulk-delete/", {"ids": [reviewed.pk, other.pk, reviewed.pk, 999999]})
    assert response.status_code == 200
    assert response.json()["deleted"] == 2 and response.json()["deleted_reviewed"] == 1
    assert list(ProgeoMeasureEventIndex.objects.values_list("pk", flat=True)) == [plain.pk]
    assert list(ProgeoMeasureEvent.objects.values_list("pk", flat=True)) == [plain.event_id]


@pytest.mark.parametrize("data", [
    None, [], "text", {"ids": []}, {"ids": "1"}, {"ids": [0]}, {"ids": [-1]}, {"ids": [True]}, {"ids": ["1"]},
    {"ids": [1.5]}, {"ids": list(range(1, 1002))},
])
def test_bulk_delete_rejects_crafted_body(two_projects, data):
    assert post(make_user(is_superuser=True), "bulk-delete/", data).status_code == 400
    assert remaining() == (3, 3)


def test_delete_matching_needs_the_current_count(two_projects):
    superuser = make_user(is_superuser=True)
    stale = post(superuser, "delete-matching/", {"confirm_count": 1}, mine="all", project=PROJECT)
    assert stale.status_code == 409 and stale.json()["count"] == 2 and stale.json()["reviewed"] == 1
    assert remaining() == (3, 3)
    body = post(superuser, "delete-matching/", {"confirm_count": 2}, mine="all", project=PROJECT).json()
    assert body["deleted"] == 2 and body["deleted_reviewed"] == 1
    assert list(ProgeoMeasureEventIndex.objects.values_list("project_id", flat=True)) == [PROJECT + 1]
    assert ProgeoMeasureEvent.objects.count() == 1


def test_delete_matching_refuses_more_than_the_cap_and_deletes_nothing(two_projects):
    superuser = make_user(is_superuser=True)
    with mock.patch("progeo.v1.viewsets.measure_events_viewset.MAX_DELETE_MATCHING", 2):
        response = post(superuser, "delete-matching/", {"confirm_count": 3}, mine="all")
        assert response.status_code == 400 and "narrow the filters" in response.json()["reason"]
        assert remaining() == (3, 3)
        # At the cap it still deletes.
        assert post(superuser, "delete-matching/", {"confirm_count": 2}, mine="all", project=PROJECT).status_code == 200
    assert remaining() == (1, 1)


def test_delete_matching_uses_the_list_filters(two_projects):
    superuser = make_user(is_superuser=True)
    body = post(superuser, "delete-matching/", {"confirm_count": 1}, mine="all", predicted="box").json()
    assert body == {"deleted": 1, "deleted_reviewed": 0, "success": True}
    assert not ProgeoMeasureEventIndex.objects.filter(pk=two_projects[1].pk).exists()
    assert remaining() == (2, 2)


@pytest.mark.parametrize("data, query", [
    ({}, {}), ({"confirm_count": -1}, {}), ({"confirm_count": "3"}, {}), ({"confirm_count": True}, {}),
    ([], {}), ({"confirm_count": 3}, {"project": "x"}),
])
def test_delete_matching_rejects_crafted_input(two_projects, data, query):
    assert post(make_user(is_superuser=True), "delete-matching/", data, mine="all", **query).status_code == 400
    assert remaining() == (3, 3)


def rate(user, index, sensors, ratings=None, comment=""):
    body = {"ratings": ratings or {"leak": 50}, "comment": comment, "sensor_orders": sensors}
    return post(user, f"{index.pk}/review/", body)


def test_detail_has_no_further_sensors_any_more(index, staff_a):
    """?sensors= is gone: the chart shows the event's sensors only."""
    series = get(staff_a, f"{index.pk}/", sensors="7,1").json()["series"]
    assert [s["sensor_order"] for s in series["sensors"]] == [3, 4, 5]


@pytest.mark.parametrize("sensors", [
    "missing", None, [], "3", [3, "4"], [True], [0], [-3], [3.0], [2**31], list(range(1, 52)), [2], [3, 11],
])
def test_review_rejects_invalid_sensors(index, staff_a, sensors):
    body = {"ratings": {"leak": 50}}
    if sensors != "missing":
        body["sensor_orders"] = sensors
    response = post(staff_a, f"{index.pk}/review/", body)
    assert response.status_code == 400 and "sensor_orders" in response.json()["reason"]
    event = ProgeoMeasureEvent.objects.get(pk=index.event_id)
    assert event.review_count == 0 and not event.reviews.exists()


def test_review_of_several_sensors_is_a_row_each_and_one_reviewer(index, staff_a, staff_b):
    response = rate(staff_a, index, [5, 3, 5], {"leak": 100}, "beide")
    assert response.status_code == 200
    body = response.json()
    assert [(r["sensor_order"], r["ratings"], r["comment"]) for r in body["my_reviews"]] == [
        (3, {"leak": 100}, "beide"), (5, {"leak": 100}, "beide"),
    ]
    assert body["review_count"] == 1 and body["reviewed_by_me"] is True
    # Sensor 3 rated again (replaced), b rates sensor 4.
    rate(staff_a, index, [3], {"leak": 0})
    rate(staff_b, index, [4], {"leak": 50})
    index.refresh_from_db()
    assert index.review_count == 2 and index.reviewer_ids == sorted([staff_a.pk, staff_b.pk])
    # Over all rows: 0 (3), 100 (5), 50 (4 of b).
    assert index.mean_ratings == {"leak": 50.0}
    assert ProgeoMeasureEvent.objects.get(pk=index.event_id).review_count == 2

    detail = get(staff_b, f"{index.pk}/").json()
    assert [(r["sensor_order"], r["ratings"]) for r in detail["my_reviews"]] == [(4, {"leak": 50})]
    # a rated 3 and 5 only - nothing b may see yet.
    assert [(r["user"], r["sensor_order"]) for r in detail["reviews"]] == [(staff_b.username, 4)]
    response = rate(staff_b, index, [5])
    # The others' reviews of my sensors, with their sensor - the newest reviewer first.
    expected = [(staff_b.username, 4), (staff_b.username, 5), (staff_a.username, 5)]
    assert [(r["user"], r["sensor_order"]) for r in response.json()["reviews"]] == expected
    assert [(r["user"], r["sensor_order"]) for r in get(staff_b, f"{index.pk}/").json()["reviews"]] == expected


def test_the_others_stay_hidden_until_any_own_sensor_is_rated(index, staff_a, staff_b):
    rate(staff_a, index, [3, 4])
    hidden = get(staff_b, f"{index.pk}/").json()
    assert hidden["reviews"] == [] and hidden["my_reviews"] == [] and hidden["index"]["mean_ratings"] == {}
    rate(staff_b, index, [5])
    shown = get(staff_b, f"{index.pk}/").json()
    # Only my own sensor 5: a's ratings of 3 and 4 stay hidden; the list's mean is the event's.
    assert [(r["user"], r["sensor_order"]) for r in shown["reviews"]] == [(staff_b.username, 5)]
    assert shown["index"]["mean_ratings"] == {"leak": 50.0}
    rate(staff_b, index, [3])
    shown = get(staff_b, f"{index.pk}/").json()
    assert sorted((r["user"], r["sensor_order"]) for r in shown["reviews"]) == sorted(
        [(staff_b.username, 5), (staff_b.username, 3), (staff_a.username, 3)])
    # Rated by me (one sensor is enough): out of "not rated by me".
    assert index.pk not in ids(get(staff_b))


def test_a_whole_event_review_from_before_shows_without_sensor(index, staff_a):
    from progeo.helper.measure_events.store import events_db, sync_index
    from progeo.v1.models import ProgeoMeasureEventReview

    db = events_db(PROJECT)
    event = ProgeoMeasureEvent.objects.using(db).get(pk=index.event_id)
    ProgeoMeasureEventReview.objects.using(db).create(event=event, user=staff_a, ratings={"box": 75})
    sync_index(db, PROJECT, [event])
    body = get(staff_a, f"{index.pk}/").json()
    assert [(r["sensor_order"], r["ratings"]) for r in body["my_reviews"]] == [(None, {"box": 75})]
    assert body["index"]["reviewed_by_me"] is True


def test_detail_says_why_each_sensor_is_in_the_event(index, staff_a):
    """Founders (their own edge) and recruits (rising with them): role, rise, noise and the threshold of the role."""
    from progeo.helper.measure_events.params import DEFAULT_PARAMS as P

    event = ProgeoMeasureEvent.objects.get(pk=index.event_id)
    # The scan stored them by pair (all three rise strongly) - pairs never move, sensor numbers may.
    assert event.features["founder_pairs"] == event.pair_indices and event.sensor_orders == [3, 4, 5]
    event.features = {**event.features, "founder_pairs": event.pair_indices[:2]}
    event.save()
    sensors = get(staff_a, f"{index.pk}/").json()["series"]["sensors"]
    assert [(s["sensor_order"], s["role"]) for s in sensors] == [(3, "founder"), (4, "founder"), (5, "recruit")]
    for sensor in sensors:
        assert sensor["rise"] > 20 and sensor["noise"] >= 1
    founder, recruit = sensors[0], sensors[2]
    # (rounded to 0.001 each)
    assert founder["threshold"] >= max(P["k_noise"] * founder["noise"], P["min_height"]) - 0.01
    assert recruit["threshold"] == pytest.approx(max(P["k_member"] * recruit["noise"], P["min_height"]), abs=0.01)


def test_detail_names_each_sensor_and_its_measuring_line(index, staff_a):
    """rules-7: which sensors are wired together - the point named "<MPLE>-<POS>" lies on line MPLE."""
    from progeo.tests.factories import make_measure_point

    event = ProgeoMeasureEvent.objects.get(pk=index.event_id)
    location = event.device.location
    make_measure_point(location, 3, name="149-7")
    make_measure_point(location, 4, name="Hauptdach")
    sensors = get(staff_a, f"{index.pk}/").json()["series"]["sensors"]
    assert [(s["sensor_order"], s["name"], s["line"]) for s in sensors] == [
        (3, "149-7", 149), (4, "Hauptdach", None), (5, None, None)]


def test_detail_maps_the_devices_measure_points_on_its_plan(index, staff_a):
    """The minimap: every measure point of the device on its plan - a dm band from start to end;
    no image here, so the normalized place as it is (not true to scale)."""
    from progeo.tests.factories import make_measure_point

    assert get(staff_a, f"{index.pk}/").json()["series"]["plan"] is None  # no points: no map
    location = ProgeoMeasureEvent.objects.get(pk=index.event_id).device.location
    make_measure_point(location, 3, nx=0.125, ny=0.25)
    make_measure_point(location, 9, nx=0.5, ny=0.75, nx_end=0.875, ny_end=0.75)
    plan = get(staff_a, f"{index.pk}/").json()["series"]["plan"]
    assert plan == {"scaled": False, "meters_per_pixel": None, "points": [
        {"sensor_order": 3, "x": 0.125, "y": 0.25, "x_end": None, "y_end": None},
        {"sensor_order": 9, "x": 0.5, "y": 0.75, "x_end": 0.875, "y_end": 0.75},
    ]}


def test_detail_role_is_unknown_for_older_events(index, staff_a):
    event = ProgeoMeasureEvent.objects.get(pk=index.event_id)
    event.features = {key: value for key, value in event.features.items() if key != "founder_pairs"}
    event.save()
    sensors = get(staff_a, f"{index.pk}/").json()["series"]["sensors"]
    assert {s["role"] for s in sensors} == {None} and {s["threshold"] for s in sensors} == {None}
    assert all(s["rise"] is not None for s in sensors)


def test_a_whole_event_review_from_before_sees_every_sensor_and_is_seen(index, staff_a, staff_b):
    from progeo.helper.measure_events.store import events_db, sync_index
    from progeo.v1.models import ProgeoMeasureEventReview

    rate(staff_a, index, [4])
    db = events_db(PROJECT)
    event = ProgeoMeasureEvent.objects.using(db).get(pk=index.event_id)
    ProgeoMeasureEventReview.objects.using(db).create(event=event, user=staff_b, ratings={"box": 75})
    sync_index(db, PROJECT, [event])
    # b rated the whole event: every sensor counts as rated - a's sensor 4 shows.
    assert {(r["user"], r["sensor_order"]) for r in get(staff_b, f"{index.pk}/").json()["reviews"]} == {
        (staff_b.username, None), (staff_a.username, 4)}
    # a sees b's whole-event review (it covers a's sensor too).
    assert {(r["user"], r["sensor_order"]) for r in get(staff_a, f"{index.pk}/").json()["reviews"]} == {
        (staff_b.username, None), (staff_a.username, 4)}


def test_roles_follow_the_pairs_when_the_sensor_numbers_move(index, staff_a, leak_device):
    """A merge moves the sensor numbers (shift_event_sensors), never the pairs: the roles stay."""
    from progeo.helper.measure_events.store import events_db, shift_event_sensors

    db = events_db(PROJECT)
    event = ProgeoMeasureEvent.objects.using(db).get(pk=index.event_id)
    event.features = {**event.features, "founder_pairs": event.pair_indices[:1]}
    event.save(using=db)
    shift_event_sensors(db, leak_device.pk, 10)
    sensors = get(staff_a, f"{index.pk}/").json()["series"]["sensors"]
    assert [(s["sensor_order"], s["role"]) for s in sensors] == [(13, "founder"), (14, "recruit"), (15, "recruit")]


def test_odd_data_leaves_the_sensor_evidence_empty_not_a_500(index, staff_a):
    with mock.patch("progeo.v1.viewsets.measure_events_viewset.sensor_evidence",
                    side_effect=ValueError("all-NaN slice")):
        response = get(staff_a, f"{index.pk}/")
    assert response.status_code == 200
    sensors = response.json()["series"]["sensors"]
    assert {(s["rise"], s["noise"]) for s in sensors} == {(None, None)} and len(sensors) == 3


# ---------------------------------------------------------------------------- timeline (frame slider)

def test_timeline_lists_the_events_of_the_location_overlapping_the_period(location, staff_a):
    device = store_tests.make_device(location, hardware="smartex mx")
    other_location = store_tests.make_location(make_account(), project_id=PROJECT + 1)
    other_device = store_tests.make_device(other_location, hardware="smartex mx")
    # Onset 00:00, peak 02:00 - inside by its peak; the second starts after the period.
    inside = store_tests.plain_event(device, PROJECT, predicted="box", hour=0)
    store_tests.plain_event(device, PROJECT, hour=30)
    store_tests.plain_event(other_device, PROJECT + 1, hour=1)

    response = get(staff_a, "timeline/", location=location.pk, **{"from": "2026-01-08T01:00:00",
                                                                     "to": "2026-01-08T12:00:00"})
    assert response.status_code == 200
    body = response.json()
    assert body["project_id"] == PROJECT and body["truncated"] is False
    [event] = body["events"]
    assert event["event_id"] == inside.pk and event["id"] == store_tests.index_of(PROJECT, inside).pk
    assert event["device_id"] == device.pk and event["predicted"] == "box"
    assert event["onset_at"].startswith("2026-01-08T00:00") and event["end_at"] is None
    assert event["sensor_orders"] == [3] and event["origin"] == "detected"


def test_timeline_is_staff_only_and_checks_its_query(location, staff_a):
    period = {"from": "2026-01-08T00:00:00", "to": "2026-01-09T00:00:00"}
    assert get(make_user(accounts=[make_account()]), "timeline/", location=location.pk, **period).status_code == 403
    assert get(None, "timeline/", location=location.pk, **period).status_code == 401
    assert get(staff_a, "timeline/", location=999999, **period).status_code == 404
    for query in (
        {**period},
        {"location": "x1", **period},
        {"location": "9" * 40, **period},
        {"location": location.pk, "from": "2026-01-08"[:7], "to": period["to"]},
        {"location": location.pk, "from": period["to"], "to": period["from"]},
        {"location": location.pk, "from": "2024-01-01T00:00:00", "to": period["to"]},
        {"location": location.pk, "from": "2026-01-08T00:00:00+01:00", "to": period["to"]},
    ):
        assert get(staff_a, "timeline/", **query).status_code == 400, query
