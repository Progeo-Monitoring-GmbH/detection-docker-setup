/**
 * The model of LageplanZoneOverlay: its points, how they are grouped into
 * lines / segments, coloured and placed on the plan (pure helpers).
 */
import { alarmHeatColor } from '../../main/alarmUtils';
import { alignmentBaseScale } from '../ui/ImageCanvasStage';
import { DISABLED_SENSOR_FILL } from './disabledSensors';

export type LageplanZonePoint = {
  pos: number;
  /** Normalized position on the plan image (0..1, y downwards). */
  x: number;
  y: number;
  /** Sensor or zone name (ProgeoMeasurePoint.name). */
  name: string | null;
  /** Joins points into one line/segment; defaults to `name`. */
  group?: string | null;
  /** Label of that line/segment; defaults to `name`. */
  groupLabel?: string | null;
  value: number | null;
  threshold: number | null;
  /** Switched off: gray, never over its threshold (disabledSensors.ts). */
  disabled?: boolean;
  /** Position in meters; null while the plan isn't calibrated. */
  meters?: [number, number] | null;
  /** smartex® dm: the end of the sensor's band line (normalized like x/y) -
   * the sensor is drawn as that line from x/y. */
  end?: [number, number] | null;
  /** segments: the sensor's measuring field (smartex® mx-va, mxFields.ts) -
   * fractions of the plan image (y down), not moved by the alignment. Its
   * segment is drawn as this outline instead of the area around its sensors. */
  shape?: Array<[number, number]> | null;
};

/** The Lageplan's alignment of its measure points (set in the Lageplan
 * wizard, ImageCanvasStage): offsets in wizard canvas pixels, scales, flip. */
export type PlanPointAlignment = {
  offset_x?: number | null;
  offset_y?: number | null;
  scale_x?: number | null;
  scale_y?: number | null;
  flip_y?: boolean | null;
};

/**
 * - lines: the points of a group, in sensor order, joined by a line (one
 *   physical run of sensors) - smartex® dm.
 * - segments: one filled area per group around its sensors - smartex® mx-va,
 *   mx-al; a group whose points carry a `shape` (an mx-va measuring field
 *   read from the plan PDF) is drawn as that outline.
 * - points: every sensor a dot with its name - smartex® vt.
 */
export type LageplanOverlayMode = 'lines' | 'segments' | 'points';

export type ZoneGroup = {
  key: string;
  label: string | null;
  points: LageplanZonePoint[];
  isOver: boolean;
  /** Highest current value of the group's sensors, with its threshold. */
  color: string;
};

export type Hover = {
  cursorX: number;
  cursorY: number;
  width: number;
  height: number;
} & (
  | { kind: 'point'; point: LageplanZonePoint }
  | { kind: 'zone'; group: ZoneGroup }
);

/** What a hover shows: one sensor or a line's / segment's group. */
export type HoverTarget = { point: LageplanZonePoint } | { group: ZoneGroup };

/** The hover of `target` at the cursor, relative to the overlay (`rect`). */
export const hoverIn = (
  cursor: { clientX: number; clientY: number },
  rect: DOMRect,
  target: HoverTarget,
): Hover => {
  const position = {
    cursorX: cursor.clientX - rect.left,
    cursorY: cursor.clientY - rect.top,
    width: rect.width,
    height: rect.height,
  };
  return 'point' in target
    ? { ...position, kind: 'point', point: target.point }
    : { ...position, kind: 'zone', group: target.group };
};

/** Marker outline of a sensor (or segment) reading above its threshold - as on the heatmap. */
export const OVER_THRESHOLD_COLOR = '#dc2626';

/**
 * Normalized point -> fraction of the plan image (y downwards), as the
 * alignment wizard draws it: offset (canvas pixels at alignmentBaseScale)
 * plus the coordinate scaled, y mirrored with flip_y. Offsets need the
 * image size; without it they are left out.
 */
export const alignedFraction = (
  [x, y]: [number, number],
  alignment: PlanPointAlignment | null | undefined,
  imageSize: [number, number] | null,
): [number, number] => {
  const scaleX = alignment?.scale_x || 1;
  const scaleY = alignment?.scale_y || 1;
  const base = imageSize ? alignmentBaseScale(imageSize[0], imageSize[1]) : 0;
  const offsetX =
    imageSize && base ? (alignment?.offset_x ?? 0) / (imageSize[0] * base) : 0;
  const offsetY =
    imageSize && base ? (alignment?.offset_y ?? 0) / (imageSize[1] * base) : 0;
  return [
    offsetX + x * scaleX,
    offsetY + (alignment?.flip_y ? 1 - y : y) * scaleY,
  ];
};

/**
 * Plan coordinates (image pixels; a square while the image size is unknown)
 * of fractions of the plan image, of aligned positions and of points.
 */
