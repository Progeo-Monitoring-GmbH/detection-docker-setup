"""Node sync (docs/specs/node_sync.md): a node server registers with its root
server, takes over the project data of its account and hands in its changes
and measurements.

Root and node share the one test database here: the root's rows belong to the
node's account on the root, the node's to a local account, and the mapping
rows (ProgeoSyncObject) differ by `node`. Devices are unique by raw_hash, so
they are tested per side (the root through its API, the node against a
scripted root)."""
import json
import random
import uuid
from datetime import timedelta
from types import SimpleNamespace

import pytest
from django.core.cache import cache
from django.core.files.uploadedfile import SimpleUploadedFile
from django.core.management import call_command
from django.utils import timezone

from progeo.helper import config_secrets, node_link, node_objects, node_root
from progeo.tests import factories as f
from progeo.v1.models import (
    Account,
    ProgeoDevice,
    ProgeoLageplan,
    ProgeoLocation,
    ProgeoMeasurement,
    ProgeoMeasurePoint,
    ProgeoNode,
    ProgeoSyncObject,
    SystemConfig,
)
from progeo.v1.viewsets.node_viewset import NodeRegisterThrottle

DB = "default"
PLAN_BYTES = b"\x89PNG\r\n\x1a\n" + b"plan of the hall" * 8


def _wire(value):
    """As JSON carries it between the servers."""
    return json.loads(json.dumps(value, default=str))


def _uid():
    return uuid.uuid4().hex


@pytest.fixture(autouse=True)
def isolated(settings, tmp_path, monkeypatch):
    settings.UPLOAD_DIR = str(tmp_path / "uploads")
    monkeypatch.setattr(NodeRegisterThrottle, "allow_request", lambda self, request, view: True)
    keys = [node_link.QUEUED_KEY, node_link.LOCK_KEY]
    cache.delete_many(keys)
    node_link.forget_link_cache()
    yield
    cache.delete_many(keys)
    node_link.forget_link_cache()


@pytest.fixture
def root(settings):
    settings.PROGEO_CONFIG_IS_ROOT_SERVER = True


def _registered(label="Controller Halle 3", account_name=None):
    """(node, {"node", "secret", ...}): a node that redeemed its token."""
    node, token = node_root.create_registration(label)
    answer = node_root.register(token, account_name or f.unique("Mandant"))
    return ProgeoNode.objects.using(DB).select_related("account").get(pk=node.pk), answer


@pytest.fixture
def node_api(root, api_client):
    """The root's API as a registered node calls it."""
    node, answer = _registered()
    api_client.credentials(HTTP_AUTHORIZATION=f"Node {answer['node']}:{answer['secret']}")
    return SimpleNamespace(client=api_client, node=node, account=node.account, answer=answer)


def _push(api, *objects):
    response = api.client.post("/v1/node/sync/push/", {"version": 1, "objects": list(objects)}, format="json")
    assert response.status_code == 200, response.content
    return response.json()["results"]


def _snapshot(api, revision=None):
    response = api.client.get("/v1/node/sync/", {"revision": revision} if revision else {})
    assert response.status_code == 200, response.content
    return response.json()


def _plan(location, name="Erdgeschoss", content=None):
    plan = ProgeoLageplan.objects.using(DB).create(location=location, name=name)
    if content is not None:
        node_objects.store_plan_file(plan, DB, content, ".png")
    return plan


def _plan_bytes(plan):
    with open(node_objects.plan_file_path(plan), "rb") as handle:
        return handle.read()


# -- roles ---------------------------------------------------------------------

def test_node_endpoints_exist_on_a_root_server_only(api_client, settings):
    _node, answer = _registered()
    api_client.credentials(HTTP_AUTHORIZATION=f"Node {answer['node']}:{answer['secret']}")

    assert api_client.get("/v1/node/sync/").status_code == 404
    assert api_client.post("/v1/node/sync/push/", {"objects": []}, format="json").status_code == 404
    assert api_client.post("/v1/node/register/", {"token": "x", "account_name": "y"}, format="json").status_code == 404

    settings.PROGEO_CONFIG_IS_ROOT_SERVER = True
    assert api_client.get("/v1/node/sync/").status_code == 200


def test_link_endpoints_exist_on_a_node_server_only(api_client):
    api_client.force_authenticate(user=f.make_user(staff=True))

    status = api_client.get("/v1/node/link/")
    assert status.status_code == 200
    assert status.json()["is_node_server"] is False
    assert status.json()["can_register"] is False
    assert api_client.post("/v1/node/link/register/", {"token": "x", "account_name": "y"}, format="json").status_code == 404
    assert api_client.post("/v1/node/link/sync/").status_code == 404


@pytest.mark.parametrize("configured, expected", [
    ("api.progeo.com", "https://api.progeo.com"),
    ("api.progeo.com/", "https://api.progeo.com"),
    ("192.168.0.10:8000", "http://192.168.0.10:8000"),
    ("localhost:8000", "http://localhost:8000"),
    ("http://root.progeo.com", "http://root.progeo.com"),
    ("", ""),
])
def test_root_address_without_scheme_is_https_except_in_the_own_network(settings, configured, expected):
    settings.PROGEO_CONFIG_HAS_ROOT_SERVER = configured

    assert node_link.root_base_url() == expected


# -- registration --------------------------------------------------------------

