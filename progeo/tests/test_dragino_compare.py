"""The checks of the parallel run (helper/dragino_compare.py): the old
script's table next to the portal, and the gap report of the packet log.
Invented IMEIs and projects only."""
import json
from datetime import UTC, datetime, timedelta

import pytest

from progeo.helper import dragino_compare as compare
from progeo.helper import dragino_ingest as ingest
from progeo.helper import dragino_log as log
from progeo.helper import dragino_registry as registry
from progeo.tests import factories as f

IMEI, NEW_IMEI, OTHER = "861234500000017", "861234500000033", "861234500000025"
PROJECT = 990131

pytestmark = pytest.mark.django_db(databases=["unit_tests", "default"])


def _body(imei, message_id, measured, vdc=1.98, idc=0.4, battery=3.61, signal=21):
    stamp = measured.strftime("%Y/%m/%d %H:%M:%S")
    value = {"1": [idc, vdc, stamp], "IMEI": imei, "battery": battery, "signal": signal, "time": stamp}
    received = measured + timedelta(seconds=5)
    return {"payload": {"type": "JSON", "value": value}, "received": str(int(received.timestamp() * 1000)),
            "id": message_id, "type": "TELEMETRY_DATA"}


def _ingest(*bodies):
    ingest.ingest_packets([log.packet_of(body, "122") for body in bodies], apply=True)


WHEN = datetime(2026, 3, 1, 9, 15, tzinfo=UTC)
BODY = _body(IMEI, "1-a", WHEN)


def _row(body=BODY, project=PROJECT, point=2, **values):
    """A row of the old table: the sensor's UTC clock read as local time (CET: an hour early)."""
    value = body["payload"]["value"]
    measured = datetime.strptime(value["1"][2], "%Y/%m/%d %H:%M:%S").replace(tzinfo=UTC)
    row = {"imei": value["IMEI"], "project_id": project, "mpkt": point, "vdc_input": value["1"][1],
           "idc_input": value["1"][0], "battery": value["battery"], "signal": value["signal"],
           "ts": (measured - timedelta(hours=1)).timestamp(), "raw_json": json.dumps(body)}
    row.update(values)
    return row


@pytest.fixture
def location():
    location = f.make_location(f.make_account(), project_id=PROJECT)
    f.make_measure_point(location, 2)
    return location


@pytest.fixture
def sensor(location):
    return registry.register({"imei": IMEI, "location_id": location.pk, "label": "smartex io 2",
                              "measure_point": 2})


def _only(report):
    assert len(report["rows"]) == 1
    return report["rows"][0]


# ---------------------------------------------------------------------------- old table

def test_the_same_packet_with_the_same_values_is_ok(sensor):
    _ingest(BODY)

    report = compare.compare_old_table([_row()])

    row = _only(report)
    assert (row["status"], row["project"], row["point"], row["packet"]) == (compare.OK, str(PROJECT), 2, "1-a")
    assert row["notes"] == ["old time +1 h off"]
    assert report["time_offset_hours"] == {1.0: 1} and report["counts"] == {compare.OK: 1}


def test_other_values_and_another_assignment_differ(sensor):
    _ingest(BODY)

    row = _only(compare.compare_old_table([_row(point=5, vdc_input=1.5, signal=18)]))

    assert row["status"] == compare.DIFFERS
    assert f"assigned {PROJECT}/5 old, {PROJECT}/2 new" in row["notes"]
    assert "vdc 1.5 -> 1.98" in row["notes"] and "signal 18.0 -> 21.0" in row["notes"]


def test_a_packet_not_stored_is_not_imported_yet_or_missing(sensor):
    assert _only(compare.compare_old_table([_row()]))["status"] == compare.NOT_IMPORTED

    earlier = compare.compare_old_table([_row()], last_import=(WHEN - timedelta(hours=1)).isoformat())
    later = compare.compare_old_table([_row()], last_import=(WHEN + timedelta(hours=1)).isoformat())

    assert _only(earlier)["status"] == compare.NOT_IMPORTED
    assert _only(later)["status"] == compare.MISSING


def test_sensors_only_the_old_table_knows(sensor):
    other = _body(OTHER, "3-a", WHEN)

    report = compare.compare_old_table([_row(other), _row(other, project="", point=None, imei=NEW_IMEI)])

    statuses = {row["imei"]: row["status"] for row in report["rows"]}
    assert statuses == {OTHER: compare.NOT_REGISTERED, NEW_IMEI: compare.ONLY_OLD}


def test_a_replaced_sensor_still_sending_is_outside_its_validity(sensor):
    registry.replace(IMEI, NEW_IMEI, (WHEN - timedelta(days=1)).isoformat())

    assert _only(compare.compare_old_table([_row()]))["status"] == compare.OUTSIDE


def test_a_row_without_sensor_time_has_no_offset(sensor):
    body = _body(IMEI, "1-a", WHEN)
    del body["payload"]["value"]["time"]
    _ingest(body)

    report = compare.compare_old_table([_row(body, ts=WHEN.timestamp())])

    assert _only(report)["status"] == compare.OK and report["time_offset_hours"] == {0.0: 1}


def test_the_export_is_read_as_list_or_data_object():
    rows = [{"imei": IMEI}, {"imei": ""}, "x"]

    assert compare.load_old_table(json.dumps(rows).encode()) == [{"imei": IMEI}]
    assert compare.load_old_table(json.dumps({"data": rows}).encode("utf-8-sig")) == [{"imei": IMEI}]
    with pytest.raises(registry.RegistryError):
        compare.load_old_table(b"<html>")


# ---------------------------------------------------------------------------- log report

def test_log_report_finds_gaps_outages_and_values_missing_in_the_portal(sensor):
    day = timedelta(days=1)
    stored = [_body(IMEI, f"1-{n}", WHEN + n * timedelta(hours=6)) for n in range(3)]
    not_stored = _body(IMEI, "1-x", WHEN + 4 * day)  # after the receiver outage, not imported
    other = [_body(OTHER, "3-a", WHEN), _body(OTHER, "3-b", WHEN + 4 * day + timedelta(hours=1))]
    _ingest(*stored)
    packets = [log.packet_of(body, "122") for body in [*stored, stored[0], not_stored, *other]]

    report = compare.log_report(packets, gap_hours=24)

    assert report["packets"] == 6  # the doubled message once
    by_imei = {item["imei"]: item for item in report["imeis"]}
    assert by_imei[IMEI]["registered"] and by_imei[IMEI]["gaps"] == 1
    assert (by_imei[IMEI]["values"], by_imei[IMEI]["missing_in_portal"]) == (4, 1)
    assert by_imei[IMEI]["first_missing"] == [(WHEN + 4 * day).isoformat()]
    assert not by_imei[OTHER]["registered"] and "values" not in by_imei[OTHER]
    assert by_imei[OTHER]["longest_gap_hours"] == 97.0
    # Nothing from any sensor between day 0, 21:15 and day 4, 09:15: the receiver was down.
    outage = report["receiver_outages"]
    assert len(outage) == 1 and outage[0]["hours"] == 84.0
    assert any("receiver outages" in line for line in compare.format_log_report(report))
