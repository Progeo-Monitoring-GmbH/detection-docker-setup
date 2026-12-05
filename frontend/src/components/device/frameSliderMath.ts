/**
 * The frame slider's (FrameSlider) arithmetic: where moments, alarms and
 * events sit on the track (0..1), their lanes, the frame holding a time and
 * the selection band being dragged.
 */
import type { CSSProperties, ReactNode } from 'react';
import type { AlarmState } from '../ui/kit/StateBadge';

/** Measure events hidden in the slider: `all`, or these classes (kept while `all` is on). */
export type HiddenEvents = { all: boolean; kinds: readonly string[] };

export const NONE_HIDDEN: HiddenEvents = { all: false, kinds: [] };

/** Whether an event of `kind` is hidden. */
export const isEventHidden = (hidden: HiddenEvents, kind: string) => hidden.all || hidden.kinds.includes(kind);

export type TimeSpan = { from: number; to: number };

/** A Verdachtsstelle's period (ms); `to` is now while it is still active. */
export type AlarmSpan = {
  key: string;
  from: number;
  to: number;
  /** Its name - the tooltip's title and the lane's accessible name. */
  label: string;
  /** Its state - the lane's colour (default: neu). */
  state?: AlarmState;
  /** Still running: `to` is now. */
  active?: boolean;
  /** More lines of the tooltip, e.g. its sensors and peak. */
  details?: Array<{ label: string; value: string }>;
};

/** A measure event's period (ms). */
export type EventSpan = {
  key: string;
  from: number;
  to: number;
  /** Its name - the tooltip's title and the lane's accessible name. */
  label: string;
  /** Its class (a key of `EventLanes.kinds`) - the lane's colour. */
  kind: string;
  /** More lines of the tooltip, e.g. its device, sensors and score. */
  details?: Array<{ label: string; value: string }>;
  /** Its id for `EventLanes.onOpen` (Ctrl/⌘ + click) - null: not openable. */
  openId?: number | null;
  /** Its sensors (numbers, as the plan's positions) - pointed out while it is hovered. */
  sensors?: number[];
};

/** The measure events' lanes: their legend's title, their classes (in the
 * legend's order, each with its colour and an optional explanation, shown on
 * hover of its legend entry) and the events. `onOpen`: Ctrl/⌘ + click on an
 * event with an `openId` (e.g. shows it in a modal). */
export type EventLanes = {
  title: string;
  kinds: Array<{ key: string; label: string; color: string; help?: ReactNode }>;
  spans: EventSpan[];
  onOpen?: (openId: number) => void;
  /** The event hovered (or focused) on its lane - null: none any more. */
  onHover?: (span: EventSpan | null) => void;
};

/** The lanes' colours - those of the markers on the plan (SuspicionMarkers.css). */
export const LANE_COLORS: Record<AlarmState, string> = {
  neu: '#dc2626',
  quittiert: '#eb633b',
  geloest: '#8b8383',
};

/** Up to this many Verdachtsstellen each get a lane of their own; more
 * share lanes - one that ended takes the next (staff's one per sensor). */
const MAX_OWN_LANES = 12;

/**
 * The lane (0 = top) of each span ({key, left, right}, 0..1 of the track):
 * by their start, each its own while there are at most MAX_OWN_LANES, else
 * packed - a span goes to the first lane free again before it starts.
 * Returns the lanes by key and their count.
 */
export const alarmLanes = (
  spans: Array<{ key: string; left: number; right: number }>,
) => {
  const sorted = [...spans].sort(
    (a, b) => a.left - b.left || a.right - b.right,
  );
  const lanes = new Map<string, number>();
  if (sorted.length <= MAX_OWN_LANES) {
    sorted.forEach((span, index) => lanes.set(span.key, index));
    return { lanes, count: sorted.length };
  }
  const ends: number[] = [];
  sorted.forEach((span) => {
    const free = ends.findIndex((end) => end < span.left);
    const lane = free >= 0 ? free : ends.length;
    ends[lane] = span.right;
    lanes.set(span.key, lane);
  });
  return { lanes, count: ends.length };
};

