/**
 * Heat field of the 2D sensor heatmap (extracted from SensorHeatmap2D so it
 * can be tested without plotly/React).
 */

export type WeightedPoint = {
  pos: number;
  x: number;
  y: number;
  weight: number;
  /** The part of one sensor this source stands for (default 1) - a band
   * line is spread over many sources, each with its share (heatSources);
   * `weight` already carries it. */
  share?: number;
};

const clamp = (value: number, min: number, max: number) =>
  Math.max(min, Math.min(max, value));

/** Heat (fraction of the scale) below which a kernel is no longer drawn. */
const HEAT_CUTOFF = 0.001;

/**
 * The normalized range [lo, hi] the grid covers on both axes (the same on
 * both: the cells stay square, the kernels round). The unit square by
 * default - sensors placed beside the plan (e.g. aligned in the Lageplan
 * wizard) lie outside it, see gridDomain.
 */
export type GridDomain = { lo: number; hi: number };

const UNIT_DOMAIN: GridDomain = { lo: 0, hi: 1 };

/** How far beyond the unit square the grid follows the sensors - a stray
 * point far off the plan must not stretch the grid over nothing. */
const DOMAIN_LIMIT = 2;

/** The range covering the unit square and the coordinates (sensor x / y,
 * band ends) - at most DOMAIN_LIMIT beyond it. */
export const gridDomain = (coordinates: number[]): GridDomain => {
  const finite = coordinates.filter(Number.isFinite);
  return {
    lo: Math.max(Math.min(0, ...finite), -DOMAIN_LIMIT),
    hi: Math.min(Math.max(1, ...finite), 1 + DOMAIN_LIMIT),
  };
};

/** Regular grid over [lo - pad, hi + pad] with `resolution` (at least 2)
 * points per axis; `cell` is the normalized length of one grid cell. */
export const gridAxis = (resolution: number, pad: number, domain: GridDomain = UNIT_DOMAIN) => {
  const res = Math.max(2, resolution);
  const origin = domain.lo - pad;
  const span = domain.hi - domain.lo + 2 * pad;
  const cell = span / (res - 1);
  const axis = Array.from({ length: res }, (_, index) => origin + index * cell);
  return { res, span, cell, axis, origin };
};

/** A hard border's segment [ax, ay, bx, by] in the grid's normalized
 * coordinates (as the points' x / y): no heat crosses it. */
export type BarrierSegment = [number, number, number, number];

/** Whether the segments p-q and a-b cross (touching doesn't count). */
const crosses = (px: number, py: number, qx: number, qy: number, [ax, ay, bx, by]: BarrierSegment) => {
  const side = (x0: number, y0: number, x1: number, y1: number, x: number, y: number) =>
    (x1 - x0) * (y - y0) - (y1 - y0) * (x - x0);
  return (
    side(ax, ay, bx, by, px, py) * side(ax, ay, bx, by, qx, qy) < 0 &&
    side(px, py, qx, qy, ax, ay) * side(px, py, qx, qy, bx, by) < 0
  );
};

/**
 * The cells a point's heat can't reach: those behind a hard border, seen from
 * the point - `shadowed(gx, gy)` tests the line from the point to the cell's
 * middle against the borders within `radius` of the point (null: none near,
 * nothing is shadowed).
 */
const shadowOf = (
  x: number,
  y: number,
  radius: number,
  barriers: BarrierSegment[],
  origin: number,
  cell: number,
) => {
  const near = barriers.filter(
    ([ax, ay, bx, by]) =>
      Math.max(ax, bx) >= x - radius &&
      Math.min(ax, bx) <= x + radius &&
      Math.max(ay, by) >= y - radius &&
      Math.min(ay, by) <= y + radius,
  );
  if (!near.length) {
    return null;
  }
  return (gx: number, gy: number) => {
    const cx = origin + gx * cell;
    const cy = origin + gy * cell;
    return near.some((segment) => crosses(x, y, cx, cy, segment));
  };
};

/** The grid a kernel is splatted on (from gridAxis) and the hard borders. */
type KernelGrid = {
  domain: GridDomain;
  origin: number;
  cell: number;
  res: number;
  barriers: BarrierSegment[];
};

/**
 * Calls `visit` with the Gaussian kernel exp(-d^2 / (2 sigma^2)) of every
 * cell within `radiusCells` of the point (clamped to the grid's domain) that
 * no barrier shadows from it.
 */
