"""Importing GeobaseWEB uploads (progeo/v1/legacy/geobase/imports.py, mdb.py)
and taking over the old server's files (geobase_seed).

The geologger databases are Access files read with mdb-export, which only
the backend image has - these tests feed the tables as mdb-export hands
them over (strings, "%Y-%m-%d %H:%M:%S" times) and stub read_zip/
export_table where the zip handling itself is under test. The stations get
invented names and project ids; the real ones stay in sites.py.
"""

import dataclasses
import datetime
import io
import re
import zipfile

import pytest
from django.core.cache import cache
from django.core.files.uploadedfile import SimpleUploadedFile
from django.core.management import call_command
from django.core.management.base import CommandError
from django.db import connections
from PIL import Image

from progeo.helper.alarm_check import check_existing_alarms_db
from progeo.helper.alarm_evaluation import evaluate_measurements_db
from progeo.helper.plan_meters import plan_pixel, point_meters
from progeo.tests import factories as f
from progeo.v1.legacy.geobase import imports, lageplan, mdb
from progeo.v1.legacy.geobase.sites import SITES, Station
from progeo.v1.models import (
    Account,
    GeobaseEvent,
    ProgeoAlarm,
    ProgeoCouplingRun,
    ProgeoDevice,
    ProgeoLageplan,
    ProgeoMeasurement,
    ProgeoMeasurePoint,
)

DB = f.DB
STATION_NAME = "Testdeponie Nord"
PROJECT_ID = 970101
RUN = datetime.datetime(2026, 11, 16, 14, 49)
# The cycle of _tables(): Dichtungskontrolle at RUN, Ankopplung at COUPLING,
# Dichtungskontrolle again at SECOND - hours apart, like Afvalzorg's.
COUPLING = RUN + datetime.timedelta(hours=5)
SECOND = RUN + datetime.timedelta(hours=8)
# "Now" of the imports' plausibility checks - the test data must not age out.
NOW = datetime.datetime(2026, 12, 2, 12, 0)


@pytest.fixture(autouse=True)
def _fixed_now_and_no_mail_throttle(monkeypatch):
    monkeypatch.setattr(imports, "_now", lambda: NOW)
    # The warning mail's throttle lives in the cache (Redis), which outlives a test.
    cache.clear()


@pytest.fixture
def sent_mails(monkeypatch):
    calls = []

    def fake_send_mail(sent_to, subject, message, files, **kwargs):
        calls.append({"to": list(sent_to), "subject": subject, "message": message})
        return "sent"

    monkeypatch.setattr("progeo.helper.emailhelper.send_mail", fake_send_mail)
    return calls


@pytest.fixture(autouse=True)
def upload_dir(settings, tmp_path):
    """The generated Lageplans land here, not in the real media folder."""
    settings.UPLOAD_DIR = str(tmp_path / "uploads")
    return tmp_path / "uploads"


@pytest.fixture
def geobase_dir(settings, tmp_path):
    settings.GEOBASE_DIR = str(tmp_path)
    settings.GEOBASE_IMPORT_ASYNC = False
    return tmp_path


@pytest.fixture
def station(monkeypatch):
    """Afvalzorg's "hol" under an invented name, with a project."""
    stations = SITES["Afvalzorg"].stations
    invented = dataclasses.replace(stations["hol"], name=STATION_NAME, project_id=PROJECT_ID)
    monkeypatch.setitem(stations, "hol", invented)
    return invented


def _measurement_row(abschnitt, bus, abgriff, ohne, mit, job=2, when=RUN, differenz="0.0001"):
    return {"Stempel": when.strftime(mdb.DATETIME_FORMAT), "Abschnitt": str(abschnitt), "Busleitung": str(bus),
            "Anschluß": str(abgriff), "Ohne": ohne, "Mit": mit, "Differenz": differenz, "Job": str(job)}


def _tables(name=STATION_NAME, extra_electrodes=()):
    electrodes = [(11, 1, 1, 100000.0, 500100.0), (11, 1, 2, 100010.0, 500100.0),
                  (11, 2, 1, 100020.0, 500000.0), (12, 1, 1, 100000.0, 500000.0), *extra_electrodes]
    return {
        "Projekt": [{"BVName": "Deponie", "BVNamekurz": name}],
        "Koordges": [{"Abschnitt": str(a), "Busleitung": str(b), "Abgriff": str(g),
                      "XKoord": str(x), "YKoord": str(y), "ZKoord": "0"} for a, b, g, x, y in electrodes],
        "Stempel": [{"Stempel": RUN.strftime(mdb.DATETIME_FORMAT), "Abschnitt": "11", "Job": "2",
                     "Referenzpunkt": "3", "Messspannung": "12", "GECount": "2", "GE__1": "4", "GE__2": "5",
                     "GE__3": "0", "GE__4": "0", "SignalU": "1.25", "SignalI": "0.5"},
                    {"Stempel": COUPLING.strftime(mdb.DATETIME_FORMAT), "Abschnitt": "11", "Job": "1",
                     "Referenzpunkt": "3", "Messspannung": "12", "GECount": "0", "SignalU": "3.7"}],
        "Messdaten": [
            _measurement_row(11, 1, 1, "0.000123", "-0.0045"),
            _measurement_row(11, 1, 2, "0,000001", "0.002"),       # decimal comma
            _measurement_row(11, 2, 1, "-0.0000005", "0.0000015"),
            _measurement_row(11, 9, 9, "0.1", "0.1"),               # no such electrode
            _measurement_row(11, 1, 1, "0.0002", "0.0003", job=1, when=COUPLING),  # the Ankopplung run
            _measurement_row(11, 1, 1, "0.000125", "-0.0043", when=SECOND),        # the cycle's next run,
            _measurement_row(11, 1, 2, "0.000003", "0.002", when=SECOND),          # without 11-2-1
            _measurement_row(12, 1, 1, "0.0001", ""),               # Mit missing
            _measurement_row(13, 1, 1, "0.0001", "0.0001"),         # section without electrodes
        ],
    }


def _device(key):
    return ProgeoDevice.objects.using(DB).get(raw_hash=f"geobase-hol-{key}")


def _runs(device):
    return list(ProgeoMeasurement.objects.using(DB).filter(device=device).order_by("last_updated"))


def _without(tables, when, abschnitt=11, job=2):
    """`tables` without the Messdaten rows of one run."""
    run = (when.strftime(mdb.DATETIME_FORMAT), str(abschnitt), str(job))
    return {**tables, "Messdaten": [row for row in tables["Messdaten"]
                                    if (row["Stempel"], row["Abschnitt"], row["Job"]) != run]}


# -- geologger databases --------------------------------------------------------

def test_a_database_becomes_one_device_per_section(station, tmp_path):
    result = imports.import_database(tmp_path / "database_20261116_144900.zip", tables=_tables())

    # A cycle per section (13 has no electrodes: skipped), the Ankopplung run apart.
    assert (result.station, result.created, result.coupling, result.skipped, result.points) == ("hol", 2, 1, 1, 4)
    mea11, mea12 = _device("mea11"), _device("mea12")
    assert (mea11.mac, mea11.hardware, mea11.sensor_count, mea11.type) == (
        "MEA_11", "geologger", 3, ProgeoDevice.DeviceType.LEGACY)
    assert mea11.location.project_id == PROJECT_ID
    assert imports.is_geobase_device(mea11) and imports.is_geobase_device(mea12)
    assert not ProgeoDevice.objects.using(DB).filter(raw_hash="geobase-hol-mea13").exists()


def test_the_electrodes_become_measure_points_on_a_north_up_plan(station, tmp_path, upload_dir):
    imports.import_database(tmp_path / "database_20261116_144900.zip", tables=_tables())

    points = list(ProgeoMeasurePoint.objects.using(DB).filter(device=_device("mea11")).order_by("sensor_order"))
    assert [(p.sensor_order, p.name, p.x, p.y) for p in points] == [
        (1, "11-1-1", 100000.0, 500100.0),
        (2, "11-1-2", 100010.0, 500100.0),
        (3, "11-2-1", 100020.0, 500000.0),
    ]
    first, second, third = points
    # North up, west left, true to scale: 10 m east is a tenth of 100 m south.
    assert first.ny == second.ny < third.ny
    assert first.nx < second.nx < third.nx
    plan = ProgeoLageplan.objects.using(DB).get(location_id=first.location_id)
    image = Image.open(upload_dir / plan.lageplan.name)  # stored relative to UPLOAD_DIR
    east = (second.nx - first.nx) * image.width
    south = (third.ny - first.ny) * image.height
    assert south == pytest.approx(10 * east)