def test_registration_creates_the_account_and_hands_out_the_secret_once(root, api_client):
    node, token = node_root.create_registration("Controller Halle 3")
    body = {"version": 1, "token": token, "account_name": "Stadtwerke Musterhausen", "info": {"hostname": "rpi-halle-3"}}

    response = api_client.post("/v1/node/register/", body, format="json")

    assert response.status_code == 200, response.content
    answer = response.json()
    node.refresh_from_db()
    account = Account.objects.using(DB).get(name="Stadtwerke Musterhausen")
    assert node.is_registered and node.account_id == account.pk and node.uid == answer["node"]
    assert node.info == {"hostname": "rpi-halle-3"}
    assert answer["account"]["name"] == "Stadtwerke Musterhausen"
    # Only hashes are stored.
    assert token not in (node.registration_hash, node.secret_hash) and answer["secret"] != node.secret_hash
    assert node_root.authenticate(answer["node"], answer["secret"]).pk == node.pk

    again = api_client.post("/v1/node/register/", {**body, "account_name": "Zweiter Versuch"}, format="json")
    assert again.status_code == 403 and again.json()["code"] == "token_used"
    assert not Account.objects.using(DB).filter(name="Zweiter Versuch").exists()


def test_registration_refusals(root, api_client):
    def register(token, name="Wohnbau Beispielstadt"):
        response = api_client.post("/v1/node/register/", {"token": token, "account_name": name}, format="json")
        return response.status_code, response.json().get("code")

    _node, token = node_root.create_registration("Controller Dach")
    expired, expired_token = node_root.create_registration("Controller Keller")
    ProgeoNode.objects.using(DB).filter(pk=expired.pk).update(registration_expires_at=timezone.now() - timedelta(minutes=1))
    disabled, disabled_token = node_root.create_registration("Controller Lager")
    node_root.set_disabled(disabled, True)
    taken = f.make_account(name="Bestehender Mandant")

    assert register("not-a-token") == (403, "token_invalid")
    assert register(expired_token) == (403, "token_expired")
    assert register(disabled_token) == (403, "token_invalid")
    assert register(token, "") == (400, "account_name_missing")
    assert register(token, "x" * (node_root.ACCOUNT_NAME_MAX + 1)) == (400, "account_name_too_long")
    assert register(token, taken.name.upper()) == (400, "account_exists")
    # None of them spent the token.
    assert register(token) == (200, None)


def test_registration_is_throttled_per_address(root, api_client, monkeypatch):
    monkeypatch.undo()  # the real throttle
    monkeypatch.setattr(NodeRegisterThrottle, "rate", "2/hour")
    address = f"10.{random.randint(1, 250)}.{random.randint(1, 250)}.{random.randint(1, 250)}"

    codes = [
        api_client.post("/v1/node/register/", {"token": "guess", "account_name": "x"}, format="json", REMOTE_ADDR=address).status_code
        for _ in range(3)
    ]

    assert codes == [403, 403, 429]


def test_node_credentials_are_checked(root, api_client):
    node, answer = _registered()

    assert api_client.get("/v1/node/sync/").status_code in (401, 403)
    api_client.credentials(HTTP_AUTHORIZATION=f"Node {answer['node']}:wrong")
    assert api_client.get("/v1/node/sync/").status_code in (401, 403)
    api_client.credentials(HTTP_AUTHORIZATION=f"Node {answer['node']}:{answer['secret']}")
    assert api_client.get("/v1/node/sync/").status_code == 200
    assert ProgeoNode.objects.using(DB).get(pk=node.pk).last_seen_at is not None

    node_root.set_disabled(node, True)
    assert api_client.get("/v1/node/sync/").status_code in (401, 403)


def test_a_node_is_no_user(root, api_client):
    _node, answer = _registered()
    api_client.credentials(HTTP_AUTHORIZATION=f"Node {answer['node']}:{answer['secret']}")

    assert api_client.get("/v1/node/servers/").status_code in (401, 403)
    assert api_client.get("/v1/location/").status_code in (401, 403)


# -- root: staff ---------------------------------------------------------------

def test_staff_create_list_and_disable_nodes(root, api_client):
    api_client.force_authenticate(user=f.make_user(staff=True))

    created = api_client.post("/v1/node/servers/", {"label": "Controller Halle 3", "valid_days": 2}, format="json")

    assert created.status_code == 200, created.content
    token, row = created.json()["token"], created.json()["node"]
    assert row["state"] == "pending" and row["label"] == "Controller Halle 3"
    listed = api_client.get("/v1/node/servers/").json()["nodes"]
    assert [entry["id"] for entry in listed if entry["id"] == row["id"]] == [row["id"]]
    assert token not in json.dumps(listed, default=str)

    disabled = api_client.post(f"/v1/node/servers/{row['id']}/disable/")
    assert disabled.json()["node"]["state"] == "disabled"
    assert api_client.post(f"/v1/node/servers/{row['id']}/enable/").json()["node"]["state"] == "pending"
    assert api_client.post("/v1/node/servers/", {"label": " "}, format="json").status_code == 400
    assert api_client.post("/v1/node/servers/999999/disable/").status_code == 404


def test_only_staff_manage_nodes(root, api_client):
    api_client.force_authenticate(user=f.make_user(perms=("module_admin_enabled",)))

    assert api_client.get("/v1/node/servers/").status_code == 403
    assert api_client.post("/v1/node/servers/", {"label": "Controller"}, format="json").status_code == 403
    assert api_client.get("/v1/node/link/").status_code == 403


def test_node_servers_command(capsys):
    call_command("node_servers", "--create", "--label", "Controller Halle 3")
    node = ProgeoNode.objects.using(DB).get(label="Controller Halle 3")
    token = next(line.strip() for line in capsys.readouterr().out.splitlines() if line.startswith("  ") and " " not in line.strip())
    assert node.registration_hash == node_root.token_hash(token)

    call_command("node_servers", "--disable", str(node.pk))
    call_command("node_servers", "--list")
    listed = capsys.readouterr().out
    assert "Controller Halle 3" in listed and "disabled" in listed


