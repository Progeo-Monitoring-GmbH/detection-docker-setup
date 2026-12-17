/**
 * The area heatmap v2 draws in, from the plan's own heat limitations (the
 * Lageplan wizard's areas, cut-outs and hard borders) - not from the
 * reference's static hull mask (spec 4 "Flächenbegrenzung", support()):
 *
 * - areas: each is a field of its own, interpolated from its own measure
 *   points only (inside it, else the nearest outline within 1 % of the plan),
 *   drawn inside its outline - a hot area doesn't shine into the next one.
 *   Where areas overlap, the one with the denser points wins (like v1).
 * - cut-outs: no heat inside, and their points add none.
 * - hard borders: the heat doesn't cross them - a place gets the model of
 *   the points it can see without crossing a border.
 * - none of them: one field from all points, inside their convex hull.
 *
 * Everything in metres; pure, so it runs in the worker as well.
 */
import {
  METHODS,
  PLAN_H,
  PLAN_W,
  coverage,
  hull,
  inside,
  model,
  type Calibration,
  type Grid,
  type Method,
  type Model,
  type Point2,
  type Site,
  type Validation,
  type ValidationRow,
  type View,
} from './potentialInterpolation';

export type Limits = {
  areas: Point2[][];
  cutouts: Point2[][];
  barriers: Point2[][];
  /** How far beside an area's outline a point still belongs to it (metres). */
  tolerance: number;
};

export const NO_LIMITS: Limits = { areas: [], cutouts: [], barriers: [], tolerance: 0 };

/** Share of the plan's larger side a point may lie beside an area (v1: SENSOR_TOLERANCE). */
export const AREA_TOLERANCE = 0.01;

/** At most this many models for the views past hard borders - then the rest stays empty. */
export const MAX_SHADOW_MODELS = 256;

type PlanFrame = {
  width: number;
  height: number;
  meters_per_pixel: number;
  reference_x: number;
  reference_y: number;
  heat_limitations?: { kind: 'area' | 'cutout' | 'barrier'; points: [number, number][] }[];
};

/** The plan's heat limitations in metres (stored normalized to the image, y down). */
export const limitsOf = (plan: PlanFrame): Limits => {
  const toMeters = ([nx, ny]: [number, number]): Point2 => ({
    x: (nx * plan.width - plan.reference_x) * plan.meters_per_pixel,
    y: (plan.reference_y - ny * plan.height) * plan.meters_per_pixel,
  });
  const of = (kind: string) =>
    (plan.heat_limitations ?? []).filter((limit) => limit.kind === kind).map((limit) => limit.points.map(toMeters));
  return {
    areas: of('area'),
    cutouts: of('cutout'),
    barriers: of('barrier'),
    tolerance: AREA_TOLERANCE * Math.max(plan.width, plan.height) * plan.meters_per_pixel,
  };
};

export const hasLimits = (limits: Limits) => limits.areas.length + limits.cutouts.length + limits.barriers.length > 0;

// -- geometry ------------------------------------------------------------------------

type Box = { xmin: number; xmax: number; ymin: number; ymax: number };

const boxOf = (points: Point2[]): Box => ({
  xmin: Math.min(...points.map((p) => p.x)),
  xmax: Math.max(...points.map((p) => p.x)),
  ymin: Math.min(...points.map((p) => p.y)),
  ymax: Math.max(...points.map((p) => p.y)),
});

const inBox = (box: Box, p: Point2, margin = 0) =>
  p.x >= box.xmin - margin && p.x <= box.xmax + margin && p.y >= box.ymin - margin && p.y <= box.ymax + margin;

/** Whether p lies inside the polygon (even-odd; any shape, either orientation). */
export const insidePolygon = (polygon: Point2[], p: Point2) => {
  let isInside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
    const a = polygon[i];
    const b = polygon[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) isInside = !isInside;
  }
  return isInside;
};

const segmentDistance = (a: Point2, b: Point2, p: Point2) => {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = dx * dx + dy * dy;
  const t = length > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length)) : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
};

const outlineDistance = (polygon: Point2[], p: Point2) =>
  polygon.reduce((best, a, i) => Math.min(best, segmentDistance(a, polygon[(i + 1) % polygon.length], p)), Infinity);

const orient = (a: Point2, b: Point2, c: Point2) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);

/** Whether the segments p-q and a-b cross (touching counts). */
export const segmentsCross = (p: Point2, q: Point2, a: Point2, b: Point2) => {
  const d1 = orient(a, b, p);
  const d2 = orient(a, b, q);
  const d3 = orient(p, q, a);
  const d4 = orient(p, q, b);
  return ((d1 <= 0 && d2 >= 0) || (d1 >= 0 && d2 <= 0)) && ((d3 <= 0 && d4 >= 0) || (d3 >= 0 && d4 <= 0));
};

type Segment = { a: Point2; b: Point2; box: Box };

