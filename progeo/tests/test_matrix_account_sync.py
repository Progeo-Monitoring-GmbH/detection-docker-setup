"""The chat account follows its portal user (helper/matrix_accounts.py):
deleting / deactivating / reactivating a portal user calls MAS's admin API."""
import json

import pytest
import requests
from django.core.cache import cache

from progeo.helper import matrix_accounts
from progeo.tests import factories as f
from progeo.v1.models import UserProfile

ADMIN = "http://progeo-mas:8081/api/admin/v1/users"


class FakeResponse:
    def __init__(self, status_code=200, data=None):
        self.status_code = status_code
        self.text = json.dumps(data) if data is not None else ""
        self._data = data

    @property
    def ok(self):
        return self.status_code < 400

    def json(self):
        return self._data


@pytest.fixture
def mas(monkeypatch, settings):
    """A fake MAS: `mas.users` maps username -> deactivated (bool),
    `mas.links` the portal user's pk -> username (link to the login)."""
    settings.MATRIX_MAS_ADMIN_SECRET = "admin-secret"

    class Mas:
        calls = []
        users = {}
        links = {}

        @classmethod
        def add(cls, user, deactivated=False, name=None):
            """The chat account of a portal user, created at the first login."""
            cls.links[str(user.pk)] = name or user.username
            cls.users[name or user.username] = deactivated

    def _request(method, url, timeout=None, **kwargs):
        Mas.calls.append((method, url, kwargs.get("json")))
        if url.endswith("/oauth2/token"):
            assert kwargs["auth"] == (matrix_accounts.PORTAL_ADMIN_CLIENT_ID, "admin-secret")
            assert kwargs["data"] == {"grant_type": "client_credentials", "scope": "urn:mas:admin"}
            return FakeResponse(200, {"access_token": "admin-token"})
        assert kwargs["headers"] == {"Authorization": "Bearer admin-token"}
        if url.endswith("/upstream-oauth-links"):
            assert kwargs["params"]["filter[provider]"] == matrix_accounts.MAS_PROVIDER_ID
            name = Mas.links.get(kwargs["params"]["filter[subject]"])
            return FakeResponse(200, {"data": [{"id": "LINK", "attributes": {"user_id": f"ID-{name}"}}] if name else []})
        if method == "GET" and url.startswith(f"{ADMIN}/ID-"):
            name = url.rsplit("/ID-", 1)[1]
            return FakeResponse(200, {"data": {"type": "user", "id": f"ID-{name}", "attributes": {
                "username": name, "deactivated_at": "2026-11-01T00:00:00Z" if Mas.users[name] else None}}})
        return FakeResponse(200, {"data": {}})

    monkeypatch.setattr(requests, "request", _request)
    Mas.calls = []
    Mas.users = {}
    Mas.links = {}
    return Mas


def _actions(mas):
    return [(url.removeprefix(ADMIN), body) for method, url, body in mas.calls if method == "POST" and ADMIN in url]


def test_deactivating_the_portal_user_deactivates_the_chat_account(mas, django_capture_on_commit_callbacks):
    user = f.make_user()
    UserProfile.objects.using(f.DB).create(user_id=user.pk, mobile="+491", matrix_connected_at="2026-11-01T10:00:00Z")
    mas.add(user)

    with django_capture_on_commit_callbacks(execute=True):
        user.is_active = False
        user.save(using=f.DB)

    assert _actions(mas) == [(f"/ID-{user.username}/deactivate", {"skip_erase": True})]
    # Comes the user back, Mein Konto shows the codes again.
    assert UserProfile.objects.using(f.DB).get(user_id=user.pk).matrix_connected_at is None


def test_reactivating_reactivates(mas, django_capture_on_commit_callbacks):
    user = f.make_user(is_active=False)
    mas.add(user, deactivated=True)

    with django_capture_on_commit_callbacks(execute=True):
        user.is_active = True
        user.save(using=f.DB)

    assert _actions(mas) == [(f"/ID-{user.username}/reactivate", None)]


def test_deleting_the_portal_user_erases_the_chat_account(mas, django_capture_on_commit_callbacks):
    user = f.make_user()
    name = user.username
    mas.add(user)

    with django_capture_on_commit_callbacks(execute=True):
        user.delete(using=f.DB)

    assert _actions(mas) == [(f"/ID-{name}/deactivate", {"skip_erase": False})]


