import {
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { Button } from 'react-bootstrap';
import { PauseFill, PlayFill } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import { formatDuration } from '../../main/alarmUtils';
import { formatDate } from '../../main/dateFormat';
import { TooltipRow } from '../ui/CursorTooltip';
import { announceKey } from '../ui/KeyHints';
import StateBadge, { type AlarmState } from '../ui/kit/StateBadge';
import { childTestId } from '../../testIds';
import TimeAxis from './TimeAxis';
import { frameTimeAt } from './timeTicks';
import { useLatestRef } from '../ui/useLatestRef';
import './FrameSlider.css';

type FrameSliderProps = {
  id: string;
  /** Unix seconds of the frames, oldest first. */
  timestamps: number[];
  index: number;
  onChange: (index: number) => void;
  disabled?: boolean;
  /** The Verdachtsstellen's periods - each a thin lane of its own below the
   * track, coloured by its state; a click on one jumps to its start. */
  alarms?: AlarmSpan[];
  /** The Verdachtsstelle pointed out elsewhere (its key) - its lane is
   * highlighted; hovering a lane reports its key (null when left). */
  highlightedAlarm?: string | null;
  onAlarmHover?: (key: string | null) => void;
  /** Staff: the measure events found - a group of lanes of their own below
   * the Verdachtsstellen, coloured by their class; a click jumps to the
   * start, Ctrl/⌘ + click opens the event (`href`, a new tab). */
  events?: EventLanes | null;
  /** Whether the space bar toggles the animation - off for a second slider on the page. */
  playKey?: boolean;
  /** The time span (ms) shown elsewhere, e.g. a chart's zoomed time axis - a band on the track. */
  visibleRange?: { from: number; to: number } | null;
  /** Controls shown in the slider's top row, e.g. the period it covers. */
  toolbar?: ReactNode;
  /** Controls at the right end of the top row, after the time - e.g. the video export. */
  end?: ReactNode;
  /**
   * A selected time span (ms) - a band in a strip below the track: dragged
   * it moves, its edges resize it, dragging on the empty strip makes a new
   * one. Without `onSelectionChange` there is no strip.
   */
  selection?: TimeSpan | null;
  onSelectionChange?: (selection: TimeSpan) => void;
  /** The selection band's tooltip, e.g. what it is for. */
  selectionLabel?: string;
  /** Spans (ms) without data for long (a device offline over 24 h) - gray
   * behind the track, named in the top row by `offlineLabel`. */
  offlineSpans?: readonly TimeSpan[];
  offlineLabel?: string;
  /** data-testid of the slider; its parts are "<testId>-play", "-input", "-time", "-selection", ... */
  testId?: string;
};

type TimeSpan = { from: number; to: number };
const NO_SPANS: readonly TimeSpan[] = [];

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
  /** Where Ctrl/⌘ + click opens it - null: not openable. */
  href?: string | null;
};

/** The measure events' lanes: their legend's title, their classes (in the
 * legend's order, each with its colour) and the events. */
export type EventLanes = {
  title: string;
  kinds: Array<{ key: string; label: string; color: string }>;
  spans: EventSpan[];
};

/** The lanes' colours - those of the markers on the plan (SuspicionMarkers.css). */
export const LANE_COLORS: Record<AlarmState, string> = {
  neu: '#dc2626',
  quittiert: '#eb633b',
  geloest: '#8b8383',
};

/** Up to this many Verdachtsstellen each get a lane of their own; more
 * share lanes - one that ended takes the next (staff's one per sensor). */
export const MAX_OWN_LANES = 12;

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

/** Narrowest mark (px): an alarm within one frame stays visible. */
const MIN_ALARM_WIDTH = 4;
/** A lane's bar (px) - thinner with many lanes. */
const laneHeight = (count: number) => (count > 8 ? 3 : 4);

