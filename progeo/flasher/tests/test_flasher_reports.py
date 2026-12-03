"""The installation reports, processed (progeo/flasher/reports.py,
docs/specs/lua_flasher.md 3.4): the values read from a report and its Wi-Fi
measurement, stored with it, filled for the old ones by migration 0003, and
shown in the admin (tables, chart) - a report is never refused for them."""

import copy
import importlib
from datetime import timedelta
from types import SimpleNamespace

import pytest
from django.apps import apps
from django.db import connections
from django.test import Client
from django.utils import timezone

from progeo.flasher import report_html, reports
from progeo.flasher.models import RouterRecord, RouterReport
from progeo.flasher.tests.test_flasher_routers import REPORT, SERIAL, post
from progeo.tests import factories as f

pytestmark = pytest.mark.django_db

FLASHER = "module_flasher_enabled"


def stats(**changes):
    return {"sent": 450, "lost": 2, "loss_pct": 0.44, "rtt_median_ms": 3.2, "rtt_p95_ms": 11.8,
            "rtt_max_ms": 210.0, "jitter_ms": 1.9, "rssi_median_dbm": -61, "rssi_min_dbm": -70,
            "rssi_max_dbm": -55, "link_median_mbps": 72, "rating": "good", **changes}


WIFI = {
    "version": 1,
    "started": "2026-12-03T18:40:00+01:00",
    "duration_s": 312.4,
    "ssid": "smartex7011-1",
    "frequency_mhz": 2437,
    "probe": {"method": "icmp", "interval_ms": 100, "timeout_ms": 1000},
    "summary": stats(),
    "points": [
        {"label": "Keller, Sensor 3", "start_s": 0.0, "end_s": 1.5, "summary": stats(rating="excellent")},
        {"label": "Dach", "start_s": 1.5, "end_s": 3.0, "summary": stats(rating="poor", lost=40, loss_pct=8.9)},
    ],
    "series": {
        "bucket_s": 1.0,
        "t_s": [0.0, 1.0, 2.0],
        "sent": [10, 10, 10],
        "lost": [0, 1, 0],
        "rtt_median_ms": [3.1, 4.0, None],
        "rtt_max_ms": [5.2, 210.0, None],
        "rssi_dbm": [-61, -62, None],
        "link_mbps": [72, 72, None],
    },
}


def report(**changes):
    return {**copy.deepcopy(REPORT), "wifi_measurement": copy.deepcopy(WIFI), **changes}


def wifi(**changes):
    return report(wifi_measurement={**copy.deepcopy(WIFI), **changes})


# ============================================================================== extract


def test_a_full_report_gives_every_column():
    assert reports.extract(report()) == {
        "firmware": "RUT9M_R_00.07.24.8",
        "mobile_operator": "Telekom", "mobile_technology": "LTE", "mobile_band": "B20",
        "mobile_rsrp": -98.0, "mobile_sinr": 9.0, "mobile_quality": "good",
        "wifi_rating": "good", "wifi_rssi_median_dbm": -61.0, "wifi_rssi_min_dbm": -70.0,
        "wifi_rtt_median_ms": 3.2, "wifi_rtt_p95_ms": 11.8, "wifi_loss_pct": 0.44, "wifi_duration_s": 312.4,
        "wifi_points": 2, "wifi_problem": None,
    }


def test_a_report_without_a_wifi_measurement_leaves_the_wifi_columns_empty():
    columns = reports.extract(copy.deepcopy(REPORT))
    assert columns["mobile_quality"] == "good"
    assert columns["firmware"] == "RUT9M_R_00.07.24.8"
    assert {key: value for key, value in columns.items() if key.startswith("wifi_")} == dict.fromkeys(
        [key for key in reports.COLUMNS if key.startswith("wifi_")])


@pytest.mark.parametrize("data", [None, [], "kaputt", {}, {"modems": "keine"}, {"modems": [None, 4, {}]}])
def test_anything_extracts_without_an_error(data):
    columns = reports.extract(data)
    assert set(columns) == set(reports.COLUMNS)
    assert columns["mobile_quality"] is None