/** Mean distance to the nearest other point - the spec's s (fade, maxima spacing). */
export const spacingOf = (points: Point2[]) => {
  if (points.length < 2) return 1;
  let sum = 0;
  for (let i = 0; i < points.length; i += 1) {
    let best = Infinity;
    for (let j = 0; j < points.length; j += 1) {
      if (i !== j) best = Math.min(best, Math.hypot(points[i].x - points[j].x, points[i].y - points[j].y));
    }
    sum += best;
  }
  return sum / points.length || 1;
};

// -- the field -------------------------------------------------------------------------

/** Inverse distance weighting - for an area with too few (or only collinear) points. */
const idw = (sites: Site[]): Model => ({
  hull: [],
  evaluate(x, y) {
    let weights = 0;
    let sum = 0;
    for (const s of sites) {
      const d2 = (x - s.x) ** 2 + (y - s.y) ** 2;
      if (d2 < 1e-18) return s.value;
      weights += 1 / d2;
      sum += s.value / d2;
    }
    return sum / weights;
  },
});

type Fit = { method: Method; lambda: number; count: number };

/** The chosen method on these points; IDW when it cannot (fewer than 3, collinear). */
const fitSites = (sites: Site[], fit: Fit): { model: Model | null; fallback: boolean } => {
  if (!sites.length) return { model: null, fallback: false };
  if (sites.length >= 3) {
    try {
      return { model: model(sites, fit.method, fit.lambda, fit.count), fallback: false };
    } catch {
      // collinear or otherwise unsuited: IDW below
    }
  }
  return { model: idw(sites), fallback: true };
};

type Part = {
  /** The area's outline - null: the whole field (inside the points' hull). */
  polygon: Point2[] | null;
  box: Box | null;
  sites: Site[];
  model: Model | null;
  /** Models of the points seen past hard borders, by the hidden points. */
  views: Map<string, Model | null>;
};

export type FieldNotes = {
  /** Areas without any measure point - left empty. */
  empty: number;
  /** Areas drawn by inverse distance weighting (fewer than 3 or collinear points). */
  fallback: number;
  /** Hard borders made more views than MAX_SHADOW_MODELS - parts stay empty. */
  incomplete: boolean;
};

export type Field = {
  spacing: number;
  /** Whether the plan's heat limitations are used (else the points' hull). */
  limited: boolean;
  notes: FieldNotes;
  /** The value at (x, y) and the point density there - null outside the field. */
  sample: (x: number, y: number) => { value: number; coverage: number } | null;
  evaluate: (x: number, y: number) => number | null;
  /** The point groups (an area's points; else all) - the comparison runs per group. */
  groups: Site[][];
};

/**
 * The field of `sites` under `limits`. Without areas it needs three non
 * collinear points (throws like model()); with areas every area with points
 * is drawn - by IDW where the method cannot.
 */
export const buildField = (sites: Site[], fit: Fit, limits: Limits = NO_LIMITS): Field => {
  const cutouts = limits.cutouts.map((polygon) => ({ polygon, box: boxOf(polygon) }));
  const cutOut = (p: Point2) => cutouts.some((c) => inBox(c.box, p) && insidePolygon(c.polygon, p));
  const used = sites.filter((s) => !cutOut(s));
  const spacing = spacingOf(used);
  const notes: FieldNotes = { empty: 0, fallback: 0, incomplete: false };

  let parts: Part[];
  if (limits.areas.length) {
    const areas = limits.areas.map((polygon) => ({ polygon, box: boxOf(polygon), sites: [] as Site[] }));
    for (const site of used) {
      const holders = areas.filter((area) => inBox(area.box, site) && insidePolygon(area.polygon, site));
      if (holders.length) {
        holders.forEach((area) => area.sites.push(site));
        continue;
      }
      let nearest: (typeof areas)[number] | null = null;
      let distance = limits.tolerance;
      for (const area of areas) {
        if (!inBox(area.box, site, limits.tolerance)) continue;
        const d = outlineDistance(area.polygon, site);
        if (d <= distance) {
          nearest = area;
          distance = d;
        }
      }
      nearest?.sites.push(site);
    }
    parts = areas.map((area) => {
      const fitted = fitSites(area.sites, fit);
      if (!area.sites.length) notes.empty += 1;
      else if (fitted.fallback) notes.fallback += 1;
      return { polygon: area.polygon, box: area.box, sites: area.sites, model: fitted.model, views: new Map() };
    });
  } else {
    // One field: the method must work (as before) - its errors reach the caller.
    const whole = model(used, fit.method, fit.lambda, fit.count);
    parts = [{ polygon: null, box: null, sites: used, model: whole, views: new Map() }];
  }

  const barriers: Segment[] = limits.barriers.flatMap((line) =>
    line.slice(1).map((b, i) => ({ a: line[i], b, box: boxOf([line[i], b]) })),
  );
  let views = 0;
  /** The model for p within `part`: all its points, or those p sees past the hard borders. */
  const modelAt = (part: Part, p: Point2): Model | null => {
    if (!barriers.length || !part.model) return part.model;
    const hidden: number[] = [];
    part.sites.forEach((s, index) => {
      const box = boxOf([p, s]);
      const blocked = barriers.some(
        (seg) =>
          seg.box.xmin <= box.xmax && seg.box.xmax >= box.xmin && seg.box.ymin <= box.ymax && seg.box.ymax >= box.ymin && segmentsCross(p, s, seg.a, seg.b),
      );
      if (blocked) hidden.push(index);
    });
    if (!hidden.length) return part.model;
    const key = hidden.join(',');
    if (!part.views.has(key)) {
      if (views >= MAX_SHADOW_MODELS) {
        notes.incomplete = true;
        return null;
      }
      views += 1;
      const visible = part.sites.filter((_, index) => !hidden.includes(index));
      part.views.set(key, fitSites(visible, fit).model);
    }
    return part.views.get(key) ?? null;
  };

  const hulls = parts.map((part) => (part.polygon ? null : hull(part.sites)));
  const sample = (x: number, y: number) => {
    const p = { x, y };
    if (cutOut(p)) return null;
    let best: { value: number; coverage: number } | null = null;
    let candidates = 0;
    for (let i = 0; i < parts.length; i += 1) {
      const part = parts[i];
      if (part.polygon) {
        if (!inBox(part.box!, p) || !insidePolygon(part.polygon, p)) continue;
      } else if (!inside(p, hulls[i]!)) continue;
      const m = modelAt(part, p);
      if (!m) continue;
      const value = m.evaluate(x, y);
      if (!Number.isFinite(value)) continue;
      const density = coverage(part.sites, x, y, spacing);
      candidates += 1;
      if (!best || density > best.coverage) best = { value, coverage: density };
    }
    return candidates ? best : null;
  };

  return {
    spacing,
    limited: hasLimits(limits),
    notes,
    sample,
    evaluate: (x, y) => sample(x, y)?.value ?? null,
    groups: parts.map((part) => part.sites).filter((group) => group.length),
  };
};