/** The lane's tooltip above its mark's centre (0..1 of the track) - kept inside the slider at the edges. */
const tooltipPlace = (center: number): CSSProperties => ({
  left: `calc(0.5rem + (100% - 1rem) * ${center})`,
  transform:
    center < 0.15
      ? 'translateX(-8px)'
      : center > 0.85
        ? 'translateX(calc(-100% + 8px))'
        : 'translateX(-50%)',
});

/** Time per frame while the animation runs. */
export const ANIMATION_FRAME_MS = 200;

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

/** Keys typed into these go to them, not to the animation. */
const typesText = (target: EventTarget | null) => {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  if (
    target.isContentEditable ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement
  ) {
    return true;
  }
  return (
    target instanceof HTMLInputElement &&
    target.type !== 'range' &&
    target.type !== 'checkbox'
  );
};

/** The space bar toggles the animation - unless the user is typing, or a
 * button or link has the focus (space presses it; this one toggles via its
 * click). */
const isPlayToggleKey = (event: KeyboardEvent) =>
  (event.code === 'Space' || event.key === ' ') &&
  !event.repeat &&
  !event.ctrlKey &&
  !event.altKey &&
  !event.metaKey &&
  !typesText(event.target) &&
  !(
    event.target instanceof HTMLButtonElement ||
    event.target instanceof HTMLAnchorElement
  );

/**
 * Animation over `count` frames: `toggle` starts it - from the start again
 * when it is at the end - and stops it; it stops by itself at the last frame
 * and whenever it can't play. The space bar toggles it too.
 */
