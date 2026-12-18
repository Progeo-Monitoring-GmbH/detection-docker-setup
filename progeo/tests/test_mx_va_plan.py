"""smartex mx-va plans: the reader of progeo-cad_factory
(cad_reader.read_pdf_mx_fields - crossed boxes, "mx NN" labels as PDF text or
as lines of the CAD's stroke font, the green field outlines) on synthetic
PDFs, the fields around the sensors (helper/mx_va_plan.field_polygons), the
PDF job placing sensors and fields on an mx-va location
(cad_import.import_mx_sensors) and the mx-va Auto-Repair
(mx_va_plan.repair, measure_points/mx_va/repair)."""
import importlib.util
import json
from pathlib import Path

import pytest
from django.conf import settings as django_settings

from progeo.helper import cad_import, docker_helper, mx_va_plan
from progeo.tests import factories as f
from progeo.v1.models import Account, ProgeoLageplan, ProgeoLocation, ProgeoMeasurePoint

CAD_READER = Path(__file__).resolve().parents[2] / "docker" / "cad_factory" / "cad_reader.py"
BLUE, GREEN = (0, 0.25, 1), (0.22, 0.87, 0)
PAGE = (842, 595)
# The text height of the labels (pt) and where each glyph of "mx NN" starts.
TEXT_HEIGHT = 4.56
GLYPH_LEFT = (0.0, 4.5, 13.62, 17.4)


@pytest.fixture(scope="module")
def cad_reader():
    spec = importlib.util.spec_from_file_location("cad_reader", CAD_READER)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


# -- the reader (progeo-cad_factory) ---------------------------------------------

def _box(page, centre, oc):
    """A sensor box of the plans: 15.2 x 6.1 pt, crossed."""
    x, y = centre
    corners = [(x - 7.6, y - 3.05), (x + 7.6, y - 3.05), (x + 7.6, y + 3.05), (x - 7.6, y + 3.05)]
    for a, b in zip(corners, corners[1:] + corners[:1], strict=True):
        page.draw_line(a, b, color=BLUE, oc=oc)
    page.draw_line(corners[0], corners[2], color=BLUE, oc=oc)
    page.draw_line(corners[3], corners[1], color=BLUE, oc=oc)


def _stroked_label(page, cad_reader, centre, number, oc):
    """ "mx NN" below the box at `centre`, drawn as lines of the stroke font."""
    left, base = centre[0] - 0.5, centre[1] + 10
    for char, start in zip(f"mx{number:02d}", GLYPH_LEFT, strict=True):
        for x1, y1, x2, y2 in cad_reader.MX_GLYPHS[char]:
            page.draw_line((left + start + x1 * TEXT_HEIGHT, base - y1 * TEXT_HEIGHT),
                           (left + start + x2 * TEXT_HEIGHT, base - y2 * TEXT_HEIGHT), color=BLUE, oc=oc)


def _mx_pdf(path, cad_reader, *, text_labels=False):
    """An mx-va plan: fields on DKS_Messegmente - two sharing a side
    (100..300 | 300..500 x 100..250, drawn as one outline and the divider)
    and a closed one (100..250 x 300..450) - and four sensor boxes on
    DKS_MX_Anschlusset: mx 07 and mx 12 in the shared pair, mx 03 in the
    closed one, mx 21 off every field."""
    pymupdf = pytest.importorskip("pymupdf")
    doc = pymupdf.open()
    page = doc.new_page(width=PAGE[0], height=PAGE[1])
    page.draw_rect(pymupdf.Rect(10, 10, 832, 585))
    fields, markers = doc.add_ocg("DKS_Messegmente"), doc.add_ocg("DKS_MX_Anschlusset")
    page.draw_rect(pymupdf.Rect(100, 100, 500, 250), color=GREEN, oc=fields)
    page.draw_line((300, 100), (300, 250), color=GREEN, oc=fields)
    page.draw_rect(pymupdf.Rect(100, 300, 250, 450), color=GREEN, oc=fields)
    for number, centre in ((7, (200, 170)), (12, (400, 170)), (3, (170, 380)), (21, (650, 380))):
        _box(page, centre, markers)
        if text_labels:
            page.insert_text((centre[0] - 0.5, centre[1] + 10), f"mx {number:02d}", fontsize=5, color=BLUE, oc=markers)
        else:
            _stroked_label(page, cad_reader, centre, number, markers)
    doc.save(path)
    return str(path)