def test_admin_shows_nodes_read_only_without_their_hashes(admin_client):
    node, _answer = _registered(label="Controller Halle 3", account_name="Stadtwerke Musterhausen")
    f.make_location(node.account, name="Halle Nord")
    node_root.snapshot(node)  # the location is shared from now on

    listed = admin_client.get("/aadmin/progeo/progeonode/", secure=True)
    detail = admin_client.get(f"/aadmin/progeo/progeonode/{node.pk}/change/", secure=True)

    assert listed.status_code == 200 and "Controller Halle 3" in listed.content.decode()
    page = detail.content.decode()
    assert detail.status_code == 200 and "Stadtwerke Musterhausen" in page and "1 location" in page
    assert node.secret_hash not in page and node.registration_hash not in page
    assert 'name="_save"' not in page
    assert admin_client.get("/aadmin/progeo/progeonode/add/", secure=True).status_code == 403


# -- root: project data --------------------------------------------------------

def test_snapshot_holds_the_accounts_project_data(node_api):
    location = f.make_location(node_api.account, name="Halle Nord", project_id=880001, alarm_threshold=150)
    plan = _plan(location, content=PLAN_BYTES)
    device = f.make_device(location, hardware="smartex dm")
    point = f.make_measure_point(location, 3, name="Dach", threshold=220, lageplan=plan, device=device)
    f.make_location(f.make_account(), name="Fremdes Projekt")
    merged = f.make_location(node_api.account, name="Zusammengelegt")
    ProgeoLocation.objects.using(DB).filter(pk=merged.pk).update(merged_at=timezone.now())

    snapshot = _snapshot(node_api)

    objects = snapshot["objects"]
    assert snapshot["changed"] is True
    assert [item["kind"] for item in objects] == ["location", "lageplan", "device", "point"]
    by_kind = {item["kind"]: item for item in objects}
    assert by_kind["location"]["data"]["name"] == "Halle Nord"
    assert by_kind["location"]["data"]["project_id"] == 880001
    assert by_kind["location"]["data"]["alarm_threshold"] == 150
    assert by_kind["device"]["uid"] == device.raw_hash
    assert by_kind["lageplan"]["data"]["location"] == by_kind["location"]["uid"]
    assert by_kind["lageplan"]["data"]["file"]["size"] == len(PLAN_BYTES)
    assert by_kind["point"]["data"]["threshold"] == 220
    assert by_kind["point"]["data"]["lageplan"] == by_kind["lageplan"]["uid"]
    assert by_kind["point"]["data"]["device"] == device.raw_hash
    assert point.pk and "Fremdes Projekt" not in json.dumps(objects) and "Zusammengelegt" not in json.dumps(objects)

    # Nothing changed: the revision alone answers.
    assert _snapshot(node_api, snapshot["revision"]) == {
        "success": True, "version": 1, "revision": snapshot["revision"], "changed": False,
    }
    # The same uids again, and a change shows.
    ProgeoLocation.objects.using(DB).filter(pk=location.pk).update(name="Halle Nord (neu)")
    changed = _snapshot(node_api, snapshot["revision"])
    assert changed["changed"] is True and changed["revision"] != snapshot["revision"]
    assert {item["uid"] for item in changed["objects"]} == {item["uid"] for item in objects}


def test_plan_file_download_and_upload(node_api):
    location = f.make_location(node_api.account)
    _plan(location, content=PLAN_BYTES)
    empty = _plan(location, name="Obergeschoss")
    uids = {item["data"]["name"]: item["uid"] for item in _snapshot(node_api)["objects"] if item["kind"] == "lageplan"}

    download = node_api.client.get(f"/v1/node/sync/file/{uids['Erdgeschoss']}/")
    assert download.status_code == 200 and b"".join(download.streaming_content) == PLAN_BYTES
    assert node_api.client.get(f"/v1/node/sync/file/{uids['Obergeschoss']}/").status_code == 404
    assert node_api.client.get(f"/v1/node/sync/file/{_uid()}/").status_code == 404

    def upload(name, ext):
        return node_api.client.post(
            f"/v1/node/sync/file/{uids['Obergeschoss']}/",
            {"ext": ext, "file": SimpleUploadedFile(name, PLAN_BYTES)}, format="multipart",
        )

    assert upload("plan.exe", ".exe").json()["code"] == "file_type"
    stored = upload("plan.png", ".png")
    assert stored.status_code == 200, stored.content
    assert stored.json()["data"]["file"]["size"] == len(PLAN_BYTES)
    empty.refresh_from_db()
    assert _plan_bytes(empty) == PLAN_BYTES


def test_push_creates_and_the_root_hands_out_the_project_number(node_api):
    other = f.make_location(f.make_account(), project_id=880010)
    wished, taken, numberless = _uid(), _uid(), _uid()

    results = _push(
        node_api,
        {"kind": "location", "uid": wished, "data": {"name": "Halle Nord", "project_id": 880020, "alarm_threshold": 180}},
        {"kind": "location", "uid": taken, "data": {"name": "Halle Süd", "project_id": other.project_id}},
        {"kind": "location", "uid": numberless, "data": {"name": "Halle West"}},
    )

    assert [result["status"] for result in results] == ["applied", "applied", "applied"]
    locations = {location.name: location for location in ProgeoLocation.objects.using(DB).filter(account=node_api.account)}
    assert locations["Halle Nord"].project_id == 880020 and locations["Halle Nord"].alarm_threshold == 180
    # A number of another account's project is not given twice.
    assert locations["Halle Süd"].project_id not in (None, other.project_id)
    assert results[1]["data"]["project_id"] == locations["Halle Süd"].project_id
    assert locations["Halle West"].project_id not in (None, other.project_id, locations["Halle Süd"].project_id)
    assert {item["uid"] for item in _snapshot(node_api)["objects"]} == {wished, taken, numberless}


