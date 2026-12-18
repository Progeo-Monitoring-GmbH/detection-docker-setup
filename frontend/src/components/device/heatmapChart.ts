/**
 * Geometry and frames of SensorHeatmap2D (extracted so they can be tested
 * without a canvas): the effective Lageplan, where the sensors sit on it and
 * the initial view (the layout - the same for every frame), the heat field
 * of one frame, and what the cursor points at.
 */
import { alignmentBaseScale } from '../ui/ImageCanvasStage';
import {
  containsPoint,
  heatAt,
  heatRect,
  nearestPoint,
  plotToWorld,
  toScreen,
  toWorld,
  WORLD_FALLBACK,
  type View,
  type WorldRect,
  type WorldSize,
} from './heatmapCanvas';
import {
  buildFieldGrid,
  buildWeightedGrid,
  gridAxis,
  gridDomain,
  type BarrierSegment,
  type GridDomain,
  type WeightedPoint,
} from './heatmapGrid';
import type { HeatArea } from './heatAreas';
import { isCalibrated, pixelToMeters, pointMeters, type ImageSize } from './planMeters';
import type {
  HeatSpread,
  SensorHeatmapLageplanData,
  SensorHeatmapLocation,
  SensorHeatmapPoint,
  SensorHeatmapResponse,
} from './sensorHeatmapTypes';
import { formatNumber } from '../../main/numberFormat';

/** A sensor in plot coordinates (y upwards), with its readings. */
export type PlotSensor = {
  pos: number;
  /** Normalized position on the plan (y downwards) - null when the sensor
   * isn't placed (fallback grid). */
  nx: number | null;
  ny: number | null;
  x: number;
  y: number;
  /** smartex® dm: the end of the sensor's band line (plot coordinates like
   * x/y, which are its start); null for a point sensor. */
  xEnd: number | null;
  yEnd: number | null;
  series: Array<number | null>;
  threshold: number | null;
  name: string | null;
  /** Field mode: the device and its name in the climate charts. */
  device: number | null;
  label: string | null;
  /** The device's pulldown code - staff's readings in Ω. */
  pulldown?: number | null;
  /** Switched off (disabledSensors.ts): drawn gray, adds no heat. */
  disabled?: boolean;
};

/** A sensor at its position on the plan (world = image pixels). */
export type ChartSensor = Omit<PlotSensor, 'x' | 'y' | 'xEnd' | 'yEnd' | 'series' | 'threshold'> & {
  wx: number;
  wy: number;
  /** The end of its band line on the plan; null for a point sensor. */
  wxEnd: number | null;
  wyEnd: number | null;
  /** The sensor's own threshold, else the location's; null without one and
   * in field mode (thresholds are alarm levels of the summed heat). */
  threshold: number | null;
};

/** Everything of the heatmap that doesn't change with the frame. */
export type ChartLayout = {
  world: WorldSize;
  /** Grid points per axis - more when the domain is larger than the unit square. */
  resolution: number;
  /** The normalized range the heat grid covers (gridDomain): the unit square
   * and every sensor beside it. */
  domain: GridDomain;
  /** Kernel width from the sensor spacing (computeAutoSigma). */
  autoSigma: number;
  /** Border of the heat field around the sensors (normalized). */
  pad: number;
  /** The border in grid cells - the calm field's green fades out over it. */
  rimCells: number;
  xAxis: number[];
  yAxis: number[];
  heatRect: WorldRect;
  /** The initial view: sensors, their heat border and the reference point. */
  bounds: WorldRect;
  sensors: ChartSensor[];
  /** Per sensor (as `sensors`) its band line in plot coordinates (x, y,
   * xEnd, yEnd) - the heat runs along it; null for a point sensor. */
  lines: Array<[number, number, number, number] | null>;
  /** Reference point of the positions in meters (image pixels). */
  reference: [number, number] | null;
};

/** The heat field of one frame. */
export type ChartFrame = {
  grid: Float64Array[];
  /** Field mode: opacity per grid cell (0 away from the sensors). */
  coverage: Float64Array[] | null;
  /** Per sensor (as layout.sensors) its value in the frame. */
  values: number[];
  /** With heat limitations: each area's own field (on the common scale)
   * and the cells showing it (heatAreas.ts) - in the order of the areas.
   * Drawn each within its own outline (heatmapScene.ts), so no area's heat
   * blurs into the one beside it. */
  areaFields?: AreaField[] | null;
};

/** One heat limitation's field: its heat (field mode: with its coverage)
 * and per grid cell (gy * columns + gx) whether it shows it. */