def test_a_cycle_is_the_mean_of_its_dichtung_runs_at_the_first_runs_time(station, tmp_path):
    imports.import_database(tmp_path / "database_20261116_144900.zip", tables=_tables())

    [cycle] = _runs(_device("mea11"))
    assert cycle.last_fetched == cycle.last_updated == RUN
    assert cycle.project_id == PROJECT_ID
    # µV, per electrode the mean of the runs that have it: 11-2-1 is in the first only.
    assert cycle.eigenpotenzial == [124, 2, 0]
    assert cycle.wirkpotenzial == [-4400, 2000, 2]
    raw_data = dict(cycle.raw_data)
    runs = raw_data.pop("runs")
    assert raw_data == {
        "source": "geobase", "site": "Afvalzorg", "station": "hol", "file": "database_20261116_144900.zip",
        "abschnitt": 11, "job": 2, "job_name": "dichtheit", "unit": "uV", "aggregate": "mean",
        "stempel": {"referenzpunkt": 3, "messspannung": 12, "ge": [4, 5], "signalu": 1.25, "signali": 0.5},
        "differenz": [0.0001, 0.0001, 0.0001], "missing": [], "unknown": ["11-9-9"],
    }
    # The single runs stay as they were measured.
    assert [(run["time"], run["eigenpotenzial"], run["wirkpotenzial"], run["stempel"]) for run in runs] == [
        ("2026-11-16 14:49:00", [123, 1, 0], [-4500, 2000, 2], raw_data["stempel"]),
        ("2026-11-16 22:49:00", [125, 3, None], [-4300, 2000, None], {}),
    ]
    assert (runs[0]["unknown"], "unknown" in runs[1]) == (["11-9-9"], False)


def test_the_ankopplung_run_is_kept_apart_from_the_measurements(station, tmp_path):
    imports.import_database(tmp_path / "database_20261116_144900.zip", tables=_tables())

    [run] = ProgeoCouplingRun.objects.using(DB).filter(device=_device("mea11"))
    assert run.measured == COUPLING
    assert (run.eigenpotenzial, run.wirkpotenzial) == ([200, 0, 0], [300, 0, 0])
    assert run.raw_data == {
        "source": "geobase", "site": "Afvalzorg", "station": "hol", "file": "database_20261116_144900.zip",
        "abschnitt": 11, "job": 1, "job_name": "ankopplung", "unit": "uV",
        "stempel": {"referenzpunkt": 3, "messspannung": 12, "ge": [], "signalu": 3.7},
        "differenz": [0.0001, None, None], "missing": [2, 3],
    }
    assert not ProgeoMeasurement.objects.using(DB).filter(device=_device("mea11"), last_updated=COUPLING).exists()


def test_a_cycle_uploaded_while_under_way_takes_its_later_runs(station, tmp_path):
    imports.import_database(tmp_path / "database_20261116_144900.zip", tables=_without(_tables(), SECOND))
    [before] = _runs(_device("mea11"))
    assert before.eigenpotenzial == [123, 1, 0]

    result = imports.import_database(tmp_path / "database_20261117_144900.zip", tables=_tables())

    # Section 11: one run known, one added; Ankopplung, 12 and 13 known / skipped.
    assert (result.created, result.updated, result.coupling, result.skipped) == (0, 1, 0, 4)
    [cycle] = _runs(_device("mea11"))
    assert (cycle.pk, cycle.last_updated, cycle.eigenpotenzial) == (before.pk, RUN, [124, 2, 0])
    assert len(cycle.raw_data["runs"]) == 2


def test_an_earlier_run_arriving_later_moves_the_cycle_to_it(station, tmp_path):
    imports.import_database(tmp_path / "database_20261116_144900.zip", tables=_without(_tables(), RUN))
    assert [cycle.last_updated for cycle in _runs(_device("mea11"))] == [SECOND]

    imports.import_database(tmp_path / "database_20261117_144900.zip", tables=_tables())

    [cycle] = _runs(_device("mea11"))
    assert cycle.last_updated == cycle.last_fetched == RUN
    assert cycle.raw_data["stempel"]["signalu"] == 1.25


def test_dichtung_runs_more_than_12_hours_apart_are_two_cycles(station, tmp_path):
    next_day = SECOND + datetime.timedelta(hours=13)

    result = imports.import_database(tmp_path / "database_20261116_144900.zip", tables=_tables_with_runs(next_day))

    assert result.created == 3
    assert [cycle.last_updated for cycle in _runs(_device("mea11"))] == [RUN, next_day]


def test_an_electrode_without_both_values_counts_as_missing(station, tmp_path):
    imports.import_database(tmp_path / "database_20261116_144900.zip", tables=_tables())

    [run] = _runs(_device("mea12"))
    assert (run.eigenpotenzial, run.wirkpotenzial, run.raw_data["missing"]) == ([0], [0], [1])
    assert run.raw_data["unknown"] == ["12-1-1"]


def test_importing_again_stores_nothing_twice(station, tmp_path):
    path = tmp_path / "database_20261116_144900.zip"
    imports.import_database(path, tables=_tables())

    again = imports.import_database(path, tables=_tables())

    assert (again.created, again.updated, again.coupling, again.skipped) == (0, 0, 0, 5)
    assert ProgeoMeasurement.objects.using(DB).filter(device__raw_hash__startswith="geobase-hol-").count() == 2
    assert ProgeoCouplingRun.objects.using(DB).filter(device__raw_hash__startswith="geobase-hol-").count() == 1


def test_a_new_electrode_is_appended_and_the_old_ones_keep_their_order(station, tmp_path):
    imports.import_database(tmp_path / "database_20261116_144900.zip", tables=_tables())
    tables = _tables(extra_electrodes=[(11, 1, 0, 99990.0, 500100.0)])
    later = RUN + datetime.timedelta(days=1)
    tables["Messdaten"] = [_measurement_row(11, 1, 0, "0.000007", "0.000008", when=later),
                           _measurement_row(11, 1, 1, "0.000001", "0.000002", when=later)]

    imports.import_database(tmp_path / "database_20261117_144900.zip", tables=tables)

    device = _device("mea11")
    names = list(ProgeoMeasurePoint.objects.using(DB).filter(device=device)
                 .order_by("sensor_order").values_list("name", flat=True))
    assert names == ["11-1-1", "11-1-2", "11-2-1", "11-1-0"]
    newest = ProgeoMeasurement.objects.using(DB).get(device=device, last_updated=later)
    assert newest.eigenpotenzial == [1, 0, 0, 7]
    assert newest.raw_data["missing"] == [2, 3]
    assert device.sensor_count == 4
    # The next section moves up to make room.
    assert _numbering() == {"11-1-1": 1, "11-1-2": 2, "11-2-1": 3, "11-1-0": 4, "12-1-1": 5}
    assert _device("mea12").first_sensor_order == 5


def _numbering():
    """point name -> sensor_order of the station's points."""
    return dict(ProgeoMeasurePoint.objects.using(DB).filter(device__raw_hash__startswith="geobase-hol-")
                .values_list("name", "sensor_order"))


def test_each_section_gets_its_own_sensor_numbers(station, tmp_path):
    imports.import_database(tmp_path / "database_20261116_144900.zip", tables=_tables())

    # The location's numbering: MEA_11 1-3, MEA_12 from 4 - its input 1 is sensor 4.
    assert _numbering() == {"11-1-1": 1, "11-1-2": 2, "11-2-1": 3, "12-1-1": 4}
    mea11, mea12 = _device("mea11"), _device("mea12")
    assert (mea11.first_sensor_order, mea12.first_sensor_order, mea12.sensor_count) == (1, 4, 1)
    assert mea12.sensor_order_of(0) == 4


def test_the_numbering_of_an_older_import_is_repaired(station, tmp_path):
    path = tmp_path / "database_20261116_144900.zip"
    imports.import_database(path, tables=_tables())
    # Before: every section counted from 1.
    mea12 = _device("mea12")
    ProgeoDevice.objects.using(DB).filter(pk=mea12.pk).update(first_sensor_order=1)
    ProgeoMeasurePoint.objects.using(DB).filter(device=mea12).update(sensor_order=1)

    imports.import_database(path, tables=_tables())

    assert _numbering() == {"11-1-1": 1, "11-1-2": 2, "11-2-1": 3, "12-1-1": 4}
    assert _device("mea12").first_sensor_order == 4


def test_a_station_without_project_is_left_for_later(monkeypatch, tmp_path):
    stations = SITES["Afvalzorg"].stations
    monkeypatch.setitem(stations, "hol", dataclasses.replace(stations["hol"], name=STATION_NAME, project_id=None))

    result = imports.import_database(tmp_path / "database_20261116_144900.zip", tables=_tables())

    assert (result.station, result.created) == ("hol", 0)
    assert "no project_id" in result.reason
    assert not ProgeoDevice.objects.using(DB).filter(raw_hash__startswith="geobase-hol-").exists()


def test_an_unknown_project_name_is_not_guessed(station, tmp_path):
    result = imports.import_database(tmp_path / "database_20261116_144900.zip", tables=_tables("Anderswo"))

    assert result.station == "" and "Anderswo" in result.reason
    assert not ProgeoDevice.objects.using(DB).filter(raw_hash__startswith="geobase-hol-").exists()


def test_a_database_without_electrodes_stores_nothing(station, tmp_path):
    tables = _tables()
    tables["Koordges"] = []

    result = imports.import_database(tmp_path / "database_20261116_144900.zip", tables=tables)

    assert result.reason == "no electrodes (Koordges empty)"
    assert not ProgeoDevice.objects.using(DB).filter(raw_hash__startswith="geobase-hol-").exists()


# -- the Lageplan --------------------------------------------------------------------

