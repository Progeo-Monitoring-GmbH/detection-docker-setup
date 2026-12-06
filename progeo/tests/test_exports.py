"""CSV export / PDF report / heatmap data: one column per sensor, aligned rows."""
import csv
import io
from datetime import timedelta
from types import SimpleNamespace

import pytest
from django.utils import timezone

from progeo.tests import factories as f
from progeo.v1.viewsets.locations_viewset import LocationViewSet

PERMS = ("module_locations_enabled", "module_measurements_enabled")


# -- _sensor_columns (pure) -------------------------------------------------

def _point(order, name=None):
    return SimpleNamespace(sensor_order=order, name=name)


def test_sensor_columns_without_points_count_from_one():
    series = {1: [1], 2: [2], 3: [3]}
    assert LocationViewSet._sensor_columns([], series) == [
        (1, "Sensor 1"), (2, "Sensor 2"), (3, "Sensor 3"),
    ]


def test_sensor_columns_use_measure_point_names_and_union_of_sensors():
    points = [_point(2, "Garage"), _point(5, None)]
    series = {1: [], 2: [], 3: []}
    assert LocationViewSet._sensor_columns(points, series) == [
        (1, "Sensor 1"), (2, "Garage"), (3, "Sensor 3"), (5, "Sensor 5"),
    ]


def test_sensor_columns_empty():
    assert LocationViewSet._sensor_columns([], {}) == []


# -- endpoints ----------------------------------------------------------------

@pytest.fixture
def location_with_data(api_client):
    account = f.make_account()
    location = f.make_location(account, project_id=4242)
    device = f.make_device(location)
    now = timezone.now()
    # Created newest-first on purpose: the export must sort by time.
    f.make_measurement(device, pairs=[30, 31, 32], fetched_at=now - timedelta(minutes=1))
    f.make_measurement(device, pairs=[10], fetched_at=now - timedelta(minutes=3))  # fewer sensors
    f.make_measurement(device, pairs=[20, 21], fetched_at=now - timedelta(minutes=2))
    user = f.make_user(perms=PERMS, accounts=[account])
    api_client.force_authenticate(user=user)
    return location


def _csv_rows(api_client, location):
    response = api_client.get(f"/v1/location/{location.id}/export_csv/")
    assert response.status_code == 200
    assert response["Content-Type"].startswith("text/csv")
    return list(csv.reader(io.StringIO(response.content.decode())))


def test_csv_has_one_column_per_sensor(api_client, location_with_data):
    rows = _csv_rows(api_client, location_with_data)
    assert rows[0] == ["timestamp", "Sensor 1", "Sensor 2", "Sensor 3"]


def test_csv_rows_are_chronological_and_aligned(api_client, location_with_data):
    rows = _csv_rows(api_client, location_with_data)[1:]

    assert [row[1:] for row in rows] == [
        ["10", "", ""],     # oldest: only sensor 1 reported - no shifting
        ["20", "21", ""],
        ["30", "31", "32"],
    ]
    timestamps = [row[0] for row in rows]
    assert timestamps == sorted(timestamps)


def test_csv_uses_measure_point_names(api_client, location_with_data):
    f.make_measure_point(location_with_data, 2, name="Garage")
    assert _csv_rows(api_client, location_with_data)[0] == ["timestamp", "Sensor 1", "Garage", "Sensor 3"]


def test_csv_rejects_invalid_range(api_client, location_with_data):
    response = api_client.get(f"/v1/location/{location_with_data.id}/export_csv/?from=yesterday")
    assert response.json() == {"reason": "from/to must be ISO-8601 timestamps", "success": False}


def test_pdf_report_is_a_download_and_mails_nobody(api_client, location_with_data, monkeypatch):
    sent = []
    monkeypatch.setattr(
        "progeo.helper.emailhelper.send_template_mail",
        lambda emails, template, context, **kwargs: sent.append((emails, template, kwargs)) or True,
    )
    recipient = f.make_user(email="report@progeo.com")
    f.make_access(location_with_data, recipient)

    response = api_client.get(f"/v1/location/{location_with_data.id}/export_pdf/")

    assert response.status_code == 200
    assert response["Content-Type"] == "application/pdf"
    assert response["Content-Disposition"].startswith("attachment;")
    assert response.content.startswith(b"%PDF-")
    assert sent == []


