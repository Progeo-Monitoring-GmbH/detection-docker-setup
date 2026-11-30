"""Rule scores (formulas of detector "rules-1", unchanged since): one value 0..1 per class from the event features."""

import math

from .params import CLASSES


def _sig(x):
    """Logistic function; a NaN input (feature unavailable) is neutral -> 0.5."""
    if math.isnan(x):
        return 0.5
    if x >= 0:
        return 1 / (1 + math.exp(-x))
    e = math.exp(x)  # no overflow for very negative x (long events)
    return e / (1 + e)


def _num(value):
    return float("nan") if value is None else float(value)


def _retain(features):
    """retain_5d, falling back to retain_3d and retain_1d; NaN everywhere -> 0.5."""
    for key in ("retain_5d", "retain_3d", "retain_1d"):
        value = _num(features.get(key))
        if not math.isnan(value):
            return value
    return 0.5


def score(features: dict, kind: str) -> dict[str, float]:
    spike = 1.0 if kind == "spike" else _sig(4 * (2.5 - _num(features["duration_cells"])))
    r5 = _retain(features)
    fall_sharpness = _num(features.get("fall_sharpness"))
    decay_r2 = _num(features.get("decay_r2"))
    roughness = _num(features.get("roughness"))
    returned = float(bool(features.get("returned")))

    leak = _sig(8 * (0.5 - r5)) * _sig(6 * (0.5 - fall_sharpness)) * _sig(5 * (decay_r2 - 0.6)) * (1 - spike)
    step = _sig(8 * (r5 - 0.6)) * (1 - spike)
    box = _sig(6 * (fall_sharpness - 0.5)) * returned * (1 - spike)
    overlay = _sig(8 * (0.5 - r5)) * _sig(5 * (decay_r2 - 0.3)) * _sig(10 * (roughness - 0.15)) * (1 - spike)
    if not features.get("complete"):
        leak, step, box, overlay = (min(v, 0.5) for v in (leak, step, box, overlay))
    none = 1 - max(leak, step, box, spike, overlay)
    values = {"leak": leak, "step": step, "box": box, "spike": spike, "overlay": overlay, "none": none}
    return {klass: float(values[klass]) for klass in CLASSES}
