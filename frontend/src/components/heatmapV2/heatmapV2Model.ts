/* Heatmap v2: what the reference viewer (showHeatmap1.php) does around the
 * interpolation core - the point metric per display (spec 3.3), the sites of
 * the model (4), the colour scale and filter (6.1), the gradient (6.2), the
 * isolines (6.3), the table and its CSV (8) and the local coordinates of the
 * on-site markers (9). Pure functions. */
import { clamp, color, normalized, type Grid, type Site } from './potentialInterpolation';
import type { V2Frame, V2Plan, V2Point, V2Quality, V2Response } from './heatmapV2Types';

export type Display = 'potential' | 'quality' | 'calm' | 'gradient';

export type ColorSettings = {
  display: Display;
  /** Min-max with power (true) or linear up to `upper`. */
  normalize: boolean;
  power: number;
  upper: number | null;
  /** 0-100 %; 0 switches the threshold off. */
  filter: number;
  /** Gradient: the colour's upper limit (mV/m); null / 0: automatic. */
  gradientLimit: number | null;
};

export const DEFAULT_COLOR: ColorSettings = {
  display: 'potential',
  normalize: true,
  power: 3,
  upper: null,
  filter: 0,
  gradientLimit: null,
};

/** Q = 1 - clamp(σ / sigma_scale) (no scale: none); B = 1 - σ / σ_ref (σ_ref > 1e-9). */
export const metricOf = (
  display: Display,
  value: number,
  quality: V2Quality | undefined,
  sigmaScale: number | null,
): number | null => {
  if (display === 'potential' || display === 'gradient') {
    return Number.isFinite(value) ? value : null;
  }
  const sigma = quality?.sigma;
  if (sigma == null || !Number.isFinite(sigma)) {
    return null;
  }
  if (display === 'quality') {
    return sigmaScale != null && sigmaScale > 1e-9 ? 1 - clamp(sigma / sigmaScale) : null;
  }
  const reference = quality?.reference_sigma;
  return reference != null && reference > 1e-9 ? 1 - sigma / reference : null;
};

export type Row = V2Point & {
  /** The frame's value (dsp) - null: no value of this point in the frame. */
  value: number | null;
  /** What the map shows of it (metricOf) - null: no valid metric. */
  metric: number | null;
  excluded: boolean;
  quality: V2Quality | null;
  samples: number;
};

export const rowsOf = (response: V2Response, frame: V2Frame, excluded: ReadonlySet<number>, display: Display): Row[] => {
  const scale = frame.meta.quality?.sigma_scale ?? null;
  return response.points.map((point) => {
    const entry = frame.values[String(point.nr)];
    // A missing value stays missing - Number(null) would be 0 (spec 10.1).
    const value = entry && entry.dsp != null && Number.isFinite(entry.dsp) ? entry.dsp : null;
    return {
      ...point,
      value,
      metric: value == null ? null : metricOf(display, value, entry?.quality, scale),
      excluded: excluded.has(point.nr),
      quality: entry?.quality ?? null,
      samples: entry?.samples ?? 0,
    };
  });
};

/** The active rows with a valid metric. */
const activeRows = (rows: Row[]) => rows.filter((row) => !row.excluded && row.metric != null);

/** The model's sites: equal metric positions merged into one with the mean (spec 4). */
export const sitesOf = (rows: Row[]): Site[] => {
  const groups = new Map<string, { x: number; y: number; sum: number; n: number }>();
  for (const row of activeRows(rows)) {
    const key = `${row.x_m},${row.y_m}`;
    const group = groups.get(key) ?? { x: row.x_m, y: row.y_m, sum: 0, n: 0 };
    group.sum += row.metric!;
    group.n += 1;
    groups.set(key, group);
  }
  return [...groups.values()].map((g) => ({ x: g.x, y: g.y, value: g.sum / g.n }));
};

/** min / max of the single active input values - before merging; zoom and the surface don't change them. */
export const valueRange = (rows: Row[]): { min: number; max: number } | null => {
  const values = activeRows(rows).map((row) => row.metric!);
  return values.length ? { min: Math.min(...values), max: Math.max(...values) } : null;
};

/** The colour position t (0..1) of a value (spec 6.1). */
export const colorPosition = (
  value: number,
  settings: ColorSettings,
  range: { min: number; max: number },
  gradientLimit = 0,
): number => {
  switch (settings.display) {
    case 'quality':
      return clamp(value);
    case 'calm':
      return clamp((value + 1) / 2);
    case 'gradient':
      return gradientLimit > 0 ? clamp(value / gradientLimit) : 0;
    default:
      if (settings.normalize) {
        return normalized(value, range.min, range.max, settings.power);
      }
      return normalized(value, range.min, settings.upper ?? range.max, 1);
  }
};

/** The value under which the map hides (null: no threshold). F % of the maximum - of 1 for Q and B. */
export const thresholdOf = (settings: ColorSettings, max: number): number | null => {
  if (!settings.filter) {
    return null;
  }
  if (settings.display === 'quality' || settings.display === 'calm') {
    return settings.filter / 100;
  }
  return (max * settings.filter) / 100;
};