// -- raster -------------------------------------------------------------------------------

export type FieldRasterJob = {
  k: Calibration;
  view: View;
  width: number;
  height: number;
  fade?: boolean;
  plan?: { w: number; h: number };
};

/** The field at the cell centres of `view`; mask 0 outside it, else 210 (or faded 55..210). */
export const rasterField = (job: FieldRasterJob, field: Field): Grid => {
  const { k, view, width, height, fade } = job;
  const planW = job.plan?.w ?? PLAN_W;
  const planH = job.plan?.h ?? PLAN_H;
  const values = new Float64Array(width * height);
  const mask = new Uint8Array(width * height);
  let peak = { value: -Infinity, x: 0, y: 0 };
  for (let j = 0; j < height; j += 1) {
    for (let i = 0; i < width; i += 1) {
      const x = k[0] + ((view.x + ((i + 0.5) * view.w) / width) / planW) * (k[1] - k[0]);
      const y = k[3] - ((view.y + ((j + 0.5) * view.h) / height) / planH) * (k[3] - k[2]);
      const hit = field.sample(x, y);
      if (!hit) continue;
      const idx = j * width + i;
      values[idx] = hit.value;
      mask[idx] = fade ? Math.round(55 + 155 * hit.coverage) : 210;
      if (hit.value > peak.value) peak = { value: hit.value, x, y };
    }
  }
  return { values, mask, peak, width, height };
};

// -- comparison of the methods (spec 7.2) per area ----------------------------------------------

/**
 * Leave-one-out per point group (an area's points, else all): a point counts
 * only inside the hull of the others of its group - the plan's areas take the
 * place of the static local hulls. Hard borders are not considered here.
 */
export const validateGroups = (
  groups: Site[][],
  options: { lambda?: number; count?: number },
  progress: (i: number) => void = () => {},
): Validation => {
  const rows: ValidationRow[] = METHODS.map((method) => ({ method, sum: 0, max: 0 }));
  let used = 0;
  let outside = 0;
  let failed = 0;
  let n = 0;
  for (const group of groups) {
    for (let i = 0; i < group.length; i += 1) {
      if (n % 5 === 0) progress(n);
      n += 1;
      const test = group[i];
      const train = group.filter((_, j) => j !== i);
      if (train.length < 3 || !inside(test, hull(train))) {
        outside += 1;
        continue;
      }
      try {
        const errors = METHODS.map((m) => Math.abs(model(train, m, options.lambda, options.count).evaluate(test.x, test.y) - test.value));
        if (!errors.every(Number.isFinite)) throw Error('Ungültiger Schätzwert');
        rows.forEach((row, j) => {
          row.sum += errors[j];
          row.max = Math.max(row.max, errors[j]);
        });
        used += 1;
      } catch {
        failed += 1;
      }
    }
  }
  return { rows, used, outside, failed };
};