def test_push_updates_only_from_the_state_the_node_knew(node_api):
    uid = _uid()
    created = _push(node_api, {"kind": "location", "uid": uid, "data": {"name": "Halle Nord", "project_id": 880030}})[0]
    data = created["data"]

    # A full payload on the known state: applied as it is, and the number stays the root's.
    edited = _push(node_api, {
        "kind": "location", "uid": uid, "base": created["hash"], "data": {**data, "city": "Musterhausen", "project_id": 5},
    })[0]
    location = ProgeoLocation.objects.using(DB).get(account=node_api.account)
    assert edited["status"] == "applied" and location.city == "Musterhausen" and location.project_id == 880030
    assert edited["data"]["project_id"] == 880030

    # The root changed it meanwhile: its state stays and comes back.
    ProgeoLocation.objects.using(DB).filter(pk=location.pk).update(city="Beispielstadt")
    conflict = _push(node_api, {
        "kind": "location", "uid": uid, "base": edited["hash"], "data": {**edited["data"], "city": "Neustadt"},
    })[0]
    assert conflict["status"] == "conflict" and conflict["data"]["city"] == "Beispielstadt"
    assert ProgeoLocation.objects.using(DB).get(pk=location.pk).city == "Beispielstadt"

    # The root dropped it: nothing comes back to life.
    location.delete(using=DB)
    gone = _push(node_api, {"kind": "location", "uid": uid, "base": conflict["hash"], "data": conflict["data"]})[0]
    assert gone["status"] == "gone"
    assert not ProgeoLocation.objects.using(DB).filter(account=node_api.account).exists()


def test_push_plans_points_and_deletions(node_api):
    location_uid, plan_uid, point_uid = _uid(), _uid(), _uid()
    point = {
        "name": "Dach", "sensor_order": 4, "x": 10, "y": 20, "nx": 0.1, "ny": 0.2, "grid_x": 1, "grid_y": 2,
        "threshold": 250, "location": location_uid, "lageplan": plan_uid,
    }

    results = _push(
        node_api,
        {"kind": "location", "uid": location_uid, "data": {"name": "Halle Nord", "project_id": 880040}},
        {"kind": "lageplan", "uid": plan_uid, "data": {
            "name": "Erdgeschoss", "location": location_uid, "file": {"sha256": "ab" * 32, "size": 10, "ext": ".png"},
        }},
        {"kind": "point", "uid": point_uid, "data": point},
        {"kind": "point", "uid": _uid(), "data": {**point, "location": _uid()}},
        {"kind": "point", "uid": _uid(), "data": {"location": location_uid, "name": "ohne Position"}},
    )

    assert [result["status"] for result in results] == ["applied", "applied", "applied", "refused", "refused"]
    assert results[1]["needs_file"] is True
    assert results[3]["code"] == "missing_parent"
    stored = ProgeoMeasurePoint.objects.using(DB).get(location__account=node_api.account)
    assert (stored.name, stored.sensor_order, stored.threshold, stored.lageplan.name) == ("Dach", 4, 250, "Erdgeschoss")

    # Locations and devices are the root's to delete; a point goes - from the state the node knew.
    refused, stale, deleted = _push(
        node_api,
        {"kind": "location", "uid": location_uid, "base": results[0]["hash"], "deleted": True},
        {"kind": "point", "uid": point_uid, "base": "outdated", "deleted": True},
        {"kind": "point", "uid": point_uid, "base": results[2]["hash"], "deleted": True},
    )
    assert (refused["status"], refused["code"]) == ("refused", "root_only")
    assert stale["status"] == "conflict"
    assert deleted["status"] == "deleted"
    assert not ProgeoMeasurePoint.objects.using(DB).filter(location__account=node_api.account).exists()
    assert ProgeoLocation.objects.using(DB).filter(account=node_api.account).exists()

    # The plan takes its points along.
    again = _push(node_api, {"kind": "point", "uid": point_uid, "data": point})[0]
    assert again["status"] == "applied"
    plan_hash = next(item["hash"] for item in _snapshot(node_api)["objects"] if item["kind"] == "lageplan")
    assert _push(node_api, {"kind": "lageplan", "uid": plan_uid, "base": plan_hash, "deleted": True})[0]["status"] == "deleted"
    assert [item["kind"] for item in _snapshot(node_api)["objects"]] == ["location"]


def test_push_claims_only_devices_the_root_does_not_know_elsewhere(node_api):
    location_uid = _uid()
    foreign = f.make_device(f.make_location(f.make_account()), hardware="smartex dm")
    loose = ProgeoDevice.objects.using(DB).create(raw_hash=f.unique("device"))
    new_hash = f.unique("device")

    results = _push(
        node_api,
        {"kind": "location", "uid": location_uid, "data": {"name": "Halle Nord"}},
        {"kind": "device", "uid": new_hash, "data": {"location": location_uid, "hardware": "smartex mx", "type": "smartbox"}},
        {"kind": "device", "uid": foreign.raw_hash, "data": {"location": location_uid, "hardware": "gekapert"}},
        {"kind": "device", "uid": loose.raw_hash, "data": {"location": location_uid}},
    )

    assert [result["status"] for result in results] == ["applied", "applied", "refused", "refused"]
    assert results[2]["code"] == results[3]["code"] == "device_taken"
    device = ProgeoDevice.objects.using(DB).get(raw_hash=new_hash)
    assert device.hardware == "smartex mx" and device.location.account_id == node_api.account.pk
    foreign.refresh_from_db()
    assert foreign.hardware == "smartex dm" and foreign.location.account_id != node_api.account.pk


def test_push_refuses_what_the_columns_cannot_hold(node_api):
    results = _push(
        node_api,
        {"kind": "location", "uid": _uid(), "data": {"name": "x" * 5000}},
        {"kind": "location", "uid": _uid(), "data": {"name": "Halle", "alarm_threshold": "viel"}},
        {"kind": "galaxy", "uid": _uid(), "data": {}},
        {"kind": "location", "uid": "", "data": {"name": "Halle"}},
        "not an object",
    )

    assert [result["status"] for result in results] == ["refused"] * 5
    assert not ProgeoLocation.objects.using(DB).filter(account=node_api.account).exists()


