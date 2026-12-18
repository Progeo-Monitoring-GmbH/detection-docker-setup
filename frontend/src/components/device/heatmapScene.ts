/**
 * Drawing of SensorHeatmap2D onto a 2D canvas - the same scene on screen and
 * in every frame of the video export: the plan and the heat field (zoomed
 * and moved), then at screen size the reference point with its guides, the
 * sensor markers and the colour scale.
 */
import { plotTheme } from '../../styles/plotTheme';
import { canvasFont } from '../../styles/fonts';
import { DISABLED_SENSOR_FILL } from './disabledSensors';
import { heatAlphaAt, heatColorAt, heatPixels, toScreen, type View } from './heatmapCanvas';
import type { ChartFrame, ChartLayout, ChartSensor } from './heatmapChart';
import type { ColorBar } from './heatmapScale';
import { INK } from '../../styles/chartTheme';

// 30% smaller than the former 4.5 px - the dots covered too much of the heat.
const MARKER_RADIUS = 3.15;
/** Marker of a sensor reading above its threshold. */
const OVER_THRESHOLD_COLOR = '#dc2626';
/** Without the heat (no module_heatmap_advanced): a sensor at or below its
 * threshold - its state binary, green or red. */
const UNDER_THRESHOLD_COLOR = '#16a34a';
/** Ring of an active sensor - one of the selected sensors (e.g. those the
 * measurements' second plot shows): ProGeo contrast violet ("lila"). */
const ACTIVE_RING_COLOR = plotTheme.contrastViolet;
/** Ring of the one focused sensor (the one picked last): white with a thin
 * dark outline, readable on light plans and on the heat. */
const FOCUS_RING_COLOR = '#ffffff';
const FOCUS_RING_OUTLINE = 'rgba(9, 54, 89, 0.9)';
const LABEL_FONT = canvasFont(600, 10);
const HIGHLIGHTED_LABEL_FONT = canvasFont(700, 12);

export type Scene = {
  layout: ChartLayout;
  frame: ChartFrame;
  image: HTMLImageElement | null;
  /** The heat field, one pixel per grid cell (heatFieldCanvas). */
  heatCanvas: HTMLCanvasElement | null;
  /** With two or more heat limitations: each area's field as its own image
   * (areaFieldCanvases), in the order of `limits` - drawn each within its
   * own outline instead of heatCanvas. */
  areaCanvases?: HTMLCanvasElement[] | null;
  /** The heat's colours and opacities (heatColorTable). */
  colorTable: Uint8ClampedArray;
  /** Text next to a sensor's marker (index into layout.sensors). */
  sensorText: (index: number) => string;
  /** Title of the colour scale, and how its bar runs (colorBarOf). */
  scaleTitle: string;
  colorBar: ColorBar;
  /** The Lageplan's heat limitations (world coordinates): the heat field is
   * only drawn inside them - each with its own sensors' heat (heatAreas.ts).
   * Empty: everywhere. */
  limits: Array<Array<[number, number]>>;
  /** Cut-outs of the heat limitations (world coordinates): no heat in them. */
  cutouts?: Array<Array<[number, number]>>;
  /** The sensor markers (dots) - without them only the hovered /
   * highlighted / selected one. */
  showSensors: boolean;
  /** The sensors' labels (their numbers) - without them only the
   * highlighted one's. Independent of the markers. */
  showLabels: boolean;
  /** Marks on the colour scale (0..1 of it), e.g. where the alarm threshold
   * lies on an absolute scale - drawn as an orange line across the bar. */
  scaleMarks?: number[];
  /** smartex® dm: the sensors' band lines. */
  showLines: boolean;
  /** The heat: its field, its colour scale and the red "over threshold"
   * markers - false: the plan, its sensors and the suspicion points only
   * (users without module_heatmap_advanced). Default: shown. */
  showHeat?: boolean;
  /** The top of the threshold's scale as a multiple of the threshold (heat
   * 1 - the period's highest reading, at least 1x); the readout's ratio. */
  heatTopRatio?: number;
};

export type SceneOverlay = {
  /** Index of the hovered sensor. */
  hovered: number | null;
  /** Index of the sensor highlighted from outside (highlightedDevice). */
  highlighted: number | null;
  /** Indices of several sensors highlighted from outside (e.g. a measure
   * event's, hovered on the frame slider) - drawn like `highlighted`. */
  emphasized?: ReadonlySet<number>;
  /** Indices of the selected (active) sensors - drawn with a lila ring. */
  selected?: ReadonlySet<number>;
  /** Index of the one focused sensor - a white ring instead of the lila one. */
  focused?: number | null;
  /** Cursor (screen pixels) the reference point's guides lead to. */
  cursor: [number, number] | null;
};