# The extra drawing of a database: an outline (closed), a north arrow of two
# strokes and two single points - like the real KoordZusatz.
def _drawing_rows(outline_name="Kant Nord", shift=0.0):
    rows = [("SW", outline_name, x + shift, y, "m" if i == 0 else "l") for i, (x, y) in enumerate(
        [(99990.0, 500110.0), (100030.0, 500110.0), (100030.0, 499990.0), (99990.0, 499990.0), (99990.0, 500110.0)])]
    rows += [("NPF", "Nord", 100025.0, 500000.0, "m"), ("NPF", "Nord", 100025.0, 500010.0, "l"),
             ("NPF", "Nord", 100022.0, 500004.0, "m"), ("NPF", "Nord", 100028.0, 500004.0, "l"),
             ("GE", "GE1.1", 100005.0, 500050.0, "p"), ("GB", "GB1", 100015.0, 500060.0, "p")]
    return [{"BEZ": bez, "NAME": name, "X": str(x), "Y": str(y), "DRAW": draw} for bez, name, x, y, draw in rows]


def _plan(location_id):
    return ProgeoLageplan.objects.using(DB).get(location_id=location_id, lageplan__startswith="lageplan/geobase_hol_")


def test_parse_drawing():
    rows = [*_drawing_rows(),
            {"BEZ": "SW", "NAME": "Rest", "X": "1", "Y": "2", "DRAW": "l"},  # no start
            {"BEZ": "GE", "NAME": "kaputt", "X": "", "Y": "2", "DRAW": "p"}]
    drawing = lageplan.parse_drawing(rows)

    assert [(bez, name, len(line)) for bez, name, line in drawing.polylines] == [
        ("SW", "Kant Nord", 5), ("NPF", "Nord", 2), ("NPF", "Nord", 2)]
    assert drawing.points == [("GE", "GE1.1", 100005.0, 500050.0), ("GB", "GB1", 100015.0, 500060.0)]
    assert [(name, len(points)) for name, points in drawing.outlines()] == [("Kant Nord", 4)]


def test_the_plan_window_is_true_to_scale_and_holds_everything():
    drawing = lageplan.parse_drawing(_drawing_rows())
    window = lageplan.plan_window([(100000.0, 500100.0), (100020.0, 500000.0)], drawing)

    assert max(window.width, window.height) == lageplan.LONG_SIDE
    assert (window.x1 - window.x0) / window.width == pytest.approx((window.y1 - window.y0) / window.height)
    assert window.x0 < 99990.0 and window.x1 > 100030.0 and window.y0 < 499990.0 and window.y1 > 500110.0
    assert (window.nx(window.x0), window.ny(window.y1), window.nx(window.x1), window.ny(window.y0)) == (
        0.0, 0.0, pytest.approx(1.0), pytest.approx(1.0))
    assert lageplan.plan_window([], lageplan.Drawing()) is None


def test_the_import_draws_the_stations_lageplan(station, tmp_path, upload_dir):
    tables = {**_tables(), "KoordZusatz": _drawing_rows()}

    result = imports.import_database(tmp_path / "database_20261116_144900.zip", tables=tables)

    assert result.plan == "created"
    point = ProgeoMeasurePoint.objects.using(DB).get(name="11-2-1")
    plan = _plan(point.location_id)
    assert plan.name == f"{STATION_NAME} (Geologger)"
    assert (plan.offset_x, plan.offset_y, plan.scale_x, plan.scale_y, plan.flip_x, plan.flip_y) == (0, 0, 1, 1, False, False)
    image = Image.open(upload_dir / plan.lageplan.name)  # stored relative to UPLOAD_DIR
    assert image.format == "PNG" and max(image.size) == lageplan.LONG_SIDE
    # The point's pixel on the plan, and its metres from the plan's south-west corner.
    window = lageplan.plan_window(
        [(100000.0, 500100.0), (100010.0, 500100.0), (100020.0, 500000.0), (100000.0, 500000.0)],
        lageplan.parse_drawing(_drawing_rows()))
    assert plan_pixel(point.nx, point.ny, plan, *image.size) == pytest.approx(window.pixel(100020.0, 500000.0))
    assert point_meters(point.nx, point.ny, plan, image.size) == pytest.approx(
        (100020.0 - window.x0, 500000.0 - window.y0))
    # The closed outline limits the heat map.
    [area] = plan.heat_limitations
    assert (area["name"], area["auto"], len(area["points"])) == ("Kant Nord", "geobase", 4)
    assert area["points"][0] == [pytest.approx(window.nx(99990.0), abs=1e-6), pytest.approx(window.ny(500110.0), abs=1e-6)]


def test_the_plan_is_only_redrawn_when_the_drawing_changed(station, tmp_path, upload_dir):
    path = tmp_path / "database_20261116_144900.zip"
    imports.import_database(path, tables={**_tables(), "KoordZusatz": _drawing_rows()})
    location_id = ProgeoMeasurePoint.objects.using(DB).get(name="11-2-1").location_id
    first = _plan(location_id)

    again = imports.import_database(path, tables={**_tables(), "KoordZusatz": _drawing_rows()})
    assert again.plan == "unchanged"

    moved = imports.import_database(path, tables={**_tables(), "KoordZusatz": _drawing_rows(shift=-50.0)})

    plan = _plan(location_id)
    assert moved.plan == "updated" and plan.pk == first.pk
    assert plan.lageplan.name != first.lageplan.name
    assert sorted(p.name for p in (upload_dir / "lageplan").iterdir()) == [plan.lageplan.name.split("/")[-1]]
    # The points moved along: still on the same pixel of the new plan.
    point = ProgeoMeasurePoint.objects.using(DB).get(name="11-2-1")
    window = lageplan.plan_window(
        [(100000.0, 500100.0), (100010.0, 500100.0), (100020.0, 500000.0), (100000.0, 500000.0)],
        lageplan.parse_drawing(_drawing_rows(shift=-50.0)))
    assert (point.nx, point.ny) == (pytest.approx(window.nx(100020.0)), pytest.approx(window.ny(500000.0)))


def test_hand_made_heat_areas_and_plans_are_kept(station, tmp_path):
    path = tmp_path / "database_20261116_144900.zip"
    imports.import_database(path, tables={**_tables(), "KoordZusatz": _drawing_rows()})
    location_id = ProgeoMeasurePoint.objects.using(DB).get(name="11-2-1").location_id
    plan = _plan(location_id)
    drawn = [{"id": "hand1", "name": "Feld A", "points": [[0.1, 0.1], [0.5, 0.1], [0.5, 0.5]]}]
    ProgeoLageplan.objects.using(DB).filter(pk=plan.pk).update(heat_limitations=drawn)
    upload = ProgeoLageplan.objects.using(DB).create(location_id=location_id, lageplan="lageplan/hand.png",
                                                     name="Bestandsplan", scale_x=2, position=0)

    imports.import_database(path, tables={**_tables(), "KoordZusatz": _drawing_rows("Kant Neu")})

    plan.refresh_from_db(using=DB)
    upload.refresh_from_db(using=DB)
    assert plan.heat_limitations == drawn
    assert (upload.lageplan.name, upload.name, upload.scale_x) == ("lageplan/hand.png", "Bestandsplan", 2)


def test_a_new_plan_goes_after_the_locations_plans(station, tmp_path):
    imports.import_database(tmp_path / "database_20261116_144900.zip", tables=_tables())
    location_id = ProgeoMeasurePoint.objects.using(DB).get(name="11-2-1").location_id
    ProgeoLageplan.objects.using(DB).filter(location_id=location_id).delete()
    ProgeoLageplan.objects.using(DB).create(location_id=location_id, lageplan="lageplan/hand.png", position=3)

    imports.import_database(tmp_path / "database_20261117_144900.zip", tables=_tables())

    assert _plan(location_id).position == 4


def test_a_failing_plan_does_not_stop_the_import(station, tmp_path, monkeypatch):
    def broken(*args):
        raise OSError("disk full")

    monkeypatch.setattr(lageplan, "render", broken)

    result = imports.import_database(tmp_path / "database_20261116_144900.zip", tables=_tables())

    assert result.plan == "failed: disk full"
    assert result.created == 2


# -- the upload path --------------------------------------------------------------

def test_an_uploaded_database_is_imported_and_logged(client, geobase_dir, station, monkeypatch):
    monkeypatch.setattr(mdb, "read_zip", lambda path: _tables())

    response = client.post("/GeobaseWEB/Afvalzorg/catch.php", {"file": SimpleUploadedFile(
        "database_20261116_144900.zip", b"PK-zip", content_type="application/zip")})

    assert response.content.endswith(b"Stored in: files/database_20261116_144900.zip")
    assert len(_runs(_device("mea11"))) == 1
    event = GeobaseEvent.objects.using(DB).filter(kind=GeobaseEvent.Kind.IMPORT).latest("id")
    assert (event.site, event.station, event.name) == ("Afvalzorg", "hol", "database_20261116_144900.zip")
    assert (event.detail["created"], event.detail["coupling"], event.detail["skipped"], event.detail["reason"]) == (
        2, 1, 1, "")
    # An upload is live - the first one creates the whole station.
    assert (event.detail["live"], event.detail["warnings"]) == (True, [])
    assert _device("mea12") is not None


def test_a_broken_zip_is_logged_as_error_and_answered_normally(client, geobase_dir, station):
    response = client.post("/GeobaseWEB/Afvalzorg/catch.php", {"file": SimpleUploadedFile(
        "database_20261116_144900.zip", b"not a zip", content_type="application/zip")})

    assert response.status_code == 200 and b"Stored in:" in response.content
    event = GeobaseEvent.objects.using(DB).latest("id")
    assert event.kind == GeobaseEvent.Kind.ERROR
    assert "not a zip" in event.detail["reason"]