def test_pdf_splits_many_sensors_into_column_groups():
    sensors = 30
    timestamps = [timezone.now()]
    series = {sensor: [sensor] for sensor in range(1, sensors + 1)}
    location = SimpleNamespace(project_id=1, name="Viele Sensoren")

    pdf = LocationViewSet._build_measurement_pdf(location, [], timestamps, series)

    assert pdf.startswith(b"%PDF-")


def test_pdf_without_data_still_renders():
    location = SimpleNamespace(project_id=None, name=None)
    assert LocationViewSet._build_measurement_pdf(location, [], [], {}).startswith(b"%PDF-")


def test_heatmap_series_are_keyed_by_one_based_sensor(api_client, location_with_data):
    response = api_client.get(f"/v1/location/{location_with_data.id}/heatmap/?limit=10")

    assert response.status_code == 200, response.content
    assert sorted(response.json()["data"]) == ["1", "2", "3"]


@pytest.mark.parametrize(("profile", "expected"), [
    ("diff", {"1": [7], "2": [2]}),
    ("wp", {"1": [10], "2": [5]}),
    ("ep", {"1": [3], "2": [7]}),
    ("sum", {"1": [13], "2": [12]}),
])
def test_heatmap_profiles_choose_the_value_per_sensor(api_client, profile, expected):
    account = f.make_account()
    location = f.make_location(account, project_id=4344)
    device = f.make_device(location)
    f.make_measurement(device, eigenpotenzial=[3, 7], wirkpotenzial=[10, 5])
    api_client.force_authenticate(f.make_user(perms=PERMS, accounts=[account]))

    body = api_client.get(f"/v1/location/{location.id}/heatmap/?limit=10&profile={profile}").json()

    assert body["profile"] == profile
    assert body["data"] == expected


def test_days_count_back_from_to_for_a_period_in_the_past(api_client):
    account = f.make_account()
    location = f.make_location(account, project_id=4345)
    device = f.make_device(location)
    now = timezone.now().replace(microsecond=0)
    for days_ago, value in ((1, 1), (8, 8), (12, 12), (20, 20)):
        f.make_measurement(device, pairs=[value], fetched_at=now - timedelta(days=days_ago))
    api_client.force_authenticate(f.make_user(perms=PERMS, accounts=[account]))
    # The 7 days up to 7 days ago: the measurements of 8 and 12 days ago.
    to = (now - timedelta(days=7)).isoformat()

    heatmap = api_client.get(f"/v1/location/{location.id}/heatmap/", {"days": 7, "to": to}).json()
    measurements = api_client.get(f"/v1/location/{location.id}/measurements/", {"days": 7, "to": to}).json()

    assert heatmap["data"] == {"1": [12, 8]}
    assert heatmap["timestamps"] == [(now - timedelta(days=days)).timestamp() for days in (12, 8)]
    assert [row["pair_abs_values"] for row in measurements["measurements"]] == [[8], [12]]
    assert measurements["total"] == 2


def test_window_sampling_uses_measurement_time_not_insertion_order(api_client):
    account = f.make_account()
    location = f.make_location(account)
    device = f.make_device(location)
    now = timezone.now().replace(microsecond=0)
    for days_ago in (2, 4, 1, 3):
        f.make_measurement(device, pairs=[days_ago], fetched_at=now - timedelta(days=days_ago))
    api_client.force_authenticate(f.make_user(perms=PERMS, accounts=[account]))

    heatmap = api_client.get(f"/v1/location/{location.id}/heatmap/", {"days": 5, "limit": 2}).json()
    measurements = api_client.get(f"/v1/location/{location.id}/measurements/", {"days": 5, "limit": 2}).json()

    assert heatmap["data"] == {"1": [4, 1]}
    assert heatmap["timestamps"] == [(now - timedelta(days=days)).timestamp() for days in (4, 1)]
    assert [row["pair_abs_values"] for row in measurements["measurements"]] == [[1], [4]]
    assert heatmap["total"] == measurements["total"] == 4


