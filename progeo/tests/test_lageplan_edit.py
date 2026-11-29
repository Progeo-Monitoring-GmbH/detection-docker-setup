"""Clearing and cropping a Lageplan image (step 5 of the Lageplan wizard):
/v1/status/measure_points/edit_lageplan/ and helper/lageplan_edit.py - and
removing measure points (measure_points/remove). A crop
must leave every measure point, the reference point and the heat limitations
where they were on the plan."""
import io

import pytest
from PIL import Image

from progeo.helper import lageplan_edit
from progeo.helper.plan_meters import alignment_base_scale
from progeo.tests import factories as f
from progeo.v1.models import Account, ProgeoLageplan, ProgeoMeasurePoint

DEVICES = ("module_devices_enabled", "module_devices_edit")
URL = "/v1/status/measure_points/edit_lageplan/"
RED = (200, 0, 0)
WHITE = (255, 255, 255)


@pytest.fixture
def upload_dir(settings, tmp_path):
    settings.UPLOAD_DIR = str(tmp_path)
    (tmp_path / "lageplan").mkdir()
    return tmp_path


@pytest.fixture
def location():
    return f.make_location(Account.objects.using(f.DB).get(pk=1), project_id=931001)


@pytest.fixture
def editor(api_client, location):
    user = f.make_user(perms=DEVICES)
    f.make_access(location, user)
    api_client.force_authenticate(user=user)
    return api_client


def _plan(upload_dir, location, size=(1000, 500), name="plan.png", **fields):
    Image.new("RGB", size, RED).save(upload_dir / "lageplan" / name)
    return ProgeoLageplan.objects.using(f.DB).create(location=location, lageplan=f"lageplan/{name}", **fields)


def _edit(client, location, plan, action, rect, **alignment):
    x, y, width, height = rect
    return client.post(URL, {
        "location_id": location.project_id, "lageplan_id": plan.pk, "action": action,
        "x": x, "y": y, "width": width, "height": height, **alignment,
    }, format="json")


def _image(upload_dir, plan):
    return Image.open(upload_dir / plan.lageplan.name)


def _on_image(plan, size, nx, ny):
    """Image pixel of a measure point (nx, ny) - as the wizard places it."""
    base = alignment_base_scale(*size)
    return (
        plan.offset_x / base + nx * size[0] * plan.scale_x,
        plan.offset_y / base + (1 - ny if plan.flip_y else ny) * size[1] * plan.scale_y,
    )


def test_a_crop_keeps_the_points_reference_and_heat_limitations_in_place(editor, upload_dir, location):
    plan = _plan(
        upload_dir, location, offset_x=20, offset_y=-10, scale_x=0.8, scale_y=0.9, flip_y=True,
        reference_x=400.0, reference_y=300.0, meters_per_pixel=0.05,
        heat_limitations=[
            {"id": "a", "name": "Hall", "points": [[0.0, 0.0], [0.5, 0.0], [0.5, 0.5], [0.0, 0.5]]},
            {"id": "b", "name": "Outside", "points": [[0.9, 0.9], [1.0, 0.9], [1.0, 1.0]]},
        ],
    )
    old_file = upload_dir / plan.lageplan.name
    before = {point: _on_image(plan, (1000, 500), *point) for point in [(0, 0), (0.3, 0.7), (1, 1)]}

    response = _edit(editor, location, plan, "crop", (100, 50, 600, 300),
                     offset_x=20, offset_y=-10, scale_x=0.8, scale_y=0.9, flip_y=True)

    assert response.status_code == 200, response.content
    plan.refresh_from_db(using=f.DB)
    assert _image(upload_dir, plan).size == (600, 300)
    assert response.json()["lageplan"]["url"].endswith(plan.lageplan.name)
    assert not old_file.exists()
    # Every point where it was, 100/50 px further left/up - up to the rounding
    # of the integer offsets (half a canvas pixel).
    tolerance = 0.5 / alignment_base_scale(600, 300)
    for (nx, ny), (x, y) in before.items():
        new_x, new_y = _on_image(plan, (600, 300), nx, ny)
        assert new_x == pytest.approx(x - 100, abs=tolerance)
        assert new_y == pytest.approx(y - 50, abs=tolerance)
    assert (plan.reference_x, plan.reference_y, plan.meters_per_pixel) == (300.0, 250.0, 0.05)
    # The hall (0..500 x 0..250 px) cut to the crop: 100..500 x 50..250 px.
    assert plan.heat_limitations == [
        {"id": "a", "name": "Hall", "points": [[0.0, 0.0], [0.666667, 0.0], [0.666667, 0.666667], [0.0, 0.666667]]},
    ]


