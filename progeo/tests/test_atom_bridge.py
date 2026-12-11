"""The status part of the ATOM DTU bridge (progeo/v1/legacy/atom_bridge.py):
battery voltage, provider and CSQ, recognised by format for any project."""
import pytest

from progeo.v1.legacy.atom_bridge import parse_modem_status

VALUES = "512,1873,498,1902,505,1650,501,1712"


def _data(status):
    return f"{VALUES};;Messung ok;16577847;{status}"


def test_bridge_status_is_parsed():
    status = parse_modem_status(_data("3.31,2,21"))

    assert status.battery_v == 3.31
    assert status.provider == 2
    assert status.csq == 21
    assert status.rssi_dbm == -71  # -113 + 2 * 21
    assert status.as_raw() == {
        "battery_v": 3.31, "provider": 2, "csq": 21, "rssi_dbm": -71, "text": "3.31,2,21",
    }


@pytest.mark.parametrize("status", [
    "10,34,11",   # NodeMCU's own reading (SIM800, old bridge firmware): no decimal point
    "10,2,11",    # a cut battery percentage that looks like a provider digit
    "37.5,00,11",  # one decimal: not the bridge's format
    "3.31,2",     # truncated
    "",
])
def test_no_bridge_injection_is_not_taken(status):
    assert parse_modem_status(_data(status)) is None


@pytest.mark.parametrize("data", ["", "1,2;;Messung ok;1", "1,2"])
def test_requests_without_a_status_part(data):
    assert parse_modem_status(data) is None


@pytest.mark.parametrize(("voltage", "expected"), [
    ("0.00", None),   # divider not connected
    ("0.05", None),
    ("0.10", 0.1),
    ("5.02", 5.02),
    ("6.98", 6.98),
    ("12.48", None),  # beyond the ADC's range (~6.5 V)
])
def test_implausible_voltages_are_dropped_but_the_rest_is_kept(voltage, expected):
    status = parse_modem_status(_data(f"{voltage},3,18"))

    assert status.battery_v == expected
    assert status.provider == 3
    assert status.csq == 18


@pytest.mark.parametrize(("provider", "expected"), [
    ("1", 1), ("2", 2), ("3", 3), ("4", 4), ("9", 9),
    ("00", None),  # the bridge did not inject the provider
    ("5", None), ("12", None), ("x", None),
])
def test_provider_digit(provider, expected):
    assert parse_modem_status(_data(f"4.10,{provider},20")).provider == expected


@pytest.mark.parametrize(("status", "csq", "dbm"), [
    ("4.10,1,0", 0, -113),
    ("4.10,1,31", 31, -51),
    ("4.10,1,99", 99, None),  # no signal
    ("4.10,1,1,", None, None),  # shifted by a two-digit BER ("+CSQ: 21,99")
    ("4.10,1,32", None, None),
    ("4.10,1,", None, None),
])
def test_csq(status, csq, dbm):
    parsed = parse_modem_status(_data(status))

    assert parsed.csq == csq
    assert parsed.rssi_dbm == dbm
