"""The confirmed config of every new device as a JSON file in Airtable
(helper/airtable_device_configs.py): a document of type "Gerätekonfiguration"
linked to its project - complete, uploaded in the background, idempotent.
Airtable itself is a fake here."""

import itertools
import json

import pytest
from django.core.cache import cache
from django.core.management import CommandError, call_command

from progeo import tasks
from progeo.helper import airtable_device_configs as configs
from progeo.helper import device_provisioning as provisioning
from progeo.helper.account_db import default_account
from progeo.tests import factories as f
from progeo.v1.models import Account

pytestmark = pytest.mark.django_db

PREVIEW = "/v1/device/provision/preview/"
CONFIRM = "/v1/device/provision/confirm/"
WIFI = {"wifi_ssid": "Halle-7011", "wifi_pwd": "WLAN-Passwort-7011", "router_user": "admin",
        "router_pwd": "Router-Passwort-7011"}
_project_ids = itertools.count(980001)
_record_ids = itertools.count(1)


class FakeTable:
    """The few pyairtable Table calls the upload makes, on records in memory."""

    def __init__(self, records=()):
        self.records = {record["id"]: record for record in records}
        self.uploads = []

    def all(self, formula=None, **_options):
        number = formula.split("='")[1].rstrip("'")
        return [r for r in self.records.values() if str(r["fields"].get("Projektnummer")) == number]

    def first(self, formula=None, **_options):
        return next((r for r in self.records.values() if f"'{r['fields'].get('Name')}'" in formula), None)

    def create(self, fields, typecast=False):
        assert typecast  # a new Dokumententyp option is created on the fly
        record = {"id": f"rec{next(_record_ids):014d}", "fields": dict(fields)}
        self.records[record["id"]] = record
        return record

    def upload_attachment(self, record_id, field, filename, content, content_type):
        self.uploads.append((record_id, filename, content_type))
        self.records[record_id]["fields"][field] = [{"filename": filename, "content": json.loads(content)}]

    def get(self, record_id):
        return self.records[record_id]

    def update(self, record_id, fields):
        self.records[record_id]["fields"].update(fields)


class FakeHelper:
    configured = True

    def __init__(self, projects, documents):
        self.projects, self.documents = projects, documents

    def table(self, name=None):
        return self.documents if name == "Dokumente" else self.projects


@pytest.fixture
def location():
    return f.make_location(Account.objects.using(f.DB).get(pk=1), project_id=next(_project_ids))


@pytest.fixture(autouse=True)
def _environment(settings, tmp_path):
    settings.DEVICE_SAMPLE_BASE_URL = "https://api.progeo.com"
    settings.FIRMWARE_DIR = str(tmp_path / "firmware")
    settings.AIRTABLE_DOCUMENTS_TABLE = "Dokumente"


@pytest.fixture
def airtable(settings, monkeypatch, location):
    """Airtable with the location's project (one document linked already)."""
    settings.AIRTABLE_DEVICE_CONFIGS = True
    projects = FakeTable([{"id": "recProject000001", "fields": {"Projektnummer": location.project_id,
                                                                "Dokumente": ["recOldDocument01"]}}])
    fake = FakeHelper(projects, FakeTable())
    monkeypatch.setattr(configs, "AirtableHelper", lambda **_kwargs: fake)
    return fake


@pytest.fixture
def queued(monkeypatch):
    """What confirm hands the task (nothing is sent to a broker)."""
    calls = []
    monkeypatch.setattr(tasks.store_device_config_in_airtable, "delay", lambda sealed: calls.append(sealed))
    return calls


@pytest.fixture
def staff_client(api_client):
    api_client.force_authenticate(user=f.make_user(staff=True))
    return api_client


def confirmed(client, location, **settings):
    preview = client.post(PREVIEW, {"location": location.pk, **WIFI, **settings}, format="json").json()
    response = client.post(CONFIRM, {"signed": preview["signed"]}, format="json")
    assert response.status_code == 200, response.content
    return preview, response.json()


def plan(location, **settings):
    return provisioning.build_plan(location, f.DB, provisioning.parse_settings({**WIFI, **settings}))


# ---------------------------------------------------------------------------- confirm queues it