type AreaField = {
  grid: Float64Array[];
  coverage: Float64Array[] | null;
  cells: Uint8Array;
};

export type FieldRange = { min: number; max: number };

/** What the cursor points at: a sensor (index into layout.sensors, at its
 * screen position), else the position in meters and the heat there. */
type HoverTarget =
  | { kind: 'sensor'; index: number; screen: [number, number]; meters: [number, number] | null }
  | { kind: 'cursor'; meters: [number, number] | null; heat: number | null };


/**
 * Width of the heat field's border around the outermost sensors, in sigmas of
 * the automatic kernel width (from the sensor spacing; the glow: its narrow
 * one) - at 3 sigma a kernel has faded to ~1%. Deliberately independent of a
 * manually chosen sigma, so changing the kernel width doesn't change the
 * map's margin. The initial view includes it: with the glow (smartex® dm) the
 * plan is not framed by a wide empty band its heat never reaches.
 */
const HEAT_BORDER_SIGMAS = 3;

/** Space kept free on the right of the initial view for the colour scale. */
export const COLORBAR_SPACE = 58;
/**
 * Small safety border around the content (plan or heat field) of the initial
 * view; the readable margin itself is added in screen pixels by fitView (see
 * useHeatmapViewport) so it adapts to the card instead of scaling with the
 * plan. Kept small - a fixed fraction looked cramped in /status and left
 * huge empty bands in /analyse.
 */
const VIEW_BORDER = 0.02;
/** fitPlan: the tallest canvas, relative to its width (very tall plans). */
const FIT_PLAN_MAX_ASPECT = 2;
/** No card needs a canvas taller than this; fitPlan stops growing here. */
const MAX_CANVAS_HEIGHT = 900;
/** Hover radius around a sensor marker (screen pixels). */
const SENSOR_HIT_RADIUS = 11;

const clamp = (value: number, min: number, max: number) =>
  Math.max(min, Math.min(max, value));

/** Whether the segment a-b crosses or lies in the rectangle (any corners). */
const segmentInRect = (
  [ax, ay]: [number, number],
  [bx, by]: [number, number],
  [x0, y0, x1, y1]: [number, number, number, number],
) => {
  const left = Math.min(x0, x1);
  const right = Math.max(x0, x1);
  const top = Math.min(y0, y1);
  const bottom = Math.max(y0, y1);
  // Liang-Barsky: clip the segment to the rectangle.
  let t0 = 0;
  let t1 = 1;
  const dx = bx - ax;
  const dy = by - ay;
  const edges: Array<[number, number]> = [
    [-dx, ax - left],
    [dx, right - ax],
    [-dy, ay - top],
    [dy, bottom - ay],
  ];
  for (const [p, q] of edges) {
    if (p === 0) {
      if (q < 0) {
        return false;
      }
    } else {
      const t = q / p;
      if (p < 0) {
        t0 = Math.max(t0, t);
      } else {
        t1 = Math.min(t1, t);
      }
      if (t0 > t1) {
        return false;
      }
    }
  }
  return true;
};

/** The sensors (indices into layout.sensors) inside a dragged screen
 * rectangle: a point sensor with its position, a band line with any part. */
export const sensorsInRect = (layout: ChartLayout, view: View, rect: [number, number, number, number]) =>
  layout.sensors.flatMap((sensor, index) => {
    const start = toScreen(view, sensor.wx, sensor.wy);
    const end =
      sensor.wxEnd != null && sensor.wyEnd != null ? toScreen(view, sensor.wxEnd, sensor.wyEnd) : start;
    return segmentInRect(start, end, rect) ? [index] : [];
  });

/** The point of the segment a-b nearest to p. */
export const closestOnSegment = (
  [ax, ay]: [number, number],
  [bx, by]: [number, number],
  [px, py]: [number, number],
): [number, number] => {
  const dx = bx - ax;
  const dy = by - ay;
  const lengthSquared = dx * dx + dy * dy;
  const t = lengthSquared > 0 ? clamp(((px - ax) * dx + (py - ay) * dy) / lengthSquared, 0, 1) : 0;
  return [ax + t * dx, ay + t * dy];
};

const finiteOr = (raw: unknown, fallback: number) => {
  const value = Number(raw);
  return Number.isFinite(value) ? value : fallback;
};

const positiveOr = (raw: unknown, fallback: number) => {
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : fallback;
};

/** The location's alarm threshold; null without a positive one. */
export const locationThreshold = (location: SensorHeatmapLocation | null) =>
  positiveOr(location?.alarm_threshold, Number.NaN) || null;