# -- root: measurements --------------------------------------------------------

def test_measurements_are_stored_once_with_their_own_time(node_api):
    device = f.make_device(f.make_location(node_api.account, alarm_threshold=5000), hardware="smartex dm")
    foreign = f.make_device(f.make_location(f.make_account()))
    measured = "2026-11-30T08:15:00"
    item = {
        "id": 71, "device": device.raw_hash, "last_fetched": measured, "eigenpotenzial": [1, 2], "wirkpotenzial": [30, 40],
        "temperature": 21.5, "humidity": 48, "raw_data": {"hostname": "smartex-halle"},
    }

    def send(*items):
        response = node_api.client.post("/v1/node/sync/measurements/", {"measurements": list(items)}, format="json")
        assert response.status_code == 200, response.content
        return [result["status"] for result in response.json()["results"]]

    assert send(item) == ["stored"]
    assert send(
        item,
        {**item, "id": 72},
        {**item, "id": 73, "device": foreign.raw_hash},
        {**item, "id": 74, "last_fetched": "gestern"},
        {**item, "id": 75, "wirkpotenzial": "viel"},
    ) == ["duplicate", "stored", "unknown_device", "invalid", "invalid"]

    stored = list(ProgeoMeasurement.objects.using(DB).filter(device=device).order_by("pk"))
    assert len(stored) == 2 and not ProgeoMeasurement.objects.using(DB).filter(device=foreign).exists()
    first = stored[0]
    assert first.last_fetched.isoformat().startswith(measured)
    assert (first.eigenpotenzial, first.wirkpotenzial, first.temperature) == ([1, 2], [30, 40], 21.5)
    assert first.raw_data == {"hostname": "smartex-halle", "forwarded_from": {"node": node_api.node.pk, "id": 71}}


# -- node: registration --------------------------------------------------------

@pytest.fixture
def node_server(settings):
    settings.PROGEO_CONFIG_IS_NODE_SERVER = True
    settings.PROGEO_CONFIG_HAS_ROOT_SERVER = "root.progeo.com"


class RegisteringRoot:
    """RootClient whose register goes straight to helper/node_root.py."""

    def __init__(self, base_url, node="", secret=""):
        self.base_url = base_url

    def register(self, token, account_name, info):
        try:
            return _wire(node_root.register(token, account_name, info))
        except node_root.NodeError as exc:
            raise node_link.RootError(exc.code, exc.reason, 502) from None


def test_node_registers_and_keeps_its_secret_encrypted(node_server, monkeypatch):
    monkeypatch.setattr(node_link, "RootClient", RegisteringRoot)
    root_node, token = node_root.create_registration("Controller Halle 3")
    assert node_link.status()["can_register"] is True

    status = node_link.register(f"  {token} ", "Stadtwerke Musterhausen")

    root_node.refresh_from_db()
    assert status["linked"] is True and status["can_register"] is False
    assert status["account_name"] == "Stadtwerke Musterhausen" and status["root_server"] == "root.progeo.com"
    assert root_node.is_registered and root_node.account.name == "Stadtwerke Musterhausen"
    link = SystemConfig.objects.using(DB).get(key=node_link.CONFIG_KEY).value
    assert link["node"] == root_node.uid and link["root_url"] == "https://root.progeo.com"
    assert config_secrets.is_encrypted(link["secret"])
    assert node_root.authenticate(link["node"], config_secrets.decrypt(link["secret"])).pk == root_node.pk
    assert Account.objects.using(DB).filter(pk=link["account_id"]).exists()

    with pytest.raises(node_link.LinkError) as refused:
        node_link.register(token, "Noch ein Mandant")
    assert refused.value.code == "already_linked"


def test_node_registration_refusals(settings, monkeypatch):
    monkeypatch.setattr(node_link, "RootClient", RegisteringRoot)

    def code(token="some-token", name="Stadtwerke Musterhausen"):
        with pytest.raises(node_link.LinkError) as refused:
            node_link.register(token, name)
        return refused.value.code

    assert code() == "not_node"
    settings.PROGEO_CONFIG_IS_NODE_SERVER = True
    settings.PROGEO_CONFIG_HAS_ROOT_SERVER = ""
    assert code() == "no_root"
    settings.PROGEO_CONFIG_HAS_ROOT_SERVER = "root.progeo.com"
    assert code(token=" ") == "token_missing"
    assert code(name="") == "account_name_missing"
    # What the root refuses arrives with its code - and nothing is linked.
    assert code() == "token_invalid"
    assert node_link.load_link() is None
    # Only an empty node registers.
    f.make_location(f.make_account())
    assert code() == "has_projects"
    assert node_link.status()["can_register"] is False


def test_link_api_registers_and_runs_the_first_sync(node_server, api_client, monkeypatch):
    monkeypatch.setattr(node_link, "RootClient", RegisteringRoot)
    runs = []
    monkeypatch.setattr(node_link, "run_sync", lambda trigger="manual": runs.append(trigger) or {"ok": True})
    _node, token = node_root.create_registration("Controller Halle 3")
    api_client.force_authenticate(user=f.make_user(staff=True))

    refused = api_client.post("/v1/node/link/register/", {"token": "falsch", "account_name": "Stadtwerke"}, format="json")
    assert refused.status_code == 502 and refused.json()["code"] == "token_invalid"

    response = api_client.post("/v1/node/link/register/", {"token": token, "account_name": "Stadtwerke Musterhausen"}, format="json")

    assert response.status_code == 200, response.content
    assert response.json()["linked"] is True and runs == ["register"]
    assert "secret" not in response.json()
    assert api_client.get("/v1/node/link/").json()["account_name"] == "Stadtwerke Musterhausen"


# -- node: the sync run --------------------------------------------------------

