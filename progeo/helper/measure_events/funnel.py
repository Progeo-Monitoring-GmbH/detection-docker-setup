"""The potential funnel ("Potentialtrichter") of an event - its spatial shape on the plan.

A leak lets the potential rise most at its place and less with the distance: the neighbours
of the strongest sensor take part, the change falls ring by ring and far away nothing changes.
Two other shapes are no funnel: a single sensor rising alone (a point - wet right at the sensor,
or the sensor / its line itself) and the whole area rising (rain, an overlay, the supply).

From the change of every placed sensor of the device at the event's peak (features.py: the
value around the peak minus the baseline at the onset), around the event's strongest member
(the centre), in sensor spacings (the median nearest-neighbour distance - unit-free, the
positions are plan coordinates):

- funnel_ring1 / funnel_ring2: median change at 1 / 2 spacings (the direct and diagonal
  neighbours, the next ring), as a share of the centre's;
- funnel_outer: the same at 3.5..6 spacings - near 0 for a local event, high for an area,
  negative when the far sensors fall while the centre rises (a seesaw - no local event either);
- funnel_near_max: the largest share of a neighbour within 4.5 spacings - above 1 a neighbour
  rose more than the centre: the middle lies elsewhere, this is no funnel around it;
- funnel_rho: rank correlation of distance and change up to 4.5 spacings - negative: it falls;
- funnel_lambda: decay width of change = centre * exp(-r / lambda), in spacings (0: the
  neighbours don't take part - a point);
- funnel_dx / funnel_dy: the funnel's middle relative to the centre sensor, in spacings - the
  centroid of the sensors above half the centre's change (the leak can lie between sensors);
- funnel_n: placed sensors within 4.5 spacings (what the shape is judged on);
- funnel_score (0..1): all of it together - neighbours taking part, falling with the distance,
  local (|outer| small, rules-8), ring 2 below ring 1, the centre the highest (rules-8).

A device's sensors only (the positions the scan reads per device): a funnel at its edge is seen
in part. NaN without positions, without a rise at the centre or with too few placed sensors.
"""

import functools
import math

import numpy as np

FUNNEL_KEYS = (
    "funnel_score", "funnel_ring1", "funnel_ring2", "funnel_outer", "funnel_rho", "funnel_lambda",
    "funnel_dx", "funnel_dy", "funnel_n", "funnel_near_max",
)

# The shape is judged up to this distance (spacings) - and needs this many placed sensors.
NEAR_SPACINGS = 4.5
MIN_SENSORS = 6
# "Far away": the ring at 3.5..6 spacings.
OUTER_SPACINGS = (3.5, 6.0)
# The widest decay stored (spacings) - an area rising alike would be infinite (no JSON).
MAX_LAMBDA = 99.0
# Sensors with a share below this don't take part in the decay fit (noise).
FIT_MIN_SHARE = 0.02
# The funnel's middle: the sensors within this distance above half the centre's change.
CENTROID_SPACINGS = 1.5


def _sig(x):
    try:
        return 1.0 / (1.0 + math.exp(-x))
    except OverflowError:  # x below about -709 (a ring share huge against a tiny centre): the limit
        return 0.0


def _ranks(values):
    """Ranks with ties averaged (as Spearman's)."""
    order = np.argsort(values, kind="mergesort")
    _, first, counts = np.unique(values[order], return_index=True, return_counts=True)
    ranks = np.empty(len(values))
    ranks[order] = np.repeat(first + (counts - 1) / 2, counts)
    return ranks


def _rank_corr(a, b):
    ra, rb = _ranks(a), _ranks(b)
    if ra.std() == 0 or rb.std() == 0:
        return float("nan")
    return float(np.corrcoef(ra, rb)[0, 1])


def _spacing(xy):
    if len(xy) < 2:
        return float("nan")
    xy = np.ascontiguousarray(xy, dtype=np.float64)
    return _spacing_of(xy.tobytes(), len(xy))


@functools.lru_cache(maxsize=16)
def _spacing_of(raw: bytes, count: int) -> float:
    """The median nearest-neighbour distance of `count` points (x/y float64 as bytes) - cached:
    a device's sensors stay where they are, but every event asked anew (591 sensors: 350,000
    distances, about 7 ms an event)."""
    xy = np.frombuffer(raw, dtype=np.float64).reshape(count, 2)
    deltas = xy[:, None, :] - xy[None, :, :]
    distances = np.hypot(deltas[..., 0], deltas[..., 1])
    np.fill_diagonal(distances, np.inf)
    return float(np.median(distances.min(axis=1)))