/** The heat's full scale (heat = 1) on the threshold's scale: the period's
 * highest reading, at least the threshold - gauged on the real readings, so
 * the colours spread over what occurs (a top below the threshold would turn
 * a calm plan red). Null without a usable threshold. */
export const heatTop = (threshold: number | null, peak: number | null) =>
  threshold != null ? Math.max(threshold, peak ?? 0) : null;

/** A tick of the absolute heat scale (staff): a reading in mV, rounded to
 * what the colour bar has room for. */
export const absoluteTick = (value: number) => formatNumber(value, Math.abs(value) >= 10 ? 0 : 1);

/**
 * Effective location: the selected Lageplan's url and alignment merged into
 * the location payload (without plans: the location as it is).
 */
export const planLocation = (
  base: SensorHeatmapLocation | null,
  plan: SensorHeatmapLageplanData | null,
): SensorHeatmapLocation | null => {
  if (!plan) {
    return base;
  }
  return {
    ...base,
    lageplan_url: plan.url ?? null,
    offset_x: plan.offset_x ?? 0,
    offset_y: plan.offset_y ?? 0,
    scale_x: plan.scale_x ?? 1,
    scale_y: plan.scale_y ?? 1,
    flip_x: Boolean(plan.flip_x),
    flip_y: Boolean(plan.flip_y),
    reference_x: plan.reference_x ?? null,
    reference_y: plan.reference_y ?? null,
    meters_per_pixel: plan.meters_per_pixel ?? null,
  };
};

/** A stored number, NaN when missing (Number(null) would be 0). */
const storedNumber = (value: unknown) => (value == null ? Number.NaN : Number(value));

/** A dm sensor's band end in plot coordinates (y mirrored by `plotY`) - nulls for a point sensor. */
const bandEnd = (point: SensorHeatmapPoint, plotY: (ny: number) => number) => {
  const xEnd = storedNumber(point.x_end);
  const yEnd = storedNumber(point.y_end);
  return Number.isFinite(xEnd) && Number.isFinite(yEnd) ? { xEnd, yEnd: plotY(yEnd) } : { xEnd: null, yEnd: null };
};

/**
 * Sensors at their normalized (nx, ny) positions. The whole codebase treats
 * ny = 0 as the top of the lageplan, so the plot y coordinate is mirrored:
 * y = 1 - ny (a vertically flipped plan uses ny as-is). Without placed
 * sensors, the ones with data are laid out on a regular grid by key order.
 */
export const plotSensors = (
  response: SensorHeatmapResponse | null | undefined,
  flipY: boolean,
): PlotSensor[] => {
  const data = response?.data || {};
  const plotY = (ny: number) => (flipY ? ny : 1 - ny);
  const placed = (response?.sensor_points || [])
    .map((point) => {
      const threshold = storedNumber(point.threshold);
      return {
        pos: point.pos,
        nx: Number(point.x) as number | null,
        ny: Number(point.y) as number | null,
        x: Number(point.x),
        y: plotY(Number(point.y)),
        ...bandEnd(point, plotY),
        series: Array.isArray(data[String(point.pos)]) ? data[String(point.pos)] : [],
        threshold: Number.isFinite(threshold) ? threshold : null,
        name: point.name ?? null,
        device: point.device ?? null,
        label: point.label ?? null,
        ...(point.pulldown != null ? { pulldown: point.pulldown } : {}),
        ...(point.disabled ? { disabled: true } : {}),
      };
    })
    .filter((entry) => Number.isFinite(entry.x) && Number.isFinite(entry.y));
  if (placed.length) {
    return placed;
  }

  const keys = Object.keys(data).sort((a, b) => Number(a) - Number(b));
  const columns = Math.max(Math.ceil(Math.sqrt(keys.length)), 1);
  const rows = Math.max(Math.ceil(keys.length / columns), 1);
  return keys.map((key, index) => ({
    pos: Number(key) || index + 1,
    nx: null,
    ny: null,
    x: (index % columns) / Math.max(columns - 1, 1),
    y: 1 - Math.floor(index / columns) / Math.max(rows - 1, 1),
    xEnd: null,
    yEnd: null,
    series: data[key] || [],
    threshold: null,
    name: null,
    device: null,
    label: null,
  }));
};

/**
 * Auto bandwidth: use the median nearest-neighbour distance so that
 * neighbouring sensors merge into one hot region while isolated sensors
 * keep a reasonably tight kernel ("points attract each other").
 */