class LoopRoot:
    """The root's node endpoints without HTTP: what the node asks goes to
    helper/node_root.py, as JSON would carry it."""

    def __init__(self, node):
        self.node = node
        self.calls = []

    def snapshot(self, revision=None):
        self.calls.append(("snapshot", revision))
        return _wire(node_root.snapshot(self.node, revision))

    def push(self, objects):
        self.calls.append(("push", [(item["kind"], bool(item.get("deleted"))) for item in objects]))
        return _wire(node_root.push(self.node, _wire(objects)))

    def measurements(self, items):
        self.calls.append(("measurements", len(items)))
        return _wire(node_root.store_measurements(self.node, _wire(items)))

    def download(self, uid):
        self.calls.append(("download", uid))
        path, _ext = node_root.plan_file(self.node, uid)
        with open(path, "rb") as handle:
            return handle.read()

    def upload(self, uid, path, ext):
        self.calls.append(("upload", uid))
        with open(path, "rb") as handle:
            return _wire(node_root.store_file(self.node, uid, SimpleUploadedFile(f"plan{ext}", handle.read()), ext))


def _link(monkeypatch, client, root_node=None):
    local = f.make_account(name=f.unique("Node lokal"))
    node_link.save_link({
        "root_url": "https://root.progeo.com", "node": root_node.uid if root_node else _uid(), "secret": "node-secret",
        "account_id": local.pk, "account_name": "Stadtwerke Musterhausen", "registered_at": "2026-11-30T08:00:00",
    })
    monkeypatch.setattr(node_link, "_client", lambda link: client)
    return local


@pytest.fixture
def linked(node_server, monkeypatch):
    """A registered node and its root, in the one database: `theirs` is the
    node's account on the root, `ours` the account its projects have here."""
    root_node, _answer = _registered()
    loop = LoopRoot(root_node)
    ours = _link(monkeypatch, loop, root_node)
    return SimpleNamespace(root_node=root_node, theirs=root_node.account, ours=ours, loop=loop)


def _run(expected_problems=0):
    result = node_link.run_sync("manual")
    assert result.get("ok") is True, result
    assert len(result["problems"]) == expected_problems, result["problems"]
    return result


def _ours(linked, model=ProgeoLocation, **filters):
    key = "account" if model is ProgeoLocation else "location__account"
    return model.objects.using(DB).filter(**{key: linked.ours}, **filters)


def _theirs(linked, model=ProgeoLocation, **filters):
    key = "account" if model is ProgeoLocation else "location__account"
    return model.objects.using(DB).filter(**{key: linked.theirs}, **filters)


def test_run_without_link_is_skipped(node_server):
    assert node_link.run_sync() == {"ok": False, "skipped": "not registered"}


def test_run_takes_over_the_roots_projects(linked):
    location = f.make_location(linked.theirs, name="Halle Nord", project_id=880100, alarm_threshold=175, city="Musterhausen")
    plan = _plan(location, content=PLAN_BYTES)
    f.make_measure_point(location, 1, name="Dach", threshold=220, lageplan=plan, nx=0.25, ny=0.5)
    f.make_measure_point(location, 2, name="Keller")

    result = _run()

    assert (result["pulled"], result["pushed"], result["removed"]) == (4, 0, 0)
    ours = _ours(linked).get()
    assert (ours.name, ours.project_id, ours.alarm_threshold, ours.city) == ("Halle Nord", 880100, 175, "Musterhausen")
    our_plan = _ours(linked, ProgeoLageplan).get()
    assert our_plan.pk != plan.pk and _plan_bytes(our_plan) == PLAN_BYTES
    points = {point.name: point for point in _ours(linked, ProgeoMeasurePoint)}
    assert (points["Dach"].threshold, points["Dach"].nx, points["Dach"].lageplan_id) == (220, 0.25, our_plan.pk)
    assert points["Keller"].lageplan_id is None
    assert node_link.status()["last_sync"]["pulled"] == 4

    # Nothing new: the root answers the revision, nothing is fetched or sent.
    linked.loop.calls.clear()
    again = _run()
    assert (again["pulled"], again["pushed"], again["removed"]) == (0, 0, 0)
    assert [call[0] for call in linked.loop.calls] == ["snapshot"] and linked.loop.calls[0][1]
    assert _theirs(linked).count() == 1 and _ours(linked).count() == 1

    # A change on the root arrives; the root's own file stays untouched.
    ProgeoLocation.objects.using(DB).filter(pk=location.pk).update(alarm_threshold=90)
    ProgeoMeasurePoint.objects.using(DB).filter(location=location, name="Keller").update(threshold=300)
    assert _run()["pulled"] == 2
    assert _ours(linked).get().alarm_threshold == 90
    assert _ours(linked, ProgeoMeasurePoint, name="Keller").get().threshold == 300


def test_run_hands_over_what_changed_here(linked):
    location = f.make_location(linked.ours, name="Halle Süd", alarm_threshold=140)
    plan = _plan(location, content=PLAN_BYTES)
    f.make_measure_point(location, 7, name="Attika", threshold=260, lageplan=plan)

    result = _run()

    assert (result["pulled"], result["pushed"]) == (0, 3)
    theirs = _theirs(linked).get()
    assert (theirs.name, theirs.alarm_threshold) == ("Halle Süd", 140) and theirs.project_id
    # The root's project number is the node's from now on.
    location.refresh_from_db()
    assert location.project_id == theirs.project_id
    their_plan = _theirs(linked, ProgeoLageplan).get()
    assert _plan_bytes(their_plan) == PLAN_BYTES
    their_point = _theirs(linked, ProgeoMeasurePoint).get()
    assert (their_point.name, their_point.threshold, their_point.lageplan_id) == ("Attika", 260, their_plan.pk)

    # In step now - the next runs change nothing on either side.
    for _ in range(2):
        settled = _run()
        assert (settled["pulled"], settled["pushed"], settled["conflicts"]) == (0, 0, 0)
    assert _theirs(linked).count() == 1 and _ours(linked).count() == 1

    # An edit here goes over; the project number cannot be changed from here.
    ProgeoLocation.objects.using(DB).filter(pk=location.pk).update(city="Beispielstadt", project_id=5)
    ProgeoMeasurePoint.objects.using(DB).filter(location=location).update(threshold=310)
    edited = _run()
    assert edited["pushed"] == 2
    theirs.refresh_from_db()
    location.refresh_from_db()
    assert theirs.city == "Beispielstadt" and location.project_id == theirs.project_id != 5
    assert _theirs(linked, ProgeoMeasurePoint).get().threshold == 310