type SceneSize = { width: number; height: number; dpr: number };

/** A field (one pixel per grid cell) as an image - only the cells of `mask`
 * if given; the calm green fades out over its outer `rimCells`. */
const fieldCanvas = (
  { grid, coverage }: Pick<ChartFrame, 'grid' | 'coverage'>,
  colorTable: Uint8ClampedArray,
  rimCells: number,
  mask?: Uint8Array,
) => {
  if (typeof document === 'undefined') {
    return null;
  }
  const size = grid.length;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx || !size) {
    return null;
  }
  const image = ctx.createImageData(size, size);
  // The calm green ends in a soft rim within the border, where the heat has
  // faded anyway (field mode fades by its coverage).
  const edgeCells = coverage ? 0 : rimCells;
  image.data.set(heatPixels(grid, colorTable, coverage ?? undefined, edgeCells, mask));
  ctx.putImageData(image, 0, 0);
  return canvas;
};

/** The heat field as an image (one pixel per grid cell), smoothed when drawn;
 * the calm green fades out over its outer `rimCells` (the layout's border). */
export const heatFieldCanvas = (frame: ChartFrame, colorTable: Uint8ClampedArray, rimCells = 0) =>
  fieldCanvas(frame, colorTable, rimCells);

/**
 * With two or more heat limitations: each area's field as an image of its
 * own (its cells only), in the order of the areas - drawn each within its
 * own outline, so the smoothing doesn't blur one area's heat into the next.
 * Null otherwise (the one heat image is drawn).
 */
export const areaFieldCanvases = (frame: ChartFrame, colorTable: Uint8ClampedArray, rimCells = 0) => {
  const fields = frame.areaFields ?? [];
  if (fields.length < 2) {
    return null;
  }
  const canvases = fields.map((field) => fieldCanvas(field, colorTable, rimCells, field.cells));
  return canvases.every((canvas) => canvas != null) ? (canvases as HTMLCanvasElement[]) : null;
};