def test_heatmap_refuses_an_unknown_profile(api_client, location_with_data):
    body = api_client.get(f"/v1/location/{location_with_data.id}/heatmap/?profile=nope").json()

    assert body["success"] is False and "profile" in body["reason"]


# -- heatmap in steps (?step=) ----------------------------------------------


@pytest.fixture
def stepped_location(api_client):
    """Measurements at minutes 5, 25, 70 and 200 after `start`."""
    account = f.make_account()
    location = f.make_location(account, project_id=4343)
    device = f.make_device(location)
    start = timezone.now().replace(microsecond=0) - timedelta(days=1)
    for minutes, pairs in ((5, [10, 50]), (25, [40, 20]), (70, [15, 15]), (200, [99, 1])):
        f.make_measurement(device, pairs=pairs, fetched_at=start + timedelta(minutes=minutes))
    user = f.make_user(perms=PERMS, accounts=[account])
    api_client.force_authenticate(user)
    return location, start


def _stepped(api_client, location, start, minutes, step, **extra):
    params = {
        "from": start.isoformat(),
        "to": (start + timedelta(minutes=minutes)).isoformat(),
        "step": step,
        **extra,
    }
    return api_client.get(f"/v1/location/{location.id}/heatmap/", params)


def test_steps_keep_each_sensors_highest_value_per_frame(api_client, stepped_location):
    location, start = stepped_location
    body = _stepped(api_client, location, start, 240, 3600).json()

    # Hour 0: minutes 5 + 25 -> per sensor the max; hour 1: minute 70;
    # hour 2: empty (left out); hour 3: minute 200.
    assert body["step"] == 3600 and body["total"] == 4
    assert body["data"] == {"1": [40, 15, 99], "2": [50, 15, 1]}
    expected = [start + timedelta(hours=hours) for hours in (0, 1, 3)]
    assert body["timestamps"] == [moment.timestamp() for moment in expected]


def test_steps_keep_the_value_farthest_from_zero_of_a_profile(api_client, stepped_location):
    location, start = stepped_location
    # EP is 0 in the fixture: the WP + EP profile equals |WP - EP| here.
    body = _stepped(api_client, location, start, 240, 3600, profile="sum").json()

    assert body["profile"] == "sum"
    assert body["data"] == {"1": [40, 15, 99], "2": [50, 15, 1]}


def test_steps_need_a_window_and_a_sane_frame_count(api_client, stepped_location):
    location, start = stepped_location
    no_window = api_client.get(f"/v1/location/{location.id}/heatmap/", {"step": 3600}).json()
    assert no_window["success"] is False

    too_small = _stepped(api_client, location, start, 240, 10).json()
    assert "at least" in too_small["reason"]

    # 1 year in 1 minute steps: far more than HEATMAP_MAX_FRAMES.
    too_many = _stepped(api_client, location, start, 365 * 24 * 60, 60).json()
    assert too_many["success"] is False and too_many["max_frames"] == 20000


def test_steps_with_days_count_from_now(api_client, stepped_location):
    location, _start = stepped_location
    body = api_client.get(f"/v1/location/{location.id}/heatmap/", {"days": 2, "step": 86400}).json()
    assert body["total"] == 4
    assert sum(1 for value in body["data"]["1"] if value is not None) == len(body["timestamps"])


