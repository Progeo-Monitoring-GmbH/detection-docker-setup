"""Device overview of one location: helper/device_overview.py and
/v1/status/location_devices/. Pings are monkeypatched - nothing here talks
to the network."""
from datetime import timedelta

import pytest
from django.utils import timezone

from progeo.helper import device_overview
from progeo.helper.device_commands import mux_state
from progeo.tests import factories as f
from progeo.v1.models import Account, ProgeoDevice, ProgeoMeasurement
from progeo.v1.viewsets import status_viewset

DEVICES = ("module_devices_enabled",)
URL = "/v1/status/location_devices/"


# -- helper ------------------------------------------------------------------

@pytest.mark.parametrize("raw_hash, kind", [
    ("1312-01", "project"),
    ("1312-102", "project"),
    ("mac:aa:bb:cc", "mac"),
    ("MAC:AA", "mac"),
    ("a8f3c2d1e0", "legacy"),
    ("1312-01-x", "legacy"),
    ("", "legacy"),
    (None, "legacy"),
])
def test_hash_kind(raw_hash, kind):
    assert device_overview.hash_kind(raw_hash) == kind


@pytest.mark.parametrize("hardware, model", [
    ("smartex dm", "smartex dm"),
    ("smartex® dm", "smartex dm"),
    ("SMARTEX MX-peel", "smartex mx-PEEL"),
    ("smartex mx", "smartex mx"),
    ("7067_S1", None),
    ("", None),
    (None, None),
])
def test_device_model_names_only_known_models(hardware, model):
    assert device_overview.device_model(hardware) == model


@pytest.mark.parametrize("raw_hash, hardware, model", [
    ("1312-01-RS1", "1400_S1", "RS485"),  # RS485 sensor of the M5 1312-01
    ("1312-01-rs12", None, "RS485"),
    ("2CF7F1C04430019B", "1400_S2", None),  # LoRaWAN radio sensor: the type ("smartex io") is shown
    ("1312-01", "smartex dm", "smartex dm"),
    ("1312-01-RSX", None, None),
    ("RS1", None, None),
    (None, None, None),
])
def test_device_model_of_tells_rs485_sensors_by_their_hash(raw_hash, hardware, model):
    device = ProgeoDevice(raw_hash=raw_hash, hardware=hardware, type=ProgeoDevice.DeviceType.SMARTEX_IO)
    assert device_overview.device_model_of(device) == model


def test_is_online_allows_two_intervals_and_the_grace():
    now = timezone.now()
    limit = timedelta(seconds=2 * 600) + device_overview.ONLINE_GRACE

    assert device_overview.is_online(now - limit, 600, now) is True
    assert device_overview.is_online(now - limit - timedelta(seconds=1), 600, now) is False
    assert device_overview.is_online(None, 600, now) is False
    # No interval: the default one.
    assert device_overview.is_online(now - timedelta(hours=2), 0, now) is True


def test_device_stats_counts_hash_kinds_and_ping_results():
    rows = [
        {"type": "imei", "hash_kind": "project", "online": True, "last_seen_at": 1, "ping": True},
        {"type": "imei", "hash_kind": "legacy", "online": False, "last_seen_at": None, "ping": None},
        {"type": None, "hash_kind": "mac", "online": False, "last_seen_at": 1, "ping": False},
    ]

    stats = device_overview.device_stats(rows, pinged=True)

    assert stats == {
        "total": 3,
        "online": 1,
        "offline": 2,
        "never_seen": 1,
        "hash_kinds": {"project": 1, "mac": 1, "legacy": 1},
        "ping": {"reachable": 1, "unreachable": 1, "no_ip": 1},
    }
    assert device_overview.device_stats(rows, pinged=False)["ping"] is None


# -- API ---------------------------------------------------------------------

@pytest.fixture
def overview_world():
    account = Account.objects.using(f.DB).get(pk=1)
    location = f.make_location(account, project_id=940001)
    other = f.make_location(account, project_id=940002)
    now = timezone.now()
    fresh = f.make_device(location, raw_hash="940001-01", type="imei", data_interval=600, device_ip="10.0.0.5")
    stale = f.make_device(location, raw_hash="legacyhash", type="smartex io", data_interval=600)
    silent = f.make_device(location, raw_hash="mac:aa:bb", device_ip="8.8.8.8")
    f.make_measurement(fresh, pairs=[1], fetched_at=now - timedelta(hours=3))
    f.make_measurement(fresh, pairs=[2], fetched_at=now - timedelta(minutes=5))
    f.make_measurement(stale, pairs=[3], fetched_at=now - timedelta(days=2))
    f.make_device(other, raw_hash="940002-01")
    user = f.make_user(perms=DEVICES)
    f.make_access(location, user)
    return location, other, (fresh, stale, silent), user


