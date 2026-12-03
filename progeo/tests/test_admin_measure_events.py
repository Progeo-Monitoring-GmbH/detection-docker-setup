"""The admin pages of the measure events, the outdoor climate and the
GeobaseWEB request log: lists, search and filters load and show the rows;
the pages are read only (the detector, the review pages and the fetch tasks
write these rows - the index in "default" must stay in step)."""
import datetime

import pytest
from django.test import Client

from progeo.helper.measure_events.store import save_review, sync_index
from progeo.tests import factories as f
from progeo.v1.models import (
    GeobaseEvent,
    ProgeoMeasureEvent,
    ProgeoMeasureEventIndex,
    ProgeoMeasureEventReview,
    ProgeoMeasureEventScan,
    ProgeoOutdoorClimate,
)

pytestmark = pytest.mark.django_db

BASE = "/aadmin/progeo/"
PROJECT = 970411
ONSET = datetime.datetime(2031, 3, 14, 6, 0)


@pytest.fixture
def admin_client():
    client = Client()
    client.force_login(f.make_user(staff=True, is_superuser=True))
    return client


@pytest.fixture
def rows():
    location = f.make_location(f.make_account(), name="Klimahalle Süd", project_id=PROJECT)
    device = f.make_device(location, raw_hash=f.unique("mevent-admin"), project_id=PROJECT)
    scan = ProgeoMeasureEventScan.objects.using(f.DB).create(
        project_id=PROJECT, device=device, detector_version="test-1", status="done",
        params={"window_hours": 48}, stats={"events": 1},
    )
    event = ProgeoMeasureEvent.objects.using(f.DB).create(
        scan=scan, device=device, onset_at=ONSET, peak_at=ONSET + datetime.timedelta(hours=2), complete=True,
        sensor_orders=[3, 4], pair_indices=[2, 3], predicted="leak", detector_version="test-1",
        scores={"leak": 0.81},
    )
    sync_index(f.DB, PROJECT, [event])
    reviewer = f.make_user(username=f.unique("mevent-reviewer"), email="mevent-reviewer@progeo.com", staff=True)
    save_review(f.DB, event, reviewer, {"leak": 100}, comment="Fleck an der Wand", sensor_orders=[3])
    return {
        "scan": scan,
        "event": event,
        "review": ProgeoMeasureEventReview.objects.using(f.DB).get(event=event),
        "index": ProgeoMeasureEventIndex.objects.using(f.DB).get(project_id=PROJECT, event_id=event.pk),
        "climate": ProgeoOutdoorClimate.objects.using(f.DB).create(
            location=location, hour=ONSET, temperature=4.5, humidity=88.0, dew_point=2.7,
        ),
        "geobase": GeobaseEvent.objects.using(f.DB).create(
            site="testsite", station="st7", kind=GeobaseEvent.Kind.UPLOAD, name="mess_0314.dat",
            detail={"stored": "uploads/mess_0314.dat"},
        ),
    }


def _get(client, path, **params):
    response = client.get(BASE + path, params, secure=True)
    assert response.status_code == 200, response.content[:500]
    return response


def _listed(response):
    return set(response.context["cl"].result_list)


@pytest.mark.parametrize("model, key, params", [
    ("progeomeasureeventscan", "scan", {"q": str(PROJECT)}),
    ("progeomeasureeventscan", "scan", {"status": "done"}),
    ("progeomeasureevent", "event", {"predicted": "leak"}),
    ("progeomeasureevent", "event", {"q": str(PROJECT)}),
    ("progeomeasureeventreview", "review", {"q": "Fleck"}),
    ("progeomeasureeventindex", "index", {"q": str(PROJECT)}),
    ("progeomeasureeventindex", "index", {"q": "Klimahalle"}),
    ("progeooutdoorclimate", "climate", {"q": "Klimahalle"}),
    ("geobaseevent", "geobase", {"kind": "upload"}),
    ("geobaseevent", "geobase", {"q": "mess_0314"}),
])
def test_the_list_finds_the_row(admin_client, rows, model, key, params):
    assert rows[key] in _listed(_get(admin_client, f"{model}/", **params))


@pytest.mark.parametrize("model, key, shown", [
    ("progeomeasureeventscan", "scan", "window_hours"),
    ("progeomeasureevent", "event", "Fleck an der Wand"),  # the review inline
    ("progeomeasureeventreview", "review", "Fleck an der Wand"),
    ("progeomeasureeventindex", "index", "Klimahalle"),
    ("progeooutdoorclimate", "climate", "88"),
    ("geobaseevent", "geobase", "uploads/mess_0314.dat"),
])
def test_the_detail_page_is_read_only(admin_client, rows, model, key, shown):
    page = _get(admin_client, f"{model}/{rows[key].pk}/change/").content.decode()

    assert shown in page
    assert 'name="_save"' not in page


@pytest.mark.parametrize("model", [
    "progeomeasureeventscan", "progeomeasureevent", "progeomeasureeventreview", "progeomeasureeventindex",
    "progeooutdoorclimate", "geobaseevent",
])
def test_nothing_can_be_added(admin_client, model):
    assert admin_client.get(f"{BASE}{model}/add/", secure=True).status_code == 403


@pytest.mark.parametrize("model, key", [
    ("progeomeasureeventscan", "scan"),
    ("progeomeasureevent", "event"),
    ("progeomeasureeventreview", "review"),
    ("progeomeasureeventindex", "index"),
    ("geobaseevent", "geobase"),
])
def test_events_reviews_and_logs_cannot_be_deleted(admin_client, rows, model, key):
    assert admin_client.get(f"{BASE}{model}/{rows[key].pk}/delete/", secure=True).status_code == 403
