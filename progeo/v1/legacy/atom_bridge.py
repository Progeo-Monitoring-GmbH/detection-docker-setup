"""The status part of a legacy GPRS request sent through an M5Stack ATOM DTU
NB-IoT2 bridge (bridge firmware v27.27 and later), for any project. Such
requests are recognised by their format alone, not by the project.

The NodeMCU (ESP8266, Lua) speaks SIM800 AT commands to the bridge, which
sends its string as GET /DB/gprs_<project>.php?data=... (see gprs.py):

    <values>;;<status>;<chip id>;<VBAT>,<PROVIDER>,<CSQ>

The bridge rewrites the last part before sending:
- VBAT: the voltage at its divider (pin G2, 1:2, calibrated), in V with two
  decimals ("3.31"). Without a decimal point it is the NodeMCU's own raw
  reading (no injection: older bridge firmware, URL too long, ...).
  About 0-6.5 V can be measured; ~0 V means the divider is not connected.
- PROVIDER: one digit for the network the bridge was attached to (PROVIDERS).
  "00" is what the NodeMCU sends - the bridge did not inject.
- CSQ: the modem's real signal quality, but gprs.lua cuts two characters
  at a fixed position, so a two-digit BER (99, frequent on the SIM7028)
  shifts it ("21,99" gives "1,": a fourth field) - then it is unusable.

The PHP imported the three fields as header values 10-12 of the Y string;
that stays (gprs_port.py is byte-exact). The parsed values are stored next
to it: ProgeoMeasurement.battery_v and raw_data["modem"] (executor.py).

Pure Python (no Django), like gprs_port.py.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

# Network operator digit -> name (MCC/MNC in the comment).
PROVIDERS = {
    1: "Telekom DE",        # 26201
    2: "Vodafone DE",       # 26202
    3: "Telefónica o2 DE",  # 26203
    4: "1&1",               # 26277
    9: None,                # unknown / other network
}
NO_INJECTION = "00"

# Volt with exactly two decimals, as the bridge writes it.
VOLTAGE_PATTERN = re.compile(r"^\d{1,2}\.\d{2}$")
# Below: divider not connected / measuring error. Above: more than the
# ADC (~3.1 V at the pin x 2, calibrated) can measure.
PLAUSIBLE_VOLTAGE = (0.1, 7.0)

CSQ_NO_SIGNAL = 99
CSQ_RANGE = (0, 31)


@dataclass(frozen=True)
class ModemStatus:
    battery_v: float | None
    provider: int | None
    csq: int | None
    # The status part as sent, for checking implausible values later.
    text: str

    @property
    def rssi_dbm(self) -> int | None:
        """Signal strength in dBm (-113 + 2 * CSQ), None without signal."""
        if self.csq is None or self.csq == CSQ_NO_SIGNAL:
            return None
        return -113 + 2 * self.csq

    def as_raw(self) -> dict:
        return {
            "battery_v": self.battery_v,
            "provider": self.provider,
            "csq": self.csq,
            "rssi_dbm": self.rssi_dbm,
            "text": self.text,
        }


def _voltage(text: str) -> tuple[bool, float | None]:
    """(injected by the bridge, plausible voltage or None)."""
    text = text.strip()
    if not VOLTAGE_PATTERN.match(text):
        return False, None
    value = float(text)
    low, high = PLAUSIBLE_VOLTAGE
    return True, value if low <= value <= high else None


def _provider(text: str) -> int | None:
    text = text.strip()
    if text == NO_INJECTION or not text.isdigit() or len(text) != 1:
        return None
    digit = int(text)
    return digit if digit in PROVIDERS else None


def _csq(fields: list) -> int | None:
    # A shifted CSQ (two-digit BER) leaves a fourth field: unusable.
    if len(fields) != 3:
        return None
    text = fields[2].strip()
    if not text.isdigit():
        return None
    value = int(text)
    if value == CSQ_NO_SIGNAL or CSQ_RANGE[0] <= value <= CSQ_RANGE[1]:
        return value
    return None


def parse_modem_status(data: str) -> ModemStatus | None:
    """The bridge's status of a decoded data= value, None if the bridge did
    not inject its voltage (another firmware, a truncated transmission) -
    the fields are then the NodeMCU's own and not stored. The voltage is the
    marker, not the provider: with a SIM800 the second field is a cut
    battery percentage, which may look like a provider digit."""
    parts = (data or "").split(";")
    if len(parts) < 5:
        return None
    text = parts[4].strip()
    fields = text.split(",")
    if len(fields) < 3:
        return None
    voltage_injected, battery_v = _voltage(fields[0])
    if not voltage_injected:
        return None
    provider = _provider(fields[1])
    return ModemStatus(battery_v=battery_v, provider=provider, csq=_csq(fields), text=text)