@pytest.mark.parametrize("site, relpath, importable", [
    ("Afvalzorg", "files/database_20261116_144900.zip", True),
    ("Afvalzorg", "files/smartex/s1796235038.txt", True),
    ("Afvalzorg", "files/smartex/s1796235038_1.txt", True),
    ("Afvalzorg", "files/lname_hol.txt", False),
    ("Afvalzorg", "files/database_x.zip", False),
    ("krefeld", "files/TAB.HTM", True),
    ("krefeld", "files/LOG.HTM", False),
    ("stabi", "DATA.TXT", False),
    ("C2", "26K303F8.tmd", True),
    ("C2", "26E033F9.tld", True),
    ("C2", "2020/20A24376.tmd", True),
    ("C2", "26A023FB.ack", False),
    ("C2", "lfname.txt", False),
    ("C2", "26Z303F8.tmd", False),
])
def test_is_importable(site, relpath, importable):
    assert imports.is_importable(site, relpath) is importable


def test_the_command_imports_what_is_stored(geobase_dir, station, monkeypatch):
    monkeypatch.setattr(mdb, "read_zip", lambda path: _tables())
    files = geobase_dir / "Afvalzorg" / "files"
    files.mkdir(parents=True)
    (files / "database_20261116_144900.zip").write_bytes(b"PK")
    (files / "lname_hol.txt").write_text("database_20261116_144900.zip")
    out = io.StringIO()

    call_command("geobase_import", "--site", "Afvalzorg", stdout=out)
    call_command("geobase_import", "--site", "Afvalzorg", stdout=out)

    assert [re.sub(r"\(\d+\.\ds\)", "(t)", line) for line in out.getvalue().splitlines()] == [
        "Afvalzorg: 1 files",
        "[1/1] Afvalzorg/files/database_20261116_144900.zip: 2 new, 0 completed, 1 Ankopplung, 1 known (t)",
        "done: 1 files, 2 new, 0 completed, 1 Ankopplung, 1 known, 0 failed",
        "Afvalzorg: 1 files",
        "[1/1] Afvalzorg/files/database_20261116_144900.zip: 0 new, 0 completed, 0 Ankopplung, 5 known (t)",
        "done: 1 files, 0 new, 0 completed, 0 Ankopplung, 5 known, 0 failed",
    ]


def test_reset_deletes_the_geologger_runs_and_imports_them_anew(geobase_dir, station, monkeypatch):
    monkeypatch.setattr(mdb, "read_zip", lambda path: _tables())
    files = geobase_dir / "Afvalzorg" / "files"
    files.mkdir(parents=True)
    (files / "database_20261116_144900.zip").write_bytes(b"PK")
    call_command("geobase_import", "--site", "Afvalzorg", stdout=io.StringIO())
    device = _device("mea11")
    # A measurement of an older import (one per run) - and one of no run (a status row, a smartex block).
    imports._save_measurement(DB, ProgeoMeasurement(
        device_id=device.pk, eigenpotenzial=[1, 2, 3], wirkpotenzial=[1, 2, 3], last_fetched=COUPLING,
        last_updated=COUPLING, raw_data={"source": "geobase", "job": 1, "job_name": "ankopplung"}))
    imports._save_measurement(DB, ProgeoMeasurement(
        device_id=device.pk, eigenpotenzial=[], wirkpotenzial=[], last_fetched=NOW, last_updated=NOW,
        raw_data={"source": "geobase", "status": "OK"}))
    out = io.StringIO()

    call_command("geobase_import", "--site", "Afvalzorg", "--reset", stdout=out)

    lines = out.getvalue().splitlines()
    assert lines[0] == "Afvalzorg: deleted 3 measurements, 1 Ankopplung runs"
    assert lines[-1] == "done: 1 files, 2 new, 0 completed, 1 Ankopplung, 1 known, 0 failed"
    assert [cycle.last_updated for cycle in _runs(device)] == [RUN, NOW]
    assert ProgeoCouplingRun.objects.using(DB).filter(device=device).count() == 1


def test_reset_is_for_whole_sites(geobase_dir):
    with pytest.raises(CommandError, match="--reset"):
        call_command("geobase_import", "--site", "Afvalzorg", "--reset", "files/database_20261116_144900.zip",
                     stdout=io.StringIO())


def test_the_command_goes_on_after_a_broken_file(geobase_dir, station, monkeypatch):
    files = geobase_dir / "Afvalzorg" / "files"
    files.mkdir(parents=True)
    for name in ("database_20261115_144900.zip", "database_20261116_144900.zip"):
        (files / name).write_bytes(b"PK")

    def read_zip(path):
        if path.name == "database_20261115_144900.zip":
            raise RuntimeError("unexpected")
        return _tables()

    monkeypatch.setattr(mdb, "read_zip", read_zip)
    out = io.StringIO()

    call_command("geobase_import", "--site", "Afvalzorg", stdout=out)

    lines = out.getvalue().splitlines()
    assert lines[1] == "[1/2] Afvalzorg/files/database_20261115_144900.zip: FAILED RuntimeError('unexpected')"
    assert lines[2].startswith("[2/2] Afvalzorg/files/database_20261116_144900.zip: 2 new, 0 completed, 1 Ankopplung,")
    assert lines[3] == "done: 2 files, 2 new, 0 completed, 1 Ankopplung, 1 known, 1 failed"
    error = GeobaseEvent.objects.using(DB).get(kind=GeobaseEvent.Kind.ERROR)
    assert (error.name, error.detail["file"]) == ("database_20261115_144900.zip", "files/database_20261115_144900.zip")


def test_the_command_does_not_run_twice_at_once(geobase_dir):
    from progeo.management.commands.geobase_import import LOCK_KEY

    other = connections.create_connection(DB)  # another session: another run
    try:
        with other.cursor() as cursor:
            cursor.execute("SELECT pg_advisory_lock(%s)", [LOCK_KEY])
        with pytest.raises(CommandError, match="another geobase_import is running"):
            call_command("geobase_import", stdout=io.StringIO())
    finally:
        other.close()
    # Its end (or death) frees the lock.
    call_command("geobase_import", stdout=io.StringIO())


# -- the alarm batch -------------------------------------------------------------

def test_the_alarm_batch_leaves_geologger_values_alone():
    """µV far above any smartex threshold: no alarm for the geologger
    device, while an ordinary device of the same values gets one."""
    start = datetime.datetime(2037, 6, 1)
    location = f.make_location(f.make_account(), alarm_threshold=100, project_id=970102)
    geologger = f.make_device(location, raw_hash="geobase-hol-mea99")
    smartex = f.make_device(location)
    for device in (geologger, smartex):
        f.make_measurement(device, pairs=[5000, 5000], fetched_at=start + datetime.timedelta(minutes=5))

    evaluate_measurements_db(DB, start, start + datetime.timedelta(hours=1))

    assert not ProgeoAlarm.objects.using(DB).filter(measurement__device=geologger).exists()
    assert ProgeoAlarm.objects.using(DB).filter(measurement__device=smartex).exists()


# -- mdb-export ------------------------------------------------------------------

def test_parse_export_reads_mdb_exports_csv():
    text = ('Stempel,Abschnitt,"Anschluß",Ohne,Bemerkung\n'
            '"2026-11-16 14:49:00",11,2,1.23e-04,"mit, Komma"\n')

    assert mdb.parse_export(text) == [{"Stempel": "2026-11-16 14:49:00", "Abschnitt": "11", "Anschluß": "2",
                                       "Ohne": "1.23e-04", "Bemerkung": "mit, Komma"}]


@pytest.mark.parametrize("value, expected", [
    ("2026-11-16 14:49:00", datetime.datetime(2026, 11, 16, 14, 49)),
    ("11/16/26 14:49:00", datetime.datetime(2026, 11, 16, 14, 49)),  # mdb-export without -T
    ("16.11.2026", None),
    ("", None),
    (None, None),
])
def test_to_datetime(value, expected):
    assert mdb.to_datetime(value) == expected


@pytest.mark.parametrize("value, as_float, as_int", [
    ("3", 3.0, 3), ("3.0", 3.0, 3), ("2,5", 2.5, None), (" -1e-06 ", -1e-06, None), ("", None, None),
    (None, None, None), ("abc", None, None),
])
def test_number_conversion(value, as_float, as_int):
    assert (mdb.to_float(value), mdb.to_int(value)) == (as_float, as_int)


def _zip(tmp_path, members):
    path = tmp_path / "database_20261116_144900.zip"
    with zipfile.ZipFile(path, "w") as archive:
        for name, data in members.items():
            archive.writestr(name, data)
    return path


def test_read_zip_exports_the_one_database_under_a_fixed_name(tmp_path, monkeypatch):
    seen = []

    def fake_export(mdb_path, table):
        seen.append((mdb_path.name, mdb_path.read_bytes(), table))
        return [{"table": table}]

    monkeypatch.setattr(mdb, "export_table", fake_export)
    # A member path that would leave the temp folder if it were used.
    path = _zip(tmp_path, {"../../outside.MDB": b"jet", "readme.txt": b"x"})

    tables = mdb.read_zip(path, tables=("Projekt", "Messdaten"))

    assert tables == {"Projekt": [{"table": "Projekt"}], "Messdaten": [{"table": "Messdaten"}]}
    assert seen == [("database.mdb", b"jet", "Projekt"), ("database.mdb", b"jet", "Messdaten")]
    assert not (tmp_path.parent / "outside.MDB").exists()