@pytest.mark.parametrize("text_labels", [False, True], ids=["stroked labels", "text labels"])
def test_the_sensors_of_an_mx_va_pdf_are_read_with_their_field_lines(cad_reader, tmp_path, text_labels):
    pymupdf = pytest.importorskip("pymupdf")
    path = _mx_pdf(tmp_path / "mxva.pdf", cad_reader, text_labels=text_labels)
    with pymupdf.open(path) as doc:
        page = doc[0]
        read = cad_reader.read_pdf_mx_fields(page, page.rect)

    assert read["mx_method"] == ("text" if text_labels else "strokes")
    # Each box's middle, as fractions of the page (the whole page is rendered).
    assert [(row["pos"], row["x"], row["y"]) for row in read["mx_markers"]] == [
        (3, pytest.approx(170 / 842, abs=1e-4), pytest.approx(380 / 595, abs=1e-4)),
        (7, pytest.approx(200 / 842, abs=1e-4), pytest.approx(170 / 595, abs=1e-4)),
        (12, pytest.approx(400 / 842, abs=1e-4), pytest.approx(170 / 595, abs=1e-4)),
        (21, pytest.approx(650 / 842, abs=1e-4), pytest.approx(380 / 595, abs=1e-4)),
    ]
    assert (read["mx_boxes"], read["mx_labels"], read["mx_unread"], read["mx_without_label"]) == (4, 4, [], [])
    # Two rectangles (4 sides each) and the divider.
    assert len(read["mx_fields"]) == 9


def test_field_lines_the_page_hides_are_left_out(cad_reader, tmp_path):
    """A sheet shows a plan in a viewport (a PDF placed with a clipping): the
    rest of that plan - here a green grid beside the viewport and a line
    running out of it - is still in the PDF, but must not cut the fields."""
    pymupdf = pytest.importorskip("pymupdf")
    source_path = _mx_pdf(tmp_path / "mxva.pdf", cad_reader, text_labels=True)
    with pymupdf.open(source_path) as source:
        page = source[0]
        fields = source.add_ocg("DKS_Messegmente")
        page.draw_rect(pymupdf.Rect(600, 100, 800, 250), color=GREEN, oc=fields)
        page.draw_line((700, 100), (700, 250), color=GREEN, oc=fields)
        page.draw_line((400, 520), (700, 520), color=GREEN, oc=fields)
        source.save(tmp_path / "source.pdf")
    sheet = pymupdf.open()
    with pymupdf.open(tmp_path / "source.pdf") as source:
        # The viewport: x 0..560 of the plan, at its place on the sheet.
        sheet.new_page(width=PAGE[0], height=PAGE[1]).show_pdf_page(
            pymupdf.Rect(0, 0, 560, PAGE[1]), source, 0, clip=pymupdf.Rect(0, 0, 560, PAGE[1]))
    sheet.save(tmp_path / "sheet.pdf")
    with pymupdf.open(tmp_path / "sheet.pdf") as opened:
        read = cad_reader.read_pdf_mx_fields(opened[0], opened[0].rect)

    # mx 21 (x 650) lies beside the viewport, the others are read.
    assert [row["pos"] for row in read["mx_markers"]] == [3, 7, 12]
    # The two rectangles and the divider, and the line cut where the viewport ends.
    assert len(read["mx_fields"]) == 10
    cut = [line for line in read["mx_fields"] if line[1] == line[3] == pytest.approx(520 / 595, abs=1e-4)]
    assert len(cut) == 1
    assert sorted((cut[0][0], cut[0][2])) == [pytest.approx(400 / 842, abs=1e-4),
                                             pytest.approx(560.5 / 842, abs=1e-3)]