def test_clear_fills_the_selection_white_and_stores_the_alignment_shown(editor, upload_dir, location):
    plan = _plan(upload_dir, location, offset_x=0, offset_y=0, scale_x=1, scale_y=1, flip_y=True)

    response = _edit(editor, location, plan, "clear", (10.4, 20, 30, 40),
                     offset_x=12, offset_y=-7, scale_x=1.25, scale_y=0.75, flip_y=False)

    assert response.status_code == 200, response.content
    plan.refresh_from_db(using=f.DB)
    image = _image(upload_dir, plan)
    assert image.size == (1000, 500)
    assert image.getpixel((10, 20)) == WHITE
    assert image.getpixel((39, 59)) == WHITE
    assert image.getpixel((40, 60)) == RED
    assert image.getpixel((9, 20)) == RED
    assert (plan.offset_x, plan.offset_y, plan.scale_x, plan.scale_y, plan.flip_y) == (12, -7, 1.25, 0.75, False)


def _rotate(client, location, plan, direction, **alignment):
    return client.post(URL, {
        "location_id": location.project_id, "lageplan_id": plan.pk, "action": "rotate",
        "direction": direction, **alignment,
    }, format="json")


@pytest.mark.parametrize("direction", ["cw", "ccw"])
@pytest.mark.parametrize("flip_y", [True, False])
def test_a_rotation_turns_the_image_and_keeps_the_points_on_the_drawing(editor, upload_dir, location, direction, flip_y):
    clockwise = direction == "cw"
    plan = _plan(
        upload_dir, location, offset_x=20, offset_y=-10, scale_x=0.8, scale_y=0.9, flip_y=flip_y,
        reference_x=400.0, reference_y=300.0, meters_per_pixel=0.05,
        heat_limitations=[{"id": "a", "name": "Hall", "points": [[0.1, 0.2], [0.5, 0.2], [0.5, 0.6]]}],
    )
    # A white marker pixel on the red image, to see where the content went.
    image = _image(upload_dir, plan)
    image.putpixel((100, 50), WHITE)
    image.save(upload_dir / plan.lageplan.name)
    point = f.make_measure_point(location, 1, nx=0.3, ny=0.7, lageplan=plan)
    band = f.make_measure_point(location, 2, nx=0.1, ny=0.2, nx_end=0.6, ny_end=0.2, lageplan=plan)
    unplaced = f.make_measure_point(location, 3, nx=0.9, ny=0.1)  # on the main plan
    before = {
        pk: _on_image(plan, (1000, 500), nx, ny)
        for pk, nx, ny in [(point.pk, 0.3, 0.7), (band.pk, 0.1, 0.2), ("end", 0.6, 0.2), (unplaced.pk, 0.9, 0.1)]
    }

    response = _rotate(editor, location, plan, direction,
                       offset_x=20, offset_y=-10, scale_x=0.8, scale_y=0.9, flip_y=flip_y)

    assert response.status_code == 200, response.content
    assert response.json()["message"] == "Lageplan rotated."
    assert sorted(p["id"] for p in response.json()["points"]) == sorted([point.pk, band.pk, unplaced.pk])
    plan.refresh_from_db(using=f.DB)
    turned = _image(upload_dir, plan)
    assert turned.size == (500, 1000)
    marker = lageplan_edit.rotated_pixel(100, 50, (1000, 500), clockwise)
    assert turned.getpixel((int(marker[0]) - (1 if clockwise else 0), int(marker[1]) - (0 if clockwise else 1))) == WHITE
    assert plan.flip_y is flip_y
    # Every point on the same spot of the drawing - up to the integer offsets.
    tolerance = 0.5 / alignment_base_scale(500, 1000)
    points = {p.pk: p for p in ProgeoMeasurePoint.objects.using(f.DB).filter(location=location)}
    after = {pk: _on_image(plan, (500, 1000), points[pk].nx, points[pk].ny) for pk in (point.pk, band.pk, unplaced.pk)}
    after["end"] = _on_image(plan, (500, 1000), points[band.pk].nx_end, points[band.pk].ny_end)
    for key, (x, y) in before.items():
        expected = lageplan_edit.rotated_pixel(x, y, (1000, 500), clockwise)
        assert after[key] == pytest.approx(expected, abs=tolerance), key
    assert points[point.pk].nx_end is None
    assert (plan.reference_x, plan.reference_y) == lageplan_edit.rotated_pixel(400.0, 300.0, (1000, 500), clockwise)
    assert plan.meters_per_pixel == 0.05
    expected_area = [[0.8, 0.1], [0.8, 0.5], [0.4, 0.5]] if clockwise else [[0.2, 0.9], [0.2, 0.5], [0.6, 0.5]]
    assert plan.heat_limitations[0]["points"] == expected_area