def test_location_devices_lists_only_the_locations_devices(api_client, overview_world):
    location, _other, (fresh, stale, silent), user = overview_world
    api_client.force_authenticate(user=user)

    body = api_client.get(URL, {"location": location.pk}).json()

    assert body["location"]["project_id"] == 940001
    assert body["location"]["pe_geschaltet"] is False
    rows = {row["id"]: row for row in body["devices"]}
    assert list(rows) == [fresh.id, stale.id, silent.id]
    assert (rows[fresh.id]["online"], rows[fresh.id]["hash_kind"], rows[fresh.id]["ip"]) == (True, "project", "10.0.0.5")
    assert (rows[stale.id]["online"], rows[stale.id]["hash_kind"]) == (False, "legacy")
    assert rows[silent.id]["last_seen_at"] is None
    assert body["pinged"] is False
    stats = body["stats"]
    assert (stats["total"], stats["online"], stats["offline"], stats["never_seen"]) == (3, 1, 2, 1)
    assert stats["hash_kinds"] == {"project": 1, "mac": 1, "legacy": 1}
    # Without a known model in hardware, the overview shows device.type.
    assert [rows[device.id]["model"] for device in (fresh, stale, silent)] == [None, None, None]
    assert stats["ping"] is None


def test_location_devices_counts_a_command_poll_as_sign_of_life(api_client, overview_world):
    location, _other, (_fresh, _stale, silent), user = overview_world
    ProgeoDevice.objects.using(f.DB).filter(pk=silent.pk).update(last_command_poll=timezone.now())
    api_client.force_authenticate(user=user)

    rows = {row["id"]: row for row in api_client.get(URL, {"location": location.pk}).json()["devices"]}

    assert rows[silent.id]["online"] is True


def test_location_devices_prefers_the_ip_of_the_latest_measurement(api_client, overview_world):
    from progeo.v1.models import ProgeoMeasurement

    location, _other, (fresh, _stale, _silent), user = overview_world
    latest = ProgeoMeasurement.objects.using(f.DB).filter(device=fresh).order_by("-pk").first()
    ProgeoMeasurement.objects.using(f.DB).filter(pk=latest.pk).update(raw_data={"ip": "10.0.0.9"})
    api_client.force_authenticate(user=user)

    rows = {row["id"]: row for row in api_client.get(URL, {"location": location.pk}).json()["devices"]}

    assert rows[fresh.id]["ip"] == "10.0.0.9"


@pytest.mark.parametrize("raw_data, sensor_count, expected", [
    # MUX 2 sits at address 7.
    ({"sensors": 60, "mux_found": [1, 3, 4, 7], "mux_faults": [{"mux": 2, "missing_channels": 16}]}, None,
     {"count": 4, "found": [1, 3, 4, 7], "missing": [2], "unexpected": [7],
      "faults": [{"mux": 2, "missing_channels": 16}]}),
    ({"mux_found": [1, 2], "mux_faults": []}, 32,
     {"count": 2, "found": [1, 2], "missing": [], "unexpected": [], "faults": []}),
    # None found at all - not the same as not reported.
    ({"sensors": 16, "mux_found": []}, None,
     {"count": 1, "found": [], "missing": [1], "unexpected": [], "faults": []}),
    # Stored before mux_found was kept.
    ({"sensors": 32, "mux_faults": [{"mux": 1, "missing_channels": 3}]}, None,
     {"count": 2, "found": None, "missing": [], "unexpected": [], "faults": [{"mux": 1, "missing_channels": 3}]}),
    ({"mux_found": [1]}, None, {"count": None, "found": [1], "missing": [], "unexpected": [], "faults": []}),
    ({"sensors": 32}, 32, None),
    (None, 32, None),
])
def test_mux_state(raw_data, sensor_count, expected):
    assert mux_state(raw_data, sensor_count) == expected


