import { describe, expect, it } from 'vitest';
import {
  containsPoint,
  fitView,
  heatAt,
  heatAlphaAt,
  heatColorTable,
  heatPixels,
  heatRect,
  HEAT_TABLE_SIZE,
  nearestPoint,
  panBy,
  plotToWorld,
  toScreen,
  toWorld,
  worldToPlot,
  zoomAt,
} from './heatmapCanvas';
import { HEAT_EMPTY_OPACITY, HEAT_MAX_OPACITY } from '../../styles/chartTheme';

const world = { width: 1600, height: 1200 };

describe('coordinates', () => {
  it('maps plot space (y up) onto image pixels (y down) and back', () => {
    expect(plotToWorld(0, 1, world)).toEqual([0, 0]);
    expect(plotToWorld(0.5, 0.25, world)).toEqual([800, 900]);
    expect(worldToPlot(800, 900, world)).toEqual([0.5, 0.25]);
  });

  it('converts between world and screen with the view', () => {
    const view = { scale: 2, tx: 10, ty: -20 };
    expect(toScreen(view, 100, 50)).toEqual([210, 80]);
    expect(toWorld(view, 210, 80)).toEqual([100, 50]);
  });
});

describe('fitView', () => {
  it('shows the bounds as large as possible and centred', () => {
    const view = fitView({ left: 100, top: 200, right: 500, bottom: 400 }, 800, 400);
    // 400 x 200 world units into 800 x 400 pixels: scale 2, exactly filling.
    expect(view.scale).toBe(2);
    expect(toScreen(view, 100, 200)).toEqual([0, 0]);
    expect(toScreen(view, 500, 400)).toEqual([800, 400]);
  });

  it('keeps the reserved space on the right free', () => {
    const view = fitView({ left: 0, top: 0, right: 100, bottom: 100 }, 260, 400, 60);
    const [right] = toScreen(view, 100, 50);
    expect(right).toBeLessThanOrEqual(200);
  });
});

describe('zoom and pan', () => {
  it('keeps the world point under the cursor in place', () => {
    const view = { scale: 1.5, tx: 30, ty: 40 };
    const before = toWorld(view, 200, 150);
    const zoomed = zoomAt(view, 2, 200, 150, 0.1, 100);
    expect(zoomed.scale).toBe(3);
    const after = toWorld(zoomed, 200, 150);
    expect(after[0]).toBeCloseTo(before[0]);
    expect(after[1]).toBeCloseTo(before[1]);
  });

  it('clamps the scale', () => {
    const view = { scale: 1, tx: 0, ty: 0 };
    expect(zoomAt(view, 100, 0, 0, 0.5, 4).scale).toBe(4);
    expect(zoomAt(view, 0.01, 0, 0, 0.5, 4).scale).toBe(0.5);
  });

  it('moves by screen pixels', () => {
    expect(panBy({ scale: 2, tx: 1, ty: 2 }, 10, -5)).toEqual({ scale: 2, tx: 11, ty: -3 });
  });
});

