/**
 * The heat limitations as separate heat fields: every area of the plan
 * (ProgeoLageplan.heat_limitations) gets its own field from its own sensors
 * only - a hot area doesn't shine into the one beside it; a cut-out shows no
 * heat and its sensors add none. heatAreas tells per area which sensors feed
 * it and which grid cells show it; chartFrame computes the field of each
 * area and puts them together. The hard borders (gridBarriers) stop the heat
 * on the grid itself (heatmapGrid.ts).
 */
import { plotToWorld, worldToPlot } from './heatmapCanvas';
import type { ChartLayout } from './heatmapChart';
import { gridAxis, type BarrierSegment } from './heatmapGrid';
import { segmentDistance, type Point } from './heatLimitations';

export type HeatArea = {
  /** Indices (into layout.sensors) of the sensors whose heat this area shows. */
  sensors: number[];
  /** Per grid cell (gy * size + gx) whether it shows this area's field. */
  cells: Uint8Array;
};

/** A sensor just beside every area (placed on its outline) still belongs to
 * the nearest one within this share of the plan's larger side. */
const SENSOR_TOLERANCE = 0.01;

type Bounds = { left: number; top: number; right: number; bottom: number };

const boundsOf = (polygon: Point[]): Bounds => ({
  left: Math.min(...polygon.map(([x]) => x)),
  right: Math.max(...polygon.map(([x]) => x)),
  top: Math.min(...polygon.map(([, y]) => y)),
  bottom: Math.max(...polygon.map(([, y]) => y)),
});

const near = (bounds: Bounds, [x, y]: Point, distance: number) =>
  x >= bounds.left - distance &&
  x <= bounds.right + distance &&
  y >= bounds.top - distance &&
  y <= bounds.bottom + distance;