def test_changed_on_both_sides_the_roots_state_stays(linked):
    theirs = f.make_location(linked.theirs, name="Halle Nord", project_id=880110)
    _run()
    ours = _ours(linked).get()

    ProgeoLocation.objects.using(DB).filter(pk=theirs.pk).update(city="Musterhausen")
    ProgeoLocation.objects.using(DB).filter(pk=ours.pk).update(city="Beispielstadt", manager="Erika Beispiel")
    result = _run()

    ours.refresh_from_db()
    theirs.refresh_from_db()
    assert (result["pulled"], result["pushed"]) == (1, 0)
    assert (ours.city, theirs.city) == ("Musterhausen", "Musterhausen")
    assert ours.manager == theirs.manager


def test_points_deleted_here_go_on_the_root_too(linked):
    location = f.make_location(linked.theirs, name="Halle Nord", project_id=880120)
    plan = _plan(location)
    f.make_measure_point(location, 1, name="Dach", lageplan=plan)
    f.make_measure_point(location, 2, name="Keller")
    _run()

    _ours(linked, ProgeoMeasurePoint, name="Keller").delete()
    _ours(linked, ProgeoLageplan).delete()  # takes "Dach" along
    result = _run()

    assert result["pushed"] == 3 and result["pulled"] == 0
    assert not _theirs(linked, ProgeoMeasurePoint).exists() and not _theirs(linked, ProgeoLageplan).exists()
    assert _theirs(linked).count() == 1
    assert not ProgeoSyncObject.objects.using(DB).filter(node=None).exclude(kind="location").exists()


def test_what_the_root_drops_goes_here_but_locations_are_kept(linked):
    kept = f.make_location(linked.theirs, name="Halle Nord", project_id=880130)
    dropped = f.make_location(linked.theirs, name="Halle Ost", project_id=880131)
    f.make_measure_point(kept, 1, name="Dach")
    f.make_measure_point(kept, 2, name="Keller")
    f.make_measure_point(dropped, 1, name="Rampe")
    _run()

    ProgeoMeasurePoint.objects.using(DB).filter(location=kept, name="Keller").delete()
    dropped.delete(using=DB)
    result = _run(expected_problems=1)

    assert result["problems"][0]["code"] == "detached" and "Halle Ost" in result["problems"][0]["name"]
    assert sorted(_ours(linked, ProgeoMeasurePoint).values_list("name", flat=True)) == ["Dach", "Rampe"]
    assert sorted(_ours(linked).values_list("name", flat=True)) == ["Halle Nord", "Halle Ost"]

    # Kept, no longer shared: it does not come back to the root as a new project.
    ProgeoLocation.objects.using(DB).filter(account=linked.ours, name="Halle Ost").update(city="Beispielstadt")
    settled = _run()
    assert (settled["pulled"], settled["pushed"], settled["removed"]) == (0, 0, 0)
    assert list(_theirs(linked).values_list("name", flat=True)) == ["Halle Nord"]


def test_a_location_deleted_here_comes_back_from_the_root(linked):
    location = f.make_location(linked.theirs, name="Halle Nord", project_id=880140)
    plan = _plan(location, content=PLAN_BYTES)
    f.make_measure_point(location, 1, name="Dach", lageplan=plan)
    _run()

    _ours(linked).get().delete(using=DB)
    result = _run()

    assert (result["pulled"], result["pushed"]) == (3, 0)
    assert _theirs(linked, ProgeoMeasurePoint).count() == 1 and _theirs(linked, ProgeoLageplan).count() == 1
    assert _ours(linked).get().name == "Halle Nord"
    assert _plan_bytes(_ours(linked, ProgeoLageplan).get()) == PLAN_BYTES
    assert _ours(linked, ProgeoMeasurePoint).get().name == "Dach"


def test_a_plan_whose_file_did_not_arrive_is_taken_again(linked, monkeypatch):
    plan = _plan(f.make_location(linked.theirs, project_id=880150), content=PLAN_BYTES)
    download = linked.loop.download
    monkeypatch.setattr(linked.loop, "download", lambda uid: b"cut off")

    result = _run(expected_problems=1)

    assert result["problems"][0]["code"] == "file_mismatch"
    assert node_objects.plan_file_path(_ours(linked, ProgeoLageplan).get()) is None

    monkeypatch.setattr(linked.loop, "download", download)
    assert _run()["pulled"] == 1
    assert _plan_bytes(_ours(linked, ProgeoLageplan).get()) == PLAN_BYTES
    assert _plan_bytes(plan) == PLAN_BYTES
    assert _run()["pulled"] == 0


def test_run_reports_an_unreachable_root(linked, monkeypatch):
    def unreachable(revision=None):
        raise node_link.RootError("root_unreachable", "The root server is not reachable (ConnectTimeout).", 502)

    monkeypatch.setattr(linked.loop, "snapshot", unreachable)

    result = node_link.run_sync("hourly")

    assert result == {"ok": False, "code": "root_unreachable", "error": "The root server is not reachable (ConnectTimeout)."}
    last = node_link.status()["last_sync"]
    assert (last["ok"], last["code"], last["trigger"]) == (False, "root_unreachable", "hourly")
    assert cache.get(node_link.LOCK_KEY) is None