describe('heat colours', () => {
  const N = HEAT_TABLE_SIZE - 1;
  const rgbaAt = (table: Uint8ClampedArray, heat: number) => {
    const index = Math.round(heat * N) * 4;
    return Array.from(table.slice(index, index + 4));
  };
  const LIMIT = Math.round(HEAT_MAX_OPACITY * 255);

  const BLUE = [0x8f, 0xb5, 0xdc, Math.round(HEAT_EMPTY_OPACITY * 255)];

  it('runs from light orange to an orange red - never brown or black', () => {
    const table = heatColorTable('field');
    expect(rgbaAt(table, 0).slice(0, 3)).toEqual([0xf2, 0x9a, 0x74]);
    expect(rgbaAt(table, 1).slice(0, 3)).toEqual([0x9c, 0x24, 0x16]);
  });

  it('gets darker with every step once the heat shows (lightness only falls)', () => {
    const check = (table: Uint8ClampedArray, from: number) => {
      const lightness = (index: number) => table[index * 4] + table[index * 4 + 1] + table[index * 4 + 2];
      for (let index = Math.round(from * N) + 1; index <= N; index += 1) {
        expect(lightness(index)).toBeLessThanOrEqual(lightness(index - 1));
      }
    };
    check(heatColorTable('field'), 0);
    // From 90 % of the threshold (heat 0.09) and 30 % of a relative top on: no blue left.
    check(heatColorTable('ratio'), 0.09);
    check(heatColorTable('linear'), 0.3);
  });

  it('puts the threshold on the brand orange and 2x, 4x, 10x on their own steps (logarithmic)', () => {
    const table = heatColorTable('ratio');
    // Heat 1 = 10x the threshold.
    expect(rgbaAt(table, 0.1).slice(0, 3)).toEqual([0xeb, 0x63, 0x3b]);
    expect(rgbaAt(table, 0.2).slice(0, 3)).toEqual([0xd0, 0x4f, 0x27]);
    expect(rgbaAt(table, 0.4).slice(0, 3)).toEqual([0xb0, 0x3d, 0x18]);
    expect(rgbaAt(table, 1).slice(0, 3)).toEqual([0x9c, 0x24, 0x16]);
  });

  it('lays a soft transparent blue where there is no heat - it fades as the heat comes', () => {
    (['ratio', 'linear'] as const).forEach((scale) => {
      const table = heatColorTable(scale);
      expect(rgbaAt(table, 0)).toEqual(BLUE);
      // The strongest heat: its own colour, no blue mixed in.
      expect(rgbaAt(table, 1)).toEqual([0x9c, 0x24, 0x16, LIMIT]);
    });
    // Field mode (climate readings): a low reading is no empty field.
    expect(rgbaAt(heatColorTable('field'), 0)[3]).toBe(0);
  });

  it('damps low heat and never covers the plan completely', () => {
    const ratio = heatColorTable('ratio');
    // Up to 15 % of the threshold only the blue, from 90 % on the heat at its limit.
    expect(heatAlphaAt(ratio, 0.01)).toBeCloseTo(HEAT_EMPTY_OPACITY, 2);
    expect(heatAlphaAt(ratio, 0.05)).toBeGreaterThan(HEAT_EMPTY_OPACITY);
    expect(heatAlphaAt(ratio, 0.05)).toBeLessThan(HEAT_MAX_OPACITY);
    expect(heatAlphaAt(ratio, 0.09)).toBeCloseTo(HEAT_MAX_OPACITY, 2);
    expect(heatAlphaAt(ratio, 1)).toBeCloseTo(HEAT_MAX_OPACITY, 2);
    const field = heatColorTable('field');
    expect(heatAlphaAt(field, 0.04)).toBe(0);
    expect(heatAlphaAt(field, 0.3)).toBeCloseTo(HEAT_MAX_OPACITY, 2);
  });

  it('puts the highest grid row (top of the plan) first', () => {
    const table = heatColorTable('ratio');
    const grid = [Float64Array.from([0, 0]), Float64Array.from([1, 1])];
    const pixels = heatPixels(grid, table);
    // First pixel = grid[1][0] = heat 1 = the orange red, at the opacity limit.
    expect(Array.from(pixels.slice(0, 4))).toEqual([0x9c, 0x24, 0x16, LIMIT]);
    // Heat 0: the empty field's blue.
    expect(Array.from(pixels.slice(8, 12))).toEqual(BLUE);
  });

  it('softens the rim of the grid - the blue ends without a hard edge', () => {
    const table = heatColorTable('ratio');
    const grid = Array.from({ length: 9 }, () => new Float64Array(9));
    const pixels = heatPixels(grid, table, undefined, 4);
    const alphaAt = (row: number, column: number) => pixels[(row * 9 + column) * 4 + 3];
    expect(alphaAt(4, 0)).toBeLessThan(alphaAt(4, 2));
    expect(alphaAt(4, 2)).toBeLessThan(alphaAt(4, 4));
    expect(alphaAt(4, 4)).toBe(BLUE[3]);
    // The corner is as soft as the edge beside it.
    expect(alphaAt(0, 0)).toBeLessThanOrEqual(alphaAt(4, 0));
  });
});

describe('heat field placement', () => {
  const axis = [0, 0.5, 1];
  const grid = [Float64Array.from([0.1, 0.2, 0.3]), Float64Array.from([0.4, 0.5, 0.6]), Float64Array.from([0.7, 0.8, 0.9])];

  it('covers the grid cells around the axis values', () => {
    expect(heatRect(axis, axis, world)).toEqual({ left: -400, top: -300, right: 2000, bottom: 1500 });
  });

  it('reads the cell under a world point', () => {
    // Plot (1, 1) = top right of the image = grid[2][2].
    expect(heatAt(grid, axis, axis, 1600, 0, world)).toBe(0.9);
    // Plot (0, 0) = bottom left = grid[0][0].
    expect(heatAt(grid, axis, axis, 0, 1200, world)).toBe(0.1);
    expect(heatAt(grid, axis, axis, 5000, 0, world)).toBeNull();
  });
});

describe('nearestPoint', () => {
  it('finds the closest point within the radius', () => {
    const points: Array<[number, number]> = [[10, 10], [30, 10], [100, 100]];
    expect(nearestPoint(points, 27, 12, 10)).toBe(1);
    expect(nearestPoint(points, 60, 60, 10)).toBeNull();
  });
});

describe('drawn area', () => {
  it('tells what lies inside a rectangle', () => {
    const plan = { left: 0, top: 0, right: 100, bottom: 50 };
    expect(containsPoint(plan, 100, 50)).toBe(true);
    expect(containsPoint(plan, 101, 20)).toBe(false);
    expect(containsPoint(plan, 50, -1)).toBe(false);
  });
});