def test_read_zip_takes_a_missing_optional_table_as_empty(tmp_path, monkeypatch):
    def fake_export(mdb_path, table):
        if table in ("KoordZusatz", "Gibtsnicht"):
            raise mdb.MdbError(f"mdb-export {table}: Table {table} does not exist")
        return [{"table": table}]

    monkeypatch.setattr(mdb, "export_table", fake_export)
    path = _zip(tmp_path, {"db.mdb": b"jet"})

    assert mdb.read_zip(path, tables=("Projekt", "KoordZusatz"))["KoordZusatz"] == []
    with pytest.raises(mdb.MdbError, match="Gibtsnicht"):
        mdb.read_zip(path, tables=("Gibtsnicht",))


@pytest.mark.parametrize("members, message", [
    ({"readme.txt": b"x"}, "0 .mdb files"),
    ({"a.mdb": b"1", "b.mdb": b"2"}, "2 .mdb files"),
])
def test_read_zip_wants_exactly_one_database(tmp_path, members, message):
    with pytest.raises(mdb.MdbError, match=message):
        mdb.read_zip(_zip(tmp_path, members))


def test_read_zip_refuses_what_is_no_zip(tmp_path):
    path = tmp_path / "database_20261116_144900.zip"
    path.write_bytes(b"")  # the last Schoteroog upload was such an empty file

    with pytest.raises(mdb.MdbError, match="not a zip"):
        mdb.read_zip(path)


def test_export_table_without_mdbtools_says_what_to_install(tmp_path, monkeypatch):
    monkeypatch.setenv("PATH", str(tmp_path))

    with pytest.raises(mdb.MdbError, match="mdbtools-utils"):
        mdb.export_table(tmp_path / "database.mdb", "Projekt")


# -- krefeld status table ----------------------------------------------------------

TAB_HTM = """<html><body><table border=1>
<tr><th>Datum</th><th>St&ouml;rung</th><th>Alarm</th><th>Status</th></tr>
<tr><td>16.11.2026 14:00:00</td><td>Nein</td><td>Nein</td><td>Anlage  OK</td></tr>
<tr><td>16.11.2026 15:00:00</td><td>Ja</td><td>Ja</td><td>Leck in Feld&nbsp;3 &auml;</td></tr>
<tr><td>kaputt</td><td>Ja</td><td>Ja</td><td>-</td></tr>
</table></body></html>"""


def test_parse_status_table():
    assert imports.parse_status_table(TAB_HTM) == [
        {"time": datetime.datetime(2026, 11, 16, 14), "stoerung": False, "alarm": False, "status": "Anlage OK"},
        {"time": datetime.datetime(2026, 11, 16, 15), "stoerung": True, "alarm": True,
         "status": "Leck in Feld 3 ä"},  # &nbsp; folded like any whitespace
    ]


def test_a_status_table_is_stored_row_by_row_once(tmp_path):
    station = Station(code="kre", name="Teststation Halle", project_id=970103)
    path = tmp_path / "TAB.HTM"
    path.write_bytes(TAB_HTM.encode("latin-1"))

    first = imports.import_status_table(path, station)
    path.write_bytes(TAB_HTM.replace("</table>", "<tr><td>16.11.2026 16:00:00</td><td>Nein</td>"
                                                  "<td>Nein</td><td>OK</td></tr></table>").encode("latin-1"))
    second = imports.import_status_table(path, station)

    assert (first.created, first.skipped, second.created, second.skipped) == (2, 0, 1, 2)
    device = ProgeoDevice.objects.using(DB).get(raw_hash="geobase-kre-status")
    assert device.mac == "Teststation Halle"
    rows = ProgeoMeasurement.objects.using(DB).filter(device=device).order_by("last_updated")
    assert [(m.last_fetched, m.raw_data["alarm"]) for m in rows] == [
        (datetime.datetime(2026, 11, 16, 14), False),
        (datetime.datetime(2026, 11, 16, 15), True),
        (datetime.datetime(2026, 11, 16, 16), False),
    ]


def _status_table(*rows):
    cells = "".join(f"<tr><td>{when}</td><td>Nein</td><td>{alarm}</td><td>{status}</td></tr>"
                    for when, alarm, status in rows)
    return f"<table><tr><th>Datum</th><th>St&ouml;rung</th><th>Alarm</th><th>Status</th></tr>{cells}</table>"


@pytest.fixture
def status_import(tmp_path, monkeypatch):
    """import(*rows) -> result, for one invented krefeld-like station; the
    notifications it queued in .notified."""
    station = Station(code="kre", name="Teststation Halle", project_id=970105)
    path = tmp_path / "TAB.HTM"
    notified = []
    monkeypatch.setattr("progeo.helper.notifications.queue_alarm_notification",
                        lambda alarm, location, db: notified.append((alarm.pk, location.project_id, db)))

    def run(*rows, live=False):
        path.write_text(_status_table(*rows), encoding="latin-1")
        return imports.import_status_table(path, station, live=live)

    run.notified = notified
    return run


def _status_alarms():
    return list(ProgeoAlarm.objects.using(DB).filter(measurement__device__raw_hash="geobase-kre-status")
                .order_by("triggered_at"))


def test_alarm_ja_opens_an_alarm_and_notifies(status_import):
    result = status_import(("16.11.2026 14:00:00", "Nein", "OK"), ("16.11.2026 15:00:00", "Ja", "Leck Feld 3"))

    [alarm] = _status_alarms()
    assert result.alarms == 1
    assert (alarm.triggered_at, alarm.still_active_at, alarm.normalized_at, alarm.status) == (
        datetime.datetime(2026, 11, 16, 15), datetime.datetime(2026, 11, 16, 15), None, ProgeoAlarm.Status.NEU)
    assert alarm.measurement.raw_data["status"] == "Leck Feld 3"
    assert status_import.notified == [(alarm.pk, 970105, DB)]


def test_further_ja_rows_keep_the_alarm_going_and_nein_ends_it(status_import):
    status_import(("16.11.2026 15:00:00", "Ja", "Leck"))
    status_import(("16.11.2026 15:00:00", "Ja", "Leck"), ("16.11.2026 16:00:00", "Ja", "Leck"))
    [alarm] = _status_alarms()
    assert alarm.still_active_at == datetime.datetime(2026, 11, 16, 16)

    result = status_import(("16.11.2026 16:00:00", "Ja", "Leck"), ("16.11.2026 17:00:00", "Nein", "OK"))

    alarm.refresh_from_db(using=DB)
    assert result.alarms == 0
    assert (alarm.normalized_at, alarm.status) == (datetime.datetime(2026, 11, 16, 17), ProgeoAlarm.Status.GELOEST)
    assert len(status_import.notified) == 1


def test_an_acknowledged_alarm_keeps_its_status_when_it_ends(status_import):
    status_import(("16.11.2026 15:00:00", "Ja", "Leck"))
    ProgeoAlarm.objects.using(DB).filter(measurement__device__raw_hash="geobase-kre-status").update(
        status=ProgeoAlarm.Status.QUITTIERT)

    status_import(("16.11.2026 16:00:00", "Nein", "OK"))

    [alarm] = _status_alarms()
    assert (alarm.normalized_at, alarm.status) == (datetime.datetime(2026, 11, 16, 16), ProgeoAlarm.Status.QUITTIERT)


def test_ja_after_an_ended_alarm_opens_a_new_one(status_import):
    status_import(("16.11.2026 15:00:00", "Ja", "Leck"), ("16.11.2026 16:00:00", "Nein", "OK"),
                  ("16.11.2026 17:00:00", "Ja", "Leck"))

    first, second = _status_alarms()
    assert (first.normalized_at, second.triggered_at, second.normalized_at) == (
        datetime.datetime(2026, 11, 16, 16), datetime.datetime(2026, 11, 16, 17), None)
    assert len(status_import.notified) == 2


def test_the_alarm_recheck_leaves_status_alarms_open(status_import):
    """check_existing_alarms_db would end it: a status row has no values
    over any threshold."""
    status_import(("16.11.2026 15:00:00", "Ja", "Leck"))

    check_existing_alarms_db(DB)

    [alarm] = _status_alarms()
    assert alarm.normalized_at is None


def test_a_status_table_without_project_is_left_for_later(tmp_path):
    path = tmp_path / "TAB.HTM"
    path.write_text(TAB_HTM, encoding="latin-1")

    result = imports.import_status_table(path, Station(code="kre", name="Teststation Halle"))

    assert "no project_id" in result.reason
    assert not ProgeoDevice.objects.using(DB).filter(raw_hash="geobase-kre-status").exists()


# -- smartex DATA.TXT ----------------------------------------------------------------

