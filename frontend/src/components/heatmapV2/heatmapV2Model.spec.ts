import { describe, expect, it } from 'vitest';
import { fit, raster, support, type Grid } from './potentialInterpolation';
import {
  DEFAULT_COLOR,
  autoStep,
  colorPosition,
  contours,
  csvOf,
  dimensionText,
  gradientGrid,
  legendTicks,
  localDelta,
  metricOf,
  residual,
  rowsOf,
  sitesOf,
  tableRows,
  thresholdOf,
  valueRange,
} from './heatmapV2Model';
import type { V2Frame, V2Response } from './heatmapV2Types';

const quality = (sigma: number | null, reference: number | null) => ({
  sigma,
  reference_sigma: reference,
  samples: 30,
  reference_samples: 30,
});

const response = (points: [number, number, number][]): V2Response => ({
  location_id: 1,
  project_type: 7,
  drawing: 'surface',
  lageplan: {
    id: 1, name: 'Plan', url: null, width: 600, height: 400, meters_per_pixel: 0.1,
    reference_x: 0, reference_y: 400, calibrated: true, calibration: [0, 60, 0, 40],
  },
  points: points.map(([nr, x, y]) => ({ nr, name: null, px: x * 10, py: 400 - y * 10, x_m: x, y_m: y })),
  exclusions: { version: 0, points: [] },
  frames: [],
});

const frame = (values: Record<number, number | null>, scale: number | null = 8): V2Frame => ({
  meta: {
    mode: 'average', from: 0, to: 0, quantity: 'diff', mean_ratio: false, value_label: 'WP − EP',
    value_unit: 'mV', quality_unit: 'mV',
    quality: { window_runs: 30, minimum_samples: 5, from: 0, to: 0, reference_from: 0, reference_to: 0, sigma_scale: scale },
  },
  values: Object.fromEntries(
    Object.entries(values)
      .filter(([, v]) => v != null)
      .map(([nr, v]) => [nr, { dsp: v as number, samples: 1, noise_std: null, quality: quality(2, 4) }]),
  ),
});