def test_confirm_queues_the_complete_config_sealed(staff_client, location, airtable, queued):
    preview, answer = confirmed(staff_client, location)

    assert answer["airtable_queued"] is True
    [sealed] = queued
    # Encrypted on its way through the queue.
    assert WIFI["wifi_pwd"] not in sealed and preview["token"] not in sealed
    document = configs.unseal(sealed)
    assert (document["device_hash"], document["project_id"]) == (preview["device_hash"], location.project_id)
    assert document["config_format"] == "lua"
    # Complete: passwords and token (decided so).
    assert document["config"]["wifi"]["pwd"] == WIFI["wifi_pwd"]
    assert document["config"]["router"]["pwd"] == WIFI["router_pwd"]
    assert document["config"]["control"]["token"] == preview["token"]


def test_an_m5_config_goes_as_its_config_py(staff_client, location, airtable, queued):
    preview, _answer = confirmed(staff_client, location, model="M5 AIN4")

    document = configs.unseal(queued[0])
    assert document["config_format"] == "m5"
    assert document["config_py"] == preview["config"]


def test_off_or_without_airtable_nothing_is_queued(staff_client, location, settings, queued):
    settings.AIRTABLE_DEVICE_CONFIGS = True  # but no AIRTABLE_API_KEY in the tests

    answer = confirmed(staff_client, location)[1]
    assert (answer["airtable_queued"], answer["airtable_upload"]) == (False, None)
    assert queued == []


def test_a_broker_failure_does_not_fail_the_confirmation(staff_client, location, airtable, monkeypatch):
    def down(_sealed):
        raise ConnectionError("redis down")

    monkeypatch.setattr(tasks.store_device_config_in_airtable, "delay", down)

    assert confirmed(staff_client, location)[1]["airtable_queued"] is False


# ---------------------------------------------------------------------------- the upload

def test_upload_stores_a_json_document_linked_to_the_project(location, airtable):
    document = configs.config_document(plan(location), None, "staff1")

    record_id = configs.upload(document)

    stored = airtable.documents.records[record_id]["fields"]
    assert stored["Name"] == f"{document['device_hash']}_config.json"
    assert stored["Dokumententyp"] == "Gerätekonfiguration"
    assert stored["Anlage"][0]["content"] == document
    assert airtable.documents.uploads == [(record_id, stored["Name"], "application/json")]
    # The project keeps its documents.
    assert airtable.projects.records["recProject000001"]["fields"]["Dokumente"] == ["recOldDocument01", record_id]


def test_a_retry_finds_its_document(location, airtable):
    document = configs.config_document(plan(location), None, "staff1")

    first, second = configs.upload(document), configs.upload(document)

    assert first == second
    assert len(airtable.documents.records) == 1 and len(airtable.documents.uploads) == 1
    assert airtable.projects.records["recProject000001"]["fields"]["Dokumente"] == ["recOldDocument01", first]


def test_no_project_in_airtable_is_not_retried(location, airtable):
    airtable.projects.records.clear()

    with pytest.raises(configs.NotUploadable, match=str(location.project_id)):
        configs.upload(configs.config_document(plan(location), None, None))


def test_one_link_at_a_time_per_project(location, airtable):
    cache.add("airtable-device-config-link:recProject000001", 1, 60)
    try:
        with pytest.raises(configs.ProjectBusy):
            configs.upload(configs.config_document(plan(location), None, None))
    finally:
        cache.delete("airtable-device-config-link:recProject000001")


# ---------------------------------------------------------------------------- the task

class _Retry(Exception):
    pass


@pytest.fixture
def retries(monkeypatch):
    calls = []

    def retry(exc=None, countdown=None):
        calls.append((type(exc).__name__, countdown))
        return _Retry()

    monkeypatch.setattr(tasks.store_device_config_in_airtable, "retry", retry)
    return calls


def test_the_task_uploads(location, airtable):
    sealed = configs.seal(configs.config_document(plan(location), None, None))

    tasks.store_device_config_in_airtable.apply(args=[sealed])

    assert len(airtable.documents.records) == 1


def test_the_task_tries_again_when_airtable_fails(location, airtable, monkeypatch, retries):
    def failing(_document):
        raise ConnectionError("airtable down")

    monkeypatch.setattr(configs, "upload", failing)
    sealed = configs.seal(configs.config_document(plan(location), None, None))

    result = tasks.store_device_config_in_airtable.apply(args=[sealed])

    assert isinstance(result.result, _Retry)
    assert retries == [("ConnectionError", 60)]


def test_the_task_gives_up_on_a_missing_project(location, airtable, retries):
    airtable.projects.records.clear()

    tasks.store_device_config_in_airtable.apply(args=[configs.seal(configs.config_document(plan(location), None, None))])

    assert retries == []


# ---------------------------------------------------------------------------- devices confirmed before

