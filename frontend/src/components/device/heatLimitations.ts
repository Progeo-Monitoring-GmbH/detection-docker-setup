/**
 * Geometry of the heat limitations (ProgeoLageplan.heat_limitations): areas
 * of the Lageplan the heat field of SensorHeatmap2D is limited to, each a
 * field of its own from its own sensors (heatAreas.ts). Stored
 * normalized to the plan image (0..1, y downwards); drawn in world
 * coordinates (image pixels, see heatmapChart.ts).
 */
import type { TFunction } from 'i18next';
import { toScreen, type View, type WorldSize } from './heatmapCanvas';
import type { HeatLimitation, HeatLimitationKind } from './sensorHeatmapTypes';

export type Point = [number, number];

/** The fewest points of an area (as the backend requires). */
const MIN_AREA_POINTS = 3;
/** The fewest points of a hard border (an open line). */
const MIN_BARRIER_POINTS = 2;

/** The kind of a stored limitation - without one an area. */
export const kindOf = (area: Pick<HeatLimitation, 'kind'>): HeatLimitationKind => area.kind ?? 'area';

/** The fewest points of a limitation of `kind`. */
export const minPoints = (kind: HeatLimitationKind) => (kind === 'barrier' ? MIN_BARRIER_POINTS : MIN_AREA_POINTS);

/** Whether the limitation has enough points to count. */
export const isComplete = (area: Pick<HeatLimitation, 'kind' | 'points'>) =>
  Array.isArray(area.points) && area.points.length >= minPoints(kindOf(area));

/** Twice the signed area (shoelace) - positive for clockwise on screen (y down). */
export const signedArea = (points: Point[]) =>
  points.reduce((sum, [x, y], index) => {
    const [nx, ny] = points[(index + 1) % points.length];
    return sum + (x * ny - nx * y);
  }, 0);

/** The points in one orientation, so overlapping areas add up under the
 * nonzero rule instead of cutting holes into each other. */
export const oriented = (points: Point[]): Point[] =>
  signedArea(points) < 0 ? [...points].reverse() : points;

const clamp01 = (value: number) => Math.max(0, Math.min(1, value));

/** Normalized plan position -> world coordinates. */
export const toWorldPoint = ([x, y]: Point, world: WorldSize): Point => [x * world.width, y * world.height];

/** World coordinates -> normalized plan position, kept on the plan. */
export const toPlanPoint = ([wx, wy]: Point, world: WorldSize): Point => [
  clamp01(wx / world.width),
  clamp01(wy / world.height),
];

/** The limitations of `kind` with enough points, in world coordinates. */
const shapesOf = (areas: HeatLimitation[] | null | undefined, world: WorldSize, kind: HeatLimitationKind) =>
  (areas ?? [])
    .filter((area) => kindOf(area) === kind && isComplete(area))
    .map((area) => area.points.map((point) => toWorldPoint(point, world)));

/** The clip polygons of a plan's areas, in world coordinates (Scene.limits). */
export const limitPolygons = (areas: HeatLimitation[] | null | undefined, world: WorldSize) =>
  shapesOf(areas, world, 'area').map(oriented);

/** The cut-outs of a plan (no heat in them), in world coordinates (Scene.cutouts). */
export const cutoutPolygons = (areas: HeatLimitation[] | null | undefined, world: WorldSize) =>
  shapesOf(areas, world, 'cutout').map(oriented);

/** The hard borders of a plan (open lines the heat doesn't cross), in world coordinates. */
export const barrierLines = (areas: HeatLimitation[] | null | undefined, world: WorldSize) =>
  shapesOf(areas, world, 'barrier');

/** The i18n key of a limitation's numbered label ("Area 2", "Cut-out 1", "Border 3"). */
const NUMBERED_KEY: Record<HeatLimitationKind, string> = {
  area: 'heat_limit_numbered',
  cutout: 'heat_limit_numbered_cutout',
  barrier: 'heat_limit_numbered_barrier',
};

/** The limitation's name, else its kind with its number among those of its kind. */
export const limitationLabel = (
  areas: HeatLimitation[],
  area: HeatLimitation,
  t: TFunction,
) => {
  if (area.name) {
    return area.name;
  }
  const kind = kindOf(area);
  const number = areas.filter((other) => kindOf(other) === kind).indexOf(area) + 1;
  return t(NUMBERED_KEY[kind], { number });
};

/** The middle of an area's points (where its name is drawn). */
export const centroid = (points: Point[]): Point => [
  points.reduce((sum, [x]) => sum + x, 0) / points.length,
  points.reduce((sum, [, y]) => sum + y, 0) / points.length,
];

/** Distance of `point` to the segment a -> b. */
export const segmentDistance = ([ax, ay]: Point, [bx, by]: Point, [px, py]: Point) => {
  const dx = bx - ax;
  const dy = by - ay;
  const length = dx * dx + dy * dy;
  const t = length > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / length)) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
};

/** Index of the edge (i -> i + 1) closest to `point`, where a new point is
 * inserted after i - and its distance. An open line (`closed` false) has no
 * edge from its last point back to its first. */
export const nearestEdge = (points: Point[], point: Point, closed = true) => {
  let best = { index: -1, distance: Number.POSITIVE_INFINITY };
  points.forEach((start, index) => {
    if (!closed && index === points.length - 1) {
      return;
    }
    const distance = segmentDistance(start, points[(index + 1) % points.length], point);
    if (distance < best.distance) {
      best = { index, distance };
    }
  });
  return best;
};

/** Indices of the (normalized) points shown inside the screen rectangle
 * [x0, y0, x1, y1] - its corners in any order. */
export const pointsInScreenRect = (
  points: Point[],
  [x0, y0, x1, y1]: [number, number, number, number],
  view: View,
  world: WorldSize,
) => {
  const [left, right] = [Math.min(x0, x1), Math.max(x0, x1)];
  const [top, bottom] = [Math.min(y0, y1), Math.max(y0, y1)];
  return points.flatMap((point, index) => {
    const [sx, sy] = toScreen(view, ...toWorldPoint(point, world));
    return sx >= left && sx <= right && sy >= top && sy <= bottom ? [index] : [];
  });
};