const forEachKernelCell = (
  point: WeightedPoint,
  { domain, origin, cell, res, barriers }: KernelGrid,
  radiusCells: number,
  twoSigmaSquared: number,
  visit: (gx: number, gy: number, kernel: number) => void,
) => {
  const cx = (clamp(point.x, domain.lo, domain.hi) - origin) / cell;
  const cy = (clamp(point.y, domain.lo, domain.hi) - origin) / cell;
  const startX = Math.max(0, Math.floor(cx - radiusCells));
  const endX = Math.min(res - 1, Math.ceil(cx + radiusCells));
  const startY = Math.max(0, Math.floor(cy - radiusCells));
  const endY = Math.min(res - 1, Math.ceil(cy + radiusCells));
  const shadowed = barriers.length
    ? shadowOf(origin + cx * cell, origin + cy * cell, radiusCells * cell, barriers, origin, cell)
    : null;

  for (let gy = startY; gy <= endY; gy += 1) {
    const dy = (gy - cy) * cell;
    for (let gx = startX; gx <= endX; gx += 1) {
      if (shadowed?.(gx, gy)) {
        continue;
      }
      const dx = (gx - cx) * cell;
      visit(gx, gy, Math.exp(-(dx * dx + dy * dy) / twoSigmaSquared));
    }
  }
};

/**
 * Scales the accumulated field to [0, 1] in place: by `referenceMax`
 * (clamped) when given, else by its own maximum. Returns that maximum.
 */
const normalizeGrid = (grid: Float64Array[], referenceMax: number | null) => {
  let max = 0;
  grid.forEach((row) => {
    row.forEach((value) => {
      if (value > max) {
        max = value;
      }
    });
  });

  if (referenceMax != null && referenceMax > 0) {
    grid.forEach((row) => {
      for (let index = 0; index < row.length; index += 1) {
        row[index] = clamp(row[index] / referenceMax, 0, 1);
      }
    });
  } else if (max > 0) {
    grid.forEach((row) => {
      for (let index = 0; index < row.length; index += 1) {
        row[index] /= max;
      }
    });
  }
  return max;
};

/**
 * Weighted Gaussian splatting on a regular grid over [lo - pad, hi + pad]^2
 * (the domain, by default the unit square) - the padding lets the heat of
 * sensors on the border fade out instead of being cut off at the outermost
 * points:
 *
 *   heat(x) = sum_i weight_i * k_i(x) / max(1, sum_i share_i * k_i(x)),
 *   k_i(x) = exp(-d(x, point_i)^2 / (2 * sigma^2))
 *
 * A lone sensor's heat is its reading fading out with the Gaussian; where
 * kernels overlap (sensors closer than sigma - the automatic sigma is about
 * their spacing) it is their weighted mean, never their sum: a field of
 * sensors at 0.3x the threshold reads 0.3x, not 0.3x times its neighbours.
 *
 * The mean never hides a single sensor, though: every cell gets at least
 * each sensor's own reading under its kernel (reading * k_i(x), a band
 * line's reading along it) - so a hot sensor among calm neighbours keeps its
 * full value at its position and stands out, instead of being averaged down
 * to about half by them. Still never more than the highest reading.
 *
 * Each sensor's kernel is evaluated out to the distance where its heat drops
 * below HEAT_CUTOFF of the scale (reference, else the largest reading) - not
 * a fixed 3 sigma: a reading far above the reference is still saturated at
 * 3 sigma, and cutting it off there drew hard straight edges.
 *
 * When `referenceMax` is given (absolute scaling), the accumulated field is
 * divided by it and clamped to [0, 1] - heat only reaches 1 for sensor
 * values far above the alarm threshold. Without it the field is normalized
 * by its own maximum (relative fallback).
 */
export const buildWeightedGrid = (
  points: WeightedPoint[],
  resolution: number,
  sigma: number,
  referenceMax: number | null = null,
  pad = 0,
  domain: GridDomain = UNIT_DOMAIN,
  /** Hard borders: a point's heat stops at them (the cells behind get none). */
  barriers: BarrierSegment[] = [],
) => {
  const { res, span, cell, axis, origin } = gridAxis(resolution, pad, domain);
  const grid = Array.from({ length: res }, () => new Float64Array(res));
  const mass = Array.from({ length: res }, () => new Float64Array(res));
  // Per cell the strongest single sensor's own heat there (its peak envelope).
  const own = Array.from({ length: res }, () => new Float64Array(res));
  const kernelGrid = { domain, origin, cell, res, barriers };

  const twoSigmaSquared = 2 * sigma * sigma;
  const largestWeight = points.reduce(
    (largest, point) =>
      Number.isFinite(point.weight) ? Math.max(largest, point.weight) : largest,
    0,
  );
  const scale =
    referenceMax != null && referenceMax > 0 ? referenceMax : largestWeight;
  const cutoff = scale * HEAT_CUTOFF;

  points.forEach((point) => {
    if (!Number.isFinite(point.weight) || point.weight <= cutoff) {
      return;
    }

    // weight * exp(-r^2 / (2 sigma^2)) = cutoff, solved for r.
    const radius = Math.sqrt(twoSigmaSquared * Math.log(point.weight / cutoff));
    const radiusCells = Math.ceil(Math.min(radius, span) / cell);

    const share = point.share ?? 1;
    // The sensor's own reading - a band line's source carries only its share.
    const reading = share > 0 ? point.weight / share : point.weight;
    forEachKernelCell(point, kernelGrid, radiusCells, twoSigmaSquared, (gx, gy, kernel) => {
      grid[gy][gx] += point.weight * kernel;
      mass[gy][gx] += share * kernel;
      const heat = reading * kernel;
      if (heat > own[gy][gx]) {
        own[gy][gx] = heat;
      }
    });
  });

  // Overlapping kernels: their weighted mean instead of their sum - but no
  // less than the strongest sensor's own heat, so a single one stands out.
  grid.forEach((row, gy) => {
    const rowMass = mass[gy];
    const rowOwn = own[gy];
    for (let gx = 0; gx < row.length; gx += 1) {
      if (rowMass[gx] > 1) {
        row[gx] /= rowMass[gx];
      }
      if (rowOwn[gx] > row[gx]) {
        row[gx] = rowOwn[gx];
      }
    }
  });

  return { axis, grid, max: normalizeGrid(grid, referenceMax) };
};