@pytest.mark.parametrize(("measurement", "problem"), [
    ("kaputt", "wifi_measurement: kein JSON-Objekt"),
    ([1, 2], "wifi_measurement: kein JSON-Objekt"),
    ({"version": 1}, "summary: fehlt"),
    ({**WIFI, "summary": [1]}, "summary: kein JSON-Objekt"),
    ({**WIFI, "version": 7}, "version: unbekannt"),
    ({**WIFI, "summary": stats(rating="super")}, "summary.rating: unbekannt"),
    ({**WIFI, "summary": stats(rtt_p95_ms="schnell")}, "summary.rtt_p95_ms: keine Zahl"),
    ({**WIFI, "points": "Keller"}, "points: keine Liste"),
    ({**WIFI, "points": ["Keller"]}, "points[0]: kein JSON-Objekt"),
    ({**WIFI, "series": {**WIFI["series"], "lost": [0]}}, "series: Reihen unterschiedlich lang"),
    ({**WIFI, "series": {**WIFI["series"], "rssi_dbm": [-61, "x", None]}}, "series.rssi_dbm: Werte, die keine Zahl sind"),
    ({**WIFI, "series": "viele"}, "series: kein JSON-Objekt"),
])
def test_a_malformed_wifi_measurement_is_noted_not_refused(measurement, problem):
    columns = reports.extract(report(wifi_measurement=measurement))
    assert problem in columns["wifi_problem"]
    assert columns["mobile_quality"] == "good"  # the rest of the report still counts


def test_what_can_be_read_of_a_malformed_measurement_is_kept():
    columns = reports.extract(wifi(summary=stats(rtt_p95_ms="schnell", rating="super"), points="Keller"))
    assert columns["wifi_rtt_p95_ms"] is None and columns["wifi_rating"] is None
    assert columns["wifi_rssi_median_dbm"] == -61.0
    assert columns["wifi_points"] is None


def test_nulls_stay_empty():
    nulls = dict.fromkeys(reports.STATS_NUMBERS[3:]) | {"sent": 0, "lost": 0, "loss_pct": 0, "rating": "none"}
    columns = reports.extract(wifi(summary=nulls, frequency_mhz=None, points=[], duration_s=None))
    assert columns["wifi_rating"] == "none"
    assert columns["wifi_rssi_median_dbm"] is None and columns["wifi_rtt_p95_ms"] is None
    assert (columns["wifi_loss_pct"], columns["wifi_points"], columns["wifi_duration_s"]) == (0.0, 0, None)
    assert columns["wifi_problem"] is None


def test_the_loss_is_computed_when_it_is_missing():
    summary = stats()
    del summary["loss_pct"]
    assert reports.extract(wifi(summary=summary))["wifi_loss_pct"] == 0.44


def test_the_best_modem_counts_and_the_first_of_equals():
    modems = [{"operator": None, "quality": None}, {"operator": "o2", "quality": "fair", "rsrp": -110},
              {"operator": "Telekom", "quality": "excellent", "rsrp": -85, "sinr": "17"},
              {"operator": "Vodafone", "quality": "excellent", "rsrp": -80}]
    columns = reports.extract(report(modems=modems))
    assert (columns["mobile_operator"], columns["mobile_quality"], columns["mobile_rsrp"], columns["mobile_sinr"]) == (
        "Telekom", "excellent", -85.0, 17.0)


def test_texts_are_cut_to_their_column():
    columns = reports.extract(report(firmware="F" * 300, modems=[{"band": "B" * 50, "quality": "GOOD"}]))
    assert len(columns["firmware"]) == 255 and len(columns["mobile_band"]) == 32
    assert columns["mobile_quality"] == "good"


def test_the_problem_text_fits_its_column():
    points = [f"Punkt {index}" for index in range(100)]
    assert len(reports.extract(wifi(points=points))["wifi_problem"]) <= 255


# ============================================================================== store_report


@pytest.fixture
def installer(api_client):
    user = f.make_user(perms=(FLASHER,))
    api_client.force_authenticate(user=user)
    return user


def test_the_values_are_stored_with_the_report_once(api_client, installer):
    for _ in range(2):
        response = post(api_client, "reports/", report())
        assert response.status_code == 200
        assert response.json() == {"stored": True}

    stored = RouterReport.objects.using(f.DB).get()
    assert stored.data == report()  # as sent
    assert {column: getattr(stored, column) for column in reports.COLUMNS} == reports.extract(report())


def test_a_second_sending_changes_nothing(api_client, installer):
    post(api_client, "reports/", report())
    post(api_client, "reports/", wifi(summary=stats(rating="poor")))
    stored = RouterReport.objects.using(f.DB).get()
    assert stored.wifi_rating == "good"
    assert stored.data["wifi_measurement"]["summary"]["rating"] == "good"


@pytest.mark.parametrize("measurement", ["kaputt", {"version": 1, "summary": [1], "series": {"t_s": "x"}}, None])
def test_a_malformed_measurement_never_fails_the_report(api_client, installer, measurement):
    response = post(api_client, "reports/", report(wifi_measurement=measurement))
    assert response.status_code == 200
    stored = RouterReport.objects.using(f.DB).get()
    assert stored.data["wifi_measurement"] == measurement
    assert stored.mobile_quality == "good"
    assert (stored.wifi_problem is None) == (measurement is None)


def test_the_size_limit_still_applies(api_client, installer, monkeypatch):
    from progeo.flasher import routers

    monkeypatch.setattr(routers, "MAX_REPORT_BYTES", 1000)
    response = post(api_client, "reports/", report())
    assert response.status_code == 400
    assert not RouterReport.objects.using(f.DB).exists()


