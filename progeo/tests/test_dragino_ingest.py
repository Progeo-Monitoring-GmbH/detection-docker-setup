"""The Dragino NB-IoT import for every project: the registry
(helper/dragino_registry.py), the conversion per sensor type
(helper/dragino_convert.py), the robust incremental reading of the log
(helper/dragino_log.py) and the import (helper/dragino_ingest.py)."""
import json
from datetime import UTC, datetime

import pytest
from django.contrib.auth.models import User

from progeo.helper import dragino_ingest as ingest
from progeo.helper import dragino_log as log
from progeo.helper import dragino_registry as registry
from progeo.helper.dragino import DRAGINO_HARDWARE
from progeo.helper.dragino_convert import convert, kty81_210_celsius
from progeo.tests import factories as f
from progeo.v1.models import ProgeoDevice, ProgeoMeasurement, SystemConfig

DB = "default"
IMEI = "861234500000017"
NEW_IMEI = "861234500000033"
OTHER_IMEI = "861234500000025"
ICCID = "8988228000000000017"

pytestmark = pytest.mark.django_db(databases=["unit_tests", "default"])


def _body(imei, message_id, received, series, battery=3.61, signal=21, idc=0):
    """A 1NCE request body: series [(vdc, "YYYY/MM/DD hh:mm:ss")], newest first."""
    value = {str(index + 1): [idc, vdc, stamp] for index, (vdc, stamp) in enumerate(series)}
    value.update({"IMEI": imei, "Model": "PS-NB", "battery": battery, "signal": signal, "time": series[0][1]})
    return {"payload": {"type": "JSON", "value": value}, "received": str(int(received.timestamp() * 1000)),
            "id": message_id, "type": "TELEMETRY_DATA", "device": {"iccid": ICCID}}


def _entry(body, method="POST", raw=None):
    text = raw if raw is not None else json.dumps(body)
    return (f"-----------------------------\nTime: 2026-03-01T10:00:00+01:00\nMethod: {method}\n"
            f"URI: /dragino/dragino.php?data_dragino=122\nHeaders:\n  User-Agent: axios/1.9.0\nBody:\n{text}\n\n")


PACKET_1 = _body(IMEI, "1-a", datetime(2026, 3, 1, 9, 0, 5, tzinfo=UTC),
                 [(1.97, "2026/03/01 09:00:00"), (1.96, "2026/03/01 08:45:00")])
PACKET_2 = _body(IMEI, "1-b", datetime(2026, 3, 1, 9, 15, 5, tzinfo=UTC),
                 [(1.98, "2026/03/01 09:15:00"), (1.97, "2026/03/01 09:00:00")], idc=0.4)
UNKNOWN = _body(OTHER_IMEI, "1-c", datetime(2026, 3, 1, 9, 30, 0, tzinfo=UTC), [(0, "2026/03/01 09:30:00")])


@pytest.fixture
def location():
    return f.make_location(f.make_account(), project_id=990124)


@pytest.fixture
def sensor(location):
    return registry.register({"imei": IMEI, "location_id": location.pk, "label": "smartex io 1",
                              "divider_ohm": 10000, "firmware": "v1.2.5", "iccid": ICCID})


def _rows(raw_hash=IMEI):
    return list(ProgeoMeasurement.objects.using(DB).filter(device__raw_hash=raw_hash).order_by("last_fetched"))


# ---------------------------------------------------------------------------- conversion

def test_kty_temperature_of_the_colleagues_plausibility_check():
    values = convert(0, 1.97, {"sensor_type": "io_point", "divider_ohm": 10000})

    assert values["r_kty_ohm"] == pytest.approx(1964.1, abs=0.1)
    assert values["temperature"] == pytest.approx(22.7, abs=0.1)
    assert values["wet_ma"] == 0


def test_the_measured_divider_and_supply_are_used():
    nominal = convert(0, 1.97, {"sensor_type": "io_point", "divider_ohm": 10000})
    real = convert(0, 1.97, {"sensor_type": "io_point", "divider_ohm": 10000, "divider_real_ohm": 9950})

    assert real["r_kty_ohm"] < nominal["r_kty_ohm"]
    assert real["divider_ohm"] == 9950