def test_boxes_and_fields_off_their_layers_count_by_colour(cad_reader, tmp_path):
    """With the marker layer present: a box the export put on no layer still
    counts, a cyan counter electrode (no layer either) touching a box
    doesn't hide it, a blue box on another layer (the legend) is none. The
    fields count on both spellings of their layer and in green on any other
    ("DKS_F-120_Fleece")."""
    pymupdf = pytest.importorskip("pymupdf")
    path = tmp_path / "mxva.pdf"
    doc = pymupdf.open()
    page = doc.new_page(width=PAGE[0], height=PAGE[1])
    markers, legend = doc.add_ocg("DKS_MX_Anschlusset"), doc.add_ocg("DKS_Legende")
    page.draw_rect(pymupdf.Rect(100, 100, 300, 250), color=GREEN, oc=doc.add_ocg("DKS_Messsegmente"))
    page.draw_rect(pymupdf.Rect(300, 100, 500, 250), color=GREEN, oc=doc.add_ocg("DKS_F-120_Fleece"))
    for number, centre, oc in ((7, (200, 170), markers), (8, (400, 170), 0), (9, (700, 500), legend)):
        _box(page, centre, oc)
        page.insert_text((centre[0] - 0.5, centre[1] + 10), f"mx {number:02d}", fontsize=5, color=BLUE, oc=oc)
    # The counter electrode of mx 07 runs along the lower side of its box.
    page.draw_rect(pymupdf.Rect(120, 173.05, 280, 230), color=(0, 1, 1))
    doc.save(path)
    with pymupdf.open(path) as opened:
        read = cad_reader.read_pdf_mx_fields(opened[0], opened[0].rect)

    assert [row["pos"] for row in read["mx_markers"]] == [7, 8]
    assert len(read["mx_fields"]) == 8


def test_a_label_that_cant_be_read_is_named_not_guessed(cad_reader, tmp_path):
    pymupdf = pytest.importorskip("pymupdf")
    path = tmp_path / "mxva.pdf"
    doc = pymupdf.open()
    page = doc.new_page(width=PAGE[0], height=PAGE[1])
    markers = doc.add_ocg("DKS_MX_Anschlusset")
    _box(page, (200, 170), markers)
    _stroked_label(page, cad_reader, (200, 170), 7, markers)
    _box(page, (400, 170), markers)
    # A scribble where the label should be.
    page.draw_line((400, 178), (418, 176), color=BLUE, oc=markers)
    page.draw_line((400, 176), (418, 180), color=BLUE, oc=markers)
    doc.save(path)
    with pymupdf.open(path) as opened:
        read = cad_reader.read_pdf_mx_fields(opened[0], opened[0].rect)

    assert [row["pos"] for row in read["mx_markers"]] == [7]
    assert read["mx_unread"] == [[pytest.approx(400 / 842, abs=1e-4), pytest.approx(170 / 595, abs=1e-4)]]


def test_a_plan_without_sensor_boxes_is_no_mx_va_plan(cad_reader, tmp_path):
    pymupdf = pytest.importorskip("pymupdf")
    doc = pymupdf.open()
    page = doc.new_page(width=PAGE[0], height=PAGE[1])
    page.draw_rect(pymupdf.Rect(100, 100, 500, 250), color=GREEN)

    assert cad_reader.read_pdf_mx_fields(page, page.rect) is None


def test_the_command_line_prints_the_mx_va_sensors(cad_reader, tmp_path, monkeypatch, capsys):
    import sys

    path = _mx_pdf(tmp_path / "mxva.pdf", cad_reader)
    monkeypatch.setattr(sys, "argv", ["cad_reader.py", path, "--png-out", str(tmp_path / "plan.png")])

    assert cad_reader.main() == 0

    printed = json.loads(capsys.readouterr().out)
    assert [row["pos"] for row in printed["mx_markers"]] == [3, 7, 12, 21]
    assert "dm_bands" not in printed
    assert (tmp_path / "plan.png").is_file()


# -- the fields ---------------------------------------------------------------------

def _outline(x0, y0, x1, y1):
    return [[x0, y0, x1, y0], [x1, y0, x1, y1], [x1, y1, x0, y1], [x0, y1, x0, y0]]


