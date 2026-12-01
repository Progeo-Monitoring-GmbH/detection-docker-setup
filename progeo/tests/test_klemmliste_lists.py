"""Several Klemmlisten of one location at once (helper/klemmliste_names.merge_lists,
status_viewset measure_points/klemmliste and klemmliste/apply with job_ids):
one list per measuring unit ("MEA 1" ... "MEA 6"), each on one device - in the
order of the lists on the devices in the order of their first sensor numbers -
the sensor names written, the points on their devices, the devices' ranges
one after another."""
import pytest
from django.conf import settings as django_settings
from django.core.files.uploadedfile import SimpleUploadedFile

from progeo.helper import airtable_documents, cad_import, klemmliste_names
from progeo.tests import factories as f
from progeo.v1.models import Account, ProgeoDevice, ProgeoMeasurePoint, ProgeoSensorMapping
from progeo.v1.viewsets import status_viewset

APPLY_URL = "/v1/status/measure_points/klemmliste/apply/"
READ_URL = "/v1/status/measure_points/klemmliste/"


def _rows(first, count):
    """A list of one measuring unit: names counted on over the project ("mx 10", ...),
    MUX and PIN from 1 - its device's inputs."""
    return [{"sensor": f"mx {first + n}", "mux": 1 + n // 16, "pin": 1 + n % 16, "position": 1 + n, "page": 1}
            for n in range(count)]


MEA1, MEA2, MEA3 = _rows(1, 9), _rows(10, 11), _rows(21, 4)


@pytest.fixture
def location():
    return f.make_location(Account.objects.using(f.DB).get(pk=1), project_id=937011, name="Testquartier Nord")


@pytest.fixture
def staff(api_client):
    user = f.make_user(staff=True)
    api_client.force_authenticate(user=user)
    return user


def _point(location, order, name=None):
    return ProgeoMeasurePoint.objects.using(f.DB).create(
        location=location, sensor_order=order, name=name, x=order, y=0, nx=0, ny=0, grid_x=0, grid_y=0)


def _plan_points(location, count=24, name="mx_{}"):
    """The points as the plan import numbers them: by their label ("mx_7" -> 7)."""
    for order in range(1, count + 1):
        _point(location, order, name.format(order))


def _done_job(location, user, rows, name):
    job_id = cad_import.create_job(user_id=user.pk, location_pk=location.pk, db_name=f.DB, kind="klemmliste",
                                   cad_input=f"media/uploads/cad_imports/{name}", source_name=name)
    job = cad_import.get_job(job_id)
    job.update(status="done", result={"rows": rows, "warnings": [], "method": "tables"})
    cad_import._save(job_id, job)
    return job_id


def _stored(location):
    devices = {device.pk: (device.first_sensor_order, device.sensor_count)
               for device in ProgeoDevice.objects.using(f.DB).filter(location=location)}
    points = {order: (name, device) for order, name, device in ProgeoMeasurePoint.objects.using(f.DB)
              .filter(location=location).values_list("sensor_order", "name", "device_id")}
    return devices, points


# -- merging the lists ----------------------------------------------------------------

@pytest.mark.parametrize("name, label", [
    ("Klemmliste_MEA1_7011.pdf", "MEA 1"),
    ("Klemmliste MEA 12 - Haus B.pdf", "MEA 12"),
    ("klemmliste_mea-3.pdf", "MEA 3"),
    ("Klemmliste_mx_Testquartier_Nord.pdf", "Klemmliste mx Testquartier Nord"),
    ("", "Klemmliste"),
])
def test_a_list_is_labelled_by_its_mea_number(name, label):
    assert klemmliste_names.list_label(name) == label


def test_several_lists_become_one_unit_each_in_the_order_of_their_numbers():
    rows, lists = klemmliste_names.merge_lists([
        ("Klemmliste_MEA10_7011.pdf", _rows(40, 1)),
        ("Klemmliste_MEA2_7011.pdf", MEA2),
        ("Klemmliste_MEA1_7011.pdf", MEA1),
    ])

    assert [(entry["label"], entry["source_name"], entry["rows"]) for entry in lists] == [
        ("MEA 1", "Klemmliste_MEA1_7011.pdf", 9), ("MEA 2", "Klemmliste_MEA2_7011.pdf", 11),
        ("MEA 10", "Klemmliste_MEA10_7011.pdf", 1)]
    assert list(dict.fromkeys(row["unit"] for row in rows)) == ["MEA 1", "MEA 2", "MEA 10"]
    assert [row["position"] for row in rows if row["unit"] == "MEA 2"] == list(range(1, 12))
    assert {row["list"] for row in rows} == {"MEA 1", "MEA 2", "MEA 10"}


def test_one_list_stays_as_it_is():
    rows, lists = klemmliste_names.merge_lists([("Klemmliste_MEA1_7011.pdf", MEA1)])

    assert rows == MEA1 and [entry["label"] for entry in lists] == ["MEA 1"]


def test_units_of_a_list_keep_their_name_under_the_list_and_equal_labels_are_told_apart():
    with_units = [{**MEA1[0], "unit": "Area A"}, {**MEA1[1], "unit": "Area B", "position": 1}]

    rows, lists = klemmliste_names.merge_lists([
        ("Klemmliste_MEA1_alt.pdf", with_units), ("Klemmliste_MEA1_neu.pdf", MEA2)])

    assert [entry["label"] for entry in lists] == ["MEA 1", "MEA 1 (2)"]
    assert list(dict.fromkeys(row["unit"] for row in rows)) == ["MEA 1 · Area A", "MEA 1 · Area B", "MEA 1 (2)"]


def test_a_list_whose_positions_start_again_is_split_under_its_label():
    """An older combined list (two measuring units without a unit column, project 7011's mx list)."""
    rows, _lists = klemmliste_names.merge_lists([("a_MEA1.pdf", MEA1), ("b_mx.pdf", _rows(1, 3) + _rows(4, 2))])

    assert list(dict.fromkeys(row["unit"] for row in rows)) == ["MEA 1", "b mx · Unit 1", "b mx · Unit 2"]


def test_no_list_is_refused():
    with pytest.raises(klemmliste_names.KlemmlisteError):
        klemmliste_names.merge_lists([])


# -- names and devices ------------------------------------------------------------------

def test_the_lists_go_to_the_devices_in_order_and_name_every_point(location):
    """Like project 7011: one list per MEA, the names counted on over the
    project, every device still from sensor 1 without a sensor count."""
    devices = [f.make_device(location, first_sensor_order=1) for _ in range(3)]
    _plan_points(location)
    rows, _lists = klemmliste_names.merge_lists([("K_MEA3.pdf", MEA3), ("K_MEA1.pdf", MEA1), ("K_MEA2.pdf", MEA2)])

    preview = klemmliste_names.preview(f.DB, location, rows)

    assert [(u["unit"], u["device_id"], u["first_sensor_order"], u["last_sensor_order"]) for u in preview["units"]] == [
        ("MEA 1", devices[0].pk, 1, 9), ("MEA 2", devices[1].pk, 10, 20), ("MEA 3", devices[2].pk, 21, 24)]
    assert preview["conflicts"] == [] and preview["missing"] == []

    result = klemmliste_names.apply(f.DB, location, rows)

    stored_devices, points = _stored(location)
    assert stored_devices == {devices[0].pk: (1, 9), devices[1].pk: (10, 11), devices[2].pk: (21, 4)}
    assert points[9] == ("mx 9", devices[0].pk) and points[10] == ("mx 10", devices[1].pk)
    assert points[24] == ("mx 24", devices[2].pk)
    assert result["updated"] == 24


def test_points_named_right_already_get_their_device_too(location):
    devices = [f.make_device(location, first_sensor_order=1, sensor_count=9),
               f.make_device(location, first_sensor_order=10, sensor_count=11)]
    _plan_points(location, 20, name="mx {}")
    rows, _lists = klemmliste_names.merge_lists([("K_MEA1.pdf", MEA1), ("K_MEA2.pdf", MEA2)])

    preview = klemmliste_names.preview(f.DB, location, rows)
    assert preview["changes"] == [] and len(preview["unchanged"]) == 20
    assert [(a["sensor_order"], a["device_id"]) for a in preview["device_assignments"][8:10]] == [
        (9, devices[0].pk), (10, devices[1].pk)]

    result = klemmliste_names.apply(f.DB, location, rows)

    _devices, points = _stored(location)
    assert (result["updated"], result["devices_assigned"]) == (0, 20)
    assert points[9] == ("mx 9", devices[0].pk) and points[10] == ("mx 10", devices[1].pk)
    assert klemmliste_names.preview(f.DB, location, rows)["device_assignments"] == []


def test_the_lists_follow_the_device_order_not_the_size_estimate(location):
    """With several lists the order decides - a single list's units are still placed by MUX boards."""
    small = f.make_device(location, first_sensor_order=1, sensor_count=9)
    big = f.make_device(location, first_sensor_order=10, sensor_count=32)
    rows, _lists = klemmliste_names.merge_lists([("K_MEA1.pdf", _rows(1, 20)), ("K_MEA2.pdf", _rows(21, 9))])

    preview = klemmliste_names.preview(f.DB, location, rows)

    assert [(u["unit"], u["device_id"]) for u in preview["units"]] == [("MEA 1", small.pk), ("MEA 2", big.pk)]


def test_names_are_written_even_where_the_points_carry_other_names(location):
    devices = [f.make_device(location, first_sensor_order=1) for _ in range(2)]
    for order in range(1, 21):
        _point(location, order, f"Sensor {order:03d}")
    rows, _lists = klemmliste_names.merge_lists([("K_MEA1.pdf", MEA1), ("K_MEA2.pdf", MEA2)])

    klemmliste_names.apply(f.DB, location, rows)

    _devices, points = _stored(location)
    assert [points[order][0] for order in (1, 9, 10, 20)] == ["mx 1", "mx 9", "mx 10", "mx 20"]
    assert {points[order][1] for order in range(10, 21)} == {devices[1].pk}


def test_the_sensor_mapping_of_several_lists_maps_each_device(location):
    devices = [f.make_device(location, first_sensor_order=1, sensor_count=11) for _ in range(2)]
    _plan_points(location, 20)
    rows, _lists = klemmliste_names.merge_lists([("K_MEA1.pdf", MEA1), ("K_MEA2.pdf", MEA2)])

    result = klemmliste_names.apply_map(f.DB, location, rows, source_name="K_MEA1.pdf, K_MEA2.pdf",
                                        list_sources={"MEA 1": "K_MEA1.pdf", "MEA 2": "K_MEA2.pdf"})

    assert [(m["unit"], m["device_id"], len(m["positions"])) for m in result["mappings"]] == [
        ("MEA 1", devices[0].pk, 9), ("MEA 2", devices[1].pk, 11)]
    second = next(m for m in result["mappings"] if m["device_id"] == devices[1].pk)
    assert [(p["position"], p["sensor_order"]) for p in second["positions"][:2]] == [(1, 10), (2, 11)]
    _devices, points = _stored(location)
    assert points[10] == ("mx 10", devices[1].pk)
    sources = dict(ProgeoSensorMapping.objects.using(f.DB).filter(device__location=location)
                   .values_list("device_id", "source_name"))
    assert sources == {devices[0].pk: "K_MEA1.pdf", devices[1].pk: "K_MEA2.pdf"}


# -- the API ------------------------------------------------------------------------------

def test_apply_takes_several_jobs_and_their_list_devices(api_client, staff, location):
    devices = [f.make_device(location, first_sensor_order=1) for _ in range(2)]
    _plan_points(location, 20)
    jobs = [_done_job(location, staff, MEA2, "Klemmliste_MEA2_7011.pdf"),
            _done_job(location, staff, MEA1, "Klemmliste_MEA1_7011.pdf")]

    dry = api_client.post(APPLY_URL, {"location_id": location.project_id, "job_ids": jobs, "dry_run": True},
                          format="json").json()
    assert dry["applied"] is False
    assert [entry["label"] for entry in dry["result"]["lists"]] == ["MEA 1", "MEA 2"]
    assert [(u["unit"], u["device_id"]) for u in dry["result"]["units"]] == [
        ("MEA 1", devices[0].pk), ("MEA 2", devices[1].pk)]

    swapped = {"MEA 1": devices[1].pk, "MEA 2": devices[0].pk}
    done = api_client.post(APPLY_URL, {"location_id": location.project_id, "job_ids": jobs,
                                       "unit_devices": swapped}, format="json").json()

    assert done["applied"] is True and done["result"]["updated"] == 20
    _devices, points = _stored(location)
    assert points[1] == ("mx 1", devices[1].pk) and points[20] == ("mx 20", devices[0].pk)


def test_apply_refuses_a_job_of_another_user_or_location_among_several(api_client, staff, location):
    mine = _done_job(location, staff, MEA1, "K_MEA1.pdf")
    other_user = _done_job(location, f.make_user(staff=True), MEA2, "K_MEA2.pdf")
    other_location = f.make_location(Account.objects.using(f.DB).get(pk=1), project_id=937012)
    elsewhere = _done_job(other_location, staff, MEA2, "K_MEA2.pdf")

    def reason(job_ids):
        return api_client.post(APPLY_URL, {"location_id": location.project_id, "job_ids": job_ids, "dry_run": True},
                               format="json").json().get("reason")

    assert reason([mine, other_user]) == "Klemmliste job not found"
    assert reason([mine, elsewhere]) == "The Klemmliste was read for another location"
    assert reason("x") == "job_ids must be a list of job ids"
    assert reason([]) == "job_ids must be a list of job ids"
    assert reason([mine] * 2) is None  # the same job twice is read once


def test_several_uploaded_klemmlisten_start_one_job_each(api_client, staff, location, tmp_path, monkeypatch):
    monkeypatch.setattr(django_settings, "UPLOAD_DIR", str(tmp_path))
    queued = []
    monkeypatch.setattr(status_viewset.run_cad_import, "delay", queued.append)

    response = api_client.post(READ_URL, {"location_id": location.project_id,
                                          "files0": SimpleUploadedFile("Klemmliste_MEA1.pdf", b"%PDF-1"),
                                          "files1": SimpleUploadedFile("Klemmliste_MEA2.pdf", b"%PDF-2")})

    body = response.json()
    assert response.status_code == 200, response.content
    assert [job["source_name"] for job in body["jobs"]] == ["Klemmliste_MEA1.pdf", "Klemmliste_MEA2.pdf"]
    assert queued == [job["job_id"] for job in body["jobs"]] and body["job_id"] == queued[0]
    wrong = api_client.post(READ_URL, {"location_id": location.project_id,
                                       "files0": SimpleUploadedFile("Klemmliste_MEA1.pdf", b"%PDF-1"),
                                       "files1": SimpleUploadedFile("notes.xlsx", b"x")})
    assert wrong.json()["reason"] == "A Klemmliste is a PDF file: notes.xlsx"
    assert len(queued) == 2  # nothing started for the refused upload


def test_several_klemmlisten_from_airtable_start_one_job_each(api_client, staff, location, tmp_path, monkeypatch):
    monkeypatch.setattr(django_settings, "UPLOAD_DIR", str(tmp_path))
    monkeypatch.setattr(status_viewset.run_cad_import, "delay", lambda job_id: None)
    names = {"recMea100000000a": "Klemmliste_MEA1_7011.pdf", "recMea200000000a": "Klemmliste_MEA2_7011.pdf"}
    monkeypatch.setattr(airtable_documents, "document",
                        lambda location, document_id, project_number=None: {"name": names[document_id],
                                                                             "kind": "klemmliste"})
    monkeypatch.setattr(airtable_documents, "read_bytes", lambda entry: b"%PDF-" + entry["name"].encode())

    body = api_client.post(READ_URL, {"location_id": location.project_id, "documents": list(names)},
                           format="json").json()

    assert [job["source_name"] for job in body["jobs"]] == list(names.values())
    assert [cad_import.get_job(job["job_id"])["source_name"] for job in body["jobs"]] == list(names.values())
