"""The measuring modules on site (werk/module_access.py, werk/live.py): the
QR code per module that logs its user in and reserves the module, who holds
which module, and the live news of /manusensor/ (/ws/manusensor/)."""

import datetime

import pytest
from asgiref.sync import async_to_sync, sync_to_async
from django.utils import timezone

from progeo.helper.login_links import hash_token
from progeo.tests import factories as f
from progeo.werk import manusensor, module_access
from progeo.werk.manusensor_views import ModuleLoginThrottle
from progeo.werk.models import FactorySensor, ModuleLoginCode, ModuleReservation

pytestmark = pytest.mark.django_db

PROJECT = 24031
PERMISSION = "module_manusensor_enabled"
IN_MEMORY_LAYER = {"default": {"BACKEND": "channels.layers.InMemoryChannelLayer"}}


@pytest.fixture(autouse=True)
def quiet(monkeypatch, settings):
    """No celery/Airtable, no IP limit between the tests, an in-memory channel layer."""
    monkeypatch.setattr(manusensor, "queue_airtable_push", lambda pk: None)
    monkeypatch.setattr(ModuleLoginThrottle, "allow_request", lambda self, request, view: True)
    settings.CHANNEL_LAYERS = IN_MEMORY_LAYER
    # database_sync_to_async closes "old" connections - in a test the one
    # holding the test transaction.
    monkeypatch.setattr("channels.db.close_old_connections", lambda: None)


@pytest.fixture
def site():
    account = f.make_account()
    location = f.make_location(account, name="Halle Nord", project_id=PROJECT)
    FactorySensor.objects.using(f.DB).create(project_id=PROJECT, sensor="000042", r_werk_ohm=50000)
    anna = f.make_user(perms=(PERMISSION,), accounts=[account], first_name="Anna", last_name="Beispiel")
    ben = f.make_user(perms=(PERMISSION,), accounts=[account], first_name="Ben", last_name="Muster")
    return {"account": account, "location": location, "anna": anna, "ben": ben}


def make_code(api_client, user, modul="A1B2C3"):
    api_client.force_authenticate(user=f.make_user(staff=True))
    response = api_client.post("/v1/werk/modul-codes/", {"benutzer": user.pk, "modul": modul}, format="json")
    api_client.force_authenticate(user=None)
    return response


def token_of(response):
    return response.json()["url"].split("#", 1)[1]


def reserve(api_client, user, modul="A1B2C3", aktion=None):
    api_client.force_authenticate(user=user)
    return api_client.post(f"/v1/werk/module/{modul}/reservierung/", {"aktion": aktion} if aktion else {},
                           format="json")


# -- QR codes --------------------------------------------------------------------------

def test_staff_make_a_qr_code_the_token_is_shown_once(api_client, site):
    response = make_code(api_client, site["anna"], modul="xiao-r-a1b2c3")

    assert response.status_code == 201, response.content
    data = response.json()
    assert data["modul"] == "A1B2C3"  # the advertised name, normalized
    assert data["benutzer"] == "Anna Beispiel"
    # In the fragment: never sent to the server, never in an access log.
    assert "/manusensor/qr/#" in data["url"]
    assert data["qr"].startswith("data:image/png;base64,")
    code = ModuleLoginCode.objects.using(f.DB).get(pk=data["id"])
    # Only its hash is kept.
    assert code.token_hash == hash_token(token_of(response))

    api_client.force_authenticate(user=f.make_user(staff=True))
    listed = api_client.get("/v1/werk/modul-codes/").json()
    assert [row["id"] for row in listed["codes"]] == [code.pk]
    assert "url" not in listed["codes"][0]
    assert site["anna"].pk in [row["id"] for row in listed["benutzer"]]


def test_a_new_code_revokes_the_modules_old_one(api_client, site):
    old = token_of(make_code(api_client, site["anna"]))
    new = token_of(make_code(api_client, site["ben"]))

    assert api_client.post("/v1/werk/modul-login/", {"token": old}, format="json").status_code == 400
    assert api_client.post("/v1/werk/modul-login/", {"token": new}, format="json").status_code == 200


