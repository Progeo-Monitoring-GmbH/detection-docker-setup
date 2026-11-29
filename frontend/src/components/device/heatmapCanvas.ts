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
  HEAT_EMPTY_COLOR,
  HEAT_EMPTY_OPACITY,
  HEAT_MAX_OPACITY,
  HEAT_RATIO_MAX,
  heatOpacity,
  heatRatioOpacity,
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
 * - ratio: the default scale, 1 = HEAT_RATIO_MAX x the alarm threshold -
 *   linear up to the threshold, logarithmic above it (heatRatioPosition).
 * - linear: a relative scale (normalized) along the stops.
 * Both lay the soft blue of the empty field (HEAT_EMPTY_COLOR) under the
 * heat. - field: readings on a min-max scale (field mode), linear, without
 * the blue - a low reading is not an empty field.
 */
export type HeatColorScale = 'ratio' | 'linear' | 'field';

/** Entries of a heat colour table - fine enough for the logarithmic range
 * (about a hundred per multiple of the threshold). */
export const HEAT_TABLE_SIZE = 1024;

const tableIndex = (heat: number) =>
  Math.round(Math.min(Math.max(Number.isFinite(heat) ? heat : 0, 0), 1) * (HEAT_TABLE_SIZE - 1)) * 4;

const EMPTY_RGB: [number, number, number] = [
  Number.parseInt(HEAT_EMPTY_COLOR.slice(1, 3), 16),
  Number.parseInt(HEAT_EMPTY_COLOR.slice(3, 5), 16),
  Number.parseInt(HEAT_EMPTY_COLOR.slice(5, 7), 16),
];

/** The heat (colour, opacity) over the empty field's blue - the blue fades
 * out as the heat fades in, so the strongest heat keeps its own colour. */
const overEmpty = (rgb: [number, number, number], alpha: number): [number, number, number, number] => {
  const blue = HEAT_EMPTY_OPACITY * (1 - Math.min(alpha / HEAT_MAX_OPACITY, 1));
  const total = alpha + blue * (1 - alpha);
  if (total <= 0) {
    return [...rgb, 0];
  }
  const mix = (channel: number) => (rgb[channel] * alpha + EMPTY_RGB[channel] * blue * (1 - alpha)) / total;
  return [mix(0), mix(1), mix(2), total];
};

/** RGBA entries of the heat scale (index = heat * (HEAT_TABLE_SIZE - 1)) -
 * the chart theme's stops with its emphasis (styles/chartTheme.ts): low heat
 * fades into the empty field's blue, the strongest stays at HEAT_MAX_OPACITY. */
export const heatColorTable = (scale: HeatColorScale = 'linear'): Uint8ClampedArray => {
  const table = new Uint8ClampedArray(HEAT_TABLE_SIZE * 4);
  for (let index = 0; index < HEAT_TABLE_SIZE; index += 1) {
    const heat = index / (HEAT_TABLE_SIZE - 1);
    const ratio = heat * HEAT_RATIO_MAX;
    const rgb = scale === 'ratio' ? heatRatioRgb(ratio) : heatRgb(heat);
    const alpha = scale === 'ratio' ? heatRatioOpacity(ratio) : heatOpacity(heat);
    const [r, g, b, a] = scale === 'field' ? [...rgb, alpha] : overEmpty(rgb, alpha);
    table.set([Math.round(r), Math.round(g), Math.round(b), Math.round(a * 255)], index * 4);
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
 * `edgeCells` - the empty field's blue ends without a hard rectangle. */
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
 * grid's rim. */
export const heatPixels = (
  grid: ArrayLike<number>[],
  table: Uint8ClampedArray,
  alpha?: ArrayLike<number>[],
  edgeCells = 0,
): Uint8ClampedArray => {
  const rows = grid.length;
  const columns = rows ? grid[0].length : 0;
  const pixels = new Uint8ClampedArray(rows * columns * 4);
  for (let gy = 0; gy < rows; gy += 1) {
    const row = grid[gy];
    const offset = (rows - 1 - gy) * columns * 4;
    const rowEdge = Math.min(gy, rows - 1 - gy);
    for (let gx = 0; gx < columns; gx += 1) {
      const color = tableIndex(Number(row[gx]) || 0);
      const pixel = offset + gx * 4;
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
