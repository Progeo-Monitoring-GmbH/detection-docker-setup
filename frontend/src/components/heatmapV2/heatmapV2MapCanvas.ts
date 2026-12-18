/* Heatmap v2: the canvas under the map's SVG overlay - the plan, then the
 * heat surface with its isolines or the circles of the single-point products. */
import { color, type Grid, type View } from './potentialInterpolation';
import { colorPosition, paintGrid, type ColorSettings, type Row, type Segment } from './heatmapV2Model';

export type MapLayers = {
  grid: Grid | null;
  /** |∇v| per grid cell (gradient view). */
  gradient: Float64Array | null;
  gradientLimit: number;
  contours: Segment[];
  contourColor: 'auto' | 'black' | 'white';
  contourWidth: number;
  showSurface: boolean;
  transparency: number;
  fade: boolean;
  threshold: number | null;
};

/** The canvas' backing store and the part of the plan it shows. */
type MapCanvas = { width: number; height: number; dpr: number; view: View };

/** The colours' settings and the values' range they spread over. */
type Colors = { settings: ColorSettings; range: { min: number; max: number } };

/** The isolines in grid cells: the thin ones, then every fifth one wider - in 'auto' white on a dark outline. */
const drawContours = (
  context: CanvasRenderingContext2D,
  segments: Segment[],
  grid: Grid,
  width: number,
  height: number,
  layers: MapLayers,
) => {
  const sx = width / grid.width;
  const sy = height / grid.height;
  const stroke = (main: boolean, colour: string, extra: number) => {
    context.beginPath();
    for (const s of segments) {
      if ((s.index % 5 === 0) !== main) continue;
      context.moveTo(s.x1 * sx, s.y1 * sy);
      context.lineTo(s.x2 * sx, s.y2 * sy);
    }
    context.strokeStyle = colour;
    context.lineWidth = layers.contourWidth * (main ? 1.9 : 1) + extra;
    context.stroke();
  };
  for (const main of [false, true]) {
    if (layers.contourColor === 'auto') {
      stroke(main, 'rgba(0,0,0,0.55)', 1.2); // contrast outline
      stroke(main, '#ffffff', 0);
    } else {
      stroke(main, layers.contourColor === 'black' ? '#000000' : '#ffffff', 0);
    }
  }
};

/** White, then the visible part of the plan image over the whole canvas. */
export const drawPlan = (context: CanvasRenderingContext2D, image: CanvasImageSource | null, { width, height, view }: MapCanvas) => {
  context.clearRect(0, 0, width, height);
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, width, height);
  if (image) context.drawImage(image, view.x, view.y, view.w, view.h, 0, 0, width, height);
};

/** The painted grid (one pixel per cell), smoothed over the whole canvas. */
const drawGridImage = (context: CanvasRenderingContext2D, pixels: Uint8ClampedArray<ArrayBuffer>, grid: Grid, width: number, height: number) => {
  const off = document.createElement('canvas');
  off.width = grid.width;
  off.height = grid.height;
  const offContext = off.getContext('2d');
  if (!offContext) return;
  offContext.putImageData(new ImageData(pixels, grid.width, grid.height), 0, 0);
  context.imageSmoothingEnabled = true;
  context.drawImage(off, 0, 0, width, height);
};

/** The heat surface (with a range, if shown) and its isolines. */
export const drawSurface = (context: CanvasRenderingContext2D, layers: MapLayers, colors: Colors | null, { width, height }: MapCanvas) => {
  const { grid } = layers;
  if (!grid) return;
  if (colors && layers.showSurface) {
    const pixels = paintGrid(grid, colors.settings, colors.range, {
      transparency: layers.transparency,
      fade: layers.fade,
      threshold: layers.threshold,
      gradient: layers.gradient,
      gradientLimit: layers.gradientLimit,
    });
    drawGridImage(context, pixels, grid, width, height);
  }
  if (layers.contours.length) drawContours(context, layers.contours, grid, width, height, layers);
};

/** A grey-rimmed circle in its colour per point with a metric - not excluded, not below `threshold`. */
export const drawCircles = (
  context: CanvasRenderingContext2D,
  rows: Row[],
  threshold: number | null,
  { settings, range }: Colors,
  { width, dpr, view }: MapCanvas,
) => {
  const scale = width / view.w;
  for (const row of rows) {
    if (row.excluded || row.metric == null) continue;
    if (threshold != null && row.metric < threshold) continue;
    const [r, g, b] = color(colorPosition(row.metric, settings, range));
    context.beginPath();
    context.arc((row.px - view.x) * scale, (row.py - view.y) * scale, 10 * dpr, 0, 2 * Math.PI);
    context.fillStyle = `rgba(${r},${g},${b},0.88)`;
    context.fill();
    context.lineWidth = dpr;
    context.strokeStyle = '#8a8a8a';
    context.stroke();
  }
};
