"""Onboarding of Dragino sensors from the production list
(helper/dragino_onboarding.py, helper/table_file.py, POST /v1/dragino/sensor-list/).
Invented IMEIs/ICCIDs and passwords only."""
import io
import json
import zipfile
from datetime import UTC, datetime
from xml.sax.saxutils import escape

import pytest
from django.core.files.uploadedfile import SimpleUploadedFile

from progeo.helper import dragino_ingest as ingest
from progeo.helper import dragino_log as log
from progeo.helper import dragino_onboarding as onboarding
from progeo.helper import dragino_registry as registry
from progeo.helper.table_file import TableError, is_scientific, read_rows
from progeo.tests import factories as f
from progeo.v1.models import ProgeoDevice, ProgeoMeasurement, ProgeoMeasurePoint

DB = "default"
IMEI_1, IMEI_2, IMEI_3, IMEI_OLD = "861234500000017", "861234500000025", "861234500000033", "861234500000041"
ICCID_1, ICCID_2 = "8988228000000000017", "8988228000000000025"
HEADER = ["Sensorbezeichnung", "IMEI", "PW", "ICCID", "Widerstand Spannungsteiler", "SW"]

pytestmark = pytest.mark.django_db(databases=["unit_tests", "default"])


def _xlsx(rows):
    """A minimal .xlsx: str cells as shared strings, int cells as numbers,
    ("inline", text) as inline strings, ("number", raw) as a raw number."""
    strings, sheet_rows = [], []
    for number, row in enumerate(rows, start=1):
        cells = []
        for column, value in enumerate(row):
            ref = f"{chr(65 + column)}{number}"
            if isinstance(value, tuple) and value[0] == "inline":
                cells.append(f'<c r="{ref}" t="inlineStr"><is><t>{escape(value[1])}</t></is></c>')
            elif isinstance(value, tuple):
                cells.append(f'<c r="{ref}"><v>{value[1]}</v></c>')
            elif isinstance(value, int):
                cells.append(f'<c r="{ref}"><v>{value}</v></c>')
            elif value:
                strings.append(value)
                cells.append(f'<c r="{ref}" t="s"><v>{len(strings) - 1}</v></c>')
        sheet_rows.append(f'<row r="{number}">{"".join(cells)}</row>')
    main = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"'
    rel = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        archive.writestr("xl/workbook.xml", f'<workbook {main} {rel}><sheets>'
                                            '<sheet name="Liste" sheetId="1" r:id="rId1"/></sheets></workbook>')
        archive.writestr("xl/_rels/workbook.xml.rels",
                         '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                         '<Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>')
        archive.writestr("xl/sharedStrings.xml", f'<sst {main}>' + "".join(
            f"<si><t>{escape(text)}</t></si>" for text in strings) + "</sst>")
        archive.writestr("xl/worksheets/sheet1.xml", f'<worksheet {main}><sheetData>{"".join(sheet_rows)}'
                                                     "</sheetData></worksheet>")
    return buffer.getvalue()


def _csv(rows):
    return "\r\n".join(";".join(str(cell) for cell in row) for row in rows).encode("utf-8")


@pytest.fixture
def location():
    location = f.make_location(f.make_account(), project_id=990125)
    for point in (1, 2, 9):
        f.make_measure_point(location, point)
    return location


def _by_imei(result):
    return {row["imei"]: row for row in result["rows"]}


# ---------------------------------------------------------------------------- reading files

def test_xlsx_with_title_row_numbers_and_inline_strings():
    data = _xlsx([["Nummerierung Smartex IO Punktsensoren-9999"], HEADER,
                  ["smartex io 1", int(IMEI_1), "geheim-1", ("inline", ICCID_1), "10000 (Real 9950)", "v1.2.5"]])

    rows = read_rows(data, "liste.xlsx")

    assert rows[2] == ["smartex io 1", IMEI_1, "geheim-1", ICCID_1, "10000 (Real 9950)", "v1.2.5"]


def test_an_iccid_saved_as_excel_number_is_refused_not_stored_wrong(location):
    # Excel keeps 15 digits: the ICCID's last digits are gone already.
    data = _xlsx([HEADER, ["smartex io 1", int(IMEI_1), "", ("number", "8.9882280000000004E+18"), 10000, "v1"]])

    row = onboarding.preview(data, "liste.xlsx", location.pk)["rows"][0]

    assert is_scientific(read_rows(data)[1][3])
    assert row["status"] == "invalid" and "format the column as text" in row["reason"]


def test_csv_from_excel_in_windows_encoding():
    data = f"Sensorbezeichnung;IMEI;Widerstand Spannungsteiler\r\nsmartex io Süd;{IMEI_1};10000\r\n"

    assert read_rows(data.encode("cp1252"), "liste.csv")[1][0] == "smartex io Süd"


@pytest.mark.parametrize("data, name", [(b"PK\x03\x04broken", "liste.xlsx"), (b"\xd0\xcf\x11\xe0", "alt.xls")])
def test_unreadable_files_are_refused(data, name):
    with pytest.raises(TableError):
        read_rows(data, name)


# ---------------------------------------------------------------------------- preview

def test_preview_classifies_the_rows_and_never_returns_the_password(location):
    registry.register({"imei": IMEI_2, "location_id": location.pk, "label": "smartex io 2", "firmware": "v1.2.4",
                       "measure_point": 2})
    data = _csv([HEADER,
                 ["smartex io 1", IMEI_1, "geheim-1", ICCID_1, "10000 (Real 9950)", "v1.2.5"],
                 ["smartex io 2", IMEI_2, "geheim-2", ICCID_2, "10000", "v1.2.5"],
                 ["smartex io 3", "12345", "geheim-3", "", "10000", "v1.2.5"],
                 ["", "", "", "", "", ""]])

    result = onboarding.preview(data, "liste.csv", location.pk)

    rows = _by_imei(result)
    assert rows[IMEI_1]["status"] == "new"
    assert (rows[IMEI_1]["measure_point"], rows[IMEI_1]["divider_ohm"], rows[IMEI_1]["divider_real_ohm"]) == (
        1, 10000, 9950)
    assert rows[IMEI_2]["status"] == "changed" and rows[IMEI_2]["changes"] == ["iccid", "firmware"]
    assert rows["12345"]["status"] == "invalid" and rows["12345"]["row"] == 4
    assert result["counts"] == {"new": 1, "changed": 1, "invalid": 1}
    assert result["location"]["id"] == location.pk
    assert "geheim" not in json.dumps(onboarding.public(result)) and "_entry" not in json.dumps(
        onboarding.public(result))
    assert registry.load()[IMEI_2]["firmware"] == "v1.2.4"  # nothing written


def test_a_swap_in_the_list_is_a_conflict_until_it_is_registered(location):
    data = _csv([HEADER,
                 ["smartex io 9 (neu)", IMEI_3, "", "", "10000", "v1.2.4"],
                 ["smartex io 9 (alt)", IMEI_OLD, "", "", "-", "v1.2.4"]])

    first = _by_imei(onboarding.preview(data, "liste.csv", location.pk))
    assert [first[imei]["status"] for imei in (IMEI_3, IMEI_OLD)] == ["conflict", "conflict"]
    assert "register the swap" in first[IMEI_3]["reason"]
    assert (first[IMEI_3]["swap_with"], first[IMEI_OLD]["swap_with"]) == (IMEI_OLD, IMEI_3)

    # Neither is registered: the new one's row says where (as the modal sends it).
    new = first[IMEI_3]
    registry.replace(IMEI_OLD, IMEI_3, "2026-03-06", location_id=location.pk, label=new["label"],
                     measure_point=new["measure_point"], divider_ohm=new["divider_ohm"], firmware=new["firmware"])
    second = _by_imei(onboarding.preview(data, "liste.csv", location.pk))
    assert second[IMEI_3]["status"] == "unchanged" and second[IMEI_OLD]["status"] == "changed"
    assert registry.load()[IMEI_OLD]["valid_until"].startswith("2026-03-06")


def test_a_point_or_sensor_of_another_location_is_a_conflict(location):
    other = f.make_location(f.make_account(), project_id=990126)
    registry.register({"imei": IMEI_1, "location_id": other.pk, "label": "smartex io 1"})
    registry.register({"imei": IMEI_3, "location_id": location.pk, "label": "smartex io 2", "measure_point": 2})
    data = _csv([HEADER, ["smartex io 1", IMEI_1, "", "", "", ""], ["smartex io 2", IMEI_2, "", "", "", ""],
                 ["smartex io 7", IMEI_OLD, "", "", "", ""]])

    rows = _by_imei(onboarding.preview(data, "liste.csv", location.pk))

    assert rows[IMEI_1]["status"] == "conflict" and str(other.pk) in rows[IMEI_1]["reason"]
    assert rows[IMEI_2]["status"] == "conflict" and IMEI_3 in rows[IMEI_2]["reason"]
    assert rows[IMEI_OLD]["status"] == "new" and "no measuring point 7" in rows[IMEI_OLD]["note"]


def test_unknown_location_and_list_without_imei_are_refused(location):
    with pytest.raises(registry.RegistryError, match="does not exist"):
        onboarding.preview(_csv([HEADER]), "liste.csv", 987654321)
    with pytest.raises(registry.RegistryError, match="no IMEI column"):
        onboarding.preview(_csv([["Name", "Nummer"], ["a", IMEI_1]]), "liste.csv", location.pk)


# ---------------------------------------------------------------------------- apply

def _sent_before(imei):
    """A packet of a not yet registered sensor: kept on a placeholder."""
    body = {"payload": {"type": "JSON", "value": {"1": [0, 1.97, "2026/03/01 09:00:00"], "IMEI": imei,
                                                  "battery": 3.6, "signal": 20, "time": "2026/03/01 09:00:00"}},
            "received": str(int(datetime(2026, 3, 1, 9, 0, 5, tzinfo=UTC).timestamp() * 1000)),
            "id": f"1-{imei}", "type": "TELEMETRY_DATA", "device": {"iccid": ICCID_1}}
    ingest.ingest_packets([log.packet_of(body, "122")], apply=True)


def test_apply_registers_creates_devices_links_points_and_moves_old_data(location):
    _sent_before(IMEI_1)
    data = _csv([HEADER, ["smartex io 1", IMEI_1, "geheim", ICCID_1, "10000", "v1.2.5"],
                 ["smartex io 2", IMEI_2, "geheim", "", "10000", "v1.2.5"]])
    result = onboarding.preview(data, "liste.csv", location.pk)
    assert _by_imei(result)[IMEI_1]["unassigned_packets"] == 1

    applied = onboarding.apply(result)

    assert sorted(applied["registered"]) == [IMEI_1, IMEI_2]
    device = ProgeoDevice.objects.using(DB).get(raw_hash=IMEI_1)
    assert (device.mac, device.location_id, device.version) == ("smartex io 1", location.pk, "v1.2.5")
    assert ProgeoMeasurePoint.objects.using(DB).get(location=location, sensor_order=1).device_id == device.pk
    rows = list(ProgeoMeasurement.objects.using(DB).filter(device=device))
    assert len(rows) == 1 and rows[0].temperature == pytest.approx(22.7, abs=0.1)
    assert ingest.unassigned_sensors() == []
    assert "geheim" not in json.dumps(registry.load())
    # Again: nothing left to do.
    assert {row["status"] for row in onboarding.preview(data, "liste.csv", location.pk)["rows"]} == {"unchanged"}


def test_apply_leaves_the_device_to_the_sensor_there_now(location):
    registry.register({"imei": IMEI_OLD, "location_id": location.pk, "label": "smartex io 9", "measure_point": 9})
    new = registry.replace(IMEI_OLD, IMEI_3, "2026-03-06", firmware="v1.2.5")[1]
    ingest.sync_device(new, apply=True)
    data = _csv([HEADER, ["smartex io 9 (alt)", IMEI_OLD, "", "", "-", "v1.2.4"]])

    onboarding.apply(onboarding.preview(data, "liste.csv", location.pk))

    assert registry.load()[IMEI_OLD]["firmware"] == "v1.2.4"
    device = ProgeoDevice.objects.using(DB).get(raw_hash=IMEI_OLD)
    assert (device.mac, device.version) == ("smartex io 9", "v1.2.5")


# ---------------------------------------------------------------------------- API

def test_staff_preview_then_apply_by_upload(api_client, location):
    api_client.force_authenticate(user=f.make_user(staff=True, is_superuser=True))
    data = _xlsx([HEADER, ["smartex io 1", int(IMEI_1), "geheim", ("inline", ICCID_1), "10000", "v1.2.5"]])

    def post(**extra):
        return api_client.post("/v1/dragino/sensor-list/", {
            "file": SimpleUploadedFile("Nummerierung.xlsx", data), "location_id": location.pk, **extra},
            format="multipart")

    preview = post()
    assert preview.status_code == 200, preview.content
    assert preview.json()["rows"][0]["status"] == "new" and "applied" not in preview.json()
    assert registry.load() == {}
    applied = post(apply="1")
    assert applied.json()["applied"]["registered"] == [IMEI_1]
    assert "geheim" not in applied.content.decode()
    assert registry.load()[IMEI_1]["iccid"] == ICCID_1


def test_staff_enter_a_swap_of_two_unregistered_sensors(api_client, location):
    api_client.force_authenticate(user=f.make_user(staff=True, is_superuser=True))
    _sent_before(IMEI_OLD)

    response = api_client.post("/v1/dragino/replace/", {
        "old_imei": IMEI_OLD, "new_imei": IMEI_3, "since": "2026-03-06", "location_id": location.pk,
        "label": "smartex io 9 (neu)", "measure_point": 9, "sensor_type": "io_point"}, format="json")

    assert response.status_code == 200, response.content
    sensors = registry.load()
    assert sensors[IMEI_OLD]["device"] == sensors[IMEI_3]["device"] == IMEI_3
    # The old sensor's packet (before the swap) is at the measuring point now.
    device = ProgeoDevice.objects.using(DB).get(raw_hash=IMEI_3)
    assert ProgeoMeasurement.objects.using(DB).filter(device=device).count() == 1
    assert ProgeoMeasurePoint.objects.using(DB).get(location=location, sensor_order=9).device_id == device.pk


def test_upload_errors_and_customers(api_client, location):
    api_client.force_authenticate(user=f.make_user(staff=True, is_superuser=True))
    assert api_client.post("/v1/dragino/sensor-list/", {"location_id": location.pk},
                           format="multipart").json()["reason"] == "no file"
    wrong = api_client.post("/v1/dragino/sensor-list/", {"file": SimpleUploadedFile("x.csv", _csv([HEADER])),
                                                          "location_id": 987654321}, format="multipart")
    assert wrong.status_code == 400 and "does not exist" in wrong.json()["reason"]

    api_client.force_authenticate(user=f.make_user())
    assert api_client.post("/v1/dragino/sensor-list/", {}, format="multipart").status_code == 403