def test_each_sensor_gets_the_field_around_it():
    # Two fields sharing a side (the divider at x=0.5), and an outline open at its bottom.
    segments = [*_outline(0.1, 0.1, 0.9, 0.4), [0.5, 0.1, 0.5, 0.4],
                [0.1, 0.5, 0.4, 0.5], [0.4, 0.5, 0.4, 0.9], [0.1, 0.5, 0.1, 0.9]]
    markers = [{"pos": 1, "x": 0.3, "y": 0.25}, {"pos": 2, "x": 0.7, "y": 0.2},
               {"pos": 3, "x": 0.75, "y": 0.3}, {"pos": 4, "x": 0.25, "y": 0.7}]

    fields, without = mx_va_plan.field_polygons(segments, markers, (2000, 1000))

    assert [field["sensors"] for field in fields] == [[1], [2, 3]]
    # The rectangles' corners, on the middle of the green lines.
    assert sorted(map(tuple, fields[0]["points"])) == [
        (pytest.approx(0.1, abs=0.002), pytest.approx(0.1, abs=0.002)),
        (pytest.approx(0.1, abs=0.002), pytest.approx(0.4, abs=0.002)),
        (pytest.approx(0.5, abs=0.002), pytest.approx(0.1, abs=0.002)),
        (pytest.approx(0.5, abs=0.002), pytest.approx(0.4, abs=0.002)),
    ]
    # The open outline holds no field.
    assert without == [4]


def test_field_names_link_the_sensors():
    assert mx_va_plan.field_name([8, 7]) == "mx 07, mx 08"
    assert mx_va_plan.is_field_area({"name": "mx 07, mx 08", "points": []})
    assert not mx_va_plan.is_field_area({"name": "mx 07", "kind": "cutout", "points": []})
    assert not mx_va_plan.is_field_area({"name": "Hauptdach", "points": []})
    # An area edited by hand keeps only its name.
    assert mx_va_plan.field_sensors({"name": "mx 07, mx 08"}) == {7: None, 8: None}
    assert mx_va_plan.field_sensors({"name": "mx 07", "sensors": [{"pos": 7, "at": [0.1, 0.2]}]}) == {7: [0.1, 0.2]}


# -- the PDF job ----------------------------------------------------------------------

MX_READ = {
    "mx_markers": [{"pos": 1, "x": 0.3, "y": 0.25}, {"pos": 2, "x": 0.7, "y": 0.25}, {"pos": 5, "x": 0.25, "y": 0.7}],
    "mx_fields": [*_outline(0.1, 0.1, 0.9, 0.4), [0.5, 0.1, 0.5, 0.4]],
    "mx_boxes": 4, "mx_labels": 3, "mx_method": "strokes", "mx_unread": [[0.8, 0.8]], "mx_without_label": [],
    "mx_duplicates": [], "mx_outside": [],
}
AUTO_AREA = {"id": "auto1", "name": "Auto 1", "points": [[0, 0], [1, 0], [1, 1], [0, 1]]}
CUTOUT = {"id": "cut1", "name": "Lichtkuppel", "kind": "cutout", "points": [[0.6, 0.6], [0.7, 0.6], [0.7, 0.7]]}


def _png(width=200, height=100) -> bytes:
    import io

    from PIL import Image

    buffer = io.BytesIO()
    Image.new("RGB", (width, height), "white").save(buffer, format="PNG")
    return buffer.getvalue()


@pytest.fixture
def events(monkeypatch):
    sent = []
    monkeypatch.setattr(cad_import, "_send", lambda job_id, event: sent.append(event))
    return sent


def _mx_location(project_id, project_type=ProgeoLocation.PROJECT_TYPE_CHOICES.SMARTEX_MX_VA):
    return f.make_location(Account.objects.using(f.DB).get(pk=1), project_id=project_id, project_type=project_type)