def test_only_one_run_at_a_time(linked):
    cache.add(node_link.LOCK_KEY, 1, timeout=30)

    assert node_link.run_sync("manual") == {"ok": False, "skipped": "another run is in progress"}
    assert linked.loop.calls == []


# -- node: devices and measurements (a scripted root) ---------------------------

class ScriptedRoot:
    """A root that takes whatever is pushed and remembers it."""

    def __init__(self):
        self.objects = {}
        self.measured = []
        self.measurement_status = "stored"

    def snapshot(self, revision=None):
        return {"version": 1, "revision": f"r{len(self.objects)}", "changed": True, "objects": list(self.objects.values())}

    def push(self, objects):
        results = []
        for item in _wire(objects):
            stored = {"kind": item["kind"], "uid": item["uid"],
                      "hash": f"root-{node_objects.payload_hash(item['data'])}", "data": item["data"]}
            self.objects[(item["kind"], item["uid"])] = stored
            results.append({"kind": item["kind"], "uid": item["uid"], "status": "applied", "hash": stored["hash"]})
        return {"version": 1, "results": results}

    def measurements(self, items):
        items = _wire(items)
        if self.measurement_status == "stored":
            self.measured.extend(items)
        return {"version": 1, "results": [{"id": item["id"], "status": self.measurement_status} for item in items]}


@pytest.fixture
def scripted(node_server, monkeypatch):
    client = ScriptedRoot()
    ours = _link(monkeypatch, client)
    return SimpleNamespace(root=client, ours=ours)


def test_run_sends_devices_and_each_measurement_once(scripted, monkeypatch):
    monkeypatch.setattr(node_link, "MEASUREMENT_BATCH", 2)
    location = f.make_location(scripted.ours, name="Halle Nord", project_id=880200)
    device = f.make_device(location, hardware="smartex dm", type="smartbox")
    measurements = [f.make_measurement(device, pairs=[10 + index, 20 + index], temperature=20.5) for index in range(3)]

    result = _run()

    assert (result["pushed"], result["measurements"]) == (2, 3)
    assert scripted.root.objects[("device", device.raw_hash)]["data"]["hardware"] == "smartex dm"
    assert [item["id"] for item in scripted.root.measured] == [item.pk for item in measurements]
    sent = scripted.root.measured[0]
    assert (sent["device"], sent["wirkpotenzial"], sent["temperature"]) == (device.raw_hash, [10, 20], 20.5)
    assert sent["last_fetched"] == measurements[0].last_fetched.isoformat()

    assert _run()["measurements"] == 0
    newest = f.make_measurement(device, pairs=[99, 98])
    assert _run()["measurements"] == 1
    assert scripted.root.measured[-1]["id"] == newest.pk and len(scripted.root.measured) == 4


def test_measurements_wait_while_the_root_does_not_know_the_device(scripted):
    device = f.make_device(f.make_location(scripted.ours, project_id=880210))
    f.make_measurement(device, pairs=[10])
    scripted.root.measurement_status = "unknown_device"

    result = _run(expected_problems=1)

    assert result["problems"][0]["code"] == "unknown_device" and result["measurements"] == 0
    scripted.root.measurement_status = "stored"
    assert _run()["measurements"] == 1


def test_a_device_the_root_has_is_taken_with_its_location(scripted):
    location_uid, raw_hash = _uid(), f.unique("device")
    scripted.root.objects = {
        ("location", location_uid): {"kind": "location", "uid": location_uid, "hash": "h1",
                                     "data": {"name": "Halle Nord", "project_id": 880220}},
        ("device", raw_hash): {"kind": "device", "uid": raw_hash, "hash": "h2",
                               "data": {"location": location_uid, "hardware": "smartex mx"}},
    }
    # Known here already (it reported in before the project arrived).
    known = ProgeoDevice.objects.using(DB).create(raw_hash=raw_hash, hardware="unbekannt")

    assert _run()["pulled"] == 2

    known.refresh_from_db()
    assert known.hardware == "smartex mx" and known.location.name == "Halle Nord"
    assert known.location.account_id == scripted.ours.pk


# -- node: when a run starts -----------------------------------------------------

def test_changes_on_a_linked_node_queue_a_run(scripted, monkeypatch, settings, django_capture_on_commit_callbacks):
    queued = []
    monkeypatch.setattr(node_link, "request_sync", lambda *args, **kwargs: queued.append(1))

    with django_capture_on_commit_callbacks(execute=True):
        location = f.make_location(scripted.ours)
    assert len(queued) == 1

    with django_capture_on_commit_callbacks(execute=True):
        f.make_measurement(f.make_device(location), pairs=[10])
    assert len(queued) == 3  # the device, its measurement

    # What the sync writes itself is no change to hand back.
    with django_capture_on_commit_callbacks(execute=True), node_objects.applying():
        f.make_location(scripted.ours)
    assert len(queued) == 3

    settings.PROGEO_CONFIG_IS_NODE_SERVER = False
    with django_capture_on_commit_callbacks(execute=True):
        f.make_location(scripted.ours)
    assert len(queued) == 3


def test_request_sync_queues_one_run_for_many_changes(scripted, monkeypatch):
    from progeo.tasks import node_sync

    started = []
    monkeypatch.setattr(node_sync, "apply_async", lambda **kwargs: started.append(kwargs))

    assert node_link.request_sync() is True
    assert node_link.request_sync() is False
    assert started == [{"kwargs": {"trigger": "change"}, "countdown": node_link.CHANGE_DELAY, "retry": False}]


def test_request_sync_does_nothing_unlinked(node_server, monkeypatch):
    from progeo.tasks import node_sync

    monkeypatch.setattr(node_sync, "apply_async", lambda **kwargs: pytest.fail("queued without a link"))

    assert node_link.request_sync() is False