/** Five legend ticks (t = 0, .25, .5, .75, 1) with their values. */
export const legendTicks = (settings: ColorSettings, range: { min: number; max: number }, gradientLimit = 0) =>
  [0, 0.25, 0.5, 0.75, 1].map((t) => {
    let value: number;
    switch (settings.display) {
      case 'quality':
        value = t;
        break;
      case 'calm':
        value = t * 2 - 1;
        break;
      case 'gradient':
        value = t * gradientLimit;
        break;
      default:
        value = settings.normalize
          ? range.min + t ** (1 / settings.power) * (range.max - range.min)
          : range.min + t * ((settings.upper ?? range.max) - range.min);
    }
    return { t, value };
  });

/** RGBA of a grid: masked cells transparent, values under the threshold too. */
export const paintGrid = (
  grid: Grid,
  settings: ColorSettings,
  range: { min: number; max: number },
  options: { transparency: number; fade: boolean; threshold: number | null; gradient?: Float64Array | null; gradientLimit?: number },
): Uint8ClampedArray<ArrayBuffer> => {
  const out = new Uint8ClampedArray(new ArrayBuffer(grid.width * grid.height * 4));
  const alphaBase = 255 * (1 - options.transparency / 100);
  for (let i = 0; i < grid.values.length; i++) {
    const mask = grid.mask[i];
    if (!mask) {
      continue;
    }
    const potential = grid.values[i];
    if (options.threshold != null && potential < options.threshold) {
      continue;
    }
    const shown = options.gradient ? options.gradient[i] : potential;
    if (!Number.isFinite(shown)) {
      continue;
    }
    const [r, g, b] = color(colorPosition(shown, settings, range, options.gradientLimit ?? 0));
    out[i * 4] = r;
    out[i * 4 + 1] = g;
    out[i * 4 + 2] = b;
    out[i * 4 + 3] = Math.round(options.fade ? (alphaBase * mask) / 210 : alphaBase);
  }
  return out;
};

/** |∇v| per cell (spec 6.2): central differences inside, one-sided at the mask's edge; NaN: not computable. */
export const gradientGrid = (grid: Grid, cellW: number, cellH: number): Float64Array => {
  const { width: w, height: h, values: v, mask } = grid;
  const out = new Float64Array(v.length).fill(NaN);
  const ok = (x: number, y: number) => x >= 0 && x < w && y >= 0 && y < h && mask[y * w + x] > 0;
  const diff = (x: number, y: number, dx: number, dy: number, step: number) => {
    const before = ok(x - dx, y - dy);
    const after = ok(x + dx, y + dy);
    const at = (xx: number, yy: number) => v[yy * w + xx];
    if (before && after) return (at(x + dx, y + dy) - at(x - dx, y - dy)) / (2 * step);
    if (after) return (at(x + dx, y + dy) - at(x, y)) / step;
    if (before) return (at(x, y) - at(x - dx, y - dy)) / step;
    return NaN;
  };
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      if (!ok(x, y)) continue;
      const gx = diff(x, y, 1, 0, cellW);
      const gy = diff(x, y, 0, 1, cellH);
      if (Number.isFinite(gx) && Number.isFinite(gy)) out[y * w + x] = Math.hypot(gx, gy);
    }
  return out;
};

/** The automatic isoline step: the value span / 15, rounded up to 1, 2, 5 or 10 × 10^n. */
export const autoStep = (min: number, max: number): number => {
  const raw = (max - min) / 15;
  if (!(raw > 0)) return 0;
  const power = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 5, 10].map((m) => m * power).find((step) => step >= raw - 1e-12 * power) ?? 10 * power;
};

export type Segment = { level: number; index: number; x1: number; y1: number; x2: number; y2: number };
const MAX_LEVELS = 500;
const MAX_SEGMENTS = 400_000;

/** min / max of the unmasked values. */
const maskedRange = (v: Float64Array, mask: Uint8Array) => {
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < v.length; i++)
    if (mask[i]) {
      lo = Math.min(lo, v[i]);
      hi = Math.max(hi, v[i]);
    }
  return { lo, hi };
};

type Level = { z: number; index: number };

