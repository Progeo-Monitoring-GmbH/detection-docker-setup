"""What a Dragino datalog value [IDC mA, VDC V] means - per sensor type of
the registry (helper/dragino_registry.py). Pure functions; a new sensor type
is one function in CONVERTERS.

io_point - smartex io point sensor:
    IDC: the wetness sensor (pin 7), 0 = dry, > 0 = wet (mA, kept as is).
    VDC: middle tap of a divider: pin 10 (+12 V) -> R_divider -> pin 8 (VDC)
    -> KTY81-210 -> GND, so R_KTY = R_divider * VDC / (U - VDC) and the
    temperature follows the KTY81-210 curve. U is not measured (12 V,
    per sensor in the registry: supply_v), R_divider is the measured one if
    known ("10000 (Real 9950)"). 1.97 V at 10 kOhm: 1964 Ohm, ~22.7 degC.

dm_dragino - smartex dm bands read through a Dragino (Brueninghoff): the
    resistances of v1/legacy/helper_resistance.py.
"""
from __future__ import annotations

import math
from itertools import pairwise

from progeo.helper.dragino_registry import DEFAULT_DIVIDER_OHM, DEFAULT_SUPPLY_V, DM_DRAGINO, IO_POINT

# KTY81-210 typical resistance (Ohm) by temperature (degC) - NXP data sheet
# KTY81-2 series, I = 1 mA. Linear in between; outside: no temperature.
KTY81_210 = (
    (-55, 980), (-50, 1030), (-40, 1135), (-30, 1247), (-20, 1367), (-10, 1495),
    (0, 1630), (10, 1772), (20, 1922), (25, 2000), (30, 2080), (40, 2245),
    (50, 2417), (60, 2597), (70, 2785), (80, 2980), (90, 3182), (100, 3392),
    (110, 3607), (120, 3817), (125, 3915), (130, 4008), (140, 4166), (150, 4280),
)


def _finite(value):
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) else None


def kty81_210_celsius(resistance_ohm):
    """Temperature (degC, 0.1) of a KTY81-210 resistance; None outside the
    curve (open or shorted sensor)."""
    resistance = _finite(resistance_ohm)
    if resistance is None:
        return None
    for (t0, r0), (t1, r1) in pairwise(KTY81_210):
        if r0 <= resistance <= r1:
            return round(t0 + (t1 - t0) * (resistance - r0) / (r1 - r0), 1)
    return None


def divider_resistance(vdc, divider_ohm, supply_v):
    """R of the lower leg of a divider from its middle tap; None if the tap
    is at or beyond the rails (nothing connected)."""
    vdc = _finite(vdc)
    if vdc is None or vdc <= 0 or vdc >= supply_v:
        return None
    return divider_ohm * vdc / (supply_v - vdc)


def io_point(idc_ma, vdc_v, entry):
    divider = entry.get("divider_real_ohm") or entry.get("divider_ohm") or DEFAULT_DIVIDER_OHM
    supply = entry.get("supply_v") or DEFAULT_SUPPLY_V
    resistance = divider_resistance(vdc_v, divider, supply)
    return {
        "temperature": kty81_210_celsius(resistance),
        "wet_ma": _finite(idc_ma),
        "r_kty_ohm": round(resistance, 1) if resistance is not None else None,
        "divider_ohm": divider,
        "supply_v": supply,
    }


def dm_dragino(idc_ma, vdc_v, entry):
    from progeo.v1.legacy.helper_resistance import calc_resistances

    result = calc_resistances(vdc_intput=_finite(vdc_v), idc_intput=_finite(idc_ma))
    return {"temperature": None, **result}


CONVERTERS = {IO_POINT: io_point, DM_DRAGINO: dm_dragino}


def convert(idc_ma, vdc_v, entry):
    """The converted values of one datalog value for the entry's sensor type."""
    return CONVERTERS[entry.get("sensor_type") or IO_POINT](idc_ma, vdc_v, entry)