def _mx_lageplan_job(location, monkeypatch, tmp_path, existing_areas=()):
    monkeypatch.setattr(django_settings, "UPLOAD_DIR", str(tmp_path))
    (tmp_path / cad_import.IMPORT_DIR).mkdir()

    def stored_with_areas(db_name, lageplan_id):
        # The upload's heat limitation run found building outlines first.
        ProgeoLageplan.objects.using(db_name).filter(pk=lageplan_id).update(heat_limitations=list(existing_areas))

    monkeypatch.setattr("progeo.helper.auto_heat_limits.schedule_auto_heat_limitations", stored_with_areas)

    def run(on_line, png_out=None, **kwargs):
        on_line("[10:00:01 +0.9s 74 MB] Done: Lageplan from page 1 of 1")
        on_line(json.dumps(MX_READ))
        Path(django_settings.UPLOAD_DIR, cad_import.IMPORT_DIR, png_out).write_bytes(_png())
        return {"exit_code": 0, "stdout": json.dumps(MX_READ) + "\n", "stderr": "", "oom_killed": False,
                "timed_out": False}

    monkeypatch.setattr(docker_helper, "run_cad_factory", run)
    job_id = cad_import.create_job(
        user_id=1, location_pk=location.pk, db_name=f.DB, cad_input="media/uploads/cad_imports/x.pdf",
        source_name="DA.pdf", kind="lageplan",
    )
    cad_import.run_job(job_id)
    return cad_import.get_job(job_id)


def test_lageplan_job_places_the_sensors_and_fields_of_an_mx_va_location(events, tmp_path, monkeypatch):
    location = _mx_location(931201)
    old_plan = ProgeoLageplan.objects.using(f.DB).create(location=location, lageplan="lageplan/old.png")
    named = f.make_measure_point(location, 2, name="Dach Nord", lageplan=old_plan, x=40, y=7, nx=0.3, ny=0.3)
    unnamed = f.make_measure_point(location, 1, nx=0.9, ny=0.9)
    other = f.make_measure_point(location, 9, nx=0.7, ny=0.7)

    job = _mx_lageplan_job(location, monkeypatch, tmp_path, existing_areas=[AUTO_AREA, CUTOUT])

    assert job["status"] == "done", job["error"]
    mx_import = job["result"]["mx_import"]
    assert (mx_import["state"], mx_import["sensors"], mx_import["moved"], mx_import["created"]) == (
        "applied", 3, [1, 2], [5])
    # mx 05 lies outside the outline: placed, but without a field.
    assert (mx_import["fields"], mx_import["without_field"]) == (2, [5])
    assert "mx-va sensors: 1 sensor label(s) unreadable - those sensors are not placed" in job["log"]
    lageplan = ProgeoLageplan.objects.using(f.DB).get(pk=job["result"]["lageplan_id"])
    # Moved onto their boxes - a name stays, a point without one gets its label; the
    # new plan is flipped, so the stored ny runs up.
    named.refresh_from_db(using=f.DB)
    unnamed.refresh_from_db(using=f.DB)
    assert (named.name, named.lageplan_id, named.x, named.y) == ("Dach Nord", lageplan.pk, 40, 7)
    assert (named.nx, named.ny) == pytest.approx((0.7, 0.75))
    assert (unnamed.name, unnamed.lageplan_id) == ("mx 01", lageplan.pk)
    new = ProgeoMeasurePoint.objects.using(f.DB).get(location=location, sensor_order=5)
    assert (new.name, new.lageplan_id, new.nx, new.ny, new.x, new.y) == pytest.approx(
        ("mx 05", lageplan.pk, 0.25, 0.3, 0.25, 0.3))
    other.refresh_from_db(using=f.DB)
    assert (other.nx, other.lageplan_id) == (0.7, None)
    # The fields replace the automatic area; the cut-out drawn by hand stays.
    areas = lageplan.heat_limitations
    assert [area["name"] for area in areas] == ["Lichtkuppel", "mx 01", "mx 02"]
    assert areas[1]["sensors"] == [{"pos": 1, "at": [0.3, 0.25]}]
    # The answer carries the plan with its fields and all points for the wizard.
    assert [area["name"] for area in job["result"]["lageplan"]["heat_limitations"]] == ["Lichtkuppel", "mx 01", "mx 02"]
    assert sorted(point["sensor_order"] for point in job["result"]["points"]) == [1, 2, 5, 9]
    # The read stays out of the log.
    assert not any(line.startswith('{"mx_markers"') for line in job["log"])