def test_the_command_uploads_from_the_profiles(staff_client, location, settings, monkeypatch):
    settings.AIRTABLE_DEVICE_CONFIGS = False
    preview, _answer = confirmed(staff_client, location)  # before the upload existed
    old = plan(location)
    provisioning.create_device(old, location, f.DB, default_account())  # no profile at all
    projects = FakeTable([{"id": "recProject000001", "fields": {"Projektnummer": location.project_id}}])
    fake = FakeHelper(projects, FakeTable())
    monkeypatch.setattr(configs, "AirtableHelper", lambda **_kwargs: fake)
    settings.AIRTABLE_DEVICE_CONFIGS = True

    call_command("upload_device_configs", "--days", "1", "--dry-run")
    assert fake.documents.records == {}

    call_command("upload_device_configs", "--days", "1")

    [record] = fake.documents.records.values()
    content = record["fields"]["Anlage"][0]["content"]
    assert content["device_hash"] == preview["device_hash"]
    assert content["config"]["wifi"]["pwd"] == WIFI["wifi_pwd"]
    assert content["source"].startswith("LUA Flasher profile")
    assert projects.records["recProject000001"]["fields"]["Dokumente"] == [record["id"]]


def test_the_command_needs_the_upload_switched_on():
    with pytest.raises(CommandError, match="AIRTABLE_DEVICE_CONFIGS"):
        call_command("upload_device_configs")


# ---------------------------------------------------------------------------- what the page shows

STATUS = "/v1/device/provision/airtable/"


def status_of(client, device_hash):
    return client.get(STATUS, {"device": device_hash})


def test_the_page_follows_the_upload_from_queued_to_done(staff_client, location, airtable, queued):
    preview, confirm_answer = confirmed(staff_client, location)
    assert confirm_answer["airtable_upload"] == "queued"

    answer = status_of(staff_client, preview["device_hash"])
    assert answer.status_code == 200, answer.content
    assert answer.json()["state"] == "queued"
    assert "location" not in answer.json()

    tasks.store_device_config_in_airtable.apply(args=[queued[0]])

    done = status_of(staff_client, preview["device_hash"]).json()
    assert done["state"] == "done"
    assert done["record_id"] in airtable.documents.records


def test_the_page_sees_the_retries_and_the_end(staff_client, location, airtable, queued, monkeypatch, retries):
    def failing(_document):
        raise ConnectionError("airtable down")

    preview, _answer = confirmed(staff_client, location)
    monkeypatch.setattr(configs, "upload", failing)

    tasks.store_device_config_in_airtable.apply(args=[queued[0]])
    retrying = status_of(staff_client, preview["device_hash"]).json()
    assert (retrying["state"], retrying["attempt"], retrying["max_attempts"]) == ("retrying", 1, 6)
    assert retrying["error"] == "unreachable"

    tasks.store_device_config_in_airtable.apply(args=[queued[0]], retries=6)
    failed = status_of(staff_client, preview["device_hash"]).json()
    assert (failed["state"], failed["error"]) == ("failed", "unreachable")


def test_the_page_names_a_missing_project(staff_client, location, airtable, queued):
    preview, _answer = confirmed(staff_client, location)
    airtable.projects.records.clear()

    tasks.store_device_config_in_airtable.apply(args=[queued[0]])

    skipped = status_of(staff_client, preview["device_hash"]).json()
    assert (skipped["state"], skipped["error"]) == ("skipped", "no_project")


def test_a_broker_failure_shows_as_failed(staff_client, location, airtable, monkeypatch):
    def down(_sealed):
        raise ConnectionError("redis down")

    monkeypatch.setattr(tasks.store_device_config_in_airtable, "delay", down)
    preview, _answer = confirmed(staff_client, location)

    failed = status_of(staff_client, preview["device_hash"]).json()
    assert (failed["state"], failed["error"]) == ("failed", "not_queued")


def test_only_who_may_open_the_location_sees_it(api_client, staff_client, location, airtable, queued):
    from progeo.v1.viewsets.staff_admin_viewset import _permission_objects

    preview, _answer = confirmed(staff_client, location)
    assert status_of(staff_client, preview["device_hash"]).status_code == 200
    assert status_of(staff_client, f"unknown-{next(_record_ids)}").status_code == 404
    _permission_objects(["module_devices_provision"])
    # staff_client is api_client: now someone of another account.
    stranger = f.make_user(perms=("module_devices_provision",), accounts=[f.make_account()])
    api_client.force_authenticate(user=stranger)

    assert status_of(api_client, preview["device_hash"]).status_code == 404