def funnel_score(ring1, ring2, outer, rho, near_max=float("nan")) -> float:
    """0..1 - a funnel: the neighbours take part (ring 1 from about 15 % of the centre), it
    falls with the distance (rho below -0.5) and ring 2 lies below ring 1, it is local
    (|outer| below about 30 % - the far sensors neither rising nor falling against it; unknown
    on a small plan: half) and the centre rose the most (no neighbour above about 110 % of it;
    near_max unknown: no check). NaN without ring 1 or rho."""
    if math.isnan(ring1) or math.isnan(rho):
        return float("nan")
    local = 0.5 if math.isnan(outer) else _sig(10 * (0.3 - abs(outer)))
    falling = 1.0 if math.isnan(ring2) else _sig(20 * (ring1 - ring2 + 0.05))
    highest = 1.0 if math.isnan(near_max) else _sig(15 * (1.1 - near_max))
    return _sig(12 * (ring1 - 0.15)) * _sig(8 * (-rho - 0.5)) * local * falling * highest


def funnel_features(delta, positions, members) -> dict:
    """The funnel features (FUNNEL_KEYS) of an event: `delta` the change of every sensor of the
    device at the peak (S), `positions` their x/y (S x 2, NaN where unknown; None: none),
    `members` the event's sensors (indices) - the strongest of them is the centre."""
    nan = dict.fromkeys(FUNNEL_KEYS, float("nan"))
    if positions is None:
        return nan
    positions = np.asarray(positions, dtype=np.float64)
    delta = np.asarray(delta, dtype=np.float64)
    count = min(len(positions), len(delta))
    positions, delta = positions[:count], delta[:count]
    known = np.isfinite(positions).all(axis=1) & np.isfinite(delta)
    members = [int(m) for m in members if 0 <= int(m) < count and known[int(m)]]
    if not members or known.sum() < MIN_SENSORS:
        return nan
    centre = max(members, key=lambda m: delta[m])
    top = float(delta[centre])
    if not top > 0:
        return nan
    xy, change = positions[known], delta[known]
    spacing = _spacing(xy)
    if not spacing > 0:
        return nan
    offset = (xy - positions[centre]) / spacing
    r = np.hypot(offset[:, 0], offset[:, 1])
    share = change / top

    def ring(low, high):
        inside = (r >= low) & (r < high)
        return float(np.median(share[inside])) if inside.any() else float("nan")

    ring1, ring2 = ring(0.5, 1.5), ring(1.5, 2.5)
    outer = ring(*OUTER_SPACINGS)
    near = r < NEAR_SPACINGS
    rho = _rank_corr(r[near], change[near]) if near.sum() >= MIN_SENSORS else float("nan")
    neighbours = near & (r > 0)
    near_max = float(share[neighbours].max()) if neighbours.any() else float("nan")

    # change = top * exp(-r / lambda): log(share) = -r / lambda, least squares through the centre.
    fit = (r > 0) & (r < NEAR_SPACINGS) & (share > FIT_MIN_SHARE) & (share < 1)
    if fit.any():
        slope = float((r[fit] * np.log(share[fit])).sum() / (r[fit] ** 2).sum())
        lam = min(-1 / slope, MAX_LAMBDA) if slope < 0 else MAX_LAMBDA
    else:
        lam = 0.0  # no neighbour takes part: a point

    # The middle: the centroid of the sensors above half the centre's change, near it.
    above = (r <= CENTROID_SPACINGS) & (share > 0.5)
    weight = share[above] - 0.5
    middle = (offset[above] * weight[:, None]).sum(axis=0) / weight.sum() if weight.sum() > 0 else np.zeros(2)

    return {
        "funnel_score": funnel_score(ring1, ring2, outer, rho, near_max),
        "funnel_ring1": ring1,
        "funnel_ring2": ring2,
        "funnel_outer": outer,
        "funnel_rho": rho,
        "funnel_lambda": float(lam),
        "funnel_dx": float(middle[0]),
        "funnel_dy": float(middle[1]),
        "funnel_n": float(near.sum()),
        "funnel_near_max": near_max,
    }