@pytest.mark.parametrize("vdc", [0, 12, 13, None, "x"])
def test_no_temperature_without_a_sensor(vdc):
    assert convert(0, vdc, {"sensor_type": "io_point"})["temperature"] is None


def test_kty_curve_ends():
    assert kty81_210_celsius(2000) == 25
    assert kty81_210_celsius(900) is None and kty81_210_celsius(5000) is None


def test_dm_dragino_uses_the_dm_resistances():
    values = convert(0, 1.9, {"sensor_type": "dm_dragino"})

    assert values["temperature"] is None
    assert values["r_vdc_ohm"] > 0


# ---------------------------------------------------------------------------- log

def test_parse_log_skips_broken_entries_instead_of_stopping():
    text = "".join([
        _entry(PACKET_1),
        _entry(None, raw='{"payload":{"type":"STRING","value":"aGVsbG8="},"type":"TELEMETRY_DATA"}'),
        _entry(None, raw='{"payload":{"encoding":"base64","type":"STRING","value":"+GNm"}}'),
        _entry(None, raw='{"payload": {broken'),
        _entry(None, method="GET", raw=""),
        _entry(PACKET_1),  # logged twice
        _entry(PACKET_2),
    ])

    packets, stats, consumed = log.parse_log(text.encode())

    assert [packet.id for packet in packets] == ["1-a", "1-b"]
    assert packets[0].iccid == ICCID and packets[0].data_dragino == "122"
    assert stats["packets"] == 2 and stats["logged twice"] == 1 and stats["broken JSON"] == 1
    assert stats["not a POST"] == 1 and stats["binary payload (base64, not decoded)"] == 1
    assert consumed == len(text.encode())


def test_an_entry_still_being_written_is_left_for_the_next_run():
    complete = _entry(PACKET_1)
    text = complete + _entry(None, raw='{"payload":{"type":"JSON","value":{"1":[0,1.9')

    packets, stats, consumed = log.parse_log(text.encode(), final=False)

    assert [packet.id for packet in packets] == ["1-a"]
    assert stats["incomplete (next run)"] == 1
    assert text.encode()[consumed:].lstrip().startswith(b"Time:")


class _Server:
    """dragino.txt / dragino_old.txt as the old server serves them (Range)."""

    def __init__(self, files):
        self.files = files

    def __call__(self, url, start=None, end=None):
        data = self.files[url.rsplit("/", 1)[1]]
        if start is not None and start >= len(data) > 0:
            return 416, b"", len(data)
        part = data[start or 0:(end + 1) if end is not None else None]
        return 206, part, len(data)


def test_read_new_reads_only_the_appended_part(monkeypatch):
    first = _entry(PACKET_1).encode()
    server = _Server({"dragino.txt": first, "dragino_old.txt": b""})
    monkeypatch.setattr(log, "_open", server)
    parts, state = log.read_new({})
    _packets, _stats, consumed = log.parse_log(parts[0][1], final=False)
    state["dragino.txt"]["offset"] += consumed

    server.files["dragino.txt"] = first + _entry(PACKET_2).encode()
    parts, _ = log.read_new(state)

    assert [p.id for p in log.parse_log(parts[0][1])[0]] == ["1-b"]


def test_read_new_finishes_the_archive_after_a_rotation(monkeypatch):
    first = _entry(PACKET_1).encode()
    old = first + _entry(PACKET_2).encode()
    server = _Server({"dragino.txt": first, "dragino_old.txt": b""})
    monkeypatch.setattr(log, "_open", server)
    parts, state = log.read_new({})
    state["dragino.txt"]["offset"] += len(first)

    # Rotated: the old file (with one more entry) became the archive.
    server.files.update({"dragino_old.txt": old, "dragino.txt": _entry(UNKNOWN).encode()})
    parts, new_state = log.read_new(state)

    assert [(name, [p.id for p in log.parse_log(data)[0]]) for name, data, _final in parts] == [
        ("dragino_old.txt", ["1-b"]), ("dragino.txt", ["1-c"])]
    assert new_state["rotated"] is True and new_state["dragino.txt"]["offset"] == 0


