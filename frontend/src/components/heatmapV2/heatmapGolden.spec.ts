/* Heatmap v2 golden file: field values, a coarse raster and the maxima of
 * a few invented plans, computed by this code. The backend's port
 * (progeo/helper/heatmap_field.py, test_heatmap_field.py) checks itself
 * against the same file - so the stored maxima stay the ones the page draws.
 *
 * After a deliberate change of heatField / potentialInterpolation:
 *   UPDATE_HEATMAP_GOLDEN=1 npx vitest run src/components/heatmapV2/heatmapGolden.spec.ts
 * then make the Python port agree again. */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { buildField, limitsOf, rasterField } from './heatField';
import { runJob } from './interpolationJobs';
import type { Calibration, Method, Site } from './potentialInterpolation';

const FILE = fileURLToPath(new URL('../../../../progeo/tests/fixtures/heatmap_v2_golden.json', import.meta.url));
const UPDATE = process.env.UPDATE_HEATMAP_GOLDEN === '1';

type Limit = { kind: 'area' | 'cutout' | 'barrier'; points: [number, number][] };
type Plan = {
  width: number;
  height: number;
  meters_per_pixel: number;
  reference_x: number;
  reference_y: number;
  calibration: Calibration;
  heat_limitations: Limit[];
};
type Input = { name: string; method: Method; lambda: number; plan: Plan; sites: Site[] };
type Expected = {
  spacing: number;
  notes: { empty: number; fallback: number; incomplete: boolean };
  probes: [number, number, number | null][];
  raster: { width: number; height: number; values: (number | null)[] };
  peaks: { x: number; y: number; value: number; edge: boolean }[];
};
type Golden = { cases: (Input & { expected: Expected })[] };

// -- the invented plans: 600 x 400 px at 5 cm = 30 x 20 m, origin bottom left
const plan = (heat_limitations: Limit[] = []): Plan => ({
  width: 600,
  height: 400,
  meters_per_pixel: 0.05,
  reference_x: 0,
  reference_y: 400,
  calibration: [0, 30, 0, 20],
  heat_limitations,
});
const hills = (x: number, y: number) =>
  5 + 100 * Math.exp(-((x - 8) ** 2 + (y - 6) ** 2) / 18) + 60 * Math.exp(-((x - 22) ** 2 + (y - 14) ** 2) / 12) + Math.sin(x * 1.7) * Math.cos(y * 1.3);
const grid = (nx: number, ny: number, value: (x: number, y: number) => number, keep: (x: number, y: number) => boolean = () => true) => {
  const out: Site[] = [];
  for (let i = 0; i < nx; i += 1) {
    for (let j = 0; j < ny; j += 1) {
      // A little off the grid, so no three rows are exactly collinear by accident.
      const x = 1.5 + (i * 27) / (nx - 1) + 0.13 * Math.sin(i * 3.1 + j);
      const y = 1.5 + (j * 17) / (ny - 1) + 0.11 * Math.cos(i + j * 2.3);
      if (keep(x, y)) {
        out.push({ x, y, value: value(x, y) });
      }
    }
  }
  return out;
};
// Image fractions (y down) of an L: the left column and the bottom band.
const L_AREA: [number, number][] = [
  [0.02, 0.02],
  [0.4, 0.02],
  [0.4, 0.55],
  [0.98, 0.55],
  [0.98, 0.98],
  [0.02, 0.98],
];
const inL = (x: number, y: number) => (x <= 12 && y >= 0.4) || (y <= 9 && x >= 0.6);

