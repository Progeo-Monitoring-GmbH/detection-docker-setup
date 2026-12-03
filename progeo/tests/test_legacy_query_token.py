"""POST /v1/device/sample/query/ takes the transfer token in the request body
(field "token", form or JSON) or as "Authorization: Token" - not in the URL,
whose query string lands in access logs. ?token= still counts, logged, while
settings.LEGACY_QUERY_URL_TOKEN is on (BodyTransferTokenAuthentication)."""

import logging
from datetime import timedelta

import pytest
from django.test import override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from progeo.tests import factories as f
from progeo.tests.test_device_legacy_query import LEGACY_SAMPLE_Y
from progeo.v1.models import Account, LimitedToken, ProgeoMeasurement

URL = "/v1/device/sample/query/"


@pytest.fixture
def client():
    return APIClient()


@pytest.fixture
def token():
    return LimitedToken.objects.using(f.DB).create(
        raw_hash=f.unique("query-tok"), raw_data={}, account_id=Account.objects.using(f.DB).get(pk=1).pk,
        valid_until=timezone.now() - timedelta(days=400),  # a legacy token: never maintained
    )


def _stored():
    return ProgeoMeasurement.objects.using(f.DB).count()


def _used(token):
    token.refresh_from_db()
    return token.check_counter


@pytest.mark.parametrize("fmt", [None, "multipart", "json"])
def test_the_token_in_the_body(client, token, fmt):
    before = _stored()

    response = client.post(URL, {"Y": LEGACY_SAMPLE_Y, "token": token.raw_hash}, format=fmt)

    assert response.status_code == 200, response.content
    assert _stored() == before + 1
    assert _used(token) == 1
    # The answer echoes the request - never the token.
    assert token.raw_hash not in response.content.decode()
    assert response.json()["data"]["Y"] == LEGACY_SAMPLE_Y


def test_the_request_of_the_legacy_php_server(client, token):
    # legacyPro/curl_post_3.php: CURLOPT_POSTFIELDS as a string - urlencoded "Y=...&token=...".
    before = _stored()

    response = client.post(URL, data=f"Y={LEGACY_SAMPLE_Y}&token={token.raw_hash}",
                           content_type="application/x-www-form-urlencoded")

    assert response.status_code == 200, response.content
    assert _stored() == before + 1
    assert _used(token) == 1


def test_the_token_in_the_header(client, token):
    response = client.post(URL, {"Y": LEGACY_SAMPLE_Y}, HTTP_AUTHORIZATION=f"Token {token.raw_hash}")

    assert response.status_code == 200, response.content
    assert _used(token) == 1


def test_the_token_in_the_url_still_counts_and_is_logged(client, token, caplog):
    with caplog.at_level(logging.WARNING, logger="progeo.authentication"):
        response = client.post(f"{URL}?token={token.raw_hash}", {"Y": LEGACY_SAMPLE_Y})

    assert response.status_code == 200, response.content
    assert _used(token) == 1
    [line] = [record.getMessage() for record in caplog.records if "[transfer]" in record.getMessage()]
    assert f"token {token.pk} came in the URL" in line
    assert token.raw_hash not in line


@override_settings(LEGACY_QUERY_URL_TOKEN=False)
def test_switched_off_the_url_token_is_refused_with_what_to_do(client, token):
    before = _stored()

    response = client.post(f"{URL}?token={token.raw_hash}", {"Y": LEGACY_SAMPLE_Y})

    assert response.status_code == 401, response.content
    assert "body" in response.json()["detail"]
    assert _stored() == before
    assert _used(token) == 0
    # The body keeps working.
    assert client.post(URL, {"Y": LEGACY_SAMPLE_Y, "token": token.raw_hash}).status_code == 200


def test_two_different_tokens_are_refused(client, token):
    response = client.post(f"{URL}?token=another-one", {"Y": LEGACY_SAMPLE_Y, "token": token.raw_hash})

    assert response.status_code == 401, response.content
    assert _used(token) == 0


def test_the_same_token_in_body_and_url_counts_once(client, token):
    response = client.post(f"{URL}?token={token.raw_hash}", {"Y": LEGACY_SAMPLE_Y, "token": token.raw_hash})

    assert response.status_code == 200, response.content
    assert _used(token) == 1


@pytest.mark.parametrize("body", [
    {"Y": LEGACY_SAMPLE_Y},
    {"Y": LEGACY_SAMPLE_Y, "token": ""},
    {"Y": LEGACY_SAMPLE_Y, "token": "not-a-token"},
])
def test_without_a_valid_token_nothing_is_stored(client, body):
    before = _stored()

    response = client.post(URL, body)

    assert response.status_code in (401, 403), response.content
    assert _stored() == before


def test_a_disabled_token_in_the_body_is_refused(client, token):
    token.disabled = True
    token.save(using=f.DB)

    response = client.post(URL, {"Y": LEGACY_SAMPLE_Y, "token": token.raw_hash})

    assert response.status_code == 401, response.content


def test_the_body_token_counts_on_this_route_only(client, token):
    # The other ingest routes keep their header / ?token= (their senders are forwarders).
    response = client.post("/v1/device/sample/debug/", {"x": 1, "token": token.raw_hash})

    assert response.status_code in (401, 403), response.content
