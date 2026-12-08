"""The `airtable` flag of module-permissions: the frontend hides its Airtable
buttons and panels on a server without AIRTABLE_API_KEY / AIRTABLE_BASE_ID
(helper/airtable.configured)."""
import pytest
from rest_framework.test import APIClient

from progeo.helper import airtable
from progeo.tests import factories as f

PERMISSIONS_URL = "/api/auth-support/module-permissions/"


def _flag(user, query=""):
    client = APIClient()
    client.force_authenticate(user=user)
    return client.get(f"{PERMISSIONS_URL}{query}").json()["airtable"]


@pytest.mark.parametrize("api_key, base_id, expected", [
    ("pat-key", "appBase", True),
    ("", "appBase", False),
    ("pat-key", "", False),
    ("~~~~~~~~", "~~~~~~~~", False),
    ("pat-key", "~~~~~~~~", False),
])
def test_configured(settings, api_key, base_id, expected):
    settings.AIRTABLE_API_KEY, settings.AIRTABLE_BASE_ID = api_key, base_id
    assert airtable.configured() is expected


def test_permissions_carry_the_airtable_flag(settings):
    staff = f.make_user(staff=True)
    superuser = f.make_user(is_superuser=True)

    settings.AIRTABLE_API_KEY, settings.AIRTABLE_BASE_ID = "pat-key", "appBase"
    assert _flag(staff) is True
    assert _flag(superuser, "?as_user=1") is True

    settings.AIRTABLE_API_KEY = ""
    assert _flag(staff) is False
    assert _flag(superuser) is False