def test_location_devices_reports_the_muxes_of_the_latest_measurement(api_client, overview_world):
    location, _other, (fresh, stale, silent), user = overview_world
    old, latest = ProgeoMeasurement.objects.using(f.DB).filter(device=fresh).order_by("pk")
    for measurement, found in ((old, [1, 2]), (latest, [1])):
        ProgeoMeasurement.objects.using(f.DB).filter(pk=measurement.pk).update(
            raw_data={"sensors": 32, "mux_found": found, "mux_faults": []})

    def rows_for(viewer):
        api_client.force_authenticate(user=viewer)
        return {row["id"]: row for row in api_client.get(URL, {"location": location.pk}).json()["devices"]}

    rows = rows_for(f.make_user(staff=True, perms=DEVICES))
    assert rows[fresh.id]["mux"] == {"count": 2, "found": [1], "missing": [2], "unexpected": [], "faults": []}
    assert rows[stale.id]["mux"] is None and rows[silent.id]["mux"] is None
    # Staff only.
    assert all(row["mux"] is None for row in rows_for(user).values())


def test_location_devices_hides_locations_without_access(api_client, overview_world):
    _location, other, _devices, user = overview_world
    api_client.force_authenticate(user=user)

    response = api_client.get(URL, {"location": other.pk})

    assert response.status_code == 400
    assert response.json()["reason"] == f"Location not found for id {other.pk}"


def test_location_devices_requires_a_location(api_client, overview_world):
    api_client.force_authenticate(user=overview_world[3])

    assert api_client.get(URL).json()["reason"] == "Missing or invalid parameter: location"


def test_location_devices_pings_private_addresses_for_staff(api_client, overview_world, monkeypatch):
    location, _other, (fresh, stale, silent), _user = overview_world
    pinged = []
    monkeypatch.setattr(status_viewset, "ping_host_quick", lambda ip, timeout_seconds=1: pinged.append(ip) or True)
    api_client.force_authenticate(user=f.make_user(staff=True, perms=DEVICES))

    body = api_client.get(URL, {"location": location.pk, "ping": "1"}).json()

    # 8.8.8.8 is public and never pinged; `stale` has no address.
    assert pinged == ["10.0.0.5"]
    assert {row["id"]: row["ping"] for row in body["devices"]} == {fresh.id: True, stale.id: None, silent.id: None}
    assert body["stats"]["ping"] == {"reachable": 1, "unreachable": 0, "no_ip": 2}


def test_location_devices_does_not_ping_for_customers(api_client, overview_world, monkeypatch):
    location, _other, _devices, user = overview_world
    monkeypatch.setattr(status_viewset, "ping_host_quick", lambda *args, **kwargs: pytest.fail("pinged"))
    api_client.force_authenticate(user=user)

    body = api_client.get(URL, {"location": location.pk, "ping": "1"}).json()

    assert body["pinged"] is False
    assert body["stats"]["ping"] is None


@pytest.mark.parametrize("raw_hash, parent", [
    ("1312-01-RS1", "1312-01"),
    ("1312-01-rs12", "1312-01"),
    ("1312-01", None),
    (None, None),
])
def test_rs485_parent_hash(raw_hash, parent):
    from progeo.helper.device_overview import rs485_parent_hash

    assert rs485_parent_hash(raw_hash) == parent


def test_device_label_names_smartex_io_radio_sensors():
    from types import SimpleNamespace

    from progeo.helper.device_overview import device_label

    radio = SimpleNamespace(pk=1, mac=None, hardware="1400_S1", raw_hash="2CF7F1C0", type="smartex io")
    rs485 = SimpleNamespace(pk=2, mac=None, hardware="1312_S1", raw_hash="1312-01-RS1", type="smartex io")
    untyped = SimpleNamespace(pk=3, mac=None, hardware="1400_S1", raw_hash="2CF7F1C1")

    assert device_label(radio) == "smartex io · 2CF7F1C0"
    assert device_label(rs485) == "RS485 · 1312-01-RS1"
    assert device_label(untyped) == "1400_S1 · 2CF7F1C1"


# -- measure timeline ----------------------------------------------------------

TIMELINE_URL = "/v1/status/location_measure_timeline/"


def _epoch_ms(moment):
    return round(moment.timestamp() * 1000)