def test_four_rotations_bring_everything_back(editor, upload_dir, location):
    plan = _plan(upload_dir, location, offset_x=0, offset_y=0, scale_x=1, scale_y=1, flip_y=True)
    point = f.make_measure_point(location, 1, nx=0.3, ny=0.7, lageplan=plan)

    for _ in range(4):
        plan.refresh_from_db(using=f.DB)
        response = _rotate(editor, location, plan, "ccw", offset_x=plan.offset_x, offset_y=plan.offset_y,
                           scale_x=plan.scale_x, scale_y=plan.scale_y, flip_y=plan.flip_y)
        assert response.status_code == 200, response.content

    plan.refresh_from_db(using=f.DB)
    point.refresh_from_db(using=f.DB)
    assert _image(upload_dir, plan).size == (1000, 500)
    assert (point.nx, point.ny) == pytest.approx((0.3, 0.7))
    assert (plan.offset_x, plan.offset_y, plan.scale_x, plan.scale_y) == (0, 0, 1, 1)


def test_rotate_needs_a_direction(editor, upload_dir, location):
    plan = _plan(upload_dir, location)

    response = _rotate(editor, location, plan, "up")

    assert response.status_code == 400
    assert "direction" in response.json()["reason"]


def test_an_edit_keeps_a_file_another_plan_uses(editor, upload_dir, location):
    plan = _plan(upload_dir, location)
    ProgeoLageplan.objects.using(f.DB).create(location=location, lageplan=plan.lageplan.name)

    assert _edit(editor, location, plan, "clear", (0, 0, 10, 10)).status_code == 200

    assert (upload_dir / "lageplan" / "plan.png").exists()


@pytest.mark.parametrize("action, rect, reason", [
    ("spin", (0, 0, 10, 10), "action must be one of"),
    ("crop", (0, 0, 0, 10), "Select an area first"),
    ("crop", (2000, 0, 10, 10), "outside the Lageplan"),
])
def test_edit_validation(editor, upload_dir, location, action, rect, reason):
    plan = _plan(upload_dir, location)

    response = _edit(editor, location, plan, action, rect)

    assert response.status_code == 400
    assert reason in response.json()["reason"]
    assert _image(upload_dir, plan).size == (1000, 500)


def test_only_image_files_are_edited(editor, upload_dir, location):
    (upload_dir / "lageplan" / "plan.pdf").write_bytes(b"%PDF-1.7")
    plan = ProgeoLageplan.objects.using(f.DB).create(location=location, lageplan="lageplan/plan.pdf")

    response = _edit(editor, location, plan, "crop", (0, 0, 10, 10))

    assert response.status_code == 400
    assert "Only image Lageplans" in response.json()["reason"]


def test_edit_only_at_its_location(editor, upload_dir, location):
    hidden = f.make_location(Account.objects.using(f.DB).get(pk=1), project_id=931002)
    foreign = _plan(upload_dir, hidden, name="foreign.png")

    assert _edit(editor, location, foreign, "crop", (0, 0, 10, 10)).status_code == 400
    assert _edit(editor, hidden, foreign, "crop", (0, 0, 10, 10)).status_code == 400
    assert _image(upload_dir, foreign).size == (1000, 500)


def test_jpeg_keeps_its_format_with_exif_rotation_applied():
    source = io.BytesIO()
    exif = Image.Exif()
    exif[0x0112] = 6  # Orientation: shown rotated by 90 degrees
    Image.new("RGB", (40, 20), RED).save(source, "JPEG", exif=exif)

    edited = lageplan_edit.edit_image(source.getvalue(), ".jpg", "crop", (0, 0, 20, 30))

    assert edited.size == (20, 40)
    image = Image.open(io.BytesIO(edited.data))
    assert (image.format, image.size) == ("JPEG", (20, 30))