def test_other_saves_and_users_without_chat_do_nothing(mas, django_capture_on_commit_callbacks):
    user = f.make_user()
    with django_capture_on_commit_callbacks(execute=True):
        user.first_name = "Kai"
        user.save(using=f.DB)
        user.save(using=f.DB, update_fields=["last_login"])
    assert mas.calls == []

    # Never used the chat: looked up, nothing to deactivate.
    with django_capture_on_commit_callbacks(execute=True):
        user.is_active = False
        user.save(using=f.DB)
    assert _actions(mas) == []
    assert any(url.endswith("/upstream-oauth-links") for _method, url, _body in mas.calls)


def test_already_deactivated_is_left_alone(mas):
    user, nobody = f.make_user(), f.make_user()
    mas.add(user, deactivated=True)

    assert matrix_accounts.set_account_state(user.pk, "deactivate") == "unchanged"
    assert matrix_accounts.set_account_state(nobody.pk, "erase") == "missing"
    assert _actions(mas) == []


def test_a_renamed_user_keeps_their_account(mas, django_capture_on_commit_callbacks):
    user = f.make_user(is_active=False)
    old = user.username
    mas.add(user, deactivated=True)

    with django_capture_on_commit_callbacks(execute=True):
        user.username = f"{old}.renamed"
        user.is_active = True
        user.save(using=f.DB)

    assert _actions(mas) == [(f"/ID-{old}/reactivate", None)]


def test_a_reused_name_never_reaches_the_other_users_account(mas, django_capture_on_commit_callbacks):
    """`renamed` still has the chat account of their old username; a new
    portal user with that username is deleted without ever using the chat."""
    renamed = f.make_user()
    old = renamed.username
    mas.add(renamed)
    renamed.username = f"{old}.renamed"
    renamed.save(using=f.DB)
    newcomer = f.make_user(username=old)

    with django_capture_on_commit_callbacks(execute=True):
        newcomer.delete(using=f.DB)

    assert _actions(mas) == []


@pytest.fixture
def own_cache(settings):
    settings.CACHES = {"default": {"BACKEND": "django.core.cache.backends.locmem.LocMemCache",
                                   "LOCATION": "matrix-account-sync"}}
    cache.clear()
    yield
    cache.clear()


def _connect(user):
    UserProfile.objects.using(f.DB).create(user_id=user.pk, mobile="+491", matrix_connected_at="2026-11-01T10:00:00Z")


def test_matrix_id_is_the_linked_account(mas, own_cache):
    user = f.make_user()
    # Not signed in yet: the name the account will get, MAS isn't asked.
    assert matrix_accounts.matrix_user_id(user) == f"@{user.username}:matrix.progeo.com"
    assert mas.calls == []

    _connect(user)
    mas.add(user, name="old.name")
    assert matrix_accounts.matrix_user_id(user) == "@old.name:matrix.progeo.com"
    asked = len(mas.calls)
    assert matrix_accounts.matrix_user_id(user) == "@old.name:matrix.progeo.com"
    assert len(mas.calls) == asked  # cached

    # The link was removed, the next login created a new account.
    mas.add(user)
    matrix_accounts._forget_linked_localpart(user.pk)
    assert matrix_accounts.matrix_user_id(user) == f"@{user.username}:matrix.progeo.com"


def test_matrix_id_without_an_answer_of_mas(monkeypatch, settings, own_cache):
    settings.MATRIX_MAS_ADMIN_SECRET = "admin-secret"
    user = f.make_user()
    _connect(user)

    def _down(*args, timeout=None, **kwargs):
        assert timeout == 3  # a page waits for it
        raise requests.ConnectionError("down")

    monkeypatch.setattr(requests, "request", _down)

    assert matrix_accounts.matrix_user_id(user) == f"@{user.username}:matrix.progeo.com"


def test_without_admin_secret_nothing_is_sent(monkeypatch, django_capture_on_commit_callbacks):
    monkeypatch.setattr(requests, "request", lambda *a, **k: pytest.fail("no MAS call without the admin secret"))
    user = f.make_user()

    with django_capture_on_commit_callbacks(execute=True):
        user.is_active = False
        user.save(using=f.DB)
        user.delete(using=f.DB)


def test_mas_errors_are_reported(monkeypatch, settings):
    settings.MATRIX_MAS_ADMIN_SECRET = "admin-secret"
    monkeypatch.setattr(requests, "request", lambda *a, **k: FakeResponse(401, {"error": "invalid_client"}))

    with pytest.raises(matrix_accounts.MatrixAdminError, match="admin token"):
        matrix_accounts.set_account_state(1, "deactivate")
