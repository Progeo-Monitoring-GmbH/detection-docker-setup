import { describe, expect, it } from 'vitest';
import { NO_LIMITS, buildField, limitsOf, rasterField, segmentsCross, validateGroups, type Limits } from './heatField';
import type { Site } from './potentialInterpolation';

const FIT = { method: 'cubic' as const, lambda: 0.001, count: 12 };

/** A 3 × 3 block of sites at x0..x0+2, y0..y0+2 with one value. */
const block = (x0: number, y0: number, value: number): Site[] =>
  [0, 1, 2].flatMap((i) => [0, 1, 2].map((j) => ({ x: x0 + i, y: y0 + j, value })));

const square = (x0: number, y0: number, x1: number, y1: number) => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 },
];

const limits = (patch: Partial<Limits>): Limits => ({ ...NO_LIMITS, tolerance: 0.5, ...patch });

describe('heat field from the plan heat limitations', () => {
  it('converts the stored normalized points to metres', () => {
    const converted = limitsOf({
      width: 1000,
      height: 500,
      meters_per_pixel: 0.1,
      reference_x: 0,
      reference_y: 500,
      heat_limitations: [
        { kind: 'area', points: [[0, 0], [0.5, 0], [0.5, 1]] },
        { kind: 'barrier', points: [[0.1, 0.5], [0.2, 0.5]] },
      ],
    });
    expect(converted.areas).toEqual([[{ x: 0, y: 50 }, { x: 50, y: 50 }, { x: 50, y: 0 }]]);
    expect(converted.barriers).toEqual([[{ x: 10, y: 25 }, { x: 20, y: 25 }]]);
    expect(converted.cutouts).toEqual([]);
    expect(converted.tolerance).toBeCloseTo(1); // 1 % of 1000 px at 0.1 m
  });

  it('without limitations: one field inside the hull of all points', () => {
    const field = buildField([...block(0, 0, 10), ...block(10, 0, 10)], FIT);
    expect(field.limited).toBe(false);
    // The gap between the two blocks is inside the hull - no static local hulls anymore.
    expect(field.evaluate(6, 1)).toBeCloseTo(10, 6);
    expect(field.evaluate(-1, 1)).toBeNull();
  });

  it('every area is a field of its own points - a hot area does not shine into the next', () => {
    const sites = [...block(0, 0, 100), ...block(4, 0, 0)];
    const field = buildField(sites, FIT, limits({ areas: [square(-0.5, -0.5, 3, 2.5), square(3, -0.5, 6.5, 2.5)] }));
    expect(field.limited).toBe(true);
    expect(field.evaluate(3.1, 1)).toBeCloseTo(0, 6);
    expect(field.evaluate(2.9, 1)).toBeCloseTo(100, 6);
    // Outside every area: nothing.
    expect(field.evaluate(1, 5)).toBeNull();
    expect(field.groups.map((group) => group.length)).toEqual([9, 9]);
  });

  it('a point just beside an area still belongs to it, a far one to none', () => {
    const sites = [...block(0, 0, 5), { x: 3.3, y: 1, value: 50 }, { x: 9, y: 9, value: 1000 }];
    const field = buildField(sites, FIT, limits({ areas: [square(0, 0, 3, 2)] }));
    expect(field.groups).toHaveLength(1);
    expect(field.groups[0]).toHaveLength(10);
  });

  it('cut-outs show no heat and their points add none', () => {
    const sites = [...block(0, 0, 10), { x: 1, y: 1.5, value: 999 }];
    const cut = square(0.8, 1.3, 1.2, 1.7);
    const field = buildField(sites, FIT, limits({ cutouts: [cut] }));
    expect(field.evaluate(1, 1.5)).toBeNull();
    expect(field.evaluate(1.5, 0.5)).toBeCloseTo(10, 6);
  });

  it('hard borders stop the heat: a place uses the points it sees', () => {
    const sites = [...block(0, 0, 100), ...block(3, 0, 0)];
    const open = buildField(sites, FIT);
    const walled = buildField(sites, FIT, limits({ barriers: [[{ x: 2.5, y: -10 }, { x: 2.5, y: 10 }]] }));
    expect(open.evaluate(2.6, 1)!).toBeGreaterThan(5);
    expect(walled.evaluate(2.6, 1)).toBeCloseTo(0, 6);
    expect(walled.evaluate(2.4, 1)).toBeCloseTo(100, 6);
    expect(segmentsCross({ x: 0, y: 0 }, { x: 2, y: 2 }, { x: 0, y: 2 }, { x: 2, y: 0 })).toBe(true);
    expect(segmentsCross({ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0, y: 1 }, { x: 1, y: 1 })).toBe(false);
  });

  it('areas with too few or collinear points fall back to IDW, empty ones stay empty', () => {
    const sites = [
      ...block(0, 0, 1),
      { x: 10, y: 0, value: 2 },
      { x: 12, y: 0, value: 4 },
    ];
    const areas = [square(-0.5, -0.5, 2.5, 2.5), square(9, -1, 13, 1), square(20, 20, 22, 22)];
    const field = buildField(sites, FIT, limits({ areas }));
    expect(field.notes).toEqual({ empty: 1, fallback: 1, incomplete: false });
    expect(field.evaluate(10, 0)).toBeCloseTo(2, 9);
    expect(field.evaluate(11, 0)).toBeCloseTo(3, 9);
    expect(field.evaluate(21, 21)).toBeNull();
  });

  it('rasters only the field and finds its peak', () => {
    const sites = [...block(0, 0, 0), { x: 1, y: 1, value: 50 }].filter((_, i) => i !== 4);
    const field = buildField(sites, FIT, limits({ areas: [square(0, 0, 2, 2)] }));
    // Plan 40 × 40 px = 4 × 4 m, the field in its lower left quarter.
    const grid = rasterField({ k: [0, 4, 0, 4], view: { x: 0, y: 0, w: 40, h: 40 }, width: 8, height: 8, plan: { w: 40, h: 40 } }, field);
    const shown = Array.from(grid.mask).filter(Boolean).length;
    expect(shown).toBe(16);
    expect(grid.peak.value).toBeGreaterThan(10);
  });

  it('compares the methods per area group', () => {
    const groups = [block(0, 0, 0).map((s) => ({ ...s, value: s.x + 2 * s.y }))];
    const result = validateGroups(groups, { lambda: 0.001, count: 12 });
    // The corners lie outside the hull of the others; the rest inside or on it.
    expect(result.used + result.failed).toBe(5);
    expect(result.outside).toBe(4);
    const linear = result.rows.find((row) => row.method === 'linear')!;
    expect(linear.max).toBeLessThan(1e-9);
  });
});
