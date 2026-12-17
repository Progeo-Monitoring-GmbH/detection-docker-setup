"""The Dragino receiver /dragino/dragino.php (progeo/v1/legacy/dragino.py):
the 1NCE platform posts the packets straight to the portal, which stores them
like the log import and keeps them in a dragino.txt of its own."""
import json

import pytest
from django.test import override_settings

from progeo.helper import dragino_ingest as ingest
from progeo.helper import dragino_log as log
from progeo.helper import dragino_registry as registry
from progeo.tests import factories as f
from progeo.tests.test_dragino_ingest import ICCID, IMEI, OTHER_IMEI, PACKET_1, PACKET_2, UNKNOWN
from progeo.v1.models import ProgeoMeasurement

DB = "default"
URL = "/dragino/dragino.php?data_dragino=122"

pytestmark = pytest.mark.django_db(databases=["unit_tests", "default"])


@pytest.fixture
def sensor():
    location = f.make_location(f.make_account(), project_id=990125)
    return registry.register({"imei": IMEI, "location_id": location.pk, "label": "smartex io 1",
                              "divider_ohm": 10000, "firmware": "v1.2.5", "iccid": ICCID})


def _post(client, body, **extra):
    return client.post(URL, json.dumps(body) if not isinstance(body, str) else body,
                       content_type="application/json", **extra)


def _rows(raw_hash):
    return list(ProgeoMeasurement.objects.using(DB).filter(device__raw_hash=raw_hash).order_by("last_fetched"))


def test_a_registered_sensor_is_stored_at_its_measuring_point(client, sensor):
    response = _post(client, PACKET_1)

    assert response.status_code == 200, response.content
    assert [m.raw_data["dragino"]["packet_id"] for m in _rows(IMEI)] == ["1-a", "1-a"]

    # The platform sends it again, the log import reads it too: stored once.
    assert _post(client, PACKET_1).status_code == 200
    ingest.ingest_packets([ingest.packet_of(PACKET_2, "122")], apply=True)
    assert len(_rows(IMEI)) == 3


def test_an_unknown_sensor_is_kept_unconverted(client, sensor):
    assert _post(client, UNKNOWN).status_code == 200

    assert _rows(OTHER_IMEI)[0].raw_data["raw"]["IMEI"] == OTHER_IMEI
    assert [row["imei"] for row in ingest.unassigned_sensors()] == [OTHER_IMEI]


def test_platform_messages_without_telemetry_are_accepted(client):
    lifecycle = {"type": "LIFECYCLE", "id": "x-1", "device": {"iccid": ICCID}}

    assert _post(client, lifecycle).status_code == 200
    assert client.get(URL).status_code == 200
    assert not ProgeoMeasurement.objects.using(DB).exists()


def test_a_broken_body_is_refused(client):
    assert _post(client, '{"payload": {broken').status_code == 400


def test_a_packet_that_could_not_be_stored_is_answered_500(client, sensor, monkeypatch):
    def fail(*args, **kwargs):
        raise RuntimeError("database gone")

    monkeypatch.setattr(ingest, "ingest_packets", fail)

    assert _post(client, PACKET_1).status_code == 500  # the platform retries


def test_every_request_is_logged_in_the_old_format(client, sensor, tmp_path):
    path = tmp_path / "dragino" / "dragino.txt"
    with override_settings(DRAGINO_RECEIVER_LOG=str(path)):
        _post(client, PACKET_1)
        _post(client, UNKNOWN)

    packets, stats, _consumed = log.parse_log(path.read_bytes())
    assert [(p.id, p.data_dragino) for p in packets] == [("1-a", "122"), ("1-c", "122")]
    assert stats["packets"] == 2

    # Re-imported from that file: nothing new.
    report = ingest.sync(apply=True, sources=[("dragino.txt", path.read_bytes())])
    assert report["stored"] == 0 and not report["errors"]


def test_no_csrf_token_needed(client, sensor):
    csrf_client = type(client)(enforce_csrf_checks=True)

    assert _post(csrf_client, PACKET_1).status_code == 200