const useFramePlayback = ({
  count,
  index,
  onChange,
  canPlay,
  playKey,
  rootRef,
}: {
  count: number;
  index: number;
  onChange: (index: number) => void;
  canPlay: boolean;
  playKey: boolean;
  /** The slider - inside a hidden part of the page (a preloaded tab) the
   * space bar is not its. */
  rootRef: RefObject<HTMLElement | null>;
}) => {
  const [playing, setPlaying] = useState(false);
  // Stops with the export (disabled) or when there's nothing to play - while
  // rendering, so it doesn't play on after the export.
  if (playing && !canPlay) {
    setPlaying(false);
  }
  // The interval and the key handler read the latest values.
  const latest = useLatestRef({ playing, index, onChange });

  const toggle = useCallback(() => {
    if (latest.current.playing) {
      setPlaying(false);
      return;
    }
    if (latest.current.index >= count - 1) {
      latest.current.onChange(0); // at the end: play from the start
    }
    setPlaying(true);
  }, [count, latest]);

  useEffect(() => {
    if (!playing) {
      return undefined;
    }
    const timer = window.setInterval(() => {
      const next = latest.current.index + 1;
      if (next >= count) {
        setPlaying(false);
        return;
      }
      latest.current.index = next; // the next tick may come before the re-render
      latest.current.onChange(next);
      if (next === count - 1) {
        setPlaying(false);
      }
    }, ANIMATION_FRAME_MS);
    return () => window.clearInterval(timer);
  }, [playing, count, latest]);

  useEffect(() => {
    if (!canPlay || !playKey) {
      return undefined;
    }
    const onKey = (event: KeyboardEvent) => {
      if (isPlayToggleKey(event) && !rootRef.current?.closest('[hidden]')) {
        event.preventDefault(); // no page scroll
        toggle();
        announceKey('play');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [canPlay, playKey, rootRef, toggle]);

  return { playing, toggle };
};

/** A selection band dragged on the strip: moved, resized at one edge, or drawn new. */
type SelectionDrag = {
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

/**
 * The frame of the heatmap / plan: "3/168: date" above a slider over the
 * frames, evenly spread time labels below it. "Start Animation" (or the space bar)
 * steps through the frames - from the start again when it is at the end -
 * and stops at the last one.
 */
const FrameSlider = ({
  id,
  timestamps,
  index,
  onChange,
  disabled = false,
  alarms = [],
  highlightedAlarm = null,
  onAlarmHover,
  events = null,
  playKey = true,
  visibleRange = null,
  toolbar = null,
  end = null,
  selection = null,
  onSelectionChange,
  selectionLabel,
  offlineSpans = NO_SPANS,
  offlineLabel,
  testId = 'frame-slider',
}: FrameSliderProps) => {
  const { t } = useTranslation();
  const count = timestamps.length;
  const timeAt = useCallback(
    (fraction: number) => frameTimeAt(timestamps, fraction),
    [timestamps],
  );
  const canPlay = count > 1 && !disabled;
  const rootRef = useRef<HTMLDivElement | null>(null);
  const { playing, toggle } = useFramePlayback({
    count,
    index,
    onChange,
    canPlay,
    playKey,
    rootRef,
  });

  const label = playing
    ? t('heatmap_animation_stop')
    : t('heatmap_animation_start');
  const marks = alarms
    .map((alarm) => ({ alarm, at: alarmPosition(timestamps, alarm) }))
    .filter(
      (
        mark,
      ): mark is { alarm: AlarmSpan; at: { left: number; right: number } } =>
        mark.at != null,
    );
  const eventMarks = (events?.spans ?? [])
    .map((event) => ({ event, at: alarmPosition(timestamps, event) }))
    .filter(
      (
        mark,
      ): mark is { event: EventSpan; at: { left: number; right: number } } =>
        mark.at != null,
    );
  const eventColors = new Map(
    (events?.kinds ?? []).map((kind) => [kind.key, kind.color]),
  );
  const eventKinds = (events?.kinds ?? []).filter((kind) =>
    eventMarks.some(({ event }) => event.kind === kind.key),
  );
  const { lanes: eventLanes, count: eventLaneCount } = alarmLanes(
    eventMarks.map(({ event, at }) => ({ key: event.key, ...at })),
  );
  // The event lane under the pointer (or focused) - its tooltip.
  const [hoveredEvent, setHoveredEvent] = useState<string | null>(null);
  const hoveredEventMark =
    eventMarks.find(({ event }) => event.key === hoveredEvent) ?? null;
  const offlineAt = offlineSpans.flatMap((span) => {
    const at = alarmPosition(timestamps, {
      key: 'offline',
      label: '',
      ...span,
    });
    return at ? [{ key: `${span.from}-${span.to}`, at }] : [];
  });
  const visibleAt = visibleRange
    ? alarmPosition(timestamps, { key: 'visible', label: '', ...visibleRange })
    : null;
  // The selection while it is dragged (0..1) - reported when it is let go.
  const stripRef = useRef<HTMLDivElement | null>(null);
  const [selectionDrag, setSelectionDrag] = useState<SelectionDrag | null>(
    null,
  );
  const [draggedAt, setDraggedAt] = useState<{
    left: number;
    right: number;
  } | null>(null);
  const selectionAt =
    draggedAt ??
    (selection
      ? alarmPosition(timestamps, { key: 'selection', label: '', ...selection })
      : null);
  // The lane under the pointer (or focused) - its tooltip; it and the one
  // pointed out elsewhere are highlighted.
  const [hoveredAlarm, setHoveredAlarm] = useState<string | null>(null);
  const hoverAlarm = (key: string | null) => {
    setHoveredAlarm(key);
    onAlarmHover?.(key);
  };
  const hoveredMark =
    marks.find(({ alarm }) => alarm.key === hoveredAlarm) ?? null;
  const highlighted = hoveredAlarm ?? highlightedAlarm;
  const { lanes, count: laneCount } = alarmLanes(
    marks.map(({ alarm, at }) => ({ key: alarm.key, ...at })),
  );
  const states = (['neu', 'quittiert', 'geloest'] as const).filter((state) =>
    marks.some(({ alarm }) => (alarm.state ?? 'neu') === state),
  );
  const minSelection = count > 1 ? 1 / (count - 1) : 1;
  const spanOf = (at: { left: number; right: number }): TimeSpan => ({
    from: timeAt(at.left),
    to: timeAt(at.right),
  });
  const stripFraction = (clientX: number) => {
    const rect = stripRef.current?.getBoundingClientRect();
    return rect && rect.width > 0
      ? Math.min(Math.max((clientX - rect.left) / rect.width, 0), 1)
      : 0;
  };
  const startSelectionDrag = (
    event: ReactPointerEvent<HTMLElement>,
    mode: SelectionDrag['mode'],
  ) => {
    if (!onSelectionChange || count < 2 || disabled) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const at = mode === 'create' ? null : selectionAt;
    const start = stripFraction(event.clientX);
    setSelectionDrag({
      mode: at ? mode : 'create',
      startX: event.clientX,
      left: at?.left ?? start,
      right: at?.right ?? start,
    });
    setDraggedAt(at ?? { left: start, right: start });
    try {
      stripRef.current?.setPointerCapture(event.pointerId);
    } catch {
      // jsdom / old browsers: the drag still works while over the strip.
    }
  };
  const moveSelectionDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!selectionDrag) {
      return;
    }
    const width = stripRef.current?.getBoundingClientRect().width || 1;
    setDraggedAt(
      draggedSelection(
        selectionDrag,
        (event.clientX - selectionDrag.startX) / width,
        minSelection,
      ),
    );
  };
  const endSelectionDrag = () => {
    // A mere click on the empty strip draws nothing.
    if (
      selectionDrag &&
      draggedAt &&
      draggedAt.right - draggedAt.left >= minSelection / 2
    ) {
      onSelectionChange?.(spanOf(draggedAt));
    }
    setSelectionDrag(null);
    setDraggedAt(null);
  };
  // ←/→ move the focused band by a frame, Shift + ←/→ its end.
  const onSelectionKey = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (
      !selectionAt ||
      (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')
    ) {
      return;
    }
    event.preventDefault();
    const delta = (event.key === 'ArrowLeft' ? -1 : 1) * minSelection;
    onSelectionChange?.(
      spanOf(
        draggedSelection(
          { mode: event.shiftKey ? 'end' : 'move', ...selectionAt },
          delta,
          minSelection,
        ),
      ),
    );
  };
  const markStyle = (at: { left: number; right: number }) => ({
    left: `${at.left * 100}%`,
    width: `max(${(at.right - at.left) * 100}%, ${MIN_ALARM_WIDTH}px)`,
  });

  return (
    <div ref={rootRef} className="frame-slider pb-2 pt-2" data-testid={testId}>
      <div className="d-flex flex-wrap align-items-center gap-2">
        <Button
          size="sm"
          variant={playing ? 'primary' : 'outline-primary'}
          onClick={toggle}
          disabled={!canPlay}
          aria-pressed={playing}
          aria-label={label}
          title={playKey ? `${label} (${t('heatmap_animation_key')})` : label}
          className="frame-slider__play d-inline-flex align-items-center gap-1 py-0"
          data-testid={childTestId(testId, 'play')}
        >
          {playing ? <PauseFill /> : <PlayFill />}
          {/* Phones: the icon only (FrameSlider.css). */}
          <span className="frame-slider__play-label">{label}</span>
        </Button>
        <label
          htmlFor={id}
          className="form-label small text-muted mb-0"
          data-testid={childTestId(testId, 'position')}
        >
          {count ? `${index + 1}/${count}` : 'Timestamp'}
        </label>
        {toolbar}
        {count > 0 && (
          // The frame's time, large - readable at a glance while it plays.
          <div
            className="frame-slider__time ms-auto d-flex align-items-baseline gap-2 text-nowrap"
            data-testid={childTestId(testId, 'time')}
          >
            <span className="frame-slider__time-clock fw-semibold">
              {formatDate(timestamps[index] * 1000, 'time')}
            </span>
            <span className="frame-slider__time-date text-muted">
              {formatDate(timestamps[index] * 1000, 'weekdayDate')}
            </span>
          </div>
        )}
        {marks.length > 0 && (
          // What the lanes are and what their colours mean.
          <span
            className="frame-slider__lane-legend small text-muted"
            data-testid={childTestId(testId, 'lane-legend')}
          >
            {t('frame_slider_lanes_title')}
            {states.map((state) => (
              <span key={state} className="frame-slider__lane-legend-item">
                <span
                  className={`frame-slider__lane-swatch frame-slider__lane-swatch--${state}`}
                  aria-hidden="true"
                />
                {t(`ui_${state}`)}
              </span>
            ))}
          </span>
        )}
        {eventKinds.length > 0 && (
          // The events' classes and their colours.
          <span
            className="frame-slider__lane-legend small text-muted"
            data-testid={childTestId(testId, 'event-legend')}
          >
            {events?.title}
            {eventKinds.map((kind) => (
              <span key={kind.key} className="frame-slider__lane-legend-item">
                <span
                  className="frame-slider__lane-swatch"
                  // The class's colour - the only inline value.
                  style={{ background: kind.color }}
                  aria-hidden="true"
                />
                {kind.label}
              </span>
            ))}
          </span>
        )}
        {offlineAt.length > 0 && offlineLabel && (
          <span
            className="frame-slider__offline-legend small text-muted"
            data-testid={childTestId(testId, 'offline-legend')}
          >
            <span className="frame-slider__offline-swatch" aria-hidden="true" />
            {offlineLabel}
          </span>
        )}
        {end}
      </div>
      {/* The slider's body: the track, below it a thin lane per
          Verdachtsstelle (hovering one tells it, a click jumps to its
          start), the selection strip and the time labels. */}
      <div className="frame-slider__body">
        {offlineAt.length > 0 && (
          <div className="frame-slider__offline-layer" aria-hidden="true">
            {offlineAt.map(({ key, at }) => (
              <span
                key={key}
                className="frame-slider__offline"
                style={markStyle(at)}
                data-testid={childTestId(testId, 'offline')}
              />
            ))}
          </div>
        )}
        <div className="frame-slider__layer">
          <input
            id={id}
            type="range"
            className="form-range d-block frame-slider__input"
            min={0}
            max={Math.max(count - 1, 0)}
            step={1}
            value={index}
            // The played part of the track (FrameSlider.css).
            style={
              {
                '--fill-ratio': count > 1 ? index / (count - 1) : 0,
              } as CSSProperties
            }
            onChange={(event) => onChange(Number(event.target.value))}
            disabled={disabled}
            data-testid={childTestId(testId, 'input')}
          />
          {visibleAt && (
            <div className="frame-slider__visible-layer" aria-hidden="true">
              <span
                className="frame-slider__visible"
                data-testid={childTestId(testId, 'visible-range')}
                style={{
                  left: `${visibleAt.left * 100}%`,
                  width: `${(visibleAt.right - visibleAt.left) * 100}%`,
                }}
              />
            </div>
          )}
          {selectionAt && (
            <div className="frame-slider__visible-layer" aria-hidden="true">
              <span
                className="frame-slider__selection-shade"
                style={{
                  left: `${selectionAt.left * 100}%`,
                  width: `${(selectionAt.right - selectionAt.left) * 100}%`,
                }}
              />
            </div>
          )}
        </div>
        {marks.length > 0 && (
          <div
            className="frame-slider__lanes"
            // The lanes' count and bar: their height (FrameSlider.css).
            style={
              {
                '--lane-count': laneCount,
                '--lane-height': `${laneHeight(laneCount)}px`,
              } as CSSProperties
            }
            data-testid={childTestId(testId, 'lanes')}
          >
            {marks.map(({ alarm, at }) => (
              <button
                key={alarm.key}
                type="button"
                className={`frame-slider__lane frame-slider__lane--${alarm.state ?? 'neu'}${
                  alarm.key === highlighted ? ' is-highlighted' : ''
                }${highlighted != null && alarm.key !== highlighted ? ' is-dimmed' : ''}`}
                style={
                  {
                    ...markStyle(at),
                    '--lane': lanes.get(alarm.key) ?? 0,
                  } as CSSProperties
                }
                aria-label={alarm.label}
                data-testid={childTestId(testId, 'alarm')}
                data-test-key={alarm.key}
                onClick={() => onChange(frameAt(timestamps, alarm.from))}
                onPointerEnter={() => hoverAlarm(alarm.key)}
                onPointerLeave={() => hoverAlarm(null)}
                onFocus={() => hoverAlarm(alarm.key)}
                onBlur={() => hoverAlarm(null)}
              />
            ))}
          </div>
        )}
        {eventMarks.length > 0 && (
          <div
            className="frame-slider__lanes"
            style={
              {
                '--lane-count': eventLaneCount,
                '--lane-height': `${laneHeight(eventLaneCount)}px`,
              } as CSSProperties
            }
            data-testid={childTestId(testId, 'events')}
          >
            {eventMarks.map(({ event, at }) => (
              <button
                key={event.key}
                type="button"
                className={`frame-slider__lane${
                  event.key === hoveredEvent ? ' is-highlighted' : ''
                }`}
                style={
                  {
                    ...markStyle(at),
                    '--lane': eventLanes.get(event.key) ?? 0,
                    '--lane-color': eventColors.get(event.kind),
                  } as CSSProperties
                }
                aria-label={event.label}
                data-testid={childTestId(testId, 'event')}
                data-test-key={event.key}
                onClick={(click) => {
                  if ((click.ctrlKey || click.metaKey) && event.href) {
                    window.open(event.href, '_blank', 'noopener');
                    return;
                  }
                  onChange(frameAt(timestamps, event.from));
                }}
                onPointerEnter={() => setHoveredEvent(event.key)}
                onPointerLeave={() => setHoveredEvent(null)}
                onFocus={() => setHoveredEvent(event.key)}
                onBlur={() => setHoveredEvent(null)}
              />
            ))}
          </div>
        )}
        {onSelectionChange && count > 1 && (
          // The selection: a band to drag (move) with grips at its edges
          // (resize); on the empty strip a drag draws a new one.
          <div
            ref={stripRef}
            className="frame-slider__selection-strip"
            data-testid={childTestId(testId, 'selection-strip')}
            title={selectionAt ? undefined : selectionLabel}
            onPointerDown={(event) => startSelectionDrag(event, 'create')}
            onPointerMove={moveSelectionDrag}
            onPointerUp={endSelectionDrag}
            onPointerCancel={endSelectionDrag}
          >
            {selectionAt && (
              <div
                role="slider"
                tabIndex={0}
                aria-label={selectionLabel}
                aria-valuetext={
                  selection
                    ? `${formatDate(selection.from, 'dateTime')} - ${formatDate(selection.to, 'dateTime')}`
                    : undefined
                }
                className={`frame-slider__selection${selectionDrag ? ' frame-slider__selection--dragging' : ''}`}
                data-testid={childTestId(testId, 'selection')}
                title={selectionLabel}
                style={{
                  left: `${selectionAt.left * 100}%`,
                  width: `${(selectionAt.right - selectionAt.left) * 100}%`,
                }}
                onPointerDown={(event) => startSelectionDrag(event, 'move')}
                onKeyDown={onSelectionKey}
              >
                <span
                  className="frame-slider__selection-grip frame-slider__selection-grip--start"
                  data-testid={childTestId(testId, 'selection-start')}
                  onPointerDown={(event) => startSelectionDrag(event, 'start')}
                />
                <span
                  className="frame-slider__selection-grip frame-slider__selection-grip--end"
                  data-testid={childTestId(testId, 'selection-end')}
                  onPointerDown={(event) => startSelectionDrag(event, 'end')}
                />
              </div>
            )}
          </div>
        )}
        {count > 1 && (
          // The thumb's centre travels half a thumb (1 rem) inside the input.
          <div className="frame-slider__layer frame-slider__axis">
            <TimeAxis
              from={timestamps[0] * 1000}
              to={timestamps[count - 1] * 1000}
              timeAt={timeAt}
              testId={childTestId(testId, 'time-axis')}
            />
          </div>
        )}
        {hoveredMark && (
          <AlarmLaneTooltip
            alarm={hoveredMark.alarm}
            style={tooltipPlace(
              (hoveredMark.at.left + hoveredMark.at.right) / 2,
            )}
            testId={childTestId(testId, 'alarm-tooltip')}
          />
        )}
        {hoveredEventMark && (
          <LaneTooltip
            title={hoveredEventMark.event.label}
            color={
              eventColors.get(hoveredEventMark.event.kind) ??
              LANE_COLORS.geloest
            }
            from={hoveredEventMark.event.from}
            to={hoveredEventMark.event.to}
            details={hoveredEventMark.event.details}
            hint={t(
              hoveredEventMark.event.href
                ? 'frame_slider_event_hint'
                : 'frame_slider_alarm_jump',
            )}
            style={tooltipPlace(
              (hoveredEventMark.at.left + hoveredEventMark.at.right) / 2,
            )}
            testId={childTestId(testId, 'event-tooltip')}
          />
        )}
      </div>
    </div>
  );
};

/** A lane's tooltip - the app's alarm tooltip card (AlarmTooltip.css): its
 * name, `badge` (e.g. a state), its period and duration, its details and
 * `hint` (what a click does). */
const LaneTooltip = ({
  title,
  color,
  badge = null,
  from,
  to,
  active = false,
  details,
  hint,
  style,
  testId,
}: {
  title: string;
  color: string;
  badge?: ReactNode;
  from: number;
  to: number;
  /** Still running: "since <from>". */
  active?: boolean;
  details?: Array<{ label: string; value: string }>;
  hint: string;
  style: CSSProperties;
  testId?: string;
}) => {
  const { t } = useTranslation();
  const period = active
    ? t('frame_slider_lane_since', { from: formatDate(from, 'dayMonthTime') })
    : `${formatDate(from, 'dayMonthTime')} – ${formatDate(to, 'dayMonthTime')}`;
  // The lane's colour - the only inline value.
  const dot = { background: color, borderColor: color };
  return (
    <div
      className="alarm-tooltip frame-slider__lane-tooltip"
      role="tooltip"
      style={style}
      data-testid={testId}
    >
      <div className="alarm-tooltip-head">
        <span className="alarm-tooltip-dot" style={dot} />
        <span
          className="alarm-tooltip-title"
          data-testid={childTestId(testId, 'title')}
        >
          {title}
        </span>
        {badge}
      </div>
      <div className="alarm-tooltip-body">
        <TooltipRow label={t('frame_slider_lane_period')}>{period}</TooltipRow>
        <TooltipRow label={t('frame_slider_lane_duration')}>
          {formatDuration(Math.max(0, Math.round((to - from) / 1000)))}
        </TooltipRow>
        {details?.map((detail) => (
          <TooltipRow key={detail.label} label={detail.label}>
            {detail.value}
          </TooltipRow>
        ))}
      </div>
      <div className="alarm-tooltip-actions frame-slider__lane-tooltip-hint">
        {hint}
      </div>
    </div>
  );
};

/** A Verdachtsstelle's lane tooltip: coloured and badged by its state. */
const AlarmLaneTooltip = ({
  alarm,
  style,
  testId,
}: {
  alarm: AlarmSpan;
  style: CSSProperties;
  testId?: string;
}) => {
  const { t } = useTranslation();
  const state = alarm.state ?? 'neu';
  return (
    <LaneTooltip
      title={alarm.label}
      color={LANE_COLORS[state]}
      badge={<StateBadge state={state} label={t(`ui_${state}`)} />}
      from={alarm.from}
      to={alarm.to}
      active={alarm.active}
      details={alarm.details}
      hint={t('frame_slider_alarm_jump')}
      style={style}
      testId={testId}
    />
  );
};

export default FrameSlider;
