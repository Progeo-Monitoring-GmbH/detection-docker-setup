"""Measurements a display measuring module uploads itself
(werk/module_uploads.py): its own token, idempotent by its ID, always a 2xx
once token, module and ID fit - the module would otherwise retry forever."""

import datetime
import logging

import pytest

from progeo.tests import factories as f
from progeo.werk import module_uploads
from progeo.werk.common import iso
from progeo.werk.models import MeasuringModule, ModuleFlash, ModuleMeasurement, ModuleUploadToken
from progeo.werk.module_configs import hash_token
from progeo.werk.module_views import ModuleUploadThrottle

pytestmark = pytest.mark.django_db

TOKEN = "modul-token-567bd8-abcdefghijkl"
URL = "/v1/werk/messmodule/567BD8/messungen"


@pytest.fixture(autouse=True)
def no_rate_limit(monkeypatch):
    monkeypatch.setattr(ModuleUploadThrottle, "allow_request", lambda self, request, view: True)


@pytest.fixture
def module():
    device = MeasuringModule.objects.using(f.DB).create(device_id="567BD8", hardware="ESP32S3_LCD349_Rx")
    flash = ModuleFlash.objects.using(f.DB).create(device=device, template_name="Werk", template_version=1,
                                                   bundle="lcd349-rx-2.3.0", firmware="2.3.0", ok=True)
    ModuleUploadToken.objects.using(f.DB).create(device=device, token_hash=hash_token(TOKEN), flash=flash)
    return device


def body(**changes):
    return {"id": "567BD8-000042", "dev": "567BD8", "fw": "2.3.0", "ts": "2026-12-17T11:07:54Z", "src": "web",
            "r": 56276, "rs": "ok", "rb": "22k", "u": 921, "vb": 4142, "pass": True, **changes}


def upload(client, data, token=TOKEN, url=URL, **headers):
    if token is not None:
        headers["HTTP_AUTHORIZATION"] = f"Bearer {token}"
    return client.post(url, data, format="json", **headers)


def test_a_measurement_is_stored_with_its_values(api_client, module):
    response = upload(api_client, body())

    assert response.status_code == 201, response.content
    assert response.json() == {"stored": True, "new": True, "id": "567BD8-000042"}
    row = ModuleMeasurement.objects.using(f.DB).get()
    assert (row.r_ohm, row.r_status, row.r_range, row.u_mv, row.battery_mv, row.passed, row.source) == \
        (56276, "ok", "22k", 921, 4142, True, "web")
    assert iso(row.measured_at) == "2026-12-17T11:07:54Z"
    assert row.payload == body()
    module.refresh_from_db()
    assert (module.firmware, module.battery_mv) == ("2.3.0", 4142)
    assert ModuleUploadToken.objects.using(f.DB).get().last_used_at is not None


def test_a_repeat_is_stored_once(api_client, module):
    upload(api_client, body())

    response = upload(api_client, body())

    assert response.status_code == 200
    assert response.json()["new"] is False
    assert ModuleMeasurement.objects.using(f.DB).count() == 1


def test_a_repeat_with_another_body_keeps_the_first_and_still_answers_2xx(api_client, module, caplog):
    caplog.set_level(logging.INFO)
    upload(api_client, body())

    response = upload(api_client, body(r=99999))

    assert response.status_code == 200
    assert ModuleMeasurement.objects.using(f.DB).get().r_ohm == 56276
    assert "567BD8-000042" in caplog.text and "99999" not in caplog.text


def test_values_that_do_not_fit_are_left_empty_not_refused(api_client, module):
    response = upload(api_client, body(ts=None, r=None, rs="offen", rb="?", u="x", vb=-5, src=7))

    assert response.status_code == 201, response.content
    row = ModuleMeasurement.objects.using(f.DB).get()
    assert (row.measured_at, row.r_ohm, row.r_status, row.r_range, row.u_mv, row.battery_mv, row.source) == \
        (None, None, "offen", "", None, None, "")


@pytest.mark.parametrize("token, status, code", [
    (None, 401, "token_fehlt"),
    ("falsch", 401, "token_ungueltig"),
])
def test_without_the_modules_token_nothing_is_stored(api_client, module, token, status, code):
    response = upload(api_client, body(), token=token)

    assert response.status_code == status
    assert response.json()["fehler"] == code
    assert not ModuleMeasurement.objects.using(f.DB).exists()


def test_a_revoked_token_is_refused(api_client, module):
    ModuleUploadToken.objects.using(f.DB).update(revoked_at=datetime.datetime.now(datetime.UTC))

    assert upload(api_client, body()).status_code == 401


def test_a_token_works_only_for_its_own_module(api_client, module):
    MeasuringModule.objects.using(f.DB).create(device_id="A1B2C3")

    response = upload(api_client, body(id="A1B2C3-000001", dev="A1B2C3"), url="/v1/werk/messmodule/A1B2C3/messungen")

    assert response.status_code == 403
    assert response.json()["fehler"] == "token_falsches_modul"


@pytest.mark.parametrize("changes, field", [
    ({"dev": "A1B2C3"}, "dev"),
    ({"id": "A1B2C3-000001"}, "id"),
    ({"id": "567BD8"}, "id"),
])
def test_an_id_or_module_that_does_not_fit_is_refused(api_client, module, changes, field):
    response = upload(api_client, body(**changes))

    assert response.status_code == 422
    assert response.json()["feld"] == field


def test_a_login_cookie_or_jwt_is_no_module_token(api_client, module):
    api_client.force_authenticate(user=f.make_user(staff=True))

    assert upload(api_client, body(), token=None).status_code == 401


def test_the_modules_page_may_post_cross_origin(client, module):
    """The phone at the module's own page (http://192.168.4.1) uploads with its mobile data."""
    preflight = client.options(URL, HTTP_ORIGIN=module_uploads.MODULE_PAGE_ORIGIN,
                               HTTP_ACCESS_CONTROL_REQUEST_METHOD="POST",
                               HTTP_ACCESS_CONTROL_REQUEST_HEADERS="authorization,content-type")

    assert preflight.status_code == 200
    assert preflight["Access-Control-Allow-Origin"] == module_uploads.MODULE_PAGE_ORIGIN
    assert "authorization" in preflight["Access-Control-Allow-Headers"].lower()
    response = client.post(URL, body(), content_type="application/json", HTTP_ORIGIN=module_uploads.MODULE_PAGE_ORIGIN,
                           HTTP_AUTHORIZATION=f"Bearer {TOKEN}")
    assert response.status_code == 201
    assert response["Access-Control-Allow-Origin"] == module_uploads.MODULE_PAGE_ORIGIN


def test_the_modules_page_gets_no_cors_elsewhere(client):
    response = client.options("/v1/werk/messmodule/", HTTP_ORIGIN=module_uploads.MODULE_PAGE_ORIGIN,
                              HTTP_ACCESS_CONTROL_REQUEST_METHOD="GET")

    assert "Access-Control-Allow-Origin" not in response


def test_the_staff_history_shows_the_uploads(api_client, module):
    upload(api_client, body())
    api_client.force_authenticate(user=f.make_user(staff=True))

    response = api_client.get("/v1/werk/messmodule/567BD8/verlauf/")

    assert response.status_code == 200, response.content
    history = response.json()
    assert [row["id"] for row in history["uploads"]] == ["567BD8-000042"]
    assert history["uploads_gesamt"] == 1
    assert history["flashes"][0]["ok"] is True
    assert len(history["tokens"]) == 1