# ============================================================================== migration 0003


def test_the_migration_fills_the_reports_stored_before():
    router = RouterRecord.objects.using(f.DB).create(serial=SERIAL)
    old = RouterReport.objects.using(f.DB).create(router=router, created=timezone.now(), created_text="t",
                                                  data=report())
    broken = RouterReport.objects.using(f.DB).create(router=router, created=timezone.now() - timedelta(days=1),
                                                     created_text="u", data={"wifi_measurement": 5})
    assert old.wifi_rating is None

    migration = importlib.import_module("progeo.flasher.migrations.0003_report_values")
    migration.backfill(apps, SimpleNamespace(connection=connections[f.DB]))

    old.refresh_from_db(using=f.DB)
    broken.refresh_from_db(using=f.DB)
    assert {column: getattr(old, column) for column in reports.COLUMNS} == reports.extract(report())
    assert broken.wifi_problem == "wifi_measurement: kein JSON-Objekt"
    assert old.data == report()


# ============================================================================== admin


EVIL = '<script>alert("x")</script>'


@pytest.fixture
def stored():
    router = RouterRecord.objects.using(f.DB).create(serial=SERIAL, model="RUT901")
    data = wifi(points=[{"label": EVIL, "start_s": 0, "end_s": 2, "summary": stats()}], ssid=EVIL)
    data["note"] = EVIL
    data["modems"][0]["operator"] = EVIL
    return RouterReport.objects.using(f.DB).create(router=router, created=timezone.now(), created_text="t", data=data,
                                                   **reports.extract(data))


@pytest.fixture
def admin_client():
    client = Client()
    client.force_login(f.make_user(staff=True, is_superuser=True))
    return client


@pytest.mark.parametrize("query", ["", "?mobile_quality__exact=good", "?wifi_rating__exact=good",
                                   "?wifi_rating__isnull=True", "?o=3", "?o=-6", "?o=8"])
def test_the_list_shows_filters_and_sorts(admin_client, stored, query):
    page = admin_client.get(f"/aadmin/flasher/routerreport/{query}", secure=True)
    assert page.status_code == 200
    text = page.content.decode()
    assert ("−61 dBm" in text) == ("isnull" not in query)


def test_the_detail_page_shows_tables_and_the_chart_escaped(admin_client, stored):
    page = admin_client.get(f"/aadmin/flasher/routerreport/{stored.pk}/change/", secure=True)
    assert page.status_code == 200
    text = page.content.decode()
    assert '<svg class="wm-chart"' in text
    assert 'class="wm-rtt"' in text and 'class="wm-loss"' in text and 'class="wm-rssi"' in text
    assert "Messpunkte" in text and "Bericht wie gesendet" in text
    assert EVIL not in text
    assert "&lt;script&gt;" in text


def test_the_router_page_lists_the_ratings(admin_client, stored):
    page = admin_client.get(f"/aadmin/flasher/routerrecord/{stored.router_id}/change/", secure=True)
    assert page.status_code == 200
    assert "RSSI Median" in page.content.decode()


def test_a_report_without_measurement_shows_its_page(admin_client, stored):
    RouterReport.objects.using(f.DB).filter(pk=stored.pk).update(data={"modems": "kaputt", "steps_done": 3})
    page = admin_client.get(f"/aadmin/flasher/routerreport/{stored.pk}/change/", secure=True)
    assert page.status_code == 200
    assert "keine WLAN-Messung im Bericht" in page.content.decode()


# ============================================================================== chart


def test_the_chart_of_a_long_measurement_stays_small():
    n = 3600
    series = {"bucket_s": 2.0, "t_s": [index * 2.0 for index in range(n)], "sent": [20] * n,
              "lost": [int(index % 50 == 0) for index in range(n)], "rtt_median_ms": [3.0 + index % 7 for index in range(n)],
              "rtt_max_ms": [40.0] * n, "rssi_dbm": [-60 - index % 9 for index in range(n)], "link_mbps": [72] * n}
    svg = str(report_html.wifi_chart(wifi(series=series, duration_s=7200.0)))
    assert svg.count('class="wm-hit"') == 600
    assert len(svg) < 600_000


def test_no_chart_without_series():
    assert report_html.wifi_chart(wifi(series=None)) == ""
    assert report_html.wifi_chart(copy.deepcopy(REPORT)) == ""
    # A single value and gaps draw, too.
    one = {"bucket_s": 1, "t_s": [0], "sent": [10], "lost": [10], "rtt_median_ms": [None], "rtt_max_ms": [None],
           "rssi_dbm": [None], "link_mbps": [None]}
    assert "<svg" in str(report_html.wifi_chart(wifi(series=one, points=[])))