export const computeAutoSigma = (points: Array<{ x: number; y: number }>) => {
  const nearest = points
    .map((point, index) =>
      Math.min(
        ...points
          .filter((_, otherIndex) => otherIndex !== index)
          .map((other) => Math.hypot(point.x - other.x, point.y - other.y)),
      ),
    )
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  if (!nearest.length) {
    return 0.05;
  }
  const median = nearest[Math.floor(nearest.length / 2)];
  return clamp(median * 1.15, 0.008, 0.12);
};

/**
 * The glow's kernel width (HeatSpread 'glow', normalized like the sensor
 * positions): the heat fades within about three of it (~2% of the plan) -
 * a halo along the band lines, not a field between them. Never wider than
 * the automatic width.
 */
export const GLOW_SIGMA = 0.006;
/** Grid points per unit for the glow: about two cells per GLOW_SIGMA (the
 * canvas smooths between them), so the narrow kernel stays round instead of
 * blocky. */
export const GLOW_RESOLUTION = 360;

/** The kernel width used: the glow's always (a width picked for the plan
 * would spread the heat between the band lines again), else the picked one
 * or the automatic one. */
export const effectiveSigma = (sigma: 'auto' | number, autoSigma: number, spread: HeatSpread) => {
  if (spread === 'glow') {
    return Math.min(GLOW_SIGMA, autoSigma);
  }
  return sigma === 'auto' ? autoSigma : clamp(sigma, 0.005, 0.3);
};

/**
 * Lageplan alignment: the alignment wizard maps normalized coordinates to
 * canvas pixels via  pixel = offset + coord * drawnImageSize * scale. The
 * plot space spans the image as [0, 1] x [0, 1]; the sensor coordinates are
 * scaled by scale_x/scale_y (plus the offsets) so the points land exactly
 * where the wizard placed them on the plan.
 *
 * Offsets are canvas pixels of the alignment wizard (ImageCanvasStage),
 * where the plan is drawn at alignmentBaseScale - so they are normalized by
 * the image size at that scale. They only apply once the image has loaded.
 * Sensor y follows the mirrored convention (see plotSensors), so the plot y
 * transform collapses to  plotY = y * scaleY + (1 - scaleY) - offsetNormY.
 */
export const plotTransform = (location: SensorHeatmapLocation | null, imageSize: ImageSize | null) => {
  const scaleX = positiveOr(location?.scale_x ?? 1, 1);
  const scaleY = positiveOr(location?.scale_y ?? 1, 1);
  const wizardScale = imageSize ? alignmentBaseScale(imageSize.width, imageSize.height) : 1;
  const offsetNormX = imageSize
    ? finiteOr(location?.offset_x ?? 0, 0) / (imageSize.width * wizardScale)
    : 0;
  const offsetNormY = imageSize
    ? finiteOr(location?.offset_y ?? 0, 0) / (imageSize.height * wizardScale)
    : 0;
  return {
    toPlotX: (x: number) => offsetNormX + x * scaleX,
    toPlotY: (y: number) => y * scaleY + (1 - scaleY) - offsetNormY,
  };
};

type PlotTransform = ReturnType<typeof plotTransform>;

/**
 * The heat grid: it covers the sensors - also those placed beside the plan's
 * unit square (wizard alignment) - with as many cells per unit as before;
 * its axes in plot coordinates and the rectangle it spans on the plan.
 */
const heatGridOf = (
  sensors: PlotSensor[],
  resolution: number,
  pad: number,
  { toPlotX, toPlotY }: PlotTransform,
  world: WorldSize,
) => {
  const domain = gridDomain(
    sensors.flatMap((sensor) => [sensor.x, sensor.y, ...(sensor.xEnd != null && sensor.yEnd != null ? [sensor.xEnd, sensor.yEnd] : [])]),
  );
  const gridResolution = Math.round((resolution - 1) * (domain.hi - domain.lo)) + 1;
  const { axis, cell } = gridAxis(gridResolution, pad, domain);
  const xAxis = axis.map(toPlotX);
  const yAxis = axis.map(toPlotY);
  return { domain, gridResolution, cell, xAxis, yAxis, field: heatRect(xAxis, yAxis, world) };
};