/** Marching squares in the cell with top-left corner (x, y) at one level: its segments onto `out`. */
const cellSegments = (out: Segment[], grid: Grid, x: number, y: number, { z, index }: Level) => {
  const { width: w, values: v } = grid;
  const ia = y * w + x;
  const a = v[ia];
  const b = v[ia + 1];
  const d = v[ia + w];
  const e = v[ia + w + 1];
  const cut = (p: number, q: number) => (z - p) / (q - p);
  const pts: [number, number][] = [];
  // Edges: top a-b, right b-e, bottom d-e, left a-d.
  if (a < z !== b < z) pts.push([x + cut(a, b), y]);
  if (b < z !== e < z) pts.push([x + 1, y + cut(b, e)]);
  if (d < z !== e < z) pts.push([x + cut(d, e), y + 1]);
  if (a < z !== d < z) pts.push([x, y + cut(a, d)]);
  const push = (p: [number, number], q: [number, number]) =>
    out.push({ level: z, index, x1: p[0] + 0.5, y1: p[1] + 0.5, x2: q[0] + 0.5, y2: q[1] + 0.5 });
  if (pts.length === 2) push(pts[0], pts[1]);
  else if (pts.length === 4) {
    // Saddle: the bilinear centre decides the pairing.
    if ((a - z) * (e - z) < (b - z) * (d - z)) {
      push(pts[0], pts[3]);
      push(pts[1], pts[2]);
    } else {
      push(pts[0], pts[1]);
      push(pts[2], pts[3]);
    }
  }
};

/** One level's segments over every cell whose four centres are unmasked. */
const levelSegments = (out: Segment[], grid: Grid, level: Level) => {
  const { width: w, height: h, mask } = grid;
  for (let y = 0; y + 1 < h; y++)
    for (let x = 0; x + 1 < w; x++) {
      const ia = y * w + x;
      if (!mask[ia] || !mask[ia + 1] || !mask[ia + w] || !mask[ia + w + 1]) continue;
      cellSegments(out, grid, x, y, level);
      if (out.length > MAX_SEGMENTS) throw Error('too_many_segments');
    }
};

/** Marching squares over the cell centres (spec 6.3); coordinates in cells (0.5 = first centre). */
export const contours = (grid: Grid, step: number, threshold: number | null = null): Segment[] => {
  const { lo, hi } = maskedRange(grid.values, grid.mask);
  if (!(step > 0) || !(hi > lo)) return [];
  const first = Math.ceil(lo / step);
  const last = Math.floor(hi / step);
  if (last - first + 1 > MAX_LEVELS) throw Error('too_many_levels');
  const out: Segment[] = [];
  for (let index = first; index <= last; index++) {
    const z = index * step;
    if (threshold != null && z < threshold) continue;
    levelSegments(out, grid, { z, index });
  }
  return out;
};

// -- plan geometry -----------------------------------------------------------

export const metersToPixel = (plan: V2Plan, x: number, y: number) => ({
  px: x / plan.meters_per_pixel + plan.reference_x,
  py: plan.reference_y - y / plan.meters_per_pixel,
});

export const pixelToMeters = (plan: V2Plan, px: number, py: number) => ({
  x: (px - plan.reference_x) * plan.meters_per_pixel,
  y: (plan.reference_y - py) * plan.meters_per_pixel,
});

// -- table and CSV -----------------------------------------------------------

/** The rows the table lists: valid ones at or above the threshold plus every excluded one -
 * selected first, then by map value descending and number ascending. */
export const tableRows = (rows: Row[], threshold: number | null, selected: ReadonlySet<number>): Row[] =>
  rows
    .filter((row) => row.excluded || (row.metric != null && (threshold == null || row.metric >= threshold)))
    .sort((a, b) => {
      const sa = selected.has(a.nr) ? 0 : 1;
      const sb = selected.has(b.nr) ? 0 : 1;
      if (sa !== sb) return sa - sb;
      const va = a.metric ?? -Infinity;
      const vb = b.metric ?? -Infinity;
      return vb - va || a.nr - b.nr;
    });

/** Δ shown as 0 below 1e-10 · max(1, |input|). */
export const residual = (estimate: number, input: number) => {
  const delta = estimate - input;
  return Math.abs(delta) < 1e-10 * Math.max(1, Math.abs(input)) ? 0 : delta;
};

const csvField = (value: string) => `"${value.replace(/"/g, '""')}"`;
const decimal = (value: number | null | undefined, digits = 3) =>
  value == null || !Number.isFinite(value) ? '' : value.toFixed(digits).replace('.', ',');

/** UTF-8 with BOM, ";", decimal comma, CRLF, quoted fields (spec 8). */
export const csvOf = (header: string[], lines: (string | number | null | undefined)[][]): string =>
  '﻿' +
  [header, ...lines]
    .map((line) =>
      line.map((cell) => csvField(typeof cell === 'number' ? decimal(cell) : (cell ?? ''))).join(';'),
    )
    .join('\r\n') +
  '\r\n';

// -- on-site markers (spec 9) ----------------------------------------------------

/** Local coordinates of `target` from `base` along axes turned by θ (degrees, counter-clockwise). */
export const localDelta = (base: { x: number; y: number }, target: { x: number; y: number }, angleDeg: number) => {
  const t = (angleDeg * Math.PI) / 180;
  const dx = target.x - base.x;
  const dy = target.y - base.y;
  return { x: dx * Math.cos(t) + dy * Math.sin(t), y: -dx * Math.sin(t) + dy * Math.cos(t) };
};

/** A dimension's length as shown: |L| on 5 cm, two decimals. */
export const dimensionText = (length: number) => (Math.round(Math.abs(length) * 20 + 1e-8) / 20).toFixed(2);