def _frames_as_dicts(queryset, time_from, time_to, step, starts, profile):
    """_step_frames the plain way: a dict per frame, carried by _aligned_series."""
    from progeo.v1.viewsets.locations_viewset import _aligned_series, _sensor_values

    frames = {}
    for measurement in queryset.filter(last_fetched__gte=time_from, last_fetched__lte=time_to):
        frame = frames.setdefault(int((measurement.last_fetched - time_from).total_seconds() // step), {})
        for sensor, value in _sensor_values(measurement, starts, profile).items():
            if sensor not in frame or abs(value) > abs(frame[sensor]):
                frame[sensor] = value
    order = sorted(frames)
    timestamps = [(time_from + timedelta(seconds=index * step)).timestamp() for index in order]
    return timestamps, _aligned_series([frames[index] for index in order]), len(queryset)


@pytest.fixture
def wide_location():
    """A device of 40 sensors (the numpy path of _step_frames) - one of its
    measurements only in raw_data - and one of 3 sensors (41-43) measuring
    less often, so frames carry its values."""
    import random

    from progeo.v1.models import ProgeoMeasurement

    rng = random.Random(7)
    location = f.make_location(f.make_account(), project_id=4346)
    wide = f.make_device(location, first_sensor_order=1)
    narrow = f.make_device(location, first_sensor_order=41)
    start = timezone.now().replace(microsecond=0) - timedelta(days=1)
    for minute in range(0, 400, 7):
        at = start + timedelta(minutes=minute)
        values = {"eigenpotenzial": [rng.randint(0, 400) for _ in range(40)],
                  "wirkpotenzial": [rng.randint(0, 400) for _ in range(40)]}
        if minute == 63:
            raw = [value for pair in zip(values["eigenpotenzial"], values["wirkpotenzial"], strict=True) for value in pair]
            measurement = f.make_measurement(wide, fetched_at=at)
            ProgeoMeasurement.objects.using(f.DB).filter(pk=measurement.pk).update(raw_data={"samples": raw})
        else:
            f.make_measurement(wide, fetched_at=at, **values)
        if minute % 3 == 0:
            f.make_measurement(narrow, pairs=[rng.randint(0, 400) for _ in range(3)], fetched_at=at + timedelta(minutes=1))
    return location, wide, start


@pytest.mark.parametrize("profile", ["diff", "wp", "ep", "sum"])
@pytest.mark.parametrize("view", ["active", "mask", "raw"])
def test_steps_of_wide_measurements_equal_the_plain_frames(wide_location, profile, view):
    from contextlib import nullcontext

    from progeo.helper import noise_profiles
    from progeo.v1.models import ProgeoMeasurement
    from progeo.v1.viewsets.locations_viewset import _device_starts, _step_frames

    location, wide, start = wide_location
    queryset = ProgeoMeasurement.objects.using(f.DB).filter(device__location=location)
    starts = _device_starts(location, f.DB)
    # A Störungsprofil covering half of the wide device's sensors.
    mask = noise_profiles.NoiseMask([150] * 20, [90] * 20)
    views = {
        "active": nullcontext,
        "mask": lambda: noise_profiles.noise_view(masks={wide.pk: mask}),
        "raw": lambda: noise_profiles.noise_view(raw=True),
    }
    end = start + timedelta(hours=8)

    for step in (1800, 3600):
        with views[view]():
            expected = _frames_as_dicts(queryset, start, end, step, starts, profile)
            frames = _step_frames(queryset, start, end, step, starts, profile)
        assert frames == expected
        assert sorted(frames[1]) == list(range(1, 44)) and frames[2] == 58 + 20


def test_csv_export_leaves_out_climate_rows(api_client, location_with_data):
    from progeo.v1.models import ProgeoDevice

    climate = f.make_device(location_with_data, type=ProgeoDevice.DeviceType.SMARTEX_IO)
    f.make_measurement(climate, humidity=50.0, temperature=20.0, fetched_at=timezone.now())

    rows = _csv_rows(api_client, location_with_data)[1:]

    assert [row[1:] for row in rows] == [["10", "", ""], ["20", "21", ""], ["30", "31", "32"]]


def test_csv_export_of_a_smartex_io_object_keeps_its_rows(api_client):
    """A climate-only object has nothing but climate sensors - its export
    keeps one row per measurement as before (the leak filter is for leak
    objects with climate sensors)."""
    from progeo.v1.models import ProgeoDevice, ProgeoLocation

    account = f.make_account()
    location = f.make_location(account, project_id=4244, project_type=ProgeoLocation.PROJECT_TYPE_CHOICES.SMARTEX_IO)
    sensor = f.make_device(location, type=ProgeoDevice.DeviceType.SMARTEX_IO)
    f.make_measurement(sensor, humidity=50.0, fetched_at=timezone.now() - timedelta(minutes=2))
    f.make_measurement(sensor, humidity=51.0, fetched_at=timezone.now() - timedelta(minutes=1))
    api_client.force_authenticate(user=f.make_user(perms=PERMS, accounts=[account]))

    assert len(_csv_rows(api_client, location)) == 3  # header + two measurements


# -- spreadsheet formulas (CSV injection) -------------------------------------

def test_spreadsheet_safe_quotes_formula_text_only():
    from progeo.helper.basics import spreadsheet_safe, spreadsheet_safe_row

    assert spreadsheet_safe_row(["=SUM(A1)", "+1", "-1", "@A1", "\tx", "\rx"]) == [
        "'=SUM(A1)", "'+1", "'-1", "'@A1", "'\tx", "'\rx",
    ]
    # Numbers, None and harmless text stay as they are.
    assert spreadsheet_safe_row([-3.5, -2, None, "Keller", "a=b", ""]) == [-3.5, -2, None, "Keller", "a=b", ""]
    assert spreadsheet_safe("'=already") == "'=already"


def test_generate_csv_neutralizes_formulas_in_memory(api_client, tmp_path, monkeypatch):
    from django.conf import settings as django_settings

    uploads = tmp_path / "uploads"
    uploads.mkdir()
    monkeypatch.setattr(django_settings, "UPLOAD_DIR", str(uploads))
    api_client.force_authenticate(user=f.make_user())

    response = api_client.post("/v1/setup/generate/csv/", {
        "header": ["Name", "=Kopf"],
        # A ";"-separated string as well as a list of cells.
        "lines": ["=SUM(A1);Keller", ["@A1", "Dach"]],
        "filename": "messpunkte.csv",
    }, format="json")

    assert response.status_code == 200
    assert response["Content-Disposition"] == 'attachment; filename="messpunkte.csv"'
    rows = list(csv.reader(io.StringIO(response.content.decode("utf-8")), delimiter=";"))
    assert rows == [["Name", "'=Kopf"], ["'=SUM(A1)", "Keller"], ["'@A1", "Dach"]]
    assert list(uploads.rglob("*")) == []


def test_table_csv_and_ods_exports_neutralize_formulas(api_client):
    from tablib import Dataset

    account = f.make_account(name="=HYPERLINK(\"https://progeo.com\")")
    api_client.force_authenticate(user=f.make_user(staff=True, accounts=[account]))

    response = api_client.post("/v1/account/csv/")
    assert response.status_code == 200
    rows = list(csv.reader(io.StringIO(response.content.decode("utf-8"))))
    assert "'=HYPERLINK(\"https://progeo.com\")" in rows[1]

    response = api_client.post("/v1/account/ods/")
    assert response.status_code == 200
    dataset = Dataset().load(response.content, format="ods")
    assert dataset["name"] == ["'=HYPERLINK(\"https://progeo.com\")"]


def test_geo_export_csv_neutralizes_formulas(api_client):
    account = f.make_account()
    location = f.make_location(account, name="=cmd|' /C calc'!A0", city="Bonn", latitude=-1.5)
    api_client.force_authenticate(user=f.make_user(perms=("module_locations_enabled",), accounts=[account]))

    response = api_client.get("/v1/location/geo_export/", {"output": "csv"})

    assert response.status_code == 200
    row = next(r for r in csv.DictReader(io.StringIO(response.content.decode("utf-8"))) if r["id"] == str(location.pk))
    assert row["name"] == "'=cmd|' /C calc'!A0"
    assert row["city"] == "Bonn"
    assert row["latitude"] == "-1.5"  # a number, not text