/** Where an alarm sits on a slider over `timestamps` ({left, right}, 0..1),
 * cut to the frames; null when it lies outside of them. */
export const alarmPosition = (timestamps: number[], span: AlarmSpan) => {
  const count = timestamps.length;
  if (count < 2) {
    return null;
  }
  const first = timestamps[0] * 1000;
  const last = timestamps[count - 1] * 1000;
  if (span.to < first || span.from > last) {
    return null;
  }
  const at = (ms: number) =>
    framePosition(timestamps, Math.min(Math.max(ms, first), last));
  return { left: at(span.from), right: at(span.to) };
};

/** The frame that holds `ms`: the last one starting at or before it, if it
 * still covers it (one step: the frames' smallest spacing) - after a gap
 * without data the next one. */
export const frameAt = (timestamps: number[], ms: number) => {
  const seconds = ms / 1000;
  const next = timestamps.findIndex((start) => start >= seconds);
  if (next === 0) {
    return 0;
  }
  const previous = (next < 0 ? timestamps.length : next) - 1;
  if (previous < 0) {
    return 0;
  }
  const step = timestamps.reduce(
    (smallest, start, index) =>
      index > 0 ? Math.min(smallest, start - timestamps[index - 1]) : smallest,
    Number.POSITIVE_INFINITY,
  );
  return seconds - timestamps[previous] < step || next < 0 ? previous : next;
};

/** The frame to show for a time of interest (ms, e.g. a notification's
 * event): the one holding it (frameAt) - null without a time, without frames
 * or when the frames don't reach back to it. A time after the newest frame
 * gets the newest. */
export const focusFrameIndex = (
  timestamps: number[],
  ms: number | null | undefined,
) => {
  if (
    ms == null ||
    !Number.isFinite(ms) ||
    timestamps.length === 0 ||
    ms < timestamps[0] * 1000
  ) {
    return null;
  }
  return frameAt(timestamps, ms);
};

/**
 * Where a moment sits on a slider over the frames `timestamps` (0..1): frames
 * without data are left out, so the positions are not evenly spaced in time
 * - a mark between two frames is placed between their positions.
 */
export const framePosition = (timestamps: number[], ms: number) => {
  const count = timestamps.length;
  if (count < 2) {
    return 0;
  }
  const seconds = ms / 1000;
  if (seconds <= timestamps[0]) {
    return seconds === timestamps[0] ? 0 : Number.NaN;
  }
  if (seconds >= timestamps[count - 1]) {
    return seconds === timestamps[count - 1] ? 1 : Number.NaN;
  }
  let low = 0;
  let high = count - 1;
  while (high - low > 1) {
    const middle = (low + high) >> 1;
    if (timestamps[middle] <= seconds) {
      low = middle;
    } else {
      high = middle;
    }
  }
  const part =
    (seconds - timestamps[low]) / (timestamps[high] - timestamps[low]);
  return (low + part) / (count - 1);
};

/** Narrowest mark (px): an alarm within one frame stays visible. */
const MIN_ALARM_WIDTH = 4;
/** A lane's bar (px) - thinner with many lanes. */
export const laneHeight = (count: number) =>
  count > 8 ? 4 : count > 4 ? 6 : 8;

/** The lane's tooltip above its mark's centre (0..1 of the track) - kept inside the slider at the edges. */
export const tooltipPlace = (center: number): CSSProperties => ({
  // In the thumb's travel (FrameSlider.css: --thumb, --thumb-half).
  left: `calc(var(--thumb-half) + (100% - var(--thumb)) * ${center})`,
  transform:
    center < 0.15
      ? 'translateX(-8px)'
      : center > 0.85
        ? 'translateX(calc(-100% + 8px))'
        : 'translateX(-50%)',
});

/** A mark's place on the track: from its left end, at least MIN_ALARM_WIDTH wide. */
export const markStyle = (at: { left: number; right: number }) => ({
  left: `${at.left * 100}%`,
  width: `max(${(at.right - at.left) * 100}%, ${MIN_ALARM_WIDTH}px)`,
});