# Like the real files: CRLF, several blocks, one of them without rows, and
# the occasional junk line.
DATA_TXT = (
    "Projekt 4711\r\n"
    "16.11.2026;14:49:00;\r\nDachtemperaturen\r\n T1 = -99.0 T2 = 7.5\r\n"
    "16.11.2026;14:49:40;\r\nDachtemperaturen\r\n T1 = -99.0 T2 = -99.0\r\n"
    "1;30301; -107;  627;  734; 1235;1; Temp = -99.0\r\n"
    "1;30302;   -5;   12;   17;  987;1;\r\n"
    "asdf qwer\r\n"
    "16.11.2026;14:52:21;\r\nDachtemperaturen\r\n T1 = -99.0 T2 = 6.0\r\n"
    "1;51201;    0;    0;    0; 1219;1; Temp = -99.0\r\n"
    "\x1a"
)


def test_parse_smartex_splits_the_blocks():
    def row(tap, group, position, potential, mp, ep, diode, temp):
        return {"tap": tap, "group": group, "position": position, "potential": potential, "mp": mp, "ep": ep,
                "diode": diode, "flags": [1, 1], "temp": temp}

    assert imports.parse_smartex(DATA_TXT) == {
        "project": 4711,
        "blocks": [
            {"time": datetime.datetime(2026, 11, 16, 14, 49, 40), "temperatures": {"T1": -99.0, "T2": -99.0},
             "rows": [row("303-1", 303, 1, -107, 627, 734, 1235, -99.0),
                      row("303-2", 303, 2, -5, 12, 17, 987, None)]},
            {"time": datetime.datetime(2026, 11, 16, 14, 52, 21), "temperatures": {"T1": -99.0, "T2": 6.0},
             "rows": [row("512-1", 512, 1, 0, 0, 0, 1219, -99.0)]},
        ],
    }


def test_a_smartex_file_is_stored_block_by_block_once(tmp_path):
    station = Station(code="smx", name="Teststation smartex", project_id=970104)
    path = tmp_path / "s1796235038.txt"
    path.write_bytes(DATA_TXT.encode("latin-1"))

    first = imports.import_smartex(path, station)
    second = imports.import_smartex(path, station)

    assert (first.created, second.created, second.skipped) == (2, 0, 2)
    rows = list(ProgeoMeasurement.objects.using(DB).filter(device__raw_hash="geobase-smx-data")
                .order_by("last_updated"))
    assert [(m.last_fetched, m.temperature, len(m.raw_data["rows"])) for m in rows] == [
        (datetime.datetime(2026, 11, 16, 14, 49, 40), None, 2),  # -99 = no sensor
        (datetime.datetime(2026, 11, 16, 14, 52, 21), 6.0, 1),
    ]
    assert rows[0].raw_data["smartex_project"] == 4711
    assert ProgeoDevice.objects.using(DB).get(raw_hash="geobase-smx-data").sensor_count == 3


def test_smartex_taps_become_points_and_ep_mp_the_potentials(tmp_path):
    station = Station(code="smx", name="Teststation smartex", project_id=970104)
    path = tmp_path / "s1796235038.txt"
    path.write_bytes(DATA_TXT.encode("latin-1"))

    imports.import_smartex(path, station)

    device = ProgeoDevice.objects.using(DB).get(raw_hash="geobase-smx-data")
    points = {p.name: p for p in ProgeoMeasurePoint.objects.using(DB).filter(device_id=device.pk)}
    assert {name: p.sensor_order for name, p in points.items()} == {"303-1": 1, "303-2": 2, "512-1": 3}
    # A row per group, the taps along it by their position.
    assert [(points[n].grid_x, points[n].grid_y) for n in ("303-1", "303-2", "512-1")] == [(1, 1), (2, 1), (1, 2)]
    first, second = ProgeoMeasurement.objects.using(DB).filter(device=device).order_by("last_updated")
    assert (first.eigenpotenzial, first.wirkpotenzial) == ([734, 17, 0], [627, 12, 0])
    # The computed potential of the file is the portal's pair: |MP - EP|.
    assert first.get_pairs(raw=True)[:2] == [107, 5]
    assert first.raw_data["diode"] == [1235, 987, None]
    assert (first.raw_data["missing"], second.raw_data["missing"]) == ([3], [1, 2])
    assert second.raw_data["diode"] == [None, None, 1219]


def test_a_smartex_file_without_values_is_not_stored(tmp_path):
    path = tmp_path / "s1796235038.txt"
    path.write_text("Projekt 51201\n", encoding="latin-1")

    result = imports.import_smartex(path, Station(code="smx", name="Teststation smartex", project_id=970104))

    assert result.reason == "no measurement in the file"


# -- geobase_seed ---------------------------------------------------------------------

def test_the_seed_command_takes_over_the_station_files(geobase_dir, tmp_path):
    old = tmp_path / "old"
    (old / "Afvalzorg" / "files").mkdir(parents=True)
    (old / "stabi").mkdir()
    (old / "Afvalzorg" / "config.txt").write_text("V1/1/0/6/0/7/1234567")
    (old / "Afvalzorg" / "email_nau.txt").write_text("deponie-nau@progeo.com")
    (old / "Afvalzorg" / "edit_hol.php").write_text("<?php")
    (old / "Afvalzorg" / "files" / "lname_hol.txt").write_text("database_20261116_144900.zip")
    (old / "Afvalzorg" / "files" / "database_20261116_144900.zip").write_bytes(b"PK")
    (old / "Afvalzorg" / "files" / "logcatch.txt").write_text("log")
    (old / "Afvalzorg" / "files" / "Hol_A.svg").write_text("<svg/>")
    (old / "Afvalzorg" / "files" / "smartex").mkdir()
    (old / "Afvalzorg" / "files" / "smartex" / "s1740569648.txt").write_text("Projekt 4711")
    (old / "Afvalzorg" / "files" / "smartex" / "250226_1119.TXT").write_text("Projekt 4711")
    (old / "krefeld" / "files").mkdir(parents=True)
    (old / "krefeld" / "files" / "TAB.HTM").write_text("<table></table>")
    (old / "krefeld" / "files" / "TAB2.HTM").write_text("<table></table>")
    out = io.StringIO()

    call_command("geobase_seed", str(old), stdout=out)

    site = geobase_dir / "Afvalzorg"
    assert sorted(p.name for p in (site / "conf").iterdir()) == ["config.txt", "email_nau.txt"]
    assert sorted(p.name for p in (site / "files").iterdir()) == [
        "database_20261116_144900.zip", "lname_hol.txt", "smartex",
    ]
    assert [p.name for p in (site / "files" / "smartex").iterdir()] == ["s1740569648.txt"]
    assert [p.name for p in (geobase_dir / "krefeld" / "files").iterdir()] == ["TAB.HTM"]

    (site / "conf" / "config.txt").write_text("edited here")
    call_command("geobase_seed", str(old), stdout=out)
    assert (site / "conf" / "config.txt").read_text() == "edited here"
    call_command("geobase_seed", str(old), "--force", stdout=out)
    assert (site / "conf" / "config.txt").read_text() == "V1/1/0/6/0/7/1234567"


# -- C2 day files (.tmd / .tld) ----------------------------------------------------

C2_RUN = datetime.datetime(2026, 11, 30, 16, 1, 25)
C2_LEAK_RUN = datetime.datetime(2026, 11, 30, 16, 41, 48)


def _tmd_line(when, abschnitt, bus, abgriff, mit, ohne, job):
    differenz = mit - ohne
    return (f"{when:%d.%m.%Y %H:%M:%S},{abschnitt}, {bus}, {abgriff},{mit:.7f},{ohne:.7f},{differenz:.7f},"
            f"0, {job},0,0,0")


def _tmd(electrodes=((11, 1, 1), (11, 1, 2), (11, 2, 1), (12, 5, 1))):
    lines = [_tmd_line(C2_RUN, a, b, g, 0.0944581, -0.0090789, 1) for a, b, g in electrodes]
    lines += [_tmd_line(C2_LEAK_RUN, a, b, g, 0.25, -0.5, 2) for a, b, g in electrodes]
    # DOS: CRLF and ^Z at the end, as the logger writes it.
    return ("\r\n".join(lines) + "\r\n\x1a").encode("latin-1")


C2_TLD = (
    "30.11.2026 16:41:48, 2,11, 1, 1, 2,-1,-1, 5, 6, 1, 2, 3, 4,-41.5995,-.642871\r\n"
    "30.11.2026 16:01:25, 1,11, 1, 1, 2,-1,-1, 5, 6, 1, 2, 3, 4,+0.00000000E+00,-2.20000000E-05\r\n\x1a"
).encode("latin-1")


@pytest.fixture
def c2_station(monkeypatch):
    stations = SITES["C2"].stations
    invented = dataclasses.replace(stations["c2"], name="Testanlage C", project_id=PROJECT_ID + 1)
    monkeypatch.setitem(stations, "c2", invented)
    return invented


def _c2_device(key):
    return ProgeoDevice.objects.using(DB).get(raw_hash=f"geobase-c2-{key}")


def test_parse_c2_rows_reads_the_dos_file():
    rows = imports.parse_c2_rows(_tmd().decode("latin-1") + "\r\nbroken,line\r\n", imports.C2_TMD_COLUMNS)

    assert len(rows) == 8
    assert rows[0]["Stempel"] == C2_RUN
    assert (rows[0]["Abschnitt"], rows[0]["Busleitung"], rows[0]["Anschluß"], rows[0]["Job"]) == ("11", "1", "1", "1")
    assert rows[0]["Mit"] == "0.0944581"


