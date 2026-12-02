import type {
  MeasureEventPlan,
  MeasureEventPlanPoint,
  MeasureEventSensorSeries,
} from './measureEvents';

/** Room around the points, as a share of the larger side. */
export const PAD = 0.06;
/** The scale bar: about this share of the map's width, in a round length. */
const BAR_SHARE = 0.25;
const BAR_STEPS = [1, 2, 5];

export type MinimapView = {
  x: number;
  y: number;
  width: number;
  height: number;
  /** The larger side without the room around - the unit of the radii. */
  span: number;
};

/** The view box around every point and band end, the same scale both ways (the SVG keeps its aspect). */
export const minimapView = (points: MeasureEventPlanPoint[]): MinimapView => {
  const xs = points.flatMap((p) => (p.x_end == null ? [p.x] : [p.x, p.x_end]));
  const ys = points.flatMap((p) => (p.y_end == null ? [p.y] : [p.y, p.y_end]));
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  const width = Math.max(...xs) - minX;
  const height = Math.max(...ys) - minY;
  // A single point (or a row): a square around it, never a box of no size.
  const span = Math.max(width, height) || 1;
  const pad = span * PAD;
  return {
    x: minX - pad - (span - width) * (width ? 0 : 0.5),
    y: minY - pad - (span - height) * (height ? 0 : 0.5),
    width: (width || span) + 2 * pad,
    height: (height || span) + 2 * pad,
    span,
  };
};

/** A round length (1, 2, 5 x 10^n m) of about BAR_SHARE of `widthMeters`. */
export const scaleBarMeters = (widthMeters: number) => {
  const target = widthMeters * BAR_SHARE;
  if (!(target > 0)) {
    return null;
  }
  const power = 10 ** Math.floor(Math.log10(target));
  const step = [...BAR_STEPS].reverse().find((s) => s * power <= target) ?? 1;
  return step * power;
};

/**
 * The scale bar of a calibrated plan: its length in metres (null: none) and
 * in plan units (0: nothing to draw).
 */
export const minimapScale = (plan: MeasureEventPlan, viewWidth: number) => {
  const perPixel = plan.meters_per_pixel;
  const meters = plan.scaled && perPixel ? viewWidth * perPixel : null;
  const bar = meters == null ? null : scaleBarMeters(meters);
  const units = bar == null || !perPixel ? 0 : bar / perPixel;
  return { bar, units };
};

/** How a point shows: an event sensor as founder (filled) or recruit (ring), else grey. */
export type MinimapKind = 'founder' | 'recruit' | 'other';

export const minimapKind = (
  inEvent: boolean,
  role: MeasureEventSensorSeries['role'] | undefined,
): MinimapKind => {
  if (!inEvent) {
    return 'other';
  }
  return role === 'recruit' ? 'recruit' : 'founder';
};

/** Grey below, the event on top, the picked ones last. */
export const drawOrder = (
  points: MeasureEventPlanPoint[],
  inEvent: (order: number) => boolean,
  selected: number[],
) =>
  [...points].sort(
    (a, b) =>
      Number(inEvent(a.sensor_order)) - Number(inEvent(b.sensor_order)) ||
      Number(selected.includes(a.sensor_order)) -
        Number(selected.includes(b.sensor_order)),
  );

/** The event's sensors without a measure point on the plan. */
export const offPlanCount = (
  sensors: MeasureEventSensorSeries[],
  points: MeasureEventPlanPoint[],
) =>
  sensors.length -
  sensors.filter((sensor) =>
    points.some((point) => point.sensor_order === sensor.sensor_order),
  ).length;