/** Whether the point lies inside the polygon (even-odd ray casting). */
export const insidePolygon = (polygon: Point[], [x, y]: Point) => {
  let inside = false;
  for (let index = 0, previous = polygon.length - 1; index < polygon.length; previous = index, index += 1) {
    const [xi, yi] = polygon[index];
    const [xj, yj] = polygon[previous];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
};

/** Distance of the point to the polygon's outline. */
export const outlineDistance = (polygon: Point[], point: Point) => {
  let best = Number.POSITIVE_INFINITY;
  polygon.forEach((start, index) => {
    best = Math.min(best, segmentDistance(start, polygon[(index + 1) % polygon.length], point));
  });
  return best;
};

/** Where a sensor's heat sits: its position, a band line's middle. */
const sensorPoint = (sensor: ChartLayout['sensors'][number]): Point =>
  sensor.wxEnd != null && sensor.wyEnd != null
    ? [(sensor.wx + sensor.wxEnd) / 2, (sensor.wy + sensor.wyEnd) / 2]
    : [sensor.wx, sensor.wy];

/** The whole heat field as one area - when the plan has cut-outs but no areas. */
export const wholeField = (layout: ChartLayout): Point[] => {
  const { left, top, right, bottom } = layout.heatRect;
  return [[left, top], [right, top], [right, bottom], [left, bottom]];
};

/** The polygons of the areas with their bounds, and whether a point is cut out. */
type AreaShapes = {
  polygons: Point[][];
  bounds: Bounds[];
  cutOut: (point: Point) => boolean;
};

/** The areas the point lies in. */
const areasContaining = ({ polygons, bounds }: AreaShapes, point: Point) =>
  polygons.flatMap((polygon, area) => (near(bounds[area], point, 0) && insidePolygon(polygon, point) ? [area] : []));

/** The area whose outline is nearest to the point, within `tolerance` - -1 if none. */
const nearestArea = ({ polygons, bounds }: AreaShapes, point: Point, tolerance: number) => {
  let nearest = -1;
  let nearestDistance = tolerance;
  polygons.forEach((polygon, area) => {
    if (!near(bounds[area], point, tolerance)) {
      return;
    }
    const distance = outlineDistance(polygon, point);
    if (distance <= nearestDistance) {
      nearest = area;
      nearestDistance = distance;
    }
  });
  return nearest;
};

/** Per area the sensors (indices into layout.sensors) whose heat it shows. */
const areaSensors = (layout: ChartLayout, shapes: AreaShapes): number[][] => {
  const tolerance = SENSOR_TOLERANCE * Math.max(layout.world.width, layout.world.height);
  const members: number[][] = shapes.polygons.map(() => []);
  layout.sensors.forEach((sensor, index) => {
    const point = sensorPoint(sensor);
    if (shapes.cutOut(point)) {
      return;
    }
    const inside = areasContaining(shapes, point);
    if (inside.length) {
      inside.forEach((area) => members[area].push(index));
      return;
    }
    const nearest = nearestArea(shapes, point, tolerance);
    if (nearest >= 0) {
      members[nearest].push(index);
    }
  });
  return members;
};

/** One grid cell's diagonal (world units). */
const cellReach = ({ world, xAxis, yAxis }: ChartLayout) => {
  const [x0, y0] = plotToWorld(xAxis[0] ?? 0, yAxis[0] ?? 0, world);
  const [x1, y1] = plotToWorld(xAxis[1] ?? xAxis[0] ?? 0, yAxis[1] ?? yAxis[0] ?? 0, world);
  return Math.hypot(x1 - x0, y1 - y0);
};

/** The areas a cell with its middle at `point` shows: those it lies in, else
 * those within `reach` (the outline runs through it) - none if cut out. */
const cellAreas = (shapes: AreaShapes, point: Point, reach: number) => {
  if (shapes.cutOut(point)) {
    return [];
  }
  const inside = areasContaining(shapes, point);
  if (inside.length) {
    return inside;
  }
  return shapes.polygons.flatMap((polygon, area) =>
    near(shapes.bounds[area], point, reach) && outlineDistance(polygon, point) <= reach ? [area] : [],
  );
};

/** Per area which grid cells (gy * columns + gx) show its field. */
const areaCells = (layout: ChartLayout, shapes: AreaShapes): Uint8Array[] => {
  const { world, xAxis, yAxis } = layout;
  const columns = xAxis.length;
  const reach = cellReach(layout);
  const cells = shapes.polygons.map(() => new Uint8Array(yAxis.length * columns));
  yAxis.forEach((py, gy) => {
    xAxis.forEach((px, gx) => {
      cellAreas(shapes, plotToWorld(px, py, world), reach).forEach((area) => {
        cells[area][gy * columns + gx] = 1;
      });
    });
  });
  return cells;
};

/**
 * The areas of `polygons` (world coordinates, Scene.limits) on the layout's
 * grid. A sensor belongs to every area it lies in, else to the nearest one
 * within SENSOR_TOLERANCE, else to none (it adds no heat). A cell shows the
 * areas its middle lies in; a cell just outside all of them (the outline
 * runs through it) the areas within one cell - so the field reaches the
 * outline the heat is clipped to. Inside a `cutouts` polygon neither: no
 * sensor there adds heat, no cell shows any (the drawing cuts it out, too).
 */
export const heatAreas = (layout: ChartLayout, polygons: Point[][], cutouts: Point[][] = []): HeatArea[] => {
  const cutoutBounds = cutouts.map(boundsOf);
  const shapes: AreaShapes = {
    polygons,
    bounds: polygons.map(boundsOf),
    cutOut: (point) =>
      cutouts.some((polygon, index) => near(cutoutBounds[index], point, 0) && insidePolygon(polygon, point)),
  };
  const members = areaSensors(layout, shapes);
  const cells = areaCells(layout, shapes);
  return polygons.map((_, area) => ({ sensors: members[area], cells: cells[area] }));
};

/**
 * The hard borders (world coordinates, open lines) as segments in the grid's
 * normalized coordinates - the inverse of the layout's plot transform (the
 * grid axis maps linearly onto xAxis / yAxis).
 */
export const gridBarriers = (layout: ChartLayout, lines: Point[][]): BarrierSegment[] => {
  const { axis } = gridAxis(layout.resolution, layout.pad, layout.domain);
  const { xAxis, yAxis, world } = layout;
  if (axis.length < 2 || xAxis[1] === xAxis[0] || yAxis[1] === yAxis[0]) {
    return [];
  }
  const step = axis[1] - axis[0];
  const toGrid = ([wx, wy]: Point): Point => {
    const [px, py] = worldToPlot(wx, wy, world);
    return [
      axis[0] + ((px - xAxis[0]) * step) / (xAxis[1] - xAxis[0]),
      axis[0] + ((py - yAxis[0]) * step) / (yAxis[1] - yAxis[0]),
    ];
  };
  return lines.flatMap((line) => {
    const points = line.map(toGrid);
    return points.slice(1).map((end, index): BarrierSegment => [...points[index], ...end]);
  });
};