# ---------------------------------------------------------------------------- registry

def test_registry_is_kept_in_system_config(sensor):
    row = SystemConfig.objects.using(DB).get(key=registry.KEY)

    assert row.value["sensors"][IMEI]["label"] == "smartex io 1"
    assert registry.register({"imei": IMEI, "firmware": "v1.2.6"})["label"] == "smartex io 1"  # merged


@pytest.mark.parametrize("entry", [
    {"imei": "123", "location_id": 1},
    {"imei": IMEI},
    {"imei": IMEI, "location_id": 1, "sensor_type": "lorawan"},
    {"imei": IMEI, "location_id": 1, "valid_from": "2026-03-06", "valid_until": "2026-03-01"},
])
def test_invalid_entries_are_refused(entry):
    with pytest.raises(registry.RegistryError):
        registry.normalize(entry)


# ---------------------------------------------------------------------------- import

def _packets(*bodies):
    return [log.packet_of(body, "122") for body in bodies]


def test_registered_sensor_stores_every_datalog_value_once(sensor, location):
    report = ingest.ingest_packets(_packets(PACKET_1, PACKET_2), apply=True)

    device = ProgeoDevice.objects.using(DB).get(raw_hash=IMEI)
    assert device.type == ProgeoDevice.DeviceType.SMARTEX_IO
    assert (device.hardware, device.mac, device.version, device.location_id) == (
        DRAGINO_HARDWARE, "smartex io 1", "v1.2.5", location.pk)
    rows = _rows()
    # 09:00 came in both packets: once. Each at its own time (UTC).
    assert [ingest._aware(m.last_fetched).astimezone(UTC).strftime("%H:%M") for m in rows] == [
        "08:45", "09:00", "09:15"]
    assert report["assigned"][0]["duplicates"] == 1
    assert rows[1].temperature == pytest.approx(22.7, abs=0.1)
    # Battery and signal belong to the packet: on its newest value only.
    assert [m.battery_v for m in rows] == [None, 3.61, 3.61]
    newest = rows[-1].raw_data["dragino"]
    assert (newest["idc_ma"], newest["signal"], newest["iccid"], newest["packet_id"]) == (0.4, 21, ICCID, "1-b")
    assert rows[0].raw_data["dragino"]["imei"] == IMEI

    assert ingest.ingest_packets(_packets(PACKET_1, PACKET_2), apply=True)["assigned"][0]["new"] == 0
    assert len(_rows()) == 3


def test_dry_run_writes_nothing(sensor):
    report = ingest.ingest_packets(_packets(PACKET_1), apply=False)

    assert report["assigned"][0]["new"] == 2
    assert not ProgeoDevice.objects.using(DB).filter(raw_hash=IMEI).exists()


def test_unknown_imei_is_kept_unconverted_and_listed(sensor):
    ingest.ingest_packets(_packets(UNKNOWN), apply=True)

    placeholder = ProgeoDevice.objects.using(DB).get(raw_hash=OTHER_IMEI)
    assert placeholder.hardware == DRAGINO_HARDWARE
    assert _rows(OTHER_IMEI)[0].raw_data["raw"]["IMEI"] == OTHER_IMEI
    listed = ingest.unassigned_sensors()
    assert [row["imei"] for row in listed] == [OTHER_IMEI]
    assert listed[0]["packets"] == 1


def test_assigning_an_unknown_imei_moves_its_data_to_the_measuring_point(location):
    ingest.ingest_packets(_packets(PACKET_1), apply=True)  # not registered yet: placeholder
    assert _rows()[0].raw_data.get("raw")

    entry = registry.register({"imei": IMEI, "location_id": location.pk, "label": "smartex io 1"})
    report = ingest.reprocess([entry["imei"]], apply=True)[0]

    rows = _rows()
    assert report["new"] == 2 and report["replaced_rows"] == 1
    assert all("dragino" in m.raw_data and "raw" not in m.raw_data for m in rows)
    assert ingest.unassigned_sensors() == []