def test_a_c2_day_becomes_a_device_per_section_a_cycle_and_an_ankopplung_run(c2_station, tmp_path):
    (tmp_path / "26K303F8.tmd").write_bytes(_tmd())

    result = imports.import_c2(tmp_path / "26K303F8.tmd", c2_station)

    assert (result.created, result.coupling, result.skipped, result.points) == (2, 2, 0, 4)
    mea11 = _c2_device("mea11")
    assert (mea11.mac, mea11.sensor_count, mea11.hardware) == ("MEA_11", 3, "geologger")
    [leak] = ProgeoMeasurement.objects.using(DB).filter(device=mea11)
    assert (leak.last_updated, leak.raw_data["job_name"]) == (C2_LEAK_RUN, "dichtheit")
    [coupling] = ProgeoCouplingRun.objects.using(DB).filter(device=mea11)
    assert (coupling.measured, coupling.eigenpotenzial) == (C2_RUN, [-9079, -9079, -9079])
    assert leak.eigenpotenzial == [-500000, -500000, -500000]
    assert leak.wirkpotenzial == [250000, 250000, 250000]
    assert leak.raw_data["file"] == "26K303F8.tmd" and leak.raw_data["site"] == "C2"
    assert leak.raw_data["stempel"] == {}
    assert leak.project_id == c2_station.project_id


def test_c2_electrodes_are_laid_out_as_a_schema(c2_station, tmp_path):
    (tmp_path / "26K303F8.tmd").write_bytes(_tmd())

    imports.import_c2(tmp_path / "26K303F8.tmd", c2_station)

    points = {p.name: p for p in ProgeoMeasurePoint.objects.using(DB).filter(location__project_id=c2_station.project_id)}
    assert sorted(points) == ["11-1-1", "11-1-2", "11-2-1", "12-5-1"]
    # One row per bus line (3 lines: 11/1, 11/2, 12/5), 40 electrodes along it.
    first, second, other_line = points["11-1-1"], points["11-1-2"], points["12-5-1"]
    assert (first.grid_x, first.grid_y, second.grid_x, other_line.grid_y) == (1, 1, 2, 3)
    assert first.nx == pytest.approx(0.5 / 40) and first.ny == pytest.approx(0.5 / 3)
    assert other_line.ny == pytest.approx(2.5 / 3)
    # Section 12 numbered after the three electrodes of section 11.
    assert sorted((p.sensor_order, name) for name, p in points.items()) == [
        (1, "11-1-1"), (2, "11-1-2"), (3, "11-2-1"), (4, "12-5-1")]
    assert _c2_device("mea12").first_sensor_order == 4
    assert not ProgeoLageplan.objects.using(DB).filter(location_id=first.location_id).exists()


def test_a_later_tld_fills_in_the_runs_stempel_once(c2_station, tmp_path):
    (tmp_path / "26K303F8.tmd").write_bytes(_tmd())
    imports.import_c2(tmp_path / "26K303F8.tmd", c2_station)
    (tmp_path / "26K303F8.tld").write_bytes(C2_TLD)

    result = imports.import_c2(tmp_path / "26K303F8.tld", c2_station)

    assert (result.created, result.updated, result.skipped) == (0, 0, 4)
    [leak] = ProgeoMeasurement.objects.using(DB).filter(device=_c2_device("mea11"))
    assert leak.raw_data["stempel"]["ge"] == [1, 2, 3, 4]
    assert leak.raw_data["stempel"]["signalu"] == pytest.approx(-41.5995)
    assert leak.raw_data["stempel"]["messspannung"] == 2
    assert leak.raw_data["runs"][0]["stempel"] == leak.raw_data["stempel"]
    # Keeps its time and values - only the Stempel info came.
    assert (leak.last_fetched, leak.eigenpotenzial) == (C2_LEAK_RUN, [-500000, -500000, -500000])
    [coupling] = ProgeoCouplingRun.objects.using(DB).filter(device=_c2_device("mea11"))
    assert coupling.raw_data["stempel"]["signali"] == pytest.approx(-0.000022)
    # Section 12 has no Stempel row: stays without.
    assert not ProgeoMeasurement.objects.using(DB).get(device=_c2_device("mea12")).raw_data["stempel"]
    assert not ProgeoCouplingRun.objects.using(DB).get(device=_c2_device("mea12")).raw_data["stempel"]


def test_importing_a_c2_day_again_stores_nothing_twice(c2_station, tmp_path):
    (tmp_path / "26K303F8.tmd").write_bytes(_tmd())
    imports.import_c2(tmp_path / "26K303F8.tmd", c2_station)

    result = imports.import_c2(tmp_path / "26K303F8.tmd", c2_station)

    assert (result.created, result.coupling, result.skipped) == (0, 0, 4)
    assert ProgeoMeasurement.objects.using(DB).filter(device=_c2_device("mea11")).count() == 1
    assert ProgeoCouplingRun.objects.using(DB).filter(device=_c2_device("mea11")).count() == 1


def test_a_c2_tld_without_its_tmd_waits(c2_station, tmp_path):
    (tmp_path / "26E033F9.tld").write_bytes(C2_TLD)

    result = imports.import_c2(tmp_path / "26E033F9.tld", c2_station)

    assert result.created == 0 and result.reason == "no 26E033F9.tmd for 26E033F9.tld"


def test_c2_without_project_is_left_for_later(tmp_path):
    (tmp_path / "26K303F8.tmd").write_bytes(_tmd())

    unmapped = dataclasses.replace(SITES["C2"].stations["c2"], project_id=None)

    result = imports.import_c2(tmp_path / "26K303F8.tmd", unmapped)

    assert result.reason == "C2: no project_id configured (sites.py)"
    assert not ProgeoDevice.objects.using(DB).filter(raw_hash__startswith="geobase-c2-").exists()


def test_an_uploaded_c2_day_is_stored_imported_and_logged(client, geobase_dir, c2_station):
    response = client.post("/GeobaseWEB/C2/catch.php", {
        "file": SimpleUploadedFile("26K303F8.tmd", _tmd(), content_type="application/octet-stream"),
    })

    assert response.content.endswith(b"Stored in: 26K303F8.tmd")
    assert (geobase_dir / "C2" / "26K303F8.tmd").read_bytes() == _tmd()
    event = GeobaseEvent.objects.using("default").filter(kind=GeobaseEvent.Kind.IMPORT).latest("id")
    assert (event.site, event.station, event.detail["created"], event.detail["coupling"]) == ("C2", "c2", 2, 2)


def test_the_seed_command_takes_over_c2(geobase_dir, tmp_path):
    old = tmp_path / "old"
    (old / "Afvalzorg" / "files").mkdir(parents=True)
    (old / "C2" / "2020").mkdir(parents=True)
    (old / "C2" / "upload").mkdir()
    for name in ("COM.BAT", "DATES.TXT", "TIME.TXT", "MEA1.DAT", "com.bin"):
        (old / "C2" / name).write_bytes(b"x\r\n")
    for name in ("26K303F8.tmd", "26E033F9.tld", "26A023FB.ack", "lfname.txt", "logcatch.txt", "catch.php"):
        (old / "C2" / name).write_bytes(b"x")
    (old / "C2" / "2020" / "20A24376.tmd").write_bytes(b"x")
    (old / "C2" / "2020" / "20E02404.ack").write_bytes(b"x")

    call_command("geobase_seed", str(old), stdout=io.StringIO())

    site = geobase_dir / "C2"
    assert sorted(p.name for p in (site / "conf").iterdir()) == ["COM.BAT", "DATES.TXT", "MEA1.DAT", "TIME.TXT", "com.bin"]
    assert sorted(p.relative_to(site).as_posix() for p in site.rglob("*") if p.is_file() and p.parent.name != "conf") == [
        "2020/20A24376.tmd", "26E033F9.tld", "26K303F8.tmd",
    ]


# -- project databases -------------------------------------------------------------

class _DeviceCreated(Exception):
    pass


@pytest.mark.parametrize("split", [True, False])
def test_a_project_gets_its_database_before_the_import_writes(station, monkeypatch, split):
    """With the split on, a project without database is activated right away
    - not by the device signal's Celery task, which would move the devices
    out of "default" while the import still writes their measurements there."""
    from progeo.helper import project_dbs

    alias = project_dbs.project_alias(PROJECT_ID)
    activated = []
    monkeypatch.setattr(project_dbs, "split_enabled", lambda: split)
    monkeypatch.setattr(project_dbs, "existing_project_aliases", lambda refresh=False: [alias] if activated else [])
    monkeypatch.setattr("progeo.helper.project_db_move.target_database",
                        lambda project_id: activated.append(project_id) or alias)
    monkeypatch.setattr("progeo.v1.legacy.executor.ingest_db",
                        lambda project_id, raw_hash, **kwargs: alias if activated else "default")

    def get_or_create_device(project_id, raw_hash, db_name, **kwargs):
        raise _DeviceCreated(db_name)

    monkeypatch.setattr("progeo.v1.legacy.executor.get_or_create_device", get_or_create_device)

    with pytest.raises(_DeviceCreated) as created:
        imports._device(station, "mea11", "MEA_11")

    assert (activated, created.value.args[0]) == (([PROJECT_ID], alias) if split else ([], "default"))


