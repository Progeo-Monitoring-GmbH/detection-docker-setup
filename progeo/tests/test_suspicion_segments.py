"""smartex mx-va / mx-al: the segments of the computed suspicion points
(helper/suspicion_segments.py) - the leak segment instead of a computed
position."""
import pytest

from progeo.helper import suspicion_segments as segs
from progeo.tests import factories as f
from progeo.v1.models import ProgeoLageplan


def _rect(x1, y1, x2, y2):
    return [[x1, y1], [x2, y1], [x2, y2], [x1, y2]]


def _area(area_id, name, points, **fields):
    return {"id": area_id, "name": name, "points": points, **fields}


def test_inside_and_area_of_a_polygon():
    square = _rect(0, 0, 1, 1)

    assert segs.inside(square, 0.5, 0.5)
    assert not segs.inside(square, 1.5, 0.5)
    assert segs.polygon_area(square) == 1.0


def test_an_mx_va_field_is_the_segment_of_its_sensors_by_name():
    areas = [_area("f1", "mx 03, mx 04", _rect(0, 0, 0.2, 0.2)), _area("f2", "mx 05", _rect(0.2, 0, 0.4, 0.2))]

    found = segs.plan_segments(areas, 9, {3: None, 4: None, 5: None})

    assert found[3]["id"] == found[4]["id"] == "f1"
    assert found[5]["name"] == "mx 05"
    assert found[5]["lageplan"] == 9


def test_an_mx_al_area_around_a_sensor_is_its_segment_but_an_outline_is_not():
    areas = [
        _area("roof", "Hallendach", _rect(0, 0, 1, 1)),  # around every sensor: an outline
        _area("bay1", "Feld 1", _rect(0, 0, 0.5, 1)),
        _area("cut", "", _rect(0.6, 0.6, 0.7, 0.7), kind="cutout"),
    ]
    placed = {1: (0.25, 0.5), 2: (0.75, 0.2), 3: (0.75, 0.8), 4: (0.9, 0.9)}

    found = segs.plan_segments(areas, 1, placed)

    assert found[1]["id"] == "bay1"
    # Sensors 2-4 only lie in the roof's outline (four sensors): no segment.
    assert set(found) == {1}


def test_a_point_lists_the_segments_of_its_sensors_strongest_first():
    fields = {
        3: {"id": "f1", "name": "mx 03", "lageplan": 1, "points": _rect(0, 0, 1, 1)},
        4: {"id": "f2", "name": "mx 04", "lageplan": 1, "points": _rect(1, 0, 2, 1)},
    }
    points = [{"sensor_ids": [3, 4, 8]}, {"sensor_ids": [9]}]

    segs.attach_segments(points, fields.get, {3: 1.4, 4: 3.25, 8: 9.0})

    assert [(segment["name"], segment["sensor_ids"], segment["exceedance"]) for segment in points[0]["segments"]] == [
        ("mx 04", [4], 3.25), ("mx 03", [3], 1.4),
    ]
    # Without a segment the point keeps its ring.
    assert points[1]["segments"] == []


@pytest.mark.parametrize(("project_type", "with_segments"), [(8, True), (7, False)])
def test_api_points_of_mx_va_carry_their_fields(api_client, project_type, with_segments):
    account = f.make_account()
    location = f.make_location(account, project_type=project_type, name="Tiefgarage Eichenhof")
    device = f.make_device(location, mac="AA:EE")
    plan = ProgeoLageplan.objects.using(f.DB).create(
        location=location, name="UG", is_active=True,
        heat_limitations=[_area("f4", "mx 04", _rect(0.1, 0.1, 0.3, 0.3)),
                          _area("f5", "mx 05", _rect(0.3, 0.1, 0.5, 0.3))],
    )
    for number, x in ((4, 0.2), (5, 0.4)):
        f.make_measure_point(location, number, nx=x, ny=0.2, x=x, y=0.2, lageplan=plan)
    f.make_alarm(device, sensor_id=4, value=250, triggered_ago=f.minutes(30))
    f.make_alarm(device, sensor_id=5, value=400, triggered_ago=f.minutes(30))
    api_client.force_authenticate(user=f.make_user(perms=("module_measurements_enabled",), accounts=[account]))

    response = api_client.get("/v1/alarm/computed-clusters/", {"location": location.id})

    assert response.status_code == 200, response.content
    points = response.json()["points"]
    segments = [segment["name"] for point in points for segment in point.get("segments") or []]
    assert segments == (["mx 05", "mx 04"] if with_segments else [])