def test_a_replaced_sensor_keeps_the_history_at_its_measuring_point(sensor, location):
    registry.replace(IMEI, NEW_IMEI, "2026-03-01T09:10:00+00:00", firmware="v1.2.4")
    new_packet = _body(NEW_IMEI, "2-a", datetime(2026, 3, 1, 9, 30, 5, tzinfo=UTC), [(1.9, "2026/03/01 09:30:00")])
    late_old = _body(IMEI, "1-z", datetime(2026, 3, 2, 9, 0, 0, tzinfo=UTC), [(1.9, "2026/03/02 09:00:00")])

    report = ingest.ingest_packets(_packets(PACKET_1, new_packet, late_old), apply=True)

    rows = _rows(IMEI)  # the measuring point's device (the old IMEI's)
    assert [m.raw_data["dragino"]["imei"] for m in rows] == [IMEI, IMEI, NEW_IMEI]
    assert not ProgeoDevice.objects.using(DB).filter(raw_hash=NEW_IMEI).exists()
    assert report["outside_validity"] == {IMEI: 1}  # the old one after its replacement
    assert ProgeoDevice.objects.using(DB).get(raw_hash=IMEI).version == "v1.2.4"  # the new sensor's


def test_imei_endpoint_sends_registered_sensors_through_the_import(sensor, api_client):
    api_client.force_authenticate(user=User.objects.using(DB).order_by("id").first())

    response = api_client.post("/v1/device/sample/imei/", PACKET_1, format="json")

    assert response.status_code == 200, response.content
    assert response.json()["registered"] is True
    assert [m.raw_data["dragino"]["packet_id"] for m in _rows()] == ["1-a", "1-a"]


def test_sync_imports_local_files_and_reports_the_entries(sensor):
    data = (_entry(PACKET_1) + _entry(UNKNOWN) + _entry(None, raw="{broken")).encode()

    report = ingest.sync(apply=True, sources=[("dragino.txt", data)])

    assert report["stored"] == 2 and report["unassigned_imeis"] == [OTHER_IMEI]
    assert report["entries"]["broken JSON"] == 1


def test_a_message_in_archive_and_current_file_is_stored_once(sensor):
    # Seen in the real log: 4 messages are in dragino_old.txt and dragino.txt.
    sources = [("dragino_old.txt", _entry(UNKNOWN).encode()), ("dragino.txt", _entry(UNKNOWN).encode())]

    ingest.sync(apply=True, sources=sources)

    assert len(_rows(OTHER_IMEI)) == 1


# ---------------------------------------------------------------------------- API

def test_staff_list_register_and_unassigned(api_client, location):
    api_client.force_authenticate(user=f.make_user(staff=True, is_superuser=True))
    ingest.ingest_packets(_packets(UNKNOWN), apply=True)

    unassigned = api_client.get("/v1/dragino/unassigned/").json()["sensors"]
    assert [row["imei"] for row in unassigned] == [OTHER_IMEI]

    response = api_client.post("/v1/dragino/sensors/", {"imei": OTHER_IMEI, "location_id": location.pk,
                                                         "label": "smartex io 9"}, format="json")
    assert response.status_code == 200, response.content
    assert api_client.get("/v1/dragino/unassigned/").json()["sensors"] == []
    sensors = api_client.get("/v1/dragino/sensors/").json()["sensors"]
    assert [(s["imei"], s["label"], s["active"]) for s in sensors] == [(OTHER_IMEI, "smartex io 9", True)]
    assert sensors[0]["last_seen"]
    # Converted in place - the old row was not taken for a duplicate of itself.
    assert response.json()["reprocess"][0]["new"] == 1


def test_customers_cannot_see_the_sensors(api_client):
    api_client.force_authenticate(user=f.make_user())

    assert api_client.get("/v1/dragino/sensors/").status_code == 403
    assert api_client.post("/v1/dragino/sensors/", {"imei": IMEI}, format="json").status_code == 403
