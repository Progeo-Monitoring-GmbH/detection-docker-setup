/** The pure parts of the class pie (MeasureEventsPie): its slices and which one a click hit. */
import {
  EVENT_CLASSES,
  type EventClass,
  type MeasureEventSummary,
} from './measureEvents';

type PieSlice = { cls: EventClass; count: number };

/** The slices: the classes with events, in the fixed class order (never by size). */
export const pieSlices = (summary: MeasureEventSummary | null): PieSlice[] =>
  EVENT_CLASSES.map((cls) => ({
    cls,
    count: summary?.by_class[cls] ?? 0,
  })).filter((slice) => slice.count > 0);

type ClickedPoint = { customdata?: unknown; pointNumber?: number };

/**
 * The class of the clicked slice (Plotly's click event points): its
 * customdata, else the slice at its index - null: no known class.
 */
export const clickedClass = (
  points: readonly unknown[] | undefined,
  slices: PieSlice[],
): EventClass | null => {
  const point = points?.[0] as ClickedPoint | undefined;
  const cls = (point?.customdata ?? slices[point?.pointNumber ?? -1]?.cls) as
    EventClass | undefined;
  return cls && EVENT_CLASSES.includes(cls) ? cls : null;
};