def test_only_staff_make_codes_and_not_for_every_account(api_client, site, monkeypatch):
    api_client.force_authenticate(user=site["anna"])
    assert api_client.get("/v1/werk/modul-codes/").status_code == 403

    staff = f.make_user(staff=True)
    assert make_code(api_client, staff).json()["fehler"] == "benutzer_mitarbeiter"
    without = f.make_user(accounts=[site["account"]])
    assert make_code(api_client, without).json()["fehler"] == "benutzer_keine_berechtigung"
    monkeypatch.setattr("progeo.helper.two_factor.is_enabled", lambda user: True)
    response = make_code(api_client, site["anna"])
    assert (response.status_code, response.json()["fehler"]) == (422, "benutzer_zwei_faktor")


def test_the_qr_code_logs_in_and_reserves_the_module(api_client, site):
    token = token_of(make_code(api_client, site["anna"]))

    response = api_client.post("/v1/werk/modul-login/", {"token": token}, format="json")

    assert response.status_code == 200, response.content
    data = response.json()
    assert data["access"] and data["refresh"]
    assert data["modul"] == "A1B2C3"
    assert data["reservierung"]["eigene"] is True
    assert ModuleReservation.objects.using(f.DB).get(device_id="A1B2C3").user_id == site["anna"].pk
    # The JWT is the user's: the app's endpoints answer.
    api_client.credentials(HTTP_AUTHORIZATION=f"Bearer {data['access']}")
    assert api_client.get("/v1/werk/projekte/").status_code == 200


def test_a_revoked_or_unknown_code_does_not_log_in(api_client, site):
    response = make_code(api_client, site["anna"])
    api_client.force_authenticate(user=f.make_user(staff=True))
    assert api_client.post(f"/v1/werk/modul-codes/{response.json()['id']}/widerrufen/").status_code == 200
    api_client.force_authenticate(user=None)

    answer = api_client.post("/v1/werk/modul-login/", {"token": token_of(response)}, format="json")
    assert (answer.status_code, answer.json()["fehler"]) == (400, "code_ungueltig")
    assert api_client.post("/v1/werk/modul-login/", {"token": "nonsense"}, format="json").status_code == 400


def test_a_code_stops_working_when_its_account_may_no_longer(api_client, site):
    token = token_of(make_code(api_client, site["anna"]))
    site["anna"].is_staff = True
    site["anna"].save()

    assert api_client.post("/v1/werk/modul-login/", {"token": token}, format="json").status_code == 400


def test_the_qr_login_of_a_held_module_says_who_holds_it(api_client, site):
    assert reserve(api_client, site["ben"]).status_code == 200
    token = token_of(make_code(api_client, site["anna"]))

    data = api_client.post("/v1/werk/modul-login/", {"token": token}, format="json").json()

    # Logged in all the same - the page offers to take it over.
    assert data["access"]
    assert data["reservierung"] == {**data["reservierung"], "frei": False, "eigene": False, "benutzer": "Ben Muster"}


# -- reservations ----------------------------------------------------------------------

def test_a_held_module_is_shown_to_others_and_can_be_taken_over(api_client, site):
    assert reserve(api_client, site["anna"]).json()["eigene"] is True

    refused = reserve(api_client, site["ben"])
    assert refused.status_code == 409
    assert refused.json()["fehler"] == "modul_belegt"
    assert refused.json()["reservierung"]["benutzer"] == "Anna Beispiel"
    api_client.force_authenticate(user=site["ben"])
    assert api_client.get("/v1/werk/module/A1B2C3/reservierung/").json()["benutzer"] == "Anna Beispiel"

    assert reserve(api_client, site["ben"], aktion="uebernehmen").json()["eigene"] is True
    # Anna's page learns it from its next heartbeat.
    assert reserve(api_client, site["anna"]).status_code == 409


def test_the_heartbeat_keeps_it_a_stale_one_is_free(api_client, site):
    reserve(api_client, site["anna"])
    reservation = ModuleReservation.objects.using(f.DB).get(device_id="A1B2C3")
    first_seen = reservation.seen_at
    assert reserve(api_client, site["anna"]).status_code == 200
    reservation.refresh_from_db()
    assert reservation.seen_at >= first_seen

    reservation.seen_at = timezone.now() - module_access.RESERVATION_TTL - datetime.timedelta(seconds=1)
    reservation.save()
    assert reserve(api_client, site["ben"]).json()["eigene"] is True


