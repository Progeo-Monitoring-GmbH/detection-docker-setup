/**
 * Drawing of HeatLimitationStage's canvas: the plan, dimmed outside its
 * areas and inside its cut-outs, the proposed areas and the sensors.
 */
import { useLayoutEffect, useMemo, type RefObject } from 'react';
import { canvasFont } from '../../styles/fonts';
import { plotTheme } from '../../styles/plotTheme';
import { normalizedToImage } from '../ui/ImageCanvasStage';
import { toScreen, type View, type WorldSize } from './heatmapCanvas';
import { sizedContext } from './heatmapScene';
import { centroid, cutoutPolygons, limitPolygons, toWorldPoint, type Point } from './heatLimitations';
import type { HeatLimitation, SensorHeatmapLageplanData } from './sensorHeatmapTypes';

/** The plan outside every area and inside the cut-outs: dimmed - the heat
 * field is cut off there. */
const OUTSIDE_SHADE = 'rgba(33, 37, 41, 0.35)';
const SENSOR_COLOR = plotTheme.brandOrange;
const PROPOSAL_COLOR = plotTheme.brandBlue;

type Segment = { start: Point; end: Point | null };

const finite = (value: unknown) => (value == null || value === '' ? NaN : Number(value));

/** The measure points in world coordinates (image pixels), placed by the
 * plan's point alignment like everywhere else - dm bands as lines. */
const sensorSegments = (
  points: Array<Record<string, unknown>>,
  plan: SensorHeatmapLageplanData,
  world: WorldSize,
): Segment[] => {
  const alignment = {
    offsetX: plan.offset_x ?? 0,
    offsetY: plan.offset_y ?? 0,
    scaleX: plan.scale_x ?? 1,
    scaleY: plan.scale_y ?? 1,
    flipY: plan.flip_y ?? true,
  };
  const place = (nx: number, ny: number) => normalizedToImage([nx, ny], alignment, world.width, world.height);
  return points.flatMap((point) => {
    const [nx, ny, ex, ey] = [point.nx, point.ny, point.nx_end, point.ny_end].map(finite);
    if (!Number.isFinite(nx) || !Number.isFinite(ny)) {
      return [];
    }
    return [{ start: place(nx, ny), end: Number.isFinite(ex) && Number.isFinite(ey) ? place(ex, ey) : null }];
  });
};

/** Adds the closed polygon (world coordinates) to the current path, on screen. */
const tracePolygon = (ctx: CanvasRenderingContext2D, view: View, polygon: Point[]) => {
  polygon.forEach(([wx, wy], index) => {
    const [sx, sy] = toScreen(view, wx, wy);
    if (index === 0) {
      ctx.moveTo(sx, sy);
    } else {
      ctx.lineTo(sx, sy);
    }
  });
  ctx.closePath();
};

type StageFrame = {
  ctx: CanvasRenderingContext2D;
  view: View;
  image: HTMLImageElement;
  world: WorldSize;
};

const drawPlan = ({ ctx, view, image, world }: StageFrame) => {
  ctx.save();
  ctx.translate(view.tx, view.ty);
  ctx.scale(view.scale, view.scale);
  ctx.drawImage(image, 0, 0, world.width, world.height);
  ctx.restore();
};

/** Outside the areas the plan is dimmed: shade it all, then draw the plan
 * again clipped to the areas (nonzero - overlapping areas add up). */
const shadeOutside = (frame: StageFrame, polygons: Point[][]) => {
  if (!polygons.length) {
    return;
  }
  const { ctx, view, world } = frame;
  const [x0, y0] = toScreen(view, 0, 0);
  const [x1, y1] = toScreen(view, world.width, world.height);
  ctx.fillStyle = OUTSIDE_SHADE;
  ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
  ctx.save();
  ctx.beginPath();
  polygons.forEach((polygon) => tracePolygon(ctx, view, polygon));
  ctx.clip('nonzero');
  drawPlan(frame);
  ctx.restore();
};

/** The cut-outs: dimmed, too. */
const shadeCutouts = ({ ctx, view }: StageFrame, cutouts: Point[][]) => {
  if (!cutouts.length) {
    return;
  }
  ctx.save();
  ctx.fillStyle = OUTSIDE_SHADE;
  cutouts.forEach((polygon) => {
    ctx.beginPath();
    tracePolygon(ctx, view, polygon);
    ctx.fill();
  });
  ctx.restore();
};