/** The sensors at their positions on the plan (world coordinates). */
const placeSensors = (
  sensors: PlotSensor[],
  { toPlotX, toPlotY }: PlotTransform,
  world: WorldSize,
  fieldMode: boolean,
  fallbackThreshold: number | null,
) =>
  sensors.map((sensor): ChartSensor => {
    const [wx, wy] = plotToWorld(toPlotX(sensor.x), toPlotY(sensor.y), world);
    const end =
      sensor.xEnd != null && sensor.yEnd != null
        ? plotToWorld(toPlotX(sensor.xEnd), toPlotY(sensor.yEnd), world)
        : null;
    return {
      pos: sensor.pos,
      wx,
      wy,
      wxEnd: end ? end[0] : null,
      wyEnd: end ? end[1] : null,
      nx: sensor.nx,
      ny: sensor.ny,
      threshold: fieldMode ? null : (sensor.threshold ?? fallbackThreshold),
      name: sensor.name,
      device: sensor.device,
      label: sensor.label,
      ...(sensor.disabled ? { disabled: true } : {}),
    };
  });

/**
 * The initial view: the heat field (fitWholePlan: the whole plan), every
 * sensor with its band line's end and the reference point.
 */
const initialBounds = ({
  placed,
  field,
  world,
  fitWholePlan,
  reference,
}: {
  placed: ChartSensor[];
  field: WorldRect;
  world: WorldSize;
  fitWholePlan: boolean;
  reference: [number, number] | null;
}): WorldRect => {
  const extent = fitWholePlan
    ? { xs: [0, world.width], ys: [0, world.height] }
    : { xs: [field.left, field.right], ys: [field.top, field.bottom] };
  const ends = placed.flatMap((s) => (s.wxEnd != null && s.wyEnd != null ? [[s.wxEnd, s.wyEnd]] : []));
  const xs = [
    ...extent.xs,
    ...placed.map((s) => s.wx),
    ...ends.map(([x]) => x),
    ...(reference ? [reference[0]] : []),
  ];
  const ys = [
    ...extent.ys,
    ...placed.map((s) => s.wy),
    ...ends.map(([, y]) => y),
    ...(reference ? [reference[1]] : []),
  ];
  // A border of VIEW_BORDER of the content's larger span on every side.
  const margin = VIEW_BORDER * Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
  return {
    left: Math.min(...xs) - margin,
    right: Math.max(...xs) + margin,
    top: Math.min(...ys) - margin,
    bottom: Math.max(...ys) + margin,
  };
};

/**
 * The layout of the heatmap: world = pixels of the plan image (without one,
 * a stand-in square); the heat field is computed in normalized space
 * (isotropic kernels) and stretched onto the scaled plot domain, so heat
 * extends exactly as far as the scaled sensor positions.
 *
 * The initial view is cropped to the sensors, their heat border and the
 * reference point (plus a small margin) - the rest of the plan is mostly
 * empty paper. fitPlan: the whole plan (and any sensor beside it), the heat
 * border may run off the edge. Null without sensors.
 */
export const chartLayout = ({
  sensors,
  resolution,
  location,
  imageSize,
  fitPlan,
  fieldMode,
  spread = 'field',
}: {
  sensors: PlotSensor[];
  resolution: number;
  location: SensorHeatmapLocation | null;
  /** Size of the loaded plan image; null while there is none. */
  imageSize: ImageSize | null;
  fitPlan: boolean;
  fieldMode: boolean;
  /** How far the heat radiates - the border follows it (effectiveSigma). */
  spread?: HeatSpread;
}): ChartLayout | null => {
  if (!sensors.length) {
    return null;
  }
  const autoSigma = computeAutoSigma(sensors);
  const pad = HEAT_BORDER_SIGMAS * effectiveSigma('auto', autoSigma, spread);
  const transform = plotTransform(location, imageSize);
  const world: WorldSize = imageSize
    ? { width: imageSize.width, height: imageSize.height }
    : { width: WORLD_FALLBACK, height: WORLD_FALLBACK };
  const grid = heatGridOf(sensors, resolution, pad, transform, world);
  const placed = placeSensors(sensors, transform, world, fieldMode, locationThreshold(location));
  const reference: [number, number] | null =
    imageSize && isCalibrated(location)
      ? [location?.reference_x as number, location?.reference_y as number]
      : null;
  const fitWholePlan = fitPlan && imageSize != null;

  return {
    world,
    resolution: grid.gridResolution,
    domain: grid.domain,
    autoSigma,
    pad,
    rimCells: Math.max(1, Math.round(pad / grid.cell)),
    xAxis: grid.xAxis,
    yAxis: grid.yAxis,
    heatRect: grid.field,
    bounds: initialBounds({ placed, field: grid.field, world, fitWholePlan, reference }),
    sensors: placed,
    lines: sensors.map((sensor) =>
      sensor.xEnd != null && sensor.yEnd != null ? [sensor.x, sensor.y, sensor.xEnd, sensor.yEnd] : null,
    ),
    reference,
  };
};