def test_measure_timeline_answers_receive_time_and_sensor_count(api_client, overview_world):
    location, _other, (fresh, stale, silent), user = overview_world
    now = timezone.now()
    # 32 sensors: two MUX boards. A reading without sensor values is no measurement here.
    wide = f.make_measurement(fresh, pairs=list(range(32)), fetched_at=now - timedelta(hours=1))
    f.make_measurement(silent, fetched_at=now - timedelta(hours=1), battery_v=3.6)
    # Before the asked range.
    f.make_measurement(stale, pairs=[1], fetched_at=now - timedelta(days=20))
    api_client.force_authenticate(user=user)

    body = api_client.get(TIMELINE_URL, {
        "location": location.pk,
        "from": _epoch_ms(now - timedelta(days=7)),
        "to": _epoch_ms(now + timedelta(minutes=1)),
    }).json()

    assert [device["id"] for device in body["devices"]] == [fresh.id, stale.id, silent.id]
    assert body["devices"][0]["label"] == "940001-01"
    series = body["series"]
    # fresh: the fixture's two measurements and the wide one, oldest first.
    assert [count for _at, count in series[str(fresh.id)]] == [1, 32, 1]
    assert series[str(fresh.id)][1][0] == _epoch_ms(wide.last_fetched)
    # stale: its fixture measurement (2 days ago); the one 20 days ago is outside.
    assert [count for _at, count in series[str(stale.id)]] == [1]
    assert series[str(silent.id)] == []


def test_measure_timeline_leaves_out_buffered_measurements(api_client, overview_world):
    location, _other, (_fresh, _stale, silent), user = overview_world
    now = timezone.now().replace(microsecond=0)
    # Usually received 5 s after the device's clock - three sent right away.
    sent = []
    for hours in (6, 5, 4):
        measured = now - timedelta(hours=hours)
        sent.append(f.make_measurement(silent, pairs=[1, 2], fetched_at=measured + timedelta(seconds=5)))
        ProgeoMeasurement.objects.using(f.DB).filter(pk=sent[-1].pk).update(last_updated=measured)
    # Measured 3 h ago, buffered, sent with the next one: received an hour late.
    buffered = f.make_measurement(silent, pairs=[1, 2], fetched_at=now - timedelta(hours=2) + timedelta(seconds=1))
    ProgeoMeasurement.objects.using(f.DB).filter(pk=buffered.pk).update(last_updated=now - timedelta(hours=3))
    api_client.force_authenticate(user=user)

    body = api_client.get(TIMELINE_URL, {
        "location": location.pk,
        "from": _epoch_ms(now - timedelta(days=1)),
        "to": _epoch_ms(now + timedelta(minutes=1)),
    }).json()

    received = [at for at, _count in body["series"][str(silent.id)]]
    assert received == [_epoch_ms(m.last_fetched) for m in sent]


def test_measure_timeline_limits_the_span_and_the_reach(api_client, overview_world):
    location, _other, _devices, user = overview_world
    now = timezone.now()
    api_client.force_authenticate(user=user)

    def get(start, end):
        return api_client.get(TIMELINE_URL, {"location": location.pk, "from": _epoch_ms(start), "to": _epoch_ms(end)})

    assert get(now - timedelta(days=40), now).json()["reason"] == "At most 31 days per request"
    assert get(now, now - timedelta(days=1)).json()["reason"] == "to must be after from"
    # Older than a year: moved up to the limit.
    body = get(now - timedelta(days=400), now - timedelta(days=380)).json()
    assert body.get("reason") == "to must be after from"
    body = get(now - timedelta(days=380), now - timedelta(days=360)).json()
    assert body["from"] >= _epoch_ms(now - timedelta(days=366, seconds=5))
    assert api_client.get(TIMELINE_URL, {"location": location.pk, "from": "x", "to": "1"}).json()["reason"] == (
        "Missing or invalid parameter: from/to (epoch ms)"
    )


def test_measure_timeline_hides_locations_without_access(api_client, overview_world):
    _location, other, _devices, user = overview_world
    now = timezone.now()
    api_client.force_authenticate(user=user)

    response = api_client.get(TIMELINE_URL, {
        "location": other.pk,
        "from": _epoch_ms(now - timedelta(days=1)),
        "to": _epoch_ms(now),
    })

    assert response.json()["reason"] == f"Location not found for id {other.pk}"
