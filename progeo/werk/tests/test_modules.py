"""The inventory of the measuring modules (werk/modules.py): every site
measurement belongs to a module, a module the backend first hears of comes
into the inventory by itself, staff complete and retire it."""

import datetime

import pytest
from django.utils import timezone

from progeo.tests import factories as f
from progeo.werk import manusensor, modules
from progeo.werk.models import FactorySensor, MeasuringModule, ModuleLoginCode, SiteMeasurement

pytestmark = pytest.mark.django_db

PROJECT = 24033
PERMISSION = "module_manusensor_enabled"


@pytest.fixture(autouse=True)
def no_airtable(monkeypatch):
    monkeypatch.setattr(manusensor, "queue_airtable_push", lambda pk: None)


@pytest.fixture
def site(api_client):
    account = f.make_account()
    f.make_location(account, name="Halle Süd", project_id=PROJECT)
    FactorySensor.objects.using(f.DB).create(project_id=PROJECT, sensor="000042", r_werk_ohm=50000)
    installer = f.make_user(perms=(PERMISSION,), accounts=[account], first_name="Clara", last_name="Probe")
    return {"account": account, "installer": installer}


def measure(api_client, user, mess_id, geraet, zeit="2026-12-14T08:15:00Z"):
    api_client.force_authenticate(user=user)
    return api_client.post(f"/v1/werk/baustelle/{PROJECT}/messungen", {
        "mess_id": mess_id, "zeit": zeit, "projekt": str(PROJECT), "sensor": "000042",
        "identifizierung": "manuell", "ausloeser": "taster", "r_ohm": 50100, "r_status": "ok",
        "geraet": geraet, "app": {"version": "1.0.0", "plattform": "android"},
    }, format="json")


def staff_client(api_client):
    api_client.force_authenticate(user=f.make_user(staff=True))
    return api_client


# -- measurements ---------------------------------------------------------------------

def test_a_measurement_brings_an_unknown_module_into_the_inventory(api_client, site):
    response = measure(api_client, site["installer"], "11111111-1111-4111-8111-111111111111",
                       {"id": "xiao-r-a1b2c3", "fw": "2.0.0", "vbat_mv": 3910})

    assert response.status_code == 201, response.content
    module = MeasuringModule.objects.using(f.DB).get(device_id="A1B2C3")
    assert module.created_by is None  # registered by itself
    assert (module.firmware, module.battery_mv, module.last_user) == ("2.0.0", 3910, site["installer"])
    assert module.first_seen_at == module.last_seen_at
    measurement = SiteMeasurement.objects.using(f.DB).get()
    assert (measurement.device_id, measurement.device) == ("A1B2C3", module)


def test_an_older_measurement_keeps_what_the_module_reported_last(api_client, site):
    measure(api_client, site["installer"], "22222222-2222-4222-8222-222222222222",
            {"id": "A1B2C3", "fw": "2.1.0", "vbat_mv": 3800}, zeit="2026-12-14T10:00:00Z")
    other = f.make_user(perms=(PERMISSION,), accounts=[site["account"]])
    # Sent late from a phone that was offline: measured earlier.
    response = measure(api_client, other, "33333333-3333-4333-8333-333333333333",
                       {"id": "A1B2C3", "fw": "2.0.0", "vbat_mv": 4000}, zeit="2026-12-13T10:00:00Z")

    assert response.status_code == 201, response.content
    module = MeasuringModule.objects.using(f.DB).get(device_id="A1B2C3")
    assert (module.firmware, module.battery_mv, module.last_user) == ("2.1.0", 3800, site["installer"])
    assert module.first_seen_at < module.last_seen_at
    assert MeasuringModule.objects.using(f.DB).count() == 1


@pytest.mark.parametrize("device_id", ["?", "UNBEKANNT", "", "A1B2C3D4E5F6A7B8C9"])
def test_a_measurement_without_a_module_id_is_refused(api_client, site, device_id):
    response = measure(api_client, site["installer"], "44444444-4444-4444-8444-444444444444", {"id": device_id})

    assert response.status_code == 422
    assert response.json()["feld"] == "geraet.id"
    assert not SiteMeasurement.objects.using(f.DB).exists()
    assert not MeasuringModule.objects.using(f.DB).exists()


# -- QR codes and reservations ---------------------------------------------------------