def test_lageplan_job_leaves_the_points_of_another_location_type_with_mx_sensors(events, tmp_path, monkeypatch):
    location = _mx_location(931202, ProgeoLocation.PROJECT_TYPE_CHOICES.SMARTEX_MX_AL)
    point = f.make_measure_point(location, 1, nx=0.4, ny=0.4)

    job = _mx_lageplan_job(location, monkeypatch, tmp_path)

    assert job["status"] == "done", job["error"]
    assert job["result"]["mx_import"]["state"] == "skipped"
    point.refresh_from_db(using=f.DB)
    assert (point.nx, point.lageplan_id) == (0.4, None)
    lageplan = ProgeoLageplan.objects.using(f.DB).get(pk=job["result"]["lageplan_id"])
    assert lageplan.heat_limitations == []


# -- the Auto-Repair --------------------------------------------------------------------

@pytest.fixture
def repair_plan(settings, tmp_path):
    """An mx-va plan (200 x 100 px, flipped) with two fields: "mx 01" with
    where its box is, "mx 02, mx 03" by name only (edited by hand). Point 1
    lies off its field, point 2 on its own, point 3 is missing."""
    settings.UPLOAD_DIR = str(tmp_path)
    (tmp_path / "lageplan").mkdir()
    (tmp_path / "lageplan" / "mx.png").write_bytes(_png())
    location = _mx_location(931203)
    plan = ProgeoLageplan.objects.using(f.DB).create(
        location=location, lageplan="lageplan/mx.png", flip_y=True, heat_limitations=[
            {"id": "a", "name": "mx 01", "points": [[0.1, 0.1], [0.5, 0.1], [0.5, 0.5], [0.1, 0.5]],
             "sensors": [{"pos": 1, "at": [0.2, 0.3]}]},
            {"id": "b", "name": "mx 02, mx 03", "points": [[0.5, 0.1], [0.9, 0.1], [0.9, 0.9], [0.5, 0.9]]},
            CUTOUT,
        ])
    f.make_measure_point(location, 1, lageplan=plan, nx=0.8, ny=0.5)
    f.make_measure_point(location, 2, name="Nord", lageplan=plan, nx=0.6, ny=0.8)
    return location, plan


def _points(location):
    return {point.sensor_order: point for point in ProgeoMeasurePoint.objects.using(f.DB).filter(location=location)}


def test_the_check_names_the_sensors_off_their_field_without_storing(repair_plan):
    location, plan = repair_plan

    result = mx_va_plan.repair(location, f.DB, plan, apply=False)

    assert result == {"fields": 2, "sensors": 3, "ok": [2], "moved": [1], "created": [3], "applied": False}
    assert sorted(_points(location)) == [1, 2]
    assert _points(location)[1].nx == 0.8


def test_the_repair_puts_every_sensor_back_on_its_field(repair_plan):
    location, plan = repair_plan

    result = mx_va_plan.repair(location, f.DB, plan)

    assert (result["moved"], result["created"], result["applied"]) == ([1], [3], True)
    points = _points(location)
    # Back on its box (the plan is flipped: ny runs up).
    assert (points[1].nx, points[1].ny) == pytest.approx((0.2, 0.7))
    # The missing one in its field, away from the sensor already there.
    three = points[3]
    assert (three.name, three.lageplan_id) == ("mx 03", plan.pk)
    assert 0.5 < three.nx < 0.9 and 0.1 < 1 - three.ny < 0.9
    assert abs(three.nx - 0.6) + abs(three.ny - 0.8) > 0.1
    assert mx_va_plan.repair(location, f.DB, plan, apply=False)["ok"] == [1, 2, 3]


def test_the_repair_endpoint(api_client, repair_plan):
    location, plan = repair_plan
    api_client.force_authenticate(user=f.make_user(staff=True))

    response = api_client.post("/v1/status/measure_points/mx_va/repair/",
                               {"location_id": location.project_id, "lageplan_id": plan.pk, "apply": True},
                               format="json")

    assert response.status_code == 200, response.content
    answer = response.json()
    assert (answer["moved"], answer["created"], answer["applied"]) == ([1], [3], True)
    assert sorted(point["sensor_order"] for point in answer["points"]) == [1, 2, 3]

    ProgeoLageplan.objects.using(f.DB).filter(pk=plan.pk).update(heat_limitations=[CUTOUT])
    response = api_client.post("/v1/status/measure_points/mx_va/repair/",
                               {"location_id": location.project_id, "lageplan_id": plan.pk}, format="json")
    assert response.status_code == 400
    assert "no mx-va fields" in response.json()["reason"]