/** Proposed areas: outlined (dashed) with their name. */
const drawOutlined = (
  { ctx, view, world }: StageFrame,
  outlined: Array<Pick<HeatLimitation, 'name' | 'points'>>,
) => {
  ctx.save();
  ctx.strokeStyle = PROPOSAL_COLOR;
  ctx.fillStyle = PROPOSAL_COLOR;
  ctx.lineWidth = 2;
  ctx.setLineDash([7, 4]);
  ctx.font = canvasFont(600, 12);
  ctx.textAlign = 'center';
  outlined.forEach(({ name, points }) => {
    ctx.beginPath();
    tracePolygon(ctx, view, points.map((point) => toWorldPoint(point, world)));
    ctx.stroke();
    const [cx, cy] = toScreen(view, ...toWorldPoint(centroid(points), world));
    ctx.fillText(name, cx, cy);
  });
  ctx.restore();
};

/** The sensors - where the heat comes from. */
const drawSensors = ({ ctx, view }: StageFrame, sensors: Segment[]) => {
  ctx.strokeStyle = SENSOR_COLOR;
  ctx.fillStyle = SENSOR_COLOR;
  ctx.lineWidth = 3;
  ctx.lineCap = 'round';
  sensors.forEach(({ start, end }) => {
    const [sx, sy] = toScreen(view, ...start);
    ctx.beginPath();
    if (end) {
      const [ex, ey] = toScreen(view, ...end);
      ctx.moveTo(sx, sy);
      ctx.lineTo(ex, ey);
      ctx.stroke();
    } else {
      ctx.arc(sx, sy, 4, 0, Math.PI * 2);
      ctx.fill();
    }
  });
};

const drawStage = (
  ctx: CanvasRenderingContext2D,
  size: { width: number; height: number; dpr: number },
  view: View,
  image: HTMLImageElement,
  world: WorldSize,
  areas: Array<Pick<HeatLimitation, 'points' | 'kind'>>,
  sensors: Segment[],
  /** Proposed areas: outlined (dashed) with their name. */
  outlined: Array<Pick<HeatLimitation, 'name' | 'points'>> = [],
) => {
  ctx.setTransform(size.dpr, 0, 0, size.dpr, 0, 0);
  ctx.clearRect(0, 0, size.width, size.height);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, size.width, size.height);

  const frame = { ctx, view, image, world };
  drawPlan(frame);
  shadeOutside(frame, limitPolygons(areas as HeatLimitation[], world));
  shadeCutouts(frame, cutoutPolygons(areas as HeatLimitation[], world));
  drawOutlined(frame, outlined);
  drawSensors(frame, sensors);
};

/** Draws the stage on the canvas (sized to width x height CSS pixels)
 * whenever what it shows changes - once the plan and its view are there:
 * the proposed areas while there are some (outlined), else the editor's. */
export const useStageCanvas = (
  canvasRef: RefObject<HTMLCanvasElement | null>,
  {
    image,
    world,
    view,
    width,
    height,
    plan,
    points,
    shownAreas,
    proposed,
  }: {
    image: HTMLImageElement | null;
    world: WorldSize | null;
    view: View | null;
    width: number;
    height: number;
    plan: SensorHeatmapLageplanData;
    /** The plan's measure points (sensorSegments). */
    points: Array<Record<string, unknown>>;
    /** The editor's areas as the heat field is clipped right now. */
    shownAreas: Array<Pick<HeatLimitation, 'points' | 'kind'>>;
    proposed: Array<Pick<HeatLimitation, 'name' | 'points'>> | undefined;
  },
) => {
  const sensors = useMemo(() => (world ? sensorSegments(points, plan, world) : []), [points, plan, world]);
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !image || !world || !view || width <= 0) {
      return;
    }
    const dpr = window.devicePixelRatio || 1;
    const ctx = sizedContext(canvas, width, height, dpr);
    if (ctx) {
      drawStage(
        ctx,
        { width, height, dpr },
        view,
        image,
        world,
        // The proposals are areas (their kind says how they were found).
        proposed ? proposed.map(({ name, points: shape }) => ({ name, points: shape })) : shownAreas,
        sensors,
        proposed,
      );
    }
  }, [canvasRef, image, world, view, width, height, shownAreas, sensors, proposed]);
};