/**
 * The heat sources of the sensors: a point sensor's heat at its position, a
 * band line's spread along the line - points `sigma / 2` apart, each with its
 * share of the weight, so the line's heat peaks at about the sensor's value
 * (a gaussian summed along a line: sigma * sqrt(2 pi) / spacing). A line
 * shorter than sigma: one point in its middle.
 */
export const heatSources = (
  weights: WeightedPoint[],
  lines: ChartLayout['lines'],
  sigma: number,
): WeightedPoint[] =>
  weights.flatMap((point, index) => {
    const line = lines[index];
    if (!line) {
      return [point];
    }
    const [x0, y0, x1, y1] = line;
    const length = Math.hypot(x1 - x0, y1 - y0);
    if (!(length >= sigma) || !(sigma > 0)) {
      return [{ ...point, x: (x0 + x1) / 2, y: (y0 + y1) / 2 }];
    }
    const count = Math.ceil(length / (sigma / 2)) + 1;
    const spacing = length / (count - 1);
    const share = Math.min(1, spacing / (sigma * Math.sqrt(2 * Math.PI)));
    return Array.from({ length: count }, (_, step) => ({
      ...point,
      x: x0 + ((x1 - x0) * step) / (count - 1),
      y: y0 + ((y1 - y0) * step) / (count - 1),
      weight: point.weight * share,
      share,
    }));
  });

/**
 * Per sensor the factor that puts its reading on the location threshold's
 * scale: location threshold / its own threshold - a sensor at its own
 * threshold weighs as much as one at the location's, so a sensor with a
 * lower threshold of its own stands out once it exceeds it (and one with a
 * higher threshold doesn't turn the plan red below it). 1 without an own
 * threshold or without the location's (`reference`).
 */
export const thresholdFactors = (sensors: PlotSensor[], reference: number | null): number[] =>
  sensors.map((sensor) =>
    reference != null && reference > 0 && sensor.threshold != null && sensor.threshold > 0
      ? reference / sensor.threshold
      : 1,
  );

/** The highest reading (magnitude) of the enabled sensors over all frames -
 * the normalized heat's full scale; null without any. With `factors`
 * (thresholdFactors) each reading on the location threshold's scale. */
export const seriesPeak = (sensors: PlotSensor[], factors: number[] | null = null) => {
  let peak = 0;
  sensors.forEach((sensor, index) =>
    (sensor.disabled ? [] : sensor.series).forEach((raw) => {
      const value = Math.abs(Number(raw ?? Number.NaN)) * (factors?.[index] ?? 1);
      if (Number.isFinite(value) && value > peak) {
        peak = value;
      }
    }),
  );
  return peak > 0 ? peak : null;
};

/**
 * Heat of each sensor at frame `index`. Field mode: the reading itself
 * (temperatures can be negative), NaN without one - left out of the field;
 * otherwise its magnitude, 0 without one.
 */
export const frameWeights = (sensors: PlotSensor[], index: number, fieldMode: boolean): WeightedPoint[] =>
  sensors.map((sensor) => {
    const value = Number(sensor.series[index] ?? Number.NaN);
    const missing = !Number.isFinite(value);
    const fieldWeight = missing ? Number.NaN : value;
    const heatWeight = missing ? 0 : Math.abs(value);
    return { pos: sensor.pos, x: sensor.x, y: sensor.y, weight: fieldMode ? fieldWeight : heatWeight };
  });

/** The heat field of one frame: summed heat (buildWeightedGrid), or in field
 * mode the interpolated readings on the `fieldRange` scale (buildFieldGrid).
 * With heat limitations (`areas`, heatAreas.ts) one field per area from its
 * own sensors only - none shines into the area beside it; the heat stops at
 * the hard borders (`barriers`). */