def test_one_module_per_user_and_giving_it_back(api_client, site):
    reserve(api_client, site["anna"], modul="A1B2C3")
    reserve(api_client, site["anna"], modul="D4E5F6")

    assert list(ModuleReservation.objects.using(f.DB).values_list("device_id", flat=True)) == ["D4E5F6"]
    released = reserve(api_client, site["anna"], modul="D4E5F6", aktion="freigeben")
    assert released.json()["frei"] is True
    assert not ModuleReservation.objects.using(f.DB).exists()


def test_reservations_need_the_apps_permission_and_a_module_id(api_client, site):
    assert reserve(api_client, f.make_user()).status_code == 403
    response = reserve(api_client, site["anna"], modul="a")
    assert (response.status_code, response.json()["feld"]) == (422, "modul")


# -- live news ---------------------------------------------------------------------------

def _jwt(user):
    from rest_framework_simplejwt.tokens import AccessToken

    return str(AccessToken.for_user(user))


async def _socket(user):
    from channels.routing import URLRouter
    from channels.testing import WebsocketCommunicator
    from django.contrib.auth.models import AnonymousUser

    from progeo.routing import ws_pattern

    socket = WebsocketCommunicator(URLRouter(ws_pattern), "/ws/manusensor/")
    socket.scope["user"] = AnonymousUser()
    assert (await socket.connect())[0]
    await socket.send_json_to({"type": "auth", "token": await sync_to_async(_jwt)(user)})
    return socket


async def _logged_in(socket):
    """In order: once the pong is there, the login is done (joined)."""
    await socket.send_json_to({"type": "ping"})
    assert await socket.receive_json_from(timeout=3) == {"type": "pong"}
    return socket


async def _next(socket):
    message = await socket.receive_json_from(timeout=3)
    while message["type"] == "heartbeat":
        message = await socket.receive_json_from(timeout=3)
    return message


def _measure(api_client, user, django_capture_on_commit_callbacks):
    api_client.force_authenticate(user=user)
    with django_capture_on_commit_callbacks(execute=True):
        response = api_client.post(f"/v1/werk/baustelle/{PROJECT}/messungen", {
            "mess_id": "0b7a9d3e-5c1f-4e2a-9b8d-3f6a2c1e4d5b", "zeit": "2026-12-14T08:15:00Z",
            "projekt": str(PROJECT), "sensor": "000042", "identifizierung": "manuell", "ausloeser": "app",
            "r_ohm": 50100, "r_status": "ok", "geraet": {"id": "A1B2C3"},
            "app": {"version": "1.0.0", "plattform": "web"},
        }, format="json")
    assert response.status_code == 201, response.content


def test_a_new_measurement_reaches_the_colleagues_of_the_project(api_client, site,
                                                                django_capture_on_commit_callbacks):
    outsider = f.make_user(perms=(PERMISSION,), accounts=[f.make_account()])

    async def run():
        colleague = await _logged_in(await _socket(site["ben"]))
        own = await _logged_in(await _socket(site["anna"]))
        stranger = await _logged_in(await _socket(outsider))
        await sync_to_async(_measure)(api_client, site["anna"], django_capture_on_commit_callbacks)

        message = await _next(colleague)
        assert message == {"type": "manusensor_measurement", "projekt": str(PROJECT), "sensor": "000042",
                           "status": "ok", "benutzer": "Anna Beispiel", "eigene": False}
        assert (await _next(own))["eigene"] is True
        assert await stranger.receive_nothing(timeout=0.3)
        for socket in (colleague, own, stranger):
            await socket.disconnect()

    async_to_sync(run)()


def test_a_reservation_change_names_only_the_module(api_client, site, django_capture_on_commit_callbacks):
    async def run():
        socket = await _logged_in(await _socket(site["ben"]))

        def take():
            with django_capture_on_commit_callbacks(execute=True):
                reserve(api_client, site["anna"])

        await sync_to_async(take)()
        assert await _next(socket) == {"type": "manusensor_module", "modul": "A1B2C3"}
        await socket.disconnect()

    async_to_sync(run)()


def test_the_socket_needs_the_apps_permission(site):
    plain = f.make_user()

    async def run():
        socket = await _socket(plain)
        assert await socket.receive_output(timeout=3) == {"type": "websocket.close", "code": 4403}

    async_to_sync(run)()