/** A band's place on the track (left and width, 0..1 as %). */
export const bandStyle = (at: { left: number; right: number }) => ({
  left: `${at.left * 100}%`,
  width: `${(at.right - at.left) * 100}%`,
});

/** A selection band dragged on the strip: moved, resized at one edge, or drawn new. */
export type SelectionDrag = {
  mode: 'move' | 'start' | 'end' | 'create';
  /** The pointer's start (px) and the band's (0..1) when the drag began. */
  startX: number;
  left: number;
  right: number;
};

/**
 * The band (0..1 of the strip) after dragging it by `delta` (0..1): moved
 * whole and kept inside, or one edge moved - never closer than `minWidth`
 * to the other. 'create' spans from where it started to the pointer.
 */
export const draggedSelection = (
  drag: Pick<SelectionDrag, 'mode' | 'left' | 'right'>,
  delta: number,
  minWidth: number,
): { left: number; right: number } => {
  const clamp = (value: number) => Math.min(Math.max(value, 0), 1);
  if (drag.mode === 'move') {
    const shift = Math.min(Math.max(delta, -drag.left), 1 - drag.right);
    return { left: drag.left + shift, right: drag.right + shift };
  }
  if (drag.mode === 'start') {
    return {
      left: Math.min(clamp(drag.left + delta), drag.right - minWidth),
      right: drag.right,
    };
  }
  if (drag.mode === 'end') {
    return {
      left: drag.left,
      right: Math.max(clamp(drag.right + delta), drag.left + minWidth),
    };
  }
  const end = clamp(drag.left + delta);
  return { left: Math.min(drag.left, end), right: Math.max(drag.left, end) };
};

/** The spans on a slider over `timestamps` with their place (alarmPosition),
 * those outside the frames left out. */
const placed = <T extends { from: number; to: number }>(timestamps: number[], spans: readonly T[]) =>
  spans.flatMap((span) => {
    const at = alarmPosition(timestamps, { key: '', label: '', ...span });
    return at ? [{ span, at }] : [];
  });

/**
 * What the slider marks on its track: the alarms' and the events' lanes
 * (their places, lanes and the classes shown), the spans offline and the
 * range shown elsewhere.
 */
export const sliderMarks = ({
  timestamps,
  alarms = [],
  events = null,
  hiddenEvents = NONE_HIDDEN,
  offlineSpans = [],
  visibleRange = null,
}: {
  timestamps: number[];
  alarms?: AlarmSpan[];
  events?: EventLanes | null;
  /** Events left out of the lanes (all, or classes) - the legend still lists their classes. */
  hiddenEvents?: HiddenEvents;
  offlineSpans?: readonly TimeSpan[];
  visibleRange?: TimeSpan | null;
}) => {
  const marks = placed(timestamps, alarms).map(({ span, at }) => ({ alarm: span, at }));
  const allEventMarks = placed(timestamps, events?.spans ?? []).map(({ span, at }) => ({ event: span, at }));
  const eventMarks = allEventMarks.filter(({ event }) => !isEventHidden(hiddenEvents, event.kind));
  const kinds = events?.kinds ?? [];
  return {
    marks,
    alarmLanes: alarmLanes(marks.map(({ alarm, at }) => ({ key: alarm.key, ...at }))),
    // The states shown - in the legend.
    states: (['neu', 'quittiert', 'geloest'] as const).filter((state) =>
      marks.some(({ alarm }) => (alarm.state ?? 'neu') === state),
    ),
    eventMarks,
    eventLanes: alarmLanes(eventMarks.map(({ event, at }) => ({ key: event.key, ...at }))),
    eventColors: new Map(kinds.map((kind) => [kind.key, kind.color])),
    eventKinds: kinds.filter((kind) => allEventMarks.some(({ event }) => event.kind === kind.key)),
    offlineAt: placed(timestamps, offlineSpans).map(({ span, at }) => ({ key: `${span.from}-${span.to}`, at })),
    visibleAt: visibleRange ? alarmPosition(timestamps, { key: 'visible', label: '', ...visibleRange }) : null,
  };
};