export const chartFrame = (
  layout: ChartLayout,
  weights: WeightedPoint[],
  {
    sigma,
    heatReference: reference,
    heatFactors = null,
    fieldRange,
    areas = null,
    barriers = [],
    spread = 'field',
  }: {
    sigma: 'auto' | number;
    heatReference: number | null;
    /** Per sensor (as layout.sensors) its reading's factor in the heat
     * (thresholdFactors) - its own threshold; not in field mode. The
     * frame's `values` stay the readings. */
    heatFactors?: number[] | null;
    fieldRange: FieldRange | null;
    areas?: HeatArea[] | null;
    /** Hard borders (heatAreas.ts gridBarriers): the heat stops at them. */
    barriers?: BarrierSegment[];
    /** How far the heat radiates - the glow overrides `sigma` (effectiveSigma). */
    spread?: HeatSpread;
  },
): ChartFrame => {
  const usedSigma = effectiveSigma(sigma, layout.autoSigma, spread);
  // A disabled sensor adds no heat (field mode: no reading) - its value
  // still shows on its gray marker and in the tooltip (`values`).
  const heat = weights.map((point, index) => {
    if (layout.sensors[index]?.disabled) {
      return { ...point, weight: fieldRange ? Number.NaN : 0 };
    }
    const factor = fieldRange ? 1 : (heatFactors?.[index] ?? 1);
    return factor === 1 ? point : { ...point, weight: point.weight * factor };
  });
  const build = (indices: number[] | null) => {
    const points = indices ? indices.map((index) => heat[index]) : heat;
    if (fieldRange) {
      return {
        ...buildFieldGrid(points, layout.resolution, usedSigma, fieldRange, layout.pad, layout.domain, barriers),
        max: 0,
      };
    }
    const lines = indices ? indices.map((index) => layout.lines[index]) : layout.lines;
    const { grid, max } = buildWeightedGrid(
      heatSources(points, lines, usedSigma),
      layout.resolution,
      usedSigma,
      reference,
      layout.pad,
      layout.domain,
      barriers,
    );
    return { grid, coverage: null, max };
  };
  const values = weights.map((point) => point.weight);
  if (!areas?.length) {
    const { grid, coverage } = build(null);
    return { grid, coverage, values };
  }
  return { ...combineAreas(areas, areas.map((area) => build(area.sensors)), reference == null), values };
};

/**
 * The fields of the heat limitations' areas (heatAreas.ts) as one grid:
 * every cell from the area(s) it shows - their highest heat; in field mode
 * the area covering it most. `relative`: each area's field came normalized
 * by its own maximum - back onto the common one, so the areas compare.
 * Every area's field is kept as well (`areaFields`).
 */
const combineAreas = (
  areas: HeatArea[],
  parts: Array<{ grid: Float64Array[]; coverage: Float64Array[] | null; max: number }>,
  relative: boolean,
): Pick<ChartFrame, 'grid' | 'coverage' | 'areaFields'> => {
  const size = parts[0].grid.length;
  const columns = size ? parts[0].grid[0].length : 0;
  const field = parts[0].coverage != null;
  const grid = Array.from({ length: size }, () => new Float64Array(columns));
  const coverage = field ? Array.from({ length: size }, () => new Float64Array(columns)) : null;
  const peak = Math.max(0, ...parts.map((part) => part.max));
  const areaFields = areas.map((area, index): AreaField => {
    const part = parts[index];
    const factor = relative && peak > 0 ? part.max / peak : 1;
    return {
      grid: factor === 1 ? part.grid : part.grid.map((row) => row.map((value) => value * factor)),
      coverage: part.coverage,
      cells: area.cells,
    };
  });
  areas.forEach((area, index) => {
    const part = areaFields[index];
    for (let gy = 0; gy < size; gy += 1) {
      for (let gx = 0; gx < columns; gx += 1) {
        if (!area.cells[gy * columns + gx]) {
          continue;
        }
        if (coverage && part.coverage) {
          if (part.coverage[gy][gx] > coverage[gy][gx]) {
            coverage[gy][gx] = part.coverage[gy][gx];
            grid[gy][gx] = part.grid[gy][gx];
          }
        } else {
          grid[gy][gx] = Math.max(grid[gy][gx], part.grid[gy][gx]);
        }
      }
    }
  });
  return { grid, coverage, areaFields };
};

/**
 * Fit the canvas height to the content: the view keeps the plan's aspect
 * ratio, so a fixed height would leave empty bands above/below a wide plan.
 * `height` is the upper bound - with fitPlan the full width counts instead
 * (up to FIT_PLAN_MAX_ASPECT), so a tall plan doesn't leave empty bands
 * beside it.
 */
export const canvasHeightFor = (
  bounds: WorldRect | null,
  width: number,
  height: number,
  fitPlan: boolean,
  /** Kept free on the right (the colour scale). */
  reservedRight = COLORBAR_SPACE,
) => {
  const usable = width - reservedRight;
  const spanX = bounds ? bounds.right - bounds.left : 0;
  const spanY = bounds ? bounds.bottom - bounds.top : 0;
  if (width <= 0 || spanX <= 0 || spanY <= 0 || usable <= 0) {
    return height;
  }
  const maxHeight = fitPlan
    ? Math.min(
        Math.max(height, usable * FIT_PLAN_MAX_ASPECT),
        Math.max(height, MAX_CANVAS_HEIGHT),
      )
    : height;
  return Math.round(clamp((usable * spanY) / spanX, 160, maxHeight));
};