def test_a_qr_code_and_a_reservation_register_the_module(api_client, site):
    client = staff_client(api_client)
    response = client.post("/v1/werk/modul-codes/", {"benutzer": site["installer"].pk, "modul": "D4E5F6"},
                           format="json")
    assert response.status_code == 201, response.content
    assert MeasuringModule.objects.using(f.DB).filter(device_id="D4E5F6", last_seen_at__isnull=True).exists()

    api_client.force_authenticate(user=site["installer"])
    assert api_client.post("/v1/werk/module/B7C8D9/reservierung/", {}, format="json").status_code == 200
    module = MeasuringModule.objects.using(f.DB).get(device_id="B7C8D9")
    assert module.last_user == site["installer"]
    assert module.last_seen_at is not None


def test_a_retired_module_gets_no_new_qr_code(api_client, site):
    MeasuringModule.objects.using(f.DB).create(device_id="A1B2C3", retired_at=timezone.now())

    response = staff_client(api_client).post(
        "/v1/werk/modul-codes/", {"benutzer": site["installer"].pk, "modul": "A1B2C3"}, format="json")

    assert response.status_code == 422
    assert response.json()["fehler"] == "modul_ausgemustert"
    assert not ModuleLoginCode.objects.using(f.DB).exists()


# -- staff page -------------------------------------------------------------------------

def test_staff_list_add_and_edit_the_modules(api_client, site):
    measure(api_client, site["installer"], "55555555-5555-4555-8555-555555555555", {"id": "A1B2C3", "fw": "2.0.0"})
    client = staff_client(api_client)

    added = client.post("/v1/werk/messmodule/", {"modul": "xiao-r-0f0e0d", "name": "Modul 7", "einsatz": "werk",
                                                 "hardware": "v2"}, format="json")
    assert added.status_code == 201, added.content
    assert (added.json()["modul"], added.json()["automatisch"]) == ("0F0E0D", False)
    assert client.post("/v1/werk/messmodule/", {"modul": "0F0E0D"}, format="json").status_code == 409
    assert client.post("/v1/werk/messmodule/", {"modul": "kein-modul"}, format="json").status_code == 422

    rows = {row["modul"]: row for row in client.get("/v1/werk/messmodule/").json()["module"]}
    assert set(rows) == {"0F0E0D", "A1B2C3"}
    assert (rows["A1B2C3"]["messungen"], rows["A1B2C3"]["automatisch"]) == (1, True)
    assert rows["A1B2C3"]["zuletzt_von"] == "Clara Probe"
    assert (rows["0F0E0D"]["name"], rows["0F0E0D"]["einsatz"], rows["0F0E0D"]["messungen"]) == ("Modul 7", "werk", 0)

    edited = client.patch("/v1/werk/messmodule/A1B2C3/", {"name": "Baustelle 1", "einsatz": "baustelle",
                                                         "ausgemustert": True}, format="json")
    assert edited.status_code == 200, edited.content
    assert (edited.json()["name"], edited.json()["einsatz"]) == ("Baustelle 1", "baustelle")
    assert edited.json()["ausgemustert_am"] is not None
    assert client.patch("/v1/werk/messmodule/A1B2C3/", {"einsatz": "mond"}, format="json").status_code == 422
    back = client.patch("/v1/werk/messmodule/A1B2C3/", {"ausgemustert": False}, format="json").json()
    assert back["ausgemustert_am"] is None
    assert client.patch("/v1/werk/messmodule/FFFFFF/", {"name": "x"}, format="json").status_code == 404


def test_only_staff_see_the_inventory(api_client, site):
    api_client.force_authenticate(user=site["installer"])

    assert api_client.get("/v1/werk/messmodule/").status_code == 403
    assert api_client.post("/v1/werk/messmodule/", {"modul": "A1B2C3"}, format="json").status_code == 403


def test_register_keeps_the_newest_sighting():
    early = timezone.now() - datetime.timedelta(days=1)
    modules.register("ABCDEF", firmware="1.0.0", seen_at=timezone.now())
    modules.register("ABCDEF", firmware="0.9.0", seen_at=early)

    module = MeasuringModule.objects.using(f.DB).get(device_id="ABCDEF")
    assert module.firmware == "1.0.0"
    assert module.first_seen_at <= early + datetime.timedelta(seconds=1)