def test_a_heat_limitation_crossing_the_crop_is_cut_at_its_edge():
    rect = lageplan_edit.Rect(0, 0, 50, 100)
    # A triangle over the right edge (x = 50 px): its tip is cut off.
    areas = [{"id": "t", "name": "", "points": [[0.0, 0.0], [1.0, 0.5], [0.0, 1.0]]}]

    assert lageplan_edit.cropped_heat_limitations(areas, (100, 100), rect) == [
        {"id": "t", "name": "", "points": [[0.0, 0.0], [1.0, 0.25], [1.0, 0.75], [0.0, 1.0]]},
    ]


def test_a_hard_border_is_cut_into_its_pieces_inside_the_crop():
    rect = lageplan_edit.Rect(0, 0, 50, 100)
    # In, out over the right edge (x = 50 px) and back in: two pieces, never closed.
    areas = [{"id": "b", "name": "", "kind": "barrier",
              "points": [[0.0, 0.2], [1.0, 0.2], [1.0, 0.6], [0.0, 0.6]]}]

    assert lageplan_edit.cropped_heat_limitations(areas, (100, 100), rect) == [
        {"id": "b", "name": "", "kind": "barrier", "points": [[0.0, 0.2], [1.0, 0.2]]},
        {"id": "b-2", "name": "", "kind": "barrier", "points": [[1.0, 0.6], [0.0, 0.6]]},
    ]


REMOVE_URL = "/v1/status/measure_points/remove/"


def test_remove_drops_only_the_given_points_of_the_location(editor, location):
    keep, drop_a, drop_b = (f.make_measure_point(location, order) for order in (1, 2, 3))
    other = f.make_measure_point(f.make_location(Account.objects.using(f.DB).get(pk=1), project_id=931003), 1)

    response = editor.post(REMOVE_URL, {
        "location_id": location.project_id, "point_ids": [drop_a.pk, drop_b.pk, other.pk],
    }, format="json")

    assert response.status_code == 200, response.content
    assert response.json()["point_ids"] == sorted([drop_a.pk, drop_b.pk])
    assert response.json()["removed"] == 2
    remaining = ProgeoMeasurePoint.objects.using(f.DB).filter(pk__in=[keep.pk, drop_a.pk, drop_b.pk, other.pk])
    # The rest keep their sensor_order - it addresses the sensor on its device.
    assert sorted(remaining.values_list("pk", "sensor_order")) == sorted([(keep.pk, 1), (other.pk, 1)])


@pytest.mark.parametrize("point_ids", [None, [], "1,2", [True], ["x"]])
def test_remove_needs_a_list_of_ids(editor, location, point_ids):
    point = f.make_measure_point(location, 1)

    response = editor.post(REMOVE_URL, {"location_id": location.project_id, "point_ids": point_ids}, format="json")

    assert response.status_code == 400
    assert "point_ids" in response.json()["reason"]
    assert ProgeoMeasurePoint.objects.using(f.DB).filter(pk=point.pk).exists()


def test_remove_needs_the_edit_permission(api_client, location):
    user = f.make_user(perms=("module_devices_enabled",))
    f.make_access(location, user)
    api_client.force_authenticate(user=user)
    point = f.make_measure_point(location, 1)

    response = api_client.post(REMOVE_URL, {"location_id": location.project_id, "point_ids": [point.pk]}, format="json")

    assert response.status_code in (400, 403)
    assert ProgeoMeasurePoint.objects.using(f.DB).filter(pk=point.pk).exists()


PLACE_URL = "/v1/status/measure_points/place/"


def _two_plans(location):
    main = ProgeoLageplan.objects.using(f.DB).create(location=location, lageplan="lageplan/main.png")
    second = ProgeoLageplan.objects.using(f.DB).create(location=location, lageplan="lageplan/second.png",
                                                       is_active=False)
    return main, second