/** The narrowest compact canvas - room for the controls floating on it. */
export const COMPACT_MIN_WIDTH = 420;

/**
 * fitPlan: the canvas width the fitted content needs at `height` (fitView
 * with `padding`, plus the colour scale) - a plan that is tall for the card
 * would otherwise leave empty bands beside it. The canvas shrinks to it
 * (left-aligned), at most `available`, at least COMPACT_MIN_WIDTH.
 */
export const compactCanvasWidth = (
  bounds: WorldRect | null,
  available: number,
  height: number,
  padding: number,
  /** Kept free on the right (the colour scale). */
  reservedRight = COLORBAR_SPACE,
) => {
  const spanX = bounds ? bounds.right - bounds.left : 0;
  const spanY = bounds ? bounds.bottom - bounds.top : 0;
  if (available <= 0 || spanX <= 0 || spanY <= 0) {
    return available;
  }
  const scale = Math.min((available - reservedRight - 2 * padding) / spanX, (height - 2 * padding) / spanY);
  if (!(scale > 0)) {
    return available;
  }
  const needed = Math.ceil(spanX * scale + reservedRight + 2 * padding);
  return Math.min(available, Math.max(needed, Math.min(COMPACT_MIN_WIDTH, available)));
};

/** Whether the screen point lies on the drawn plan (without one: the heat
 * field) - only there the wheel zooms instead of scrolling the page. */
export const isOverDrawn = (layout: ChartLayout, view: View, hasImage: boolean, sx: number, sy: number) => {
  const drawn = hasImage
    ? { left: 0, top: 0, right: layout.world.width, bottom: layout.world.height }
    : layout.heatRect;
  const [wx, wy] = toWorld(view, sx, sy);
  return containsPoint(drawn, wx, wy);
};

/**
 * What the screen point (sx, sy) points at: the nearest sensor within
 * SENSOR_HIT_RADIUS, else the position in meters (inside a calibrated plan)
 * and the heat there - a field has no value where it fades out. Null when
 * there is neither.
 */
export const hoverTarget = (
  layout: ChartLayout,
  frame: ChartFrame,
  view: View,
  location: SensorHeatmapLocation | null,
  imageSize: ImageSize | null,
  sx: number,
  sy: number,
): HoverTarget | null => {
  // A band line is hit anywhere along it: at its point nearest the cursor.
  const screenPoints = layout.sensors.map((sensor) => {
    const start = toScreen(view, sensor.wx, sensor.wy);
    return sensor.wxEnd != null && sensor.wyEnd != null
      ? closestOnSegment(start, toScreen(view, sensor.wxEnd, sensor.wyEnd), [sx, sy])
      : start;
  });
  const index = nearestPoint(screenPoints, sx, sy, SENSOR_HIT_RADIUS);
  if (index != null) {
    const sensor = layout.sensors[index];
    return {
      kind: 'sensor',
      index,
      screen: screenPoints[index],
      meters:
        sensor.nx != null && sensor.ny != null
          ? pointMeters(sensor.nx, sensor.ny, location, imageSize)
          : null,
    };
  }
  return cursorTarget(layout, frame, view, location, sx, sy);
};

/**
 * The plan under the screen point (sx, sy) itself - also over a sensor: the
 * position in meters (inside a calibrated plan) and the heat there. Null
 * when there is neither.
 */
export const cursorTarget = (
  layout: ChartLayout,
  frame: ChartFrame,
  view: View,
  location: SensorHeatmapLocation | null,
  sx: number,
  sy: number,
): Extract<HoverTarget, { kind: 'cursor' }> | null => {
  const { world, xAxis, yAxis } = layout;
  const [wx, wy] = toWorld(view, sx, sy);
  const insidePlan = wx >= 0 && wy >= 0 && wx <= world.width && wy <= world.height;
  const covered = frame.coverage
    ? (heatAt(frame.coverage, xAxis, yAxis, wx, wy, world) ?? 0) > 0
    : true;
  const heat = covered ? heatAt(frame.grid, xAxis, yAxis, wx, wy, world) : null;
  const meters = layout.reference && insidePlan ? pixelToMeters(wx, wy, location) : null;
  return meters || heat != null ? { kind: 'cursor', meters, heat } : null;
};