# -- plausibility: what an open endpoint may not slip in ----------------------------

def _tables_with_runs(*runs, **kwargs):
    """_tables(), plus a Dichtungskontrolle run (section 11) at each of `runs`."""
    tables = _tables(**kwargs)
    tables["Messdaten"] += [_measurement_row(11, 1, 1, "0.0001", "0.0002", when=when) for when in runs]
    return tables


def test_times_after_tomorrow_are_never_imported(station, tmp_path):
    future = NOW + datetime.timedelta(days=2)

    result = imports.import_database(tmp_path / "database_20261116_144900.zip",
                                     tables=_tables_with_runs(future)).finish()

    assert (result.created, result.rejected) == (2, 1)
    assert not ProgeoMeasurement.objects.using(DB).filter(last_updated=future).exists()
    assert result.warnings == ["1 Messung(en) verworfen, Zeit in der Zukunft: 04.12.2026 12:00 bis 04.12.2026 12:00"]


def test_live_refuses_runs_older_than_30_days_a_replay_takes_them(station, tmp_path):
    old = NOW - datetime.timedelta(days=31)
    path = tmp_path / "database_20261116_144900.zip"

    live = imports.import_database(path, tables=_tables_with_runs(old), live=True).finish()
    replay = imports.import_database(path, tables=_tables_with_runs(old))

    assert (live.created, live.rejected) == (2, 1)
    assert "älter als 30 Tage" in live.warnings[0]
    assert (replay.created, replay.rejected) == (1, 0)


def test_a_live_upload_changes_nothing_of_a_known_station(station, tmp_path):
    path = tmp_path / "database_20261116_144900.zip"
    imports.import_database(path, tables={**_tables(), "KoordZusatz": _drawing_rows()})
    points_before = {(p.name, p.x, p.y, p.nx, p.ny) for p in ProgeoMeasurePoint.objects.using(DB)
                     .filter(device__raw_hash__startswith="geobase-hol-")}
    plan_before = _plan(_device("mea11").location_id).lageplan.name
    later = RUN + datetime.timedelta(days=1)
    # A new electrode in section 11, a new section 14, a moved drawing (other window).
    tables = _tables(extra_electrodes=[(11, 3, 1, 100030.0, 500000.0), (14, 1, 1, 100000.0, 500050.0)])
    tables["KoordZusatz"] = _drawing_rows(shift=-50.0)
    tables["Messdaten"] += [_measurement_row(11, 1, 1, "0.0001", "0.0002", when=later),
                            _measurement_row(11, 3, 1, "0.0003", "0.0004", when=later),
                            _measurement_row(14, 1, 1, "0.0003", "0.0004", when=later)]

    result = imports.import_database(path, tables=tables, live=True)

    assert not ProgeoDevice.objects.using(DB).filter(raw_hash="geobase-hol-mea14").exists()
    assert {(p.name, p.x, p.y, p.nx, p.ny) for p in ProgeoMeasurePoint.objects.using(DB)
            .filter(device__raw_hash__startswith="geobase-hol-")} == points_before
    assert result.plan == "kept"
    assert _plan(_device("mea11").location_id).lageplan.name == plan_before
    # The run of the known section is stored - the new electrode's value aside.
    [run] = ProgeoMeasurement.objects.using(DB).filter(device=_device("mea11"), last_updated=later)
    assert run.raw_data["unknown"] == ["11-3-1"]
    assert (result.created, result.skipped) == (1, 6)
    warnings = " | ".join(result.warnings)
    assert "Neues Gerät MEA_14 nicht angelegt" in warnings
    assert "MEA_11: 1 neue Messpunkte nicht angelegt (11-3-1)" in warnings
    assert "Messpunkte mit neuer Position nicht verschoben" in warnings
    assert "anderen Lageplan" in warnings


def test_live_smartex_takes_no_new_tap(tmp_path):
    station = Station(code="smx", name="Teststation smartex", project_id=970104)
    path = tmp_path / "s1796235038.txt"
    path.write_bytes(DATA_TXT.encode("latin-1"))
    imports.import_smartex(path, station)
    later = path.with_name("s1796300000.txt")
    later.write_bytes(("Projekt 4711\r\n17.11.2026;10:00:00;\r\nDachtemperaturen\r\n T1 = -99.0 T2 = 5.0\r\n"
                       "1;30301; -100;  600;  700; 1235;1;\r\n1;51202;  -10;   20;   30; 1200;1;\r\n").encode("latin-1"))

    result = imports.import_smartex(later, station, live=True)

    names = set(ProgeoMeasurePoint.objects.using(DB).filter(device__raw_hash="geobase-smx-data")
                .values_list("name", flat=True))
    assert names == {"303-1", "303-2", "512-1"}
    [block] = ProgeoMeasurement.objects.using(DB).filter(device__raw_hash="geobase-smx-data",
                                                         last_updated=datetime.datetime(2026, 11, 17, 10))
    assert block.raw_data["unknown"] == ["512-2"]
    assert result.warnings == [
        "Teststation smartex: 1 neue Messpunkte nicht angelegt (512-2) - ihre Werte stehen in raw_data unknown"]


def test_live_c2_adds_no_section(tmp_path, c2_station):
    (tmp_path / "26K303F8.tmd").write_bytes(_tmd())
    imports.import_c2(tmp_path / "26K303F8.tmd", c2_station)
    (tmp_path / "26K313F8.tmd").write_bytes(_tmd(electrodes=((11, 1, 1), (13, 1, 1))))

    result = imports.import_c2(tmp_path / "26K313F8.tmd", c2_station, live=True)

    assert not ProgeoDevice.objects.using(DB).filter(raw_hash="geobase-c2-mea13").exists()
    assert result.warnings == ["Neues Gerät MEA_13 nicht angelegt (die Station hat ihre Geräte schon)"]


def test_a_live_alarm_row_opens_an_alarm_only_while_fresh(status_import):
    stale = status_import(("01.12.2026 10:00:00", "Ja", "Leck Feld 3"), live=True)

    assert (stale.alarms, _status_alarms(), status_import.notified) == (0, [], [])
    assert stale.warnings == ["1 Zeile(n) mit Alarm älter als 6 h - kein Alarm geöffnet:"
                              " 01.12.2026 10:00 bis 01.12.2026 10:00"]

    fresh = status_import(("01.12.2026 10:00:00", "Ja", "Leck Feld 3"),
                          ("02.12.2026 11:00:00", "Ja", "Leck Feld 3"), live=True)

    [alarm] = _status_alarms()
    assert (fresh.alarms, alarm.triggered_at) == (1, datetime.datetime(2026, 12, 2, 11))


def test_import_warnings_are_logged_each_time_and_mailed_once_a_day(geobase_dir, station, monkeypatch,
                                                                     sent_mails):
    future = NOW + datetime.timedelta(days=3)
    monkeypatch.setattr(mdb, "read_zip", lambda path: _tables_with_runs(future))

    imports.import_upload("Afvalzorg", "files/database_20261116_144900.zip", live=True)
    imports.import_upload("Afvalzorg", "files/database_20261116_144900.zip", live=True)

    events = list(GeobaseEvent.objects.using(DB).filter(kind=GeobaseEvent.Kind.IMPORT).order_by("id"))
    assert [(event.detail["rejected"], len(event.detail["warnings"])) for event in events] == [(1, 1), (1, 1)]
    [mail] = sent_mails
    assert mail["to"] == ["geologger-team@progeo.com"]
    assert mail["subject"] == "Geologger Afvalzorg/hol: Upload nicht wie gesendet importiert"
    assert "Zeit in der Zukunft" in mail["message"]


# -- the Ankopplung tab ---------------------------------------------------------------

def test_the_location_lists_its_ankopplung_runs_with_the_electrodes(api_client, station, tmp_path):
    imports.import_database(tmp_path / "database_20261116_144900.zip", tables=_tables())
    device = _device("mea11")
    staff = f.make_user(staff=True, perms=("module_locations_enabled", "module_measurements_enabled"),
                        accounts=[Account.objects.using(DB).get(pk=1)])
    api_client.force_authenticate(staff)

    body = api_client.get(f"/v1/location/{device.location_id}/coupling-runs/").json()

    assert body["devices"] == [{"id": device.pk, "name": "MEA_11", "points": ["11-1-1", "11-1-2", "11-2-1"]}]
    [run] = body["runs"]
    assert (run["device"], run["measured"], run["eigenpotenzial"], run["wirkpotenzial"], run["missing"]) == (
        device.pk, COUPLING.isoformat(), [200, 0, 0], [300, 0, 0], [2, 3])
    assert run["stempel"] == {"signalu": 3.7, "messspannung": 12, "referenzpunkt": 3}
    assert (body["limit"], body["unit"]) == (200, "uV")


def test_ankopplung_runs_only_for_who_may_open_the_location(api_client, station, tmp_path):
    imports.import_database(tmp_path / "database_20261116_144900.zip", tables=_tables())
    outsider = f.make_user(perms=("module_locations_enabled", "module_measurements_enabled"),
                           accounts=[f.make_account()])
    api_client.force_authenticate(outsider)

    response = api_client.get(f"/v1/location/{_device('mea11').location_id}/coupling-runs/")

    assert response.status_code == 404
