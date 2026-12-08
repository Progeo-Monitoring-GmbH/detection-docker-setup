/**
 * Geometry and colours of the canvas sensor heatmap (SensorHeatmap2D), kept
 * free of React/DOM so they can be tested on their own.
 *
 * World coordinates are pixels of the Lageplan image (x right, y down - as
 * the image itself); without a plan a WORLD_FALLBACK square stands in for it.
 * The heat grid and the sensors are computed in "plot" coordinates (x the
 * fraction of the width, y up from the bottom edge), see SensorHeatmap2D.
 * The view maps world to screen pixels: screen = world * scale + translate.
 */

import {
  HEAT_MAX_OPACITY,
  heatExponentPosition,
  heatOpacity,
  heatRatioRgb,
  heatRgb,
} from '../../styles/chartTheme';

export type View = { scale: number; tx: number; ty: number };
export type WorldRect = { left: number; top: number; right: number; bottom: number };
export type WorldSize = { width: number; height: number };

/** Size of the stand-in world when there is no Lageplan image. */
export const WORLD_FALLBACK = 1000;

/** Zoom limits, relative to the scale that fits the initial view. */
export const MIN_ZOOM = 0.5;
export const MAX_ZOOM = 25;


export const plotToWorld = (x: number, y: number, world: WorldSize): [number, number] => [
  x * world.width,
  (1 - y) * world.height,
];

export const worldToPlot = (wx: number, wy: number, world: WorldSize): [number, number] => [
  wx / world.width,
  1 - wy / world.height,
];

export const toScreen = (view: View, wx: number, wy: number): [number, number] => [
  wx * view.scale + view.tx,
  wy * view.scale + view.ty,
];

export const toWorld = (view: View, sx: number, sy: number): [number, number] => [
  (sx - view.tx) / view.scale,
  (sy - view.ty) / view.scale,
];

/** The view showing `bounds` as large as possible, centred, in a viewport of
 * width x height (minus `reservedRight` pixels on the right, e.g. a colour
 * scale, and `padding` pixels on every side). The screen padding is the
 * readable margin - it stays the same visual size in every card, unlike a
 * border relative to the plan. */
export const fitView = (
  bounds: WorldRect,
  width: number,
  height: number,
  reservedRight = 0,
  padding = 0,
): View => {
  const boundsWidth = Math.max(bounds.right - bounds.left, 1e-9);
  const boundsHeight = Math.max(bounds.bottom - bounds.top, 1e-9);
  const inset = Math.max(padding, 0);
  const usableWidth = Math.max(width - reservedRight - inset * 2, 1);
  const usableHeight = Math.max(height - inset * 2, 1);
  const scale = Math.min(usableWidth / boundsWidth, usableHeight / boundsHeight);
  return {
    scale,
    tx: inset + (usableWidth - boundsWidth * scale) / 2 - bounds.left * scale,
    ty: inset + (usableHeight - boundsHeight * scale) / 2 - bounds.top * scale,
  };
};

/** Zoom by `factor` keeping the world point under (sx, sy) in place; the
 * scale stays within [minScale, maxScale]. */
export const zoomAt = (
  view: View,
  factor: number,
  sx: number,
  sy: number,
  minScale: number,
  maxScale: number,
): View => {
  const scale = Math.min(Math.max(view.scale * factor, minScale), maxScale);
  const applied = scale / view.scale;
  return {
    scale,
    tx: sx - (sx - view.tx) * applied,
    ty: sy - (sy - view.ty) * applied,
  };
};

export const panBy = (view: View, dx: number, dy: number): View => ({
  ...view,
  tx: view.tx + dx,
  ty: view.ty + dy,
});

/**
 * How a heat (0..1 of the scale's top) is coloured:
 * - ratio: by its ratio to the alarm threshold - the top is `topRatio` x
 *   the threshold, the period's highest reading (at least 1x): green, yellow
 *   from 0.8x, red at 1x, violet from 2x (chartTheme heatRatioRgb).
 * - linear: a relative scale (no threshold) - green to red at its top.
 * Both cover the monitored area at one opacity - green where it is calm.
 * - field: readings on a min-max scale (field mode), linear; low readings
 *   fade out - a low reading is not a field.
 */
export type HeatColorScale = 'ratio' | 'linear' | 'field';

/** Entries of a heat colour table - fine enough for the blends between
 * the stops on a scale up to many times the threshold. */
export const HEAT_TABLE_SIZE = 1024;

const tableIndex = (heat: number) =>
  Math.round(Math.min(Math.max(Number.isFinite(heat) ? heat : 0, 0), 1) * (HEAT_TABLE_SIZE - 1)) * 4;

/** RGB of a heat (0..1 of the top) - raised to the "Potenzierungsfaktor"
 * `exponent` first (heatExponentPosition; not in field mode): the larger
 * it is, the more of the field stays green and only the peaks keep their
 * yellow, red and violet. */
export const heatColorRgb = (scale: HeatColorScale, heat: number, exponent = 1, topRatio = 1) => {
  if (scale === 'field') {
    return heatRgb(heat);
  }
  const position = heatExponentPosition(heat, exponent);
  return scale === 'ratio' ? heatRatioRgb(position * Math.max(topRatio, 1)) : heatRgb(position);
};

/** RGBA entries of the heat scale (index = heat * (HEAT_TABLE_SIZE - 1)) -
 * the chart theme's stops (styles/chartTheme.ts) at HEAT_MAX_OPACITY; field
 * mode fades its low readings out. */