describe('heatmapV2Model', () => {
  it('signal quality Q and calming B (spec 3.3: σ 2, scale 8, σref 4)', () => {
    expect(metricOf('quality', 10, quality(2, 4), 8)).toBeCloseTo(0.75, 12);
    expect(metricOf('calm', 10, quality(2, 4), 8)).toBeCloseTo(0.5, 12);
    // Missing quality stays missing - never a calm signal.
    expect(metricOf('quality', 10, quality(null, 4), 8)).toBeNull();
    expect(metricOf('quality', 10, quality(2, 4), null)).toBeNull();
    expect(metricOf('calm', 10, quality(2, 0), 8)).toBeNull();
    expect(metricOf('calm', 10, quality(10, 4), 8)).toBeCloseTo(-1.5, 12);
  });

  it('identical positions become one site with the mean; ranges use the single values (11.2 #06)', () => {
    const data = response([[1, 5, 5], [2, 5, 5], [3, 0, 0], [4, 10, 0]]);
    const rows = rowsOf(data, frame({ 1: 10, 2: 30, 3: 0, 4: 5 }), new Set(), 'potential');
    const sites = sitesOf(rows);
    expect(sites).toHaveLength(3);
    expect(sites.find((s) => s.x === 5)?.value).toBe(20);
    expect(valueRange(rows)).toEqual({ min: 0, max: 30 });
  });

  it('a missing value is no 0 and an excluded point leaves the range', () => {
    const data = response([[1, 0, 0], [2, 1, 0], [3, 0, 1]]);
    const rows = rowsOf(data, frame({ 1: 4, 2: null, 3: 8 }), new Set([3]), 'potential');
    expect(rows[1].value).toBeNull();
    expect(sitesOf(rows)).toEqual([{ x: 0, y: 0, value: 4 }]);
    expect(valueRange(rows)).toEqual({ min: 4, max: 4 });
  });

  it('colour position, threshold and legend', () => {
    const range = { min: 0, max: 10 };
    expect(colorPosition(5, DEFAULT_COLOR, range)).toBeCloseTo(0.125, 12);
    expect(colorPosition(5, { ...DEFAULT_COLOR, normalize: false, upper: 20 }, range)).toBeCloseTo(0.25, 12);
    expect(colorPosition(0.5, { ...DEFAULT_COLOR, display: 'calm' }, range)).toBeCloseTo(0.75, 12);
    expect(colorPosition(3, { ...DEFAULT_COLOR, display: 'gradient' }, range, 0)).toBe(0);
    expect(thresholdOf({ ...DEFAULT_COLOR, filter: 0 }, 10)).toBeNull();
    expect(thresholdOf({ ...DEFAULT_COLOR, filter: 20 }, 10)).toBe(2);
    expect(thresholdOf({ ...DEFAULT_COLOR, display: 'quality', filter: 20 }, 10)).toBe(0.2);
    const ticks = legendTicks(DEFAULT_COLOR, range);
    expect(ticks[0].value).toBe(0);
    expect(ticks[4].value).toBe(10);
    expect(ticks[2].value).toBeCloseTo(10 * 0.5 ** (1 / 3), 12);
  });

  it('table: selected first, then value descending, number ascending; excluded stay listed', () => {
    const data = response([[1, 0, 0], [2, 1, 0], [3, 0, 1], [4, 1, 1]]);
    const rows = rowsOf(data, frame({ 1: 1, 2: 5, 3: 5, 4: 0.5 }), new Set([4]), 'potential');
    const listed = tableRows(rows, 1, new Set([3]));
    expect(listed.map((r) => r.nr)).toEqual([3, 2, 1, 4]);
    expect(residual(1 + 1e-12, 1)).toBe(0);
    expect(residual(1.5, 1)).toBe(0.5);
  });

  it('CSV: BOM, semicolon, decimal comma, CRLF, quoted fields', () => {
    expect(csvOf(['MP', 'Wert'], [['A"1', 1.5]])).toBe('﻿"MP";"Wert"\r\n"A""1";"1,500"\r\n');
  });

  it('gradient of the plane 3X + 4Y is 5 per metre; isolines are parallel', () => {
    const plane: { x: number; y: number; value: number }[] = [];
    for (const x of [0, 1, 2]) for (const y of [0, 1, 2]) plane.push({ x, y, value: 10 + 3 * x + 4 * y });
    const job = { points: plane, k: [0, 2, 0, 2] as [number, number, number, number], view: { x: 0, y: 0, w: 602, h: 402 }, width: 40, height: 40 };
    const grid: Grid = raster(job, fit(plane), support(plane));
    const g = gradientGrid(grid, 2 / 40, 2 / 40);
    const inner = g[20 * 40 + 20];
    expect(inner).toBeCloseTo(5, 6);
    expect(autoStep(10, 24)).toBe(1);
    expect(autoStep(0, 1000)).toBe(100);
    const lines = contours(grid, 2);
    expect(lines.length).toBeGreaterThan(0);
    // Parallel: every segment runs along -3 : 4 in metres (the y axis of the grid points down).
    for (const s of lines.slice(0, 20)) {
      const dx = s.x2 - s.x1;
      const dy = -(s.y2 - s.y1);
      expect(Math.abs(3 * dx + 4 * dy)).toBeLessThan(1e-6);
    }
  });

  it('local coordinates and dimension text (11.2 #09)', () => {
    const local = localDelta({ x: 10, y: 10 }, { x: 13, y: 14 }, 90);
    expect(local.x).toBeCloseTo(4, 12);
    expect(local.y).toBeCloseTo(-3, 12);
    expect(dimensionText(1.024)).toBe('1.00');
    expect(dimensionText(1.026)).toBe('1.05');
    expect(dimensionText(-3)).toBe('3.00');
  });
});