def test_place_moves_points_onto_a_plan_at_new_positions(editor, location):
    main, second = _two_plans(location)
    band = f.make_measure_point(location, 7, lageplan=main, x=50, y=60, nx=0.1, ny=0.2, nx_end=0.3, ny_end=0.2)
    dot = f.make_measure_point(location, 8, nx=0.5, ny=0.5)
    stays = f.make_measure_point(location, 9, lageplan=main, nx=0.9, ny=0.9)

    response = editor.post(PLACE_URL, {"location_id": location.project_id, "lageplan_id": second.pk, "points": [
        {"id": band.pk, "nx": 0.61, "ny": 0.42, "nx_end": 0.81, "ny_end": 0.42},
        {"id": dot.pk, "nx": -0.05, "ny": 1.02, "nx_end": 0.3, "ny_end": 0.3},
    ]}, format="json")

    assert response.status_code == 200, response.content
    assert [p["id"] for p in response.json()["points"]] == [band.pk, dot.pk]
    band.refresh_from_db(using=f.DB)
    dot.refresh_from_db(using=f.DB)
    stays.refresh_from_db(using=f.DB)
    assert (band.lageplan_id, band.nx, band.ny, band.nx_end, band.ny_end) == (second.pk, 0.61, 0.42, 0.81, 0.42)
    # The sensor keeps its number and its CAD coordinates.
    assert (band.sensor_order, band.x, band.y) == (7, 50, 60)
    # A point sensor gets no band end.
    assert (dot.lageplan_id, dot.nx, dot.ny, dot.nx_end) == (second.pk, -0.05, 1.02, None)
    assert (stays.lageplan_id, stays.nx) == (main.pk, 0.9)


@pytest.mark.parametrize("points, reason", [
    ([], "non-empty list"),
    ([{"id": "own"}], "needs an id and its position"),
    ([{"id": True, "nx": 0, "ny": 0}], "needs an id and its position"),
    ([{"id": "own", "nx": 50, "ny": 0}], "far off the plan"),
    ([{"id": "own", "nx": "nan", "ny": 0}], "far off the plan"),
])
def test_place_validation(editor, location, points, reason):
    _main, second = _two_plans(location)
    point = f.make_measure_point(location, 1, nx=0.5, ny=0.5)
    points = [{**entry, "id": point.pk} if entry.get("id") == "own" else entry for entry in points]

    response = editor.post(PLACE_URL, {"location_id": location.project_id, "lageplan_id": second.pk,
                                       "points": points}, format="json")

    assert response.status_code == 400
    assert reason in response.json()["reason"]
    point.refresh_from_db(using=f.DB)
    assert (point.lageplan_id, point.nx) == (None, 0.5)


def test_place_only_points_and_plans_of_the_location(editor, location):
    _main, second = _two_plans(location)
    hidden = f.make_location(Account.objects.using(f.DB).get(pk=1), project_id=931004)
    foreign_plan = ProgeoLageplan.objects.using(f.DB).create(location=hidden, lageplan="lageplan/f.png")
    foreign_point = f.make_measure_point(hidden, 1)
    own = f.make_measure_point(location, 1)

    response = editor.post(PLACE_URL, {"location_id": location.project_id, "lageplan_id": foreign_plan.pk,
                                       "points": [{"id": own.pk, "nx": 0.1, "ny": 0.1}]}, format="json")
    assert (response.status_code, response.json()["reason"]) == (400, f"Lageplan {foreign_plan.pk} is not at this location")

    response = editor.post(PLACE_URL, {"location_id": location.project_id, "lageplan_id": second.pk, "points": [
        {"id": own.pk, "nx": 0.1, "ny": 0.1}, {"id": foreign_point.pk, "nx": 0.1, "ny": 0.1},
    ]}, format="json")
    assert (response.status_code, response.json()["reason"]) == (
        400, f"Measure point(s) [{foreign_point.pk}] are not at this location"
    )
    own.refresh_from_db(using=f.DB)
    assert own.lageplan_id is None


REORDER_URL = "/v1/status/measure_points/reorder/"