export const planProjection = (
  viewWidth: number,
  viewHeight: number,
  alignment: PlanPointAlignment | null | undefined,
  imageSize: [number, number] | null,
) => {
  const fractionToView = ([fx, fy]: [number, number]): [number, number] => [
    fx * viewWidth,
    fy * viewHeight,
  ];
  const alignedToView = (position: [number, number]) =>
    fractionToView(alignedFraction(position, alignment, imageSize));
  return {
    fractionToView,
    alignedToView,
    toView: (point: LageplanZonePoint) => alignedToView([point.x, point.y]),
    endToView: (point: LageplanZonePoint) => (point.end ? alignedToView(point.end) : null),
  };
};

/** A group drawn as one sensor's band line. */
export const isBand = (group: ZoneGroup, mode: LageplanOverlayMode) =>
  mode === 'lines' && group.points.length === 1 && group.points[0].end != null;

/** A hovered sensor's name in its tooltip - zone names are the zone's, so
 * only the points view and dm bands name sensors. */
export const sensorTooltipName = (point: LageplanZonePoint, mode: LageplanOverlayMode) => {
  if (mode === 'points') {
    return point.name;
  }
  return point.end ? point.groupLabel || `dm ${point.pos}` : null;
};

/**
 * Points sharing a group key (`group`, else `name`) form one line/segment, in
 * sensor order; points without one stand alone (drawn first). The points
 * view keeps every sensor on its own.
 */
export const groupPoints = (
  points: LageplanZonePoint[],
  mode: LageplanOverlayMode,
): ZoneGroup[] => {
  const groups: ZoneGroup[] = [];
  const byKey = new Map<string, LageplanZonePoint[]>();
  const single = (point: LageplanZonePoint) =>
    groups.push(
      makeGroup(`single-${point.pos}`, mode === 'points' ? null : point.name, [
        point,
      ]),
    );

  points.forEach((point) => {
    const key = point.group !== undefined ? point.group : point.name;
    if (!key || mode === 'points') {
      single(point);
      return;
    }
    const list = byKey.get(key) ?? [];
    list.push(point);
    byKey.set(key, list);
  });

  byKey.forEach((list, key) => {
    const sorted = [...list].sort((a, b) => a.pos - b.pos);
    const label =
      sorted[0].groupLabel !== undefined
        ? sorted[0].groupLabel
        : sorted[0].name;
    groups.push(makeGroup(key, label ?? null, sorted));
  });
  return groups;
};

/** A group's colour comes from its highest enabled point - gray only when all are disabled. */
const makeGroup = (
  key: string,
  label: string | null,
  points: LageplanZonePoint[],
): ZoneGroup => {
  const enabled = points.filter((point) => !point.disabled);
  const highest = highestPoint(enabled);
  return {
    key,
    label,
    points,
    isOver: points.some(isOverThreshold),
    color: highest ? pointColor(highest) : pointColor(enabled[0] ?? points[0]),
  };
};

export const highestPoint = (points: LageplanZonePoint[]) =>
  points.reduce<LageplanZonePoint | null>(
    (best, point) =>
      point.value != null && (best?.value == null || point.value > best.value)
        ? point
        : best,
    null,
  );

/** The heatmap's colour of a sensor's current value - gray when disabled. */
export const pointColor = (point: LageplanZonePoint) =>
  point.disabled
    ? DISABLED_SENSOR_FILL
    : alarmHeatColor({
        threshold: point.threshold,
        max_value: point.value ?? 0,
        max_values: [],
      });

/** Above its threshold - a disabled sensor never is (it raises no alarm). */
export const isOverThreshold = (point: LageplanZonePoint) =>
  !point.disabled &&
  point.value != null &&
  point.threshold != null &&
  point.value > point.threshold;

/** Half the median nearest-neighbour distance (view units), within sane bounds. */
export const segmentPadding = (
  positions: Array<[number, number]>,
  unit: number,
) => {
  const nearest = positions
    .map(([x, y], index) =>
      positions.reduce(
        (best, [ox, oy], otherIndex) =>
          otherIndex === index
            ? best
            : Math.min(best, Math.hypot(x - ox, y - oy)),
        Number.POSITIVE_INFINITY,
      ),
    )
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  const median = nearest.length
    ? nearest[Math.floor(nearest.length / 2)]
    : 0.08 * unit;
  return Math.min(Math.max(median / 2, 0.02 * unit), 0.12 * unit);
};

/** Convex hull (Andrew's monotone chain), counter-clockwise; fewer than 3 points come back as they are. */
export const convexHull = (
  positions: Array<[number, number]>,
): Array<[number, number]> => {
  const sorted = [...positions].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (sorted.length < 3) {
    return sorted;
  }
  const cross = (
    o: [number, number],
    a: [number, number],
    b: [number, number],
  ) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (list: Array<[number, number]>) => {
    const hull: Array<[number, number]> = [];
    list.forEach((point) => {
      while (
        hull.length >= 2 &&
        cross(hull[hull.length - 2], hull[hull.length - 1], point) <= 0
      ) {
        hull.pop();
      }
      hull.push(point);
    });
    hull.pop();
    return hull;
  };
  return [...half(sorted), ...half([...sorted].reverse())];
};
