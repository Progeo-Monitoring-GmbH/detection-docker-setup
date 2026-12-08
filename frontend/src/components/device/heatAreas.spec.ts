import { describe, expect, it } from 'vitest';
import { gridBarriers, heatAreas, insidePolygon, outlineDistance, wholeField } from './heatAreas';
import { heatAt } from './heatmapCanvas';
import { chartFrame, chartLayout, frameWeights, plotSensors, type ChartLayout } from './heatmapChart';
import type { Point } from './heatLimitations';
import type { SensorHeatmapResponse } from './sensorHeatmapTypes';

// The stand-in world (no image) is 1000 x 1000: two areas side by side.
const LEFT: Point[] = [[0, 0], [500, 0], [500, 1000], [0, 1000]];
const RIGHT: Point[] = [[500, 0], [1000, 0], [1000, 1000], [500, 1000]];

const response = (points: Array<{ pos: number; x: number }>, data: SensorHeatmapResponse['data']) => ({
  timestamps: [0],
  data,
  sensor_points: points.map((point) => ({ ...point, y: 0.5 })),
});

const scene = (res: SensorHeatmapResponse) => {
  const sensors = plotSensors(res, false);
  const layout = chartLayout({
    sensors, resolution: 60, location: null, imageSize: null, fitPlan: false, fieldMode: false,
  }) as ChartLayout;
  return { sensors, layout };
};

const heatAtX = (layout: ChartLayout, grid: Float64Array[], wx: number) =>
  heatAt(grid, layout.xAxis, layout.yAxis, wx, 500, layout.world) ?? 0;

describe('heatAreas', () => {
  it('finds points inside a polygon and their distance to its outline', () => {
    expect(insidePolygon(LEFT, [250, 500])).toBe(true);
    expect(insidePolygon(LEFT, [750, 500])).toBe(false);
    expect(outlineDistance(LEFT, [520, 500])).toBeCloseTo(20);
  });

  it('gives each area its sensors - one on the outline to the nearest, one far off to none', () => {
    const { layout } = scene(response(
      [{ pos: 1, x: 0.2 }, { pos: 2, x: 0.8 }, { pos: 3, x: 1.005 }, { pos: 4, x: 1.5 }],
      { '1': [1], '2': [1], '3': [1], '4': [1] },
    ));
    const [left, right] = heatAreas(layout, [LEFT, RIGHT]);
    expect(left.sensors).toEqual([0]);
    expect(right.sensors).toEqual([1, 2]);
  });

  it('keeps the heat of a hot area out of the one beside it', () => {
    const res = response([{ pos: 1, x: 0.45 }, { pos: 2, x: 0.8 }], { '1': [50], '2': [0] });
    const { sensors, layout } = scene(res);
    const options = { sigma: 0.08, heatReference: 100, fieldRange: null };
    const shared = chartFrame(layout, frameWeights(sensors, 0, false), options);
    const split = chartFrame(layout, frameWeights(sensors, 0, false), {
      ...options, areas: heatAreas(layout, [LEFT, RIGHT]),
    });

    // One field: sensor 1 shines across the outline at 500.
    expect(heatAtX(layout, shared.grid, 560)).toBeGreaterThan(0.1);
    // One field per area: the right one only has the cold sensor 2.
    expect(heatAtX(layout, split.grid, 560)).toBe(0);
    expect(heatAtX(layout, split.grid, 450)).toBeCloseTo(heatAtX(layout, shared.grid, 450));
  });

  it('scales relative heat of all areas to the hottest, so they compare', () => {
    const { sensors, layout } = scene(response([{ pos: 1, x: 0.25 }, { pos: 2, x: 0.75 }], { '1': [10], '2': [40] }));
    const frame = chartFrame(layout, frameWeights(sensors, 0, false), {
      sigma: 0.05, heatReference: null, fieldRange: null, areas: heatAreas(layout, [LEFT, RIGHT]),
    });

    expect(heatAtX(layout, frame.grid, 750)).toBeCloseTo(1, 1);
    expect(heatAtX(layout, frame.grid, 250)).toBeCloseTo(0.25, 1);
    // Each area's own field is on the same common scale.
    const [left, right] = frame.areaFields ?? [];
    expect(heatAtX(layout, left.grid, 250)).toBeCloseTo(0.25, 1);
    expect(heatAtX(layout, right.grid, 750)).toBeCloseTo(1, 1);
  });

  it('keeps every area its own field - drawn alone, a cold area shows no heat at all', () => {
    const res = response([{ pos: 1, x: 0.45 }, { pos: 2, x: 0.8 }], { '1': [50], '2': [0] });
    const { sensors, layout } = scene(res);
    const areas = heatAreas(layout, [LEFT, RIGHT]);
    const frame = chartFrame(layout, frameWeights(sensors, 0, false), {
      sigma: 0.08, heatReference: 100, fieldRange: null, areas,
    });

    const fields = frame.areaFields ?? [];
    expect(fields.map((field) => field.cells)).toEqual(areas.map((area) => area.cells));
    const columns = layout.xAxis.length;
    const heatOf = (index: number) =>
      fields[index].grid.flatMap((row, gy) =>
        Array.from(row).filter((_, gx) => fields[index].cells[gy * columns + gx]),
      );
    // Even the cells along the shared outline carry only the right area's cold sensor.
    expect(Math.max(...heatOf(1))).toBe(0);
    expect(Math.max(...heatOf(0))).toBeGreaterThan(0.3);
  });

  it('keeps no area fields without heat limitations', () => {
    const { sensors, layout } = scene(response([{ pos: 1, x: 0.5 }], { '1': [10] }));
    const frame = chartFrame(layout, frameWeights(sensors, 0, false), {
      sigma: 0.08, heatReference: 100, fieldRange: null,
    });
    expect(frame.areaFields).toBeUndefined();
  });

  it('interpolates a field per area from its own sensors', () => {
    const { sensors, layout } = scene(response([{ pos: 1, x: 0.45 }, { pos: 2, x: 0.55 }], { '1': [0], '2': [10] }));
    const frame = chartFrame(layout, frameWeights(sensors, 0, true), {
      sigma: 0.08, heatReference: null, fieldRange: { min: 0, max: 10 }, areas: heatAreas(layout, [LEFT, RIGHT]),
    });

    // Right beside the outline each side shows its own sensor's reading, not their mean.
    expect(heatAtX(layout, frame.grid, 480)).toBeCloseTo(0);
    expect(heatAtX(layout, frame.grid, 520)).toBeCloseTo(1);
    expect(heatAtX(layout, frame.coverage as Float64Array[], 520)).toBeGreaterThan(0);
  });

  it('leaves a cut-out without heat - its sensors add none', () => {
    const { sensors, layout } = scene(response([{ pos: 1, x: 0.3 }, { pos: 2, x: 0.7 }], { '1': [50], '2': [50] }));
    const cutout: Point[] = [[600, 400], [800, 400], [800, 600], [600, 600]];
    const areas = heatAreas(layout, [wholeField(layout)], [cutout]);
    const frame = chartFrame(layout, frameWeights(sensors, 0, false), {
      sigma: 0.08, heatReference: 100, fieldRange: null, areas,
    });

    expect(areas[0].sensors).toEqual([0]);
    expect(heatAtX(layout, frame.grid, 700)).toBe(0);
    expect(heatAtX(layout, frame.grid, 300)).toBeGreaterThan(0.3);
  });
});