/** The closed polygons (world coordinates) as the current path. */
const tracePolygons = (ctx: CanvasRenderingContext2D, polygons: Array<Array<[number, number]>>) => {
  ctx.beginPath();
  polygons.forEach((polygon) => {
    polygon.forEach(([x, y], index) => (index === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
    ctx.closePath();
  });
};

/** Cut-outs: each one cut from the field (clips intersect) - the plan's
 * rectangle with the cut-out as a hole (even-odd). */
const clipCutouts = (ctx: CanvasRenderingContext2D, scene: Scene) => {
  const { world, heatRect } = scene.layout;
  (scene.cutouts ?? []).forEach((polygon) => {
    ctx.beginPath();
    const { left, top, right, bottom } = heatRect;
    ctx.rect(
      Math.min(left, 0),
      Math.min(top, 0),
      Math.max(right, world.width) - Math.min(left, 0),
      Math.max(bottom, world.height) - Math.min(top, 0),
    );
    polygon.forEach(([x, y], index) => (index === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
    ctx.closePath();
    ctx.clip('evenodd');
  });
};

/** A heat image over the grid's rectangle - its opacity is the colour
 * table's (at most HEAT_MAX_OPACITY). */
const drawHeatImage = (ctx: CanvasRenderingContext2D, canvas: HTMLCanvasElement, scene: Scene) => {
  const { heatRect } = scene.layout;
  ctx.drawImage(canvas, heatRect.left, heatRect.top, heatRect.right - heatRect.left, heatRect.bottom - heatRect.top);
};

/** The heat: per heat limitation its own image within its own outline, else
 * the one image within the areas' union - outside the cut-outs. */
export const drawHeat = (ctx: CanvasRenderingContext2D, scene: Scene, heatCanvas: HTMLCanvasElement) => {
  const areaCanvases = scene.areaCanvases?.length === scene.limits.length ? scene.areaCanvases : null;
  if (areaCanvases) {
    areaCanvases.forEach((canvas, index) => {
      ctx.save();
      tracePolygons(ctx, [scene.limits[index]]);
      ctx.clip('nonzero');
      clipCutouts(ctx, scene);
      drawHeatImage(ctx, canvas, scene);
      ctx.restore();
    });
    return;
  }
  if (scene.limits.length > 0) {
    // Heat limitations: the field only inside their union.
    tracePolygons(ctx, scene.limits);
    ctx.clip('nonzero');
  }
  clipCutouts(ctx, scene);
  drawHeatImage(ctx, heatCanvas, scene);
};

/** World layer: plan + heat field, zoomed and moved. */
const drawWorld = (ctx: CanvasRenderingContext2D, scene: Scene, view: View, dpr: number) => {
  const { world } = scene.layout;
  ctx.save();
  ctx.setTransform(dpr * view.scale, 0, 0, dpr * view.scale, dpr * view.tx, dpr * view.ty);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  if (scene.image) {
    ctx.drawImage(scene.image, 0, 0, world.width, world.height);
  }
  if (scene.heatCanvas) {
    drawHeat(ctx, scene, scene.heatCanvas);
  }
  ctx.restore();
};

/** The dotted guides from the reference point to the cursor. */
const drawReferenceGuides = (
  ctx: CanvasRenderingContext2D,
  [rx, ry]: [number, number],
  [cx, cy]: [number, number],
) => {
  ctx.save();
  ctx.strokeStyle = plotTheme.green;
  ctx.lineWidth = 2;
  ctx.lineCap = 'round';
  ctx.setLineDash([2, 4]);
  ctx.beginPath();
  ctx.moveTo(rx, ry);
  ctx.lineTo(cx, ry);
  ctx.lineTo(cx, cy);
  ctx.stroke();
  ctx.restore();
};

/** The reference point: a crossed circle. */
const drawReference = (ctx: CanvasRenderingContext2D, [rx, ry]: [number, number]) => {
  ctx.save();
  ctx.strokeStyle = plotTheme.green;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.arc(rx, ry, 8, 0, Math.PI * 2);
  ctx.moveTo(rx - 8, ry);
  ctx.lineTo(rx + 8, ry);
  ctx.moveTo(rx, ry - 8);
  ctx.lineTo(rx, ry + 8);
  ctx.stroke();
  ctx.restore();
};

/** A marker's state: above its threshold (red, larger), disabled (gray),
 * without the heat at or below its threshold (green) or neither (blue). */
type MarkerState = 'over' | 'under' | 'disabled' | null;

/** The state of sensor `index` in the frame - disabled before over (a
 * disabled sensor never alarms). Without the heat the markers are all
 * there is: each shows its state binary, over or under (a sensor without
 * threshold or reading stays blue). */
export const markerState = (scene: Scene, index: number): MarkerState => {
  const sensor = scene.layout.sensors[index];
  if (sensor.disabled) {
    return 'disabled';
  }
  const value = scene.frame.values[index];
  if (sensor.threshold == null || value == null || !Number.isFinite(value)) {
    return null;
  }
  if (value > sensor.threshold) {
    return 'over';
  }
  return scene.showHeat === false ? 'under' : null;
};

const MARKER_COLORS = {
  over: OVER_THRESHOLD_COLOR,
  under: UNDER_THRESHOLD_COLOR,
  disabled: DISABLED_SENSOR_FILL,
} as const;

/** The fill of a marker (and a band line) in its state - ProGeo blue without one. */
const stateColor = (state: MarkerState) => (state ? MARKER_COLORS[state] : plotTheme.brandBlue);

const drawMarker = (
  ctx: CanvasRenderingContext2D,
  sx: number,
  sy: number,
  emphasis: 'highlighted' | 'hovered' | null,
  state: MarkerState,
  ring: 'active' | 'focused' | null = null,
) => {
  const over = state === 'over';
  if (ring === 'focused') {
    ctx.beginPath();
    ctx.arc(sx, sy, MARKER_RADIUS + 4, 0, Math.PI * 2);
    ctx.strokeStyle = FOCUS_RING_OUTLINE;
    ctx.lineWidth = 5;
    ctx.stroke();
    ctx.strokeStyle = FOCUS_RING_COLOR;
    ctx.lineWidth = 3;
    ctx.stroke();
  } else if (ring === 'active') {
    ctx.beginPath();
    ctx.arc(sx, sy, MARKER_RADIUS + 4, 0, Math.PI * 2);
    ctx.strokeStyle = ACTIVE_RING_COLOR;
    ctx.lineWidth = 3;
    ctx.stroke();
  }
  if (emphasis === 'highlighted') {
    ctx.beginPath();
    ctx.arc(sx, sy, MARKER_RADIUS + 7, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.55)';
    ctx.fill();
    ctx.strokeStyle = plotTheme.brandOrange;
    ctx.lineWidth = 3;
    ctx.stroke();
  } else if (emphasis === 'hovered') {
    ctx.beginPath();
    ctx.arc(sx, sy, MARKER_RADIUS + 4, 0, Math.PI * 2);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.arc(sx, sy, over ? MARKER_RADIUS + 1 : MARKER_RADIUS, 0, Math.PI * 2);
  ctx.fillStyle = stateColor(state);
  ctx.fill();
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 1;
  ctx.stroke();
};

/** Readable on the plan and on the heat: white with a dark outline. */
const drawMarkerLabel = (
  ctx: CanvasRenderingContext2D,
  text: string,
  sx: number,
  sy: number,
  highlighted: boolean,
) => {
  const textY = sy - MARKER_RADIUS - (highlighted ? 7 : 2);
  ctx.font = highlighted ? HIGHLIGHTED_LABEL_FONT : LABEL_FONT;
  ctx.lineWidth = 3;
  ctx.strokeStyle = highlighted ? plotTheme.brandOrange : 'rgba(9, 75, 129, 0.85)';
  ctx.strokeText(text, sx, textY);
  ctx.fillStyle = '#ffffff';
  ctx.fillText(text, sx, textY);
};

/** Whether the sensor is pointed out from outside - the one highlighted or
 * one of the emphasized. */
const isPointedOut = (overlay: SceneOverlay, index: number) =>
  overlay.highlighted === index || (overlay.emphasized?.has(index) ?? false);

/** How sensor `index` stands out in the overlay - the focused one is selected too. */
const sensorFlags = (overlay: SceneOverlay, index: number) => {
  const focused = overlay.focused === index;
  return {
    pointedOut: isPointedOut(overlay, index),
    hovered: overlay.hovered === index,
    focused,
    selected: focused || (overlay.selected?.has(index) ?? false),
  };
};

type SensorFlags = ReturnType<typeof sensorFlags>;

/** The ring of a selected sensor: white when focused, else lila - none when not selected. */
const ringOf = ({ focused, selected }: SensorFlags) => (focused ? 'focused' : selected ? 'active' : null);

/** Whether a sensor's marker shows even without the dots: highlighted, hovered or selected. */
const standsOut = ({ pointedOut, hovered, selected }: SensorFlags) => pointedOut || hovered || selected;

/** A dm sensor with the end of its band line on the plan. */
type BandSensor = ChartSensor & { wxEnd: number; wyEnd: number };

/** Whether the sensor is a band (smartex® dm) with its end placed. */
const hasBand = (sensor: ChartSensor): sensor is BandSensor => sensor.wxEnd != null && sensor.wyEnd != null;

/** The colours of ringOf's rings. */
const RING_COLORS = { focused: FOCUS_RING_COLOR, active: ACTIVE_RING_COLOR } as const;

/** The band lines (smartex® dm) at screen size: white-rimmed, red where the
 * sensor reads above its threshold, wider when hovered or highlighted. */
const drawLines = (ctx: CanvasRenderingContext2D, scene: Scene, view: View, overlay: SceneOverlay) => {
  ctx.save();
  ctx.lineCap = 'round';
  scene.layout.sensors.forEach((sensor, index) => {
    if (!hasBand(sensor)) {
      return;
    }
    const [x0, y0] = toScreen(view, sensor.wx, sensor.wy);
    const [x1, y1] = toScreen(view, sensor.wxEnd, sensor.wyEnd);
    const flags = sensorFlags(overlay, index);
    const ring = ringOf(flags);
    const emphasized = flags.hovered || flags.pointedOut;
    const stroke = (color: string, width: number) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
    };
    // An active line: a lila border instead of the white one; the focused
    // one a white border with a dark outline.
    if (ring === 'focused') {
      stroke(FOCUS_RING_OUTLINE, 11);
    }
    stroke(ring ? RING_COLORS[ring] : '#ffffff', ring ? 9 : emphasized ? 8 : 5);
    stroke(flags.pointedOut ? plotTheme.brandOrange : stateColor(markerState(scene, index)), emphasized ? 5 : 3);
  });
  ctx.restore();
};

/** The label of a band line (smartex® dm): centred on the line's middle, in
 * the same white-on-dark style as a marker's - the line itself is the
 * sensor, it gets no dot. */
const drawLineLabel = (
  ctx: CanvasRenderingContext2D,
  text: string,
  sx: number,
  sy: number,
  highlighted: boolean,
) => {
  ctx.save();
  ctx.textBaseline = 'middle';
  ctx.font = highlighted ? HIGHLIGHTED_LABEL_FONT : LABEL_FONT;
  ctx.lineWidth = 3;
  ctx.strokeStyle = highlighted ? plotTheme.brandOrange : 'rgba(9, 75, 129, 0.85)';
  ctx.strokeText(text, sx, sy);
  ctx.fillStyle = '#ffffff';
  ctx.fillText(text, sx, sy);
  ctx.restore();
};

/** The sensor indices in drawing order: the focused one above its
 * neighbours, the emphasized ones (a measure event's) above the rest, the
 * highlighted one on top. */
const drawOrder = (overlay: SceneOverlay, count: number) => {
  const order = Array.from({ length: count }, (_, index) => index);
  const toTop = (index: number) => order.push(...order.splice(order.indexOf(index), 1));
  if (overlay.focused != null && overlay.focused !== overlay.highlighted && overlay.focused < count) {
    toTop(overlay.focused);
  }
  for (const index of overlay.emphasized ?? []) {
    if (index !== overlay.highlighted && index < count) {
      toTop(index);
    }
  }
  if (overlay.highlighted != null) {
    toTop(overlay.highlighted);
  }
  return order;
};

/** The middle of a band line on screen - where its label sits. */
const bandMiddle = (view: View, sensor: BandSensor) =>
  toScreen(view, (sensor.wx + sensor.wxEnd) / 2, (sensor.wy + sensor.wyEnd) / 2);

/** Whether a marker at (sx, sy) lies more than its reach (20 px) off the canvas. */
const offCanvas = (sx: number, sy: number, { width, height }: SceneSize) =>
  sx < -20 || sy < -20 || sx > width + 20 || sy > height + 20;

/** How a marker stands out: highlighted from outside before hovered. */
const emphasisOf = ({ pointedOut, hovered }: SensorFlags) => (pointedOut ? 'highlighted' : hovered ? 'hovered' : null);

/** Sensor markers (screen size at any zoom) - the highlighted one last, on
 * top of its neighbours' labels; markers off screen are skipped. Without
 * `showSensors` only the hovered, highlighted and selected one; without
 * `showLabels` no labels but the highlighted one's. A band sensor whose
 * line is drawn gets no marker: only its label, in the line's middle - its
 * hover, highlight and selection show on the line (drawLines). */
const drawSensors = (
  ctx: CanvasRenderingContext2D,
  scene: Scene,
  view: View,
  size: SceneSize,
  overlay: SceneOverlay,
) => {
  const { sensors } = scene.layout;
  ctx.save();
  ctx.font = LABEL_FONT;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'bottom';
  drawOrder(overlay, sensors.length).forEach((index) => {
    const sensor = sensors[index];
    const asLine = scene.showLines && hasBand(sensor);
    const [sx, sy] = asLine ? bandMiddle(view, sensor) : toScreen(view, sensor.wx, sensor.wy);
    if (offCanvas(sx, sy, size)) {
      return;
    }
    const flags = sensorFlags(overlay, index);
    const highlighted = flags.pointedOut;
    // The labels are a toggle of their own (off by default).
    const withLabel = scene.showLabels || highlighted;
    if (asLine) {
      if (withLabel) {
        drawLineLabel(ctx, scene.sensorText(index), sx, sy, highlighted);
      }
      return;
    }
    if (scene.showSensors || standsOut(flags)) {
      drawMarker(ctx, sx, sy, emphasisOf(flags), markerState(scene, index), ringOf(flags));
    }
    if (withLabel) {
      drawMarkerLabel(ctx, scene.sensorText(index), sx, sy, highlighted);
    }
  });
  ctx.restore();
};

/** Colour scale on the right (part of every frame of the video export). */
const drawColorBar = (ctx: CanvasRenderingContext2D, scene: Scene, { width, height }: SceneSize) => {
  const { colorTable, colorBar } = scene;
  const barTop = 22;
  const barBottom = Math.max(barTop + 40, Math.min(height - 12, barTop + 220));
  const barX = width - 44;
  ctx.save();
  ctx.fillStyle = 'rgba(255, 255, 255, 0.82)';
  ctx.fillRect(barX - 6, barTop - 16, 50, barBottom - barTop + 26);
  const gradient = ctx.createLinearGradient(0, barBottom, 0, barTop);
  // Fine steps: the threshold's scale bends at the threshold (logarithmic above).
  for (let index = 0; index <= 40; index += 1) {
    const heat = colorBar.heatAt(index / 40);
    // With the heatmap's fade and opacity: low heat is (nearly) transparent there too.
    const rgb = heatColorAt(colorTable, heat).slice(4, -1);
    gradient.addColorStop(index / 40, `rgba(${rgb}, ${heatAlphaAt(colorTable, heat).toFixed(3)})`);
  }
  ctx.fillStyle = gradient;
  ctx.fillRect(barX, barTop, 10, barBottom - barTop);
  ctx.fillStyle = plotTheme.brandBlue;
  ctx.font = LABEL_FONT;
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(scene.scaleTitle, barX - 2, barTop - 5);
  ctx.font = canvasFont(400, 10);
  ctx.textBaseline = 'middle';
  colorBar.ticks.forEach(({ at, label }) => {
    const y = barBottom - at * (barBottom - barTop);
    ctx.fillRect(barX + 10, y - 0.5, 3, 1);
    ctx.fillText(label, barX + 15, y);
  });
  // E.g. the alarm threshold on an absolute scale: a dark line with a white
  // edge across the bar (the bar itself is orange).
  (scene.scaleMarks ?? []).forEach((mark) => {
    if (mark >= 0 && mark <= 1) {
      const y = barBottom - mark * (barBottom - barTop);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(barX - 4, y - 2, 18, 4);
      ctx.fillStyle = INK;
      ctx.fillRect(barX - 3, y - 1, 16, 2);
    }
  });
  ctx.restore();
};

/** The canvas's 2D context, its backing store sized to width x height css
 * pixels at `dpr` (only resized when that changes - resizing clears it). */
export const sizedContext = (canvas: HTMLCanvasElement, width: number, height: number, dpr: number) => {
  const backingWidth = Math.round(width * dpr);
  const backingHeight = Math.round(height * dpr);
  if (canvas.width !== backingWidth || canvas.height !== backingHeight) {
    canvas.width = backingWidth;
    canvas.height = backingHeight;
  }
  return canvas.getContext('2d');
};

/** One video frame: the scene as shown on a screen of `screen` size, scaled
 * into a new width x height canvas on white. */
export const renderSceneFrame = (
  scene: Scene,
  view: View,
  screen: { width: number; height: number },
  width: number,
  height: number,
) => {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return null;
  }
  const factor = Math.min(width / screen.width, height / screen.height);
  const frameView: View = {
    scale: view.scale * factor,
    tx: view.tx * factor + (width - screen.width * factor) / 2,
    ty: view.ty * factor + (height - screen.height * factor) / 2,
  };
  drawScene(
    ctx,
    scene,
    { width, height, dpr: 1 },
    frameView,
    { hovered: null, highlighted: null, cursor: null },
    '#ffffff',
  );
  return canvas;
};

/** Draws the whole scene for `view` onto ctx (css pixels x dpr), on
 * `background` (null: transparent). */
export const drawScene = (
  ctx: CanvasRenderingContext2D,
  scene: Scene,
  size: SceneSize,
  view: View,
  overlay: SceneOverlay,
  background: string | null,
) => {
  const { width, height, dpr } = size;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  if (background) {
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, width, height);
  } else {
    ctx.clearRect(0, 0, width, height);
  }

  drawWorld(ctx, scene, view, dpr);

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const { reference } = scene.layout;
  const screenReference = reference ? toScreen(view, reference[0], reference[1]) : null;
  if (screenReference && overlay.cursor) {
    drawReferenceGuides(ctx, screenReference, overlay.cursor);
  }
  if (screenReference) {
    drawReference(ctx, screenReference);
  }
  if (scene.showLines) {
    drawLines(ctx, scene, view, overlay);
  }
  drawSensors(ctx, scene, view, size, overlay);
  if (scene.showHeat !== false) {
    drawColorBar(ctx, scene, size);
  }
};