def test_reorder_hands_the_numbers_to_other_dots_with_everything_they_carry(editor, location):
    """Step 5 "Repair order": the dots stay where they are on the plan - the
    numbers move to the dots picked for them, with their name (the
    Klemmliste's), threshold and device."""
    main, second = _two_plans(location)
    one = f.make_measure_point(location, 1, lageplan=main, x=10, y=10, nx=0.1, ny=0.1, name="A1-1")
    two = f.make_measure_point(location, 2, name="A2-1", threshold=5, lageplan=main, x=20, y=21, nx=0.2, ny=0.21,
                               grid_x=2, grid_y=3, x_end=25, y_end=21, nx_end=0.25, ny_end=0.21)
    three = f.make_measure_point(location, 3, name="A1-2", lageplan=second, x=30, y=31, nx=0.3, ny=0.31, disabled=True)
    stays = f.make_measure_point(location, 4, lageplan=main, nx=0.9, ny=0.9)

    # The dot of 3 is number 2's, the dot of 2 number 3's - 1 keeps its own.
    response = editor.post(REORDER_URL, {"location_id": location.project_id, "orders": [
        {"id": two.pk, "sensor_order": 3}, {"id": three.pk, "sensor_order": 2}, {"id": one.pk, "sensor_order": 1},
    ]}, format="json")

    assert response.status_code == 200, response.content
    assert response.json()["reordered"] == 2
    assert [p["id"] for p in response.json()["points"]] == [two.pk, three.pk]
    for point in (one, two, three, stays):
        point.refresh_from_db(using=f.DB)
    place = ("lageplan_id", "x", "y", "nx", "ny", "grid_x", "grid_y", "x_end", "y_end", "nx_end", "ny_end")
    assert (two.sensor_order, two.name, two.threshold, two.disabled) == (2, "A2-1", 5, False)
    assert tuple(getattr(two, field) for field in place) == (second.pk, 30, 31, 0.3, 0.31, 0, 0, None, None, None, None)
    assert (three.sensor_order, three.name, three.disabled) == (3, "A1-2", True)
    assert tuple(getattr(three, field) for field in place) == (main.pk, 20, 21, 0.2, 0.21, 2, 3, 25, 21, 0.25, 0.21)
    assert (one.nx, stays.nx) == (0.1, 0.9)


@pytest.mark.parametrize("orders, reason", [
    ([], "non-empty list"),
    ([{"id": "one", "sensor_order": True}], "non-empty list"),
    ([{"id": "one", "sensor_order": 2}, {"id": "one", "sensor_order": 1}], "each point once"),
    # Only a permutation: no number gets lost or doubled.
    ([{"id": "one", "sensor_order": 2}, {"id": "two", "sensor_order": 3}], "own numbers, each once"),
    # Two points with one number (another plan's twin) - which dot would it be?
    ([{"id": "two", "sensor_order": 2}, {"id": "twin", "sensor_order": 2}], "own numbers, each once"),
])
def test_reorder_validation(editor, location, orders, reason):
    points = {"one": f.make_measure_point(location, 1, nx=0.1), "two": f.make_measure_point(location, 2, nx=0.2),
              "twin": f.make_measure_point(location, 2, nx=0.3)}
    orders = [{**entry, "id": points[entry["id"]].pk} for entry in orders]

    response = editor.post(REORDER_URL, {"location_id": location.project_id, "orders": orders}, format="json")

    assert response.status_code == 400
    assert reason in response.json()["reason"]
    assert [point.nx for point in ProgeoMeasurePoint.objects.using(f.DB).filter(location=location).order_by("pk")] == [
        0.1, 0.2, 0.3]


def test_reorder_only_points_of_the_location(editor, location):
    hidden = f.make_location(Account.objects.using(f.DB).get(pk=1), project_id=931005)
    foreign = f.make_measure_point(hidden, 1, nx=0.5)
    own = f.make_measure_point(location, 2, nx=0.1)

    response = editor.post(REORDER_URL, {"location_id": location.project_id, "orders": [
        {"id": own.pk, "sensor_order": 1}, {"id": foreign.pk, "sensor_order": 2},
    ]}, format="json")

    assert (response.status_code, response.json()["reason"]) == (400, f"Measure point(s) [{foreign.pk}] are not at this location")
    foreign.refresh_from_db(using=f.DB)
    assert (foreign.sensor_order, foreign.nx) == (1, 0.5)


def test_reorder_needs_the_edit_permission(api_client, location):
    user = f.make_user(perms=("module_devices_enabled",))
    f.make_access(location, user)
    api_client.force_authenticate(user=user)
    one, two = f.make_measure_point(location, 1, nx=0.1), f.make_measure_point(location, 2, nx=0.2)

    response = api_client.post(REORDER_URL, {"location_id": location.project_id, "orders": [
        {"id": one.pk, "sensor_order": 2}, {"id": two.pk, "sensor_order": 1}]}, format="json")

    assert response.status_code in (400, 403)
    one.refresh_from_db(using=f.DB)
    assert one.nx == 0.1
