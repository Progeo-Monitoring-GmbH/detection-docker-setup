"""The LUA Flasher answers its texts ("reason") in the language of the app or
the portal (Accept-Language): German or English, German without a header."""

import pytest

from progeo.flasher.common import ENGLISH, GERMAN, FlasherError, language, t
from progeo.tests import factories as f

FLASHER = "module_flasher_enabled"
SERIAL = "6009511745"


class _Request:
    def __init__(self, header=None):
        self.headers = {} if header is None else {"Accept-Language": header}


@pytest.mark.parametrize(("header", "expected"), [
    (None, GERMAN),
    ("", GERMAN),
    ("*", GERMAN),
    ("de", GERMAN),
    ("de-DE,de;q=0.9,en;q=0.8", GERMAN),
    ("en", ENGLISH),
    ("en-US,en;q=0.9", ENGLISH),
    ("en;q=0.5, de;q=0.9", GERMAN),
    ("nl, de;q=0.8", GERMAN),
    ("nl", ENGLISH),
    ("fr-FR, nl;q=0.5", ENGLISH),
    ("de;q=0, en", ENGLISH),
    ("de;q=x, en", ENGLISH),
])
def test_language_from_the_header(header, expected):
    assert language(_Request(header)) == expected


def test_language_without_a_request_is_german():
    assert language(None) == GERMAN


def test_an_error_keeps_both_texts_and_logs_german():
    error = FlasherError(400, t("Nichts ausgewählt.", "Nothing selected."), field="x")
    assert str(error) == "Nichts ausgewählt."
    assert error.body() == {"reason": "Nichts ausgewählt.", "field": "x"}
    assert error.body(ENGLISH) == {"reason": "Nothing selected.", "field": "x"}
    assert FlasherError(400, "plain").body(ENGLISH) == {"reason": "plain"}


@pytest.mark.django_db
class TestAnswers:
    @pytest.fixture
    def installer(self, api_client):
        user = f.make_user(perms=(FLASHER,))
        api_client.force_authenticate(user=user)
        return user

    def test_a_bad_request_in_english(self, api_client, installer):
        response = api_client.post(f"/v1/flasher/routers/{SERIAL}/", {"model": 5}, format="json",
                                   HTTP_ACCEPT_LANGUAGE="en-US,en;q=0.9")
        assert response.status_code == 400
        assert response.json() == {"reason": "model: text expected."}

    def test_a_bad_request_in_german(self, api_client, installer):
        response = api_client.post(f"/v1/flasher/routers/{SERIAL}/", {"model": 5}, format="json",
                                   HTTP_ACCEPT_LANGUAGE="de")
        assert response.json() == {"reason": "model: Text erwartet."}

    def test_not_found_and_invalid_json_in_english(self, api_client, installer):
        response = api_client.get(f"/v1/flasher/routers/{SERIAL}/", HTTP_ACCEPT_LANGUAGE="en")
        assert (response.status_code, response.json()) == (404, {"reason": "Unknown router."})
        response = api_client.post(f"/v1/flasher/routers/{SERIAL}/", "{no json", content_type="application/json",
                                   HTTP_ACCEPT_LANGUAGE="en")
        assert (response.status_code, response.json()) == (400, {"reason": "Invalid JSON."})

    def test_the_missing_permission_in_english(self, api_client):
        api_client.force_authenticate(user=f.make_user())
        response = api_client.get("/v1/flasher/profiles/", HTTP_ACCEPT_LANGUAGE="en")
        assert response.status_code == 403
        assert response.json() == {"reason": "No permission for the LUA Flasher.",
                                   "missing_permissions": [FLASHER]}

    def test_logged_out_in_english(self, api_client):
        response = api_client.get("/v1/flasher/assigned/", HTTP_ACCEPT_LANGUAGE="en")
        assert response.status_code == 401
        assert response.json()["reason"] == "Please log in."

    def test_staff_only_in_english(self, api_client, installer):
        response = api_client.get("/v1/flasher/assignments/", HTTP_ACCEPT_LANGUAGE="en")
        assert (response.status_code, response.json()) == (403, {"reason": "Staff only."})

    def test_a_list_of_unknown_routers_in_english(self, api_client):
        staff = f.make_user(staff=True)
        api_client.force_authenticate(user=staff)
        response = api_client.post("/v1/flasher/assignments/", {"user": staff.id, "routers": ["7001", "7002"]},
                                   format="json", HTTP_ACCEPT_LANGUAGE="en")
        assert (response.status_code, response.json()) == (404, {"reason": "Unknown router: 7001, 7002."})
