import { describe, expect, it } from 'vitest';
import {
  containsPoint,
  fitView,
  heatAt,
  heatAlphaAt,
  heatColorRgb,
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
import { HEAT_MAX_OPACITY } from '../../styles/chartTheme';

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
  const GREEN = [0x78, 0xbe, 0x4b];
  const YELLOW = [0xfb, 0xbc, 0x15];
  const RED = [0xd9, 0x30, 0x25];
  const VIOLET = [0x8e, 0x3f, 0xb5];
  const hueOf = ([r, g, b]: number[]) => {
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    if (max === min) {
      return 0;
    }
    const h = max === r ? (g - b) / (max - min) : max === g ? 2 + (b - r) / (max - min) : 4 + (r - g) / (max - min);
    return (h * 60 + 360) % 360;
  };

  it('runs from green over yellow (at 80 %) to red on a scale without a threshold', () => {
    const table = heatColorTable('linear');
    expect(rgbaAt(table, 0).slice(0, 3)).toEqual(GREEN);
    expect(rgbaAt(table, 0.8).slice(0, 3)).toEqual(YELLOW);
    expect(rgbaAt(table, 1).slice(0, 3)).toEqual(RED);
  });

  it('turns from green towards red with every step up to the threshold (the hue only falls)', () => {
    [heatColorTable('ratio'), heatColorTable('linear'), heatColorTable('field')].forEach((table) => {
      for (let index = 1; index <= N; index += 1) {
        const hue = hueOf(Array.from(table.slice(index * 4, index * 4 + 3)));
        const before = hueOf(Array.from(table.slice((index - 1) * 4, index * 4 - 1)));
        // Rounded to whole RGB values: a fraction of a degree of noise.
        expect(hue).toBeLessThanOrEqual(before + 0.5);
      }
    });
  });

  it('is yellow from 0.8x, red at the threshold and violet from 2x - on the real top', () => {
    // The period's highest reading is 2.5x the threshold: heat 1 = 2.5x.
    const table = heatColorTable('ratio', 1, 2.5);
    expect(rgbaAt(table, 0).slice(0, 3)).toEqual(GREEN);
    expect(rgbaAt(table, 0.8 / 2.5).slice(0, 3)).toEqual(YELLOW);
    expect(rgbaAt(table, 1 / 2.5).slice(0, 3)).toEqual(RED);
    expect(rgbaAt(table, 2 / 2.5).slice(0, 3)).toEqual(VIOLET);
    expect(rgbaAt(table, 1).slice(0, 3)).toEqual(VIOLET);
  });

  it('shows no violet when nothing reaches 2x - capped at the threshold', () => {
    // Everything below the threshold: the top is 1x, red only at the very top.
    const table = heatColorTable('ratio', 1, 1);
    expect(rgbaAt(table, 0.8).slice(0, 3)).toEqual(YELLOW);
    expect(rgbaAt(table, 1).slice(0, 3)).toEqual(RED);
    // A top below 1x is no top: still capped at 1x.
    expect(heatColorTable('ratio', 1, 0.4)).toEqual(table);
  });

  it('covers the monitored area at one opacity - green where it is calm', () => {
    (['ratio', 'linear'] as const).forEach((scale) => {
      const table = heatColorTable(scale);
      expect(rgbaAt(table, 0)).toEqual([...GREEN, LIMIT]);
      expect(heatAlphaAt(table, 0.5)).toBeCloseTo(HEAT_MAX_OPACITY, 2);
      expect(rgbaAt(table, 1)).toEqual([...RED, LIMIT]);
    });
  });

  it('fades low readings out in field mode - a low reading is no field', () => {
    const field = heatColorTable('field');
    expect(rgbaAt(field, 0)[3]).toBe(0);
    expect(heatAlphaAt(field, 0.04)).toBe(0);
    expect(heatAlphaAt(field, 0.3)).toBeCloseTo(HEAT_MAX_OPACITY, 2);
  });

  it('keeps only the peaks out of the green with a Potenzierungsfaktor', () => {
    const plain = heatColorTable('ratio', 1, 2.5);
    const powered = heatColorTable('ratio', 6.6, 2.5);
    // At the threshold (1x of a 2.5x top): red without, still green with the factor.
    expect(heatColorRgb('ratio', 0.4, 6.6, 2.5)).toEqual(heatColorRgb('ratio', 0.4 ** 6.6, 1, 2.5));
    expect(rgbaAt(plain, 0.4).slice(0, 3)).toEqual(RED);
    expect(hueOf(rgbaAt(powered, 0.4))).toBeGreaterThan(80);
    // The peak keeps its violet, calm stays green.
    expect(rgbaAt(powered, 1).slice(0, 3)).toEqual(VIOLET);
    expect(rgbaAt(powered, 0).slice(0, 3)).toEqual(GREEN);
    // Field mode (readings with a unit) ignores it.
    expect(heatColorTable('field', 6.6)).toEqual(heatColorTable('field'));
  });

  it('puts the highest grid row (top of the plan) first', () => {
    const table = heatColorTable('ratio');
    const grid = [Float64Array.from([0, 0]), Float64Array.from([1, 1])];
    const pixels = heatPixels(grid, table);
    // First pixel = grid[1][0] = heat 1 = the top (1x: red), at the opacity limit.
    expect(Array.from(pixels.slice(0, 4))).toEqual([...RED, LIMIT]);
    // Heat 0: the calm field's green.
    expect(Array.from(pixels.slice(8, 12))).toEqual([...GREEN, LIMIT]);
  });

  it('leaves the cells outside a mask transparent - one heat limitation only', () => {
    const table = heatColorTable('ratio');
    const grid = [Float64Array.from([1, 1]), Float64Array.from([1, 1])];
    // Cells gy * columns + gx: only the lower left one (grid[0][0]) is shown.
    const pixels = heatPixels(grid, table, undefined, 0, Uint8Array.from([1, 0, 0, 0]));
    const alphaAt = (pixel: number) => pixels[pixel * 4 + 3];
    // Image rows run top down: grid[0] is the bottom row (pixels 2, 3).
    expect(alphaAt(2)).toBe(LIMIT);
    expect([alphaAt(0), alphaAt(1), alphaAt(3)]).toEqual([0, 0, 0]);
  });

  it('softens the rim of the grid - the green ends without a hard edge', () => {
    const table = heatColorTable('ratio');
    const grid = Array.from({ length: 9 }, () => new Float64Array(9));
    const pixels = heatPixels(grid, table, undefined, 4);
    const alphaAt = (row: number, column: number) => pixels[(row * 9 + column) * 4 + 3];
    expect(alphaAt(4, 0)).toBeLessThan(alphaAt(4, 2));
    expect(alphaAt(4, 2)).toBeLessThan(alphaAt(4, 4));
    expect(alphaAt(4, 4)).toBe(LIMIT);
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