/** Kernel weight below which a sensor no longer contributes to the field
 * (about 3 sigma), and the weight from which the field is fully opaque. */
const FIELD_CUTOFF = 0.011;
const FIELD_OPAQUE = 0.3;

/**
 * Interpolated field of readings that don't add up - e.g. humidity or
 * temperature (smartex io), where two sensors side by side are not "hotter"
 * than one: every cell holds the Gaussian-weighted mean of the sensors
 *
 *   value(x) = sum_i k_i(x) * v_i / sum_i k_i(x),  k_i = exp(-d^2 / (2 sigma^2))
 *
 * scaled from [range.min, range.max] to [0, 1]. `coverage` (0..1) fades the
 * field out away from the sensors: 1 up to ~1.5 sigma from the nearest one,
 * 0 beyond ~3 sigma, where there is nothing to interpolate.
 */
export const buildFieldGrid = (
  points: WeightedPoint[],
  resolution: number,
  sigma: number,
  range: { min: number; max: number },
  pad = 0,
  domain: GridDomain = UNIT_DOMAIN,
  /** Hard borders: a sensor's reading isn't carried across them. */
  barriers: BarrierSegment[] = [],
) => {
  const { res, span, cell, axis, origin } = gridAxis(resolution, pad, domain);
  const weighted = Array.from({ length: res }, () => new Float64Array(res));
  const weights = Array.from({ length: res }, () => new Float64Array(res));
  const nearest = Array.from({ length: res }, () => new Float64Array(res));
  const kernelGrid = { domain, origin, cell, res, barriers };

  const twoSigmaSquared = 2 * sigma * sigma;
  const radius = Math.sqrt(twoSigmaSquared * Math.log(1 / FIELD_CUTOFF));
  const radiusCells = Math.ceil(Math.min(radius, span) / cell);

  points.forEach((point) => {
    if (!Number.isFinite(point.weight)) {
      return;
    }
    forEachKernelCell(point, kernelGrid, radiusCells, twoSigmaSquared, (gx, gy, kernel) => {
      if (kernel < FIELD_CUTOFF) {
        return;
      }
      weighted[gy][gx] += kernel * point.weight;
      weights[gy][gx] += kernel;
      nearest[gy][gx] = Math.max(nearest[gy][gx], kernel);
    });
  });

  const extent = range.max - range.min;
  const grid = weighted.map((row, gy) =>
    row.map((sum, gx) => {
      const weight = weights[gy][gx];
      if (weight <= 0) {
        return 0;
      }
      return extent > 0 ? clamp((sum / weight - range.min) / extent, 0, 1) : 0.5;
    }),
  );
  const coverage = nearest.map((row) =>
    row.map((kernel) =>
      clamp((kernel - FIELD_CUTOFF) / (FIELD_OPAQUE - FIELD_CUTOFF), 0, 1),
    ),
  );

  return { axis, grid, coverage };
};

/** [min, max] of all finite values of the series (the colour scale of a
 * field heatmap, the same for every frame); widened by `minSpan` around its
 * middle when the values hardly differ. Null without any value. */
export const seriesRange = (
  series: Array<ArrayLike<number | null>>,
  minSpan = 1,
): { min: number; max: number } | null => {
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  series.forEach((values) => {
    for (let index = 0; index < values.length; index += 1) {
      const value = values[index];
      if (value != null && Number.isFinite(value)) {
        min = Math.min(min, value);
        max = Math.max(max, value);
      }
    }
  });
  if (!Number.isFinite(min)) {
    return null;
  }
  if (max - min < minSpan) {
    const middle = (min + max) / 2;
    return { min: middle - minSpan / 2, max: middle + minSpan / 2 };
  }
  return { min, max };
};