export const heatColorTable = (
  scale: HeatColorScale = 'linear',
  exponent = 1,
  topRatio = 1,
): Uint8ClampedArray => {
  const table = new Uint8ClampedArray(HEAT_TABLE_SIZE * 4);
  for (let index = 0; index < HEAT_TABLE_SIZE; index += 1) {
    const heat = index / (HEAT_TABLE_SIZE - 1);
    const [r, g, b] = heatColorRgb(scale, heat, exponent, topRatio);
    const alpha = scale === 'field' ? heatOpacity(heat) : HEAT_MAX_OPACITY;
    table.set([r, g, b, Math.round(alpha * 255)], index * 4);
  }
  return table;
};

/** Opacity (0..1) of `heat` in a heatColorTable - low values are damped. */
export const heatAlphaAt = (table: Uint8ClampedArray, heat: number) => table[tableIndex(heat) + 3] / 255;

/** CSS colour of `heat` (0..1, clamped) from a heatColorTable. */
export const heatColorAt = (table: Uint8ClampedArray, heat: number): string => {
  const index = tableIndex(heat);
  return `rgb(${table[index]}, ${table[index + 1]}, ${table[index + 2]})`;
};

/** Opacity (0..1) at `distance` cells from the grid's edge: a soft rim of
 * `edgeCells` - the green of the calm field ends without a hard rectangle. */
const edgeFade = (distance: number, edgeCells: number) => {
  if (edgeCells <= 0) {
    return 1;
  }
  const t = Math.min(Math.max((distance + 0.5) / edgeCells, 0), 1);
  return t * t * (3 - 2 * t);
};

/** RGBA pixels of the heat grid (grid[gy][gx], gy upwards) as an image whose
 * first row is the top - i.e. the highest gy. Low heat fades out (the
 * table's emphasis); `alpha` (same shape, 0..1) makes cells more transparent
 * still, e.g. a field heatmap away from its sensors; `edgeCells` softens the
 * grid's rim; a cell `mask` (gy * columns + gx) leaves the cells it doesn't
 * mark transparent - one heat limitation's field (heatAreas.ts). */
export const heatPixels = (
  grid: ArrayLike<number>[],
  table: Uint8ClampedArray,
  alpha?: ArrayLike<number>[],
  edgeCells = 0,
  mask?: ArrayLike<number>,
): Uint8ClampedArray => {
  const rows = grid.length;
  const columns = rows ? grid[0].length : 0;
  const pixels = new Uint8ClampedArray(rows * columns * 4);
  for (let gy = 0; gy < rows; gy += 1) {
    const row = grid[gy];
    const offset = (rows - 1 - gy) * columns * 4;
    const rowEdge = Math.min(gy, rows - 1 - gy);
    for (let gx = 0; gx < columns; gx += 1) {
      const pixel = offset + gx * 4;
      if (mask && !mask[gy * columns + gx]) {
        continue; // stays transparent
      }
      const color = tableIndex(Number(row[gx]) || 0);
      pixels[pixel] = table[color];
      pixels[pixel + 1] = table[color + 1];
      pixels[pixel + 2] = table[color + 2];
      const coverage = alpha ? Math.min(Math.max(Number(alpha[gy][gx]) || 0, 0), 1) : 1;
      const rim = edgeFade(Math.min(rowEdge, gx, columns - 1 - gx), edgeCells);
      pixels[pixel + 3] = Math.round(table[color + 3] * coverage * rim);
    }
  }
  return pixels;
};

/** World rectangle covered by the heat grid whose cells are centred on the
 * plot coordinates xAxis/yAxis (both ascending). */
export const heatRect = (xAxis: number[], yAxis: number[], world: WorldSize): WorldRect => {
  const halfX = xAxis.length > 1 ? (xAxis[1] - xAxis[0]) / 2 : 0;
  const halfY = yAxis.length > 1 ? (yAxis[1] - yAxis[0]) / 2 : 0;
  const [left, top] = plotToWorld(xAxis[0] - halfX, yAxis[yAxis.length - 1] + halfY, world);
  const [right, bottom] = plotToWorld(xAxis[xAxis.length - 1] + halfX, yAxis[0] - halfY, world);
  return { left, top, right, bottom };
};

/** Heat of the grid cell under a world point, null outside the grid. */
export const heatAt = (
  grid: ArrayLike<number>[],
  xAxis: number[],
  yAxis: number[],
  wx: number,
  wy: number,
  world: WorldSize,
): number | null => {
  if (xAxis.length < 2 || yAxis.length < 2) {
    return null;
  }
  const [px, py] = worldToPlot(wx, wy, world);
  const gx = Math.round((px - xAxis[0]) / (xAxis[1] - xAxis[0]));
  const gy = Math.round((py - yAxis[0]) / (yAxis[1] - yAxis[0]));
  if (gy < 0 || gy >= grid.length || gx < 0 || gx >= grid[gy].length) {
    return null;
  }
  return Number(grid[gy][gx]);
};

/** Index of the screen point nearest to (sx, sy) within `radius`, else null. */
export const nearestPoint = (
  points: Array<[number, number]>,
  sx: number,
  sy: number,
  radius: number,
): number | null => {
  let best: number | null = null;
  let bestDistance = radius;
  points.forEach(([x, y], index) => {
    const distance = Math.hypot(x - sx, y - sy);
    if (distance <= bestDistance) {
      best = index;
      bestDistance = distance;
    }
  });
  return best;
};

export const containsPoint = (rect: WorldRect, x: number, y: number) =>
  x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