describe('hard borders', () => {
  const res = response([{ pos: 1, x: 0.45 }], { '1': [50] });
  // A line at x = 500 from top to bottom of the plan.
  const border: Point[] = [[500, 0], [500, 1000]];

  it('stop the heat: nothing behind them, the same in front', () => {
    const { sensors, layout } = scene(res);
    const options = { sigma: 0.08, heatReference: 100, fieldRange: null };
    const open = chartFrame(layout, frameWeights(sensors, 0, false), options);
    const walled = chartFrame(layout, frameWeights(sensors, 0, false), {
      ...options, barriers: gridBarriers(layout, [border]),
    });

    expect(heatAtX(layout, open.grid, 560)).toBeGreaterThan(0.1);
    expect(heatAtX(layout, walled.grid, 560)).toBe(0);
    expect(heatAtX(layout, walled.grid, 430)).toBeCloseTo(heatAtX(layout, open.grid, 430));
  });

  it('let the heat around their end', () => {
    const { sensors, layout } = scene(res);
    const short: Point[] = [[500, 450], [500, 550]];
    const frame = chartFrame(layout, frameWeights(sensors, 0, false), {
      sigma: 0.08, heatReference: 100, fieldRange: null, barriers: gridBarriers(layout, [short]),
    });

    // Right behind the short line: shadowed; beside it the heat passes.
    expect(heatAtX(layout, frame.grid, 520)).toBe(0);
    expect(heatAt(frame.grid, layout.xAxis, layout.yAxis, 520, 380, layout.world) ?? 0).toBeGreaterThan(0);
  });

  it('keep a field reading on its side', () => {
    const { sensors, layout } = scene(response([{ pos: 1, x: 0.45 }, { pos: 2, x: 0.55 }], { '1': [0], '2': [10] }));
    const frame = chartFrame(layout, frameWeights(sensors, 0, true), {
      sigma: 0.08, heatReference: null, fieldRange: { min: 0, max: 10 }, barriers: gridBarriers(layout, [border]),
    });

    expect(heatAt(frame.coverage as Float64Array[], layout.xAxis, layout.yAxis, 470, 500, layout.world)).toBeGreaterThan(0);
    expect(heatAtX(layout, frame.grid, 470)).toBeCloseTo(0);
  });
});
