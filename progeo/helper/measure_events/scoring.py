"""Rule scores: one value 0..1 per class from the event features - the formulas of detector
"rules-1", since rules-4 leak, step and overlay damped by daily_score (an event coming back
every day is no leak), since rules-6 the class "corrupt" (corrupt_score) damping all others, since
rules-7 the potential funnel (funnel.py) raising leak."""

import math

from .params import CLASSES, DEFAULT_PARAMS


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


def daily_score(features: dict, params: dict | None = None) -> float:
    """0..1: how much the event looks like part of a day/night cycle (rules-4) -

        daily = sig(3 * (daily_recurrence - 1.5)) * sig((daily_max_h - return_h) / 3)

    high when similar onsets show at about the same time of day on at least two other days of
    the window (candidates.daily_recurrence) AND the event is back down within less than
    daily_max_h (18) hours of its onset (return_h); an event lasting days (a leak, a step) or
    not returning at all gets ~0 whatever recurs. No recurrence (0, or NaN: unknown) gives
    exactly 0 - the scores of a one-off event stay those of rules-1."""
    max_h = float(dict(DEFAULT_PARAMS, **(params or {}))["daily_max_h"])
    recurrence = _num(features.get("daily_recurrence"))
    return_h = _num(features.get("return_h"))
    if math.isnan(recurrence) or recurrence < 1 or math.isnan(return_h):
        return 0.0
    return _sig(3 * (recurrence - 1.5)) * _sig((max_h - return_h) / 3)


def corrupt_score(features: dict, params: dict | None = None) -> float:
    """0..1: how much the event is made of corrupt data (rules-6, quality.py) -

        x = corrupt_rise + 0.5 * max(0, gap_share - gap_tolerance)
        corrupt = sig(10 * (x - 0.5)), exactly 0 for x <= 0

    corrupt_rise: the mean over the event's sensors of the share of their rise (onset .. peak)
    flagged as corrupt raw data (frozen, glitch, range, identical, length - quality.py) - a flag
    elsewhere in the event, or one cell of a long rise, hardly counts; gap_share: the share of the
    event's cells without data. Every rise flagged: 0.99, half of it: 0.5, none (and no gaps): 0 -
    a clean event keeps the scores of rules-5. Gaps alone (no flag) can damp the other classes
    (gap_share 1: corrupt 0.27, the others times 0.73) but never make an event corrupt.
    Missing (NaN: no quality known, an event of an older detector) counts as 0."""
    tolerance = float(dict(DEFAULT_PARAMS, **(params or {}))["gap_tolerance"])
    share = _num(features.get("corrupt_rise"))
    gaps = _num(features.get("gap_share"))
    share = 0.0 if math.isnan(share) else share
    gaps = 0.0 if math.isnan(gaps) else max(0.0, gaps - tolerance)
    x = share + 0.5 * gaps
    return 0.0 if x <= 0 else _sig(10 * (x - 0.5))


def score(features: dict, kind: str, params: dict | None = None) -> dict[str, float]:
    """Scores per class. Leak, step and overlay are multiplied by 1 - daily_score, so a daily
    swing ends as "none" (none = 1 - the largest other score). Box and spike stay: a box
    switched on at the same hour every day is still a box (a disturbance, no leak). rules-6:
    all classes but none are multiplied by 1 - corrupt_score - an edge made of corrupt data
    is none of them; corrupt itself takes part in none's max. rules-7: a potential funnel - the
    neighbours rising less with the distance, nothing far away (funnel_score f) - is a hint at a
    leak: leak * (1 + f * (1 - leak)), never above 1; a point or an area (f ~ 0) and an event
    without positions (f NaN) keep the leak of rules-6."""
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
    funnel = _num(features.get("funnel_score"))
    if not math.isnan(funnel):
        leak *= 1 + min(max(funnel, 0.0), 1.0) * (1 - leak)
    if not features.get("complete"):
        leak, step, box, overlay = (min(v, 0.5) for v in (leak, step, box, overlay))
    if kind != "spike":
        keep = 1 - daily_score(features, params)
        leak, step, overlay = (v * keep for v in (leak, step, overlay))
    corrupt = corrupt_score(features, params)
    if corrupt:
        leak, step, box, spike, overlay = (v * (1 - corrupt) for v in (leak, step, box, spike, overlay))
    none = 1 - max(leak, step, box, spike, overlay, corrupt)
    values = {"leak": leak, "step": step, "box": box, "spike": spike, "overlay": overlay, "none": none,
              "corrupt": corrupt}
    return {klass: float(values[klass]) for klass in CLASSES}