const INPUTS: Input[] = [
  { name: 'two_hills_whole_plan', method: 'cubic', lambda: 0.001, plan: plan(), sites: grid(9, 7, hills) },
  {
    name: 'l_area_cutout_border',
    method: 'cubic',
    lambda: 0.001,
    plan: plan([
      { kind: 'area', points: L_AREA },
      { kind: 'cutout', points: [[0.6, 0.7], [0.75, 0.7], [0.75, 0.85], [0.6, 0.85]] },
      { kind: 'barrier', points: [[0.2, 0.6], [0.2, 0.99]] },
    ]),
    // The L's points, plus one just beside its outline (within 1 % of the plan).
    sites: [...grid(10, 8, hills, inL), { x: 12.2, y: 15, value: 42 }],
  },
  {
    name: 'two_areas_idw_empty_smooth',
    method: 'smooth',
    lambda: 0.001,
    plan: plan([
      { kind: 'area', points: [[0.02, 0.02], [0.6, 0.02], [0.6, 0.98], [0.02, 0.98]] },
      { kind: 'area', points: [[0.5, 0.1], [0.98, 0.1], [0.98, 0.5], [0.5, 0.5]] },
      { kind: 'area', points: [[0.7, 0.6], [0.95, 0.6], [0.95, 0.95], [0.7, 0.95]] },
    ]),
    // The second area has only two points of its own (IDW), the third none.
    sites: [...grid(6, 6, hills, (x) => x < 17), { x: 22, y: 15, value: 30 }, { x: 26, y: 13, value: 70 }],
  },
  { name: 'flat_no_maximum', method: 'cubic', lambda: 0.001, plan: plan(), sites: grid(5, 4, () => 12) },
];

const compute = (input: Input): Expected => {
  const k = input.plan.calibration;
  const limits = limitsOf(input.plan);
  const field = buildField(input.sites, { method: input.method, lambda: input.lambda, count: 12 }, limits);
  const probes: [number, number, number | null][] = [];
  for (let i = 0; i <= 12; i += 1) {
    for (let j = 0; j <= 8; j += 1) {
      const x = 0.25 + i * 2.45;
      const y = 0.2 + j * 2.45;
      probes.push([x, y, field.evaluate(x, y)]);
    }
  }
  const coarse = rasterField({ k, view: { x: 0, y: 0, w: input.plan.width, h: input.plan.height }, width: 60, height: 40, plan: { w: input.plan.width, h: input.plan.height } }, field);
  const result = runJob({ kind: 'peaks', sites: input.sites, method: input.method, lambda: input.lambda, count: 12, k, plan: { w: input.plan.width, h: input.plan.height }, limits });
  if (result.kind !== 'peaks') {
    throw Error('peaks job answered ' + result.kind);
  }
  return {
    spacing: field.spacing,
    notes: field.notes,
    probes,
    raster: { width: 60, height: 40, values: Array.from(coarse.values, (v, i) => (coarse.mask[i] ? v : null)) },
    peaks: result.peaks.map((p) => ({ x: p.x, y: p.y, value: p.value, edge: p.edge })),
  };
};

const close = (actual: number | null, expected: number | null) => {
  if (expected === null || actual === null) {
    return actual === expected;
  }
  return Math.abs(actual - expected) <= 1e-9 * Math.max(1, Math.abs(expected));
};

describe('heatmap v2 golden file (shared with the backend port)', () => {
  if (UPDATE) {
    it('writes the golden file', () => {
      const golden: Golden = { cases: INPUTS.map((input) => ({ ...input, expected: compute(input) })) };
      writeFileSync(FILE, JSON.stringify(golden, null, 1) + '\n');
    });
    return;
  }

  it('exists and covers every case', () => {
    expect(existsSync(FILE)).toBe(true);
    const golden: Golden = JSON.parse(readFileSync(FILE, 'utf-8'));
    expect(golden.cases.map((c) => c.name)).toEqual(INPUTS.map((input) => input.name));
  });

  const golden: Golden | null = existsSync(FILE) ? JSON.parse(readFileSync(FILE, 'utf-8')) : null;
  for (const entry of golden?.cases ?? []) {
    it(`${entry.name}: this code still gives the golden values`, () => {
      const actual = compute(entry);
      const want = entry.expected;
      expect(close(actual.spacing, want.spacing)).toBe(true);
      expect(actual.notes).toEqual(want.notes);
      const probes = actual.probes.filter((p, i) => !close(p[2], want.probes[i][2]));
      expect(probes).toEqual([]);
      const cells = actual.raster.values.filter((v, i) => !close(v, want.raster.values[i]));
      expect(cells).toEqual([]);
      expect(actual.peaks.length).toBe(want.peaks.length);
      actual.peaks.forEach((p, i) => {
        expect([close(p.x, want.peaks[i].x), close(p.y, want.peaks[i].y), close(p.value, want.peaks[i].value), p.edge]).toEqual([true, true, true, want.peaks[i].edge]);
      });
      // A full 602-wide raster with areas: seconds when the other specs run beside it.
    }, 30_000);
  }
});
