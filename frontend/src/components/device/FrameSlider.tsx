import { type CSSProperties, type ReactNode, useCallback, useRef, useState } from 'react';
import { Button } from 'react-bootstrap';
import { PauseFill, PlayFill } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import { formatDate } from '../../main/dateFormat';
import { childTestId } from '../../testIds';
import TimeAxis from './TimeAxis';
import { frameTimeAt } from './timeTicks';
import { bandStyle, frameAt, markStyle, sliderMarks, type AlarmSpan, type EventLanes, type TimeSpan } from './frameSliderMath';
import { AlarmLanes, EventLaneRow, HoveredLaneTooltip, SelectionStrip, SliderLegends } from './FrameSliderParts';
import { useFramePlayback } from './useFramePlayback';
import { useSelectionDrag } from './useSelectionDrag';
import { useHiddenEvents } from './useHiddenEvents';
import './FrameSlider.css';

// The slider's arithmetic and types, used by its users too.
export {
  alarmLanes,
  alarmPosition,
  draggedSelection,
  focusFrameIndex,
  frameAt,
  framePosition,
  type AlarmSpan,
  type EventLanes,
  type EventSpan,
} from './frameSliderMath';
export { ANIMATION_FRAME_MS } from './useFramePlayback';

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

/** A band's place on the track (0..1). */
type Band = { left: number; right: number };

/** The lane under the pointer (or focused) - its tooltip - of the
 * Verdachtsstellen (reported to `onAlarmHover`) and of the measure events
 * (reported to `events.onHover` with the event). */
const useLaneHover = (
  highlightedAlarm: string | null | undefined,
  onAlarmHover: ((key: string | null) => void) | undefined,
  events: EventLanes | null | undefined,
) => {
  const [hoveredAlarm, setHoveredAlarm] = useState<string | null>(null);
  const [hoveredEvent, setHoveredEventKey] = useState<string | null>(null);
  const hoverAlarm = (key: string | null) => {
    setHoveredAlarm(key);
    onAlarmHover?.(key);
  };
  const setHoveredEvent = (key: string | null) => {
    setHoveredEventKey(key);
    events?.onHover?.(key == null ? null : (events.spans.find((span) => span.key === key) ?? null));
  };
  // The hovered lane and the one pointed out elsewhere are highlighted.
  const highlighted = hoveredAlarm ?? highlightedAlarm ?? null;
  return { hoveredAlarm, hoverAlarm, highlighted, hoveredEvent, setHoveredEvent };
};

/** "3/168" - the frame shown of all. */
const positionText = (index: number, count: number) => (count ? `${index + 1}/${count}` : 'Timestamp');

/** The slider's state: the animation, the marks on and below the track, the
 * hovered lane and the selection being dragged. */
const useFrameSlider = (props: FrameSliderProps) => {
  const { timestamps, index, onChange, disabled = false, playKey = true } = props;
  const count = timestamps.length;
  const timeAt = useCallback((fraction: number) => frameTimeAt(timestamps, fraction), [timestamps]);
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
  const hiddenEvents = useHiddenEvents();
  const marks = sliderMarks({ ...props, hiddenEvents: hiddenEvents.hidden });
  const hover = useLaneHover(props.highlightedAlarm, props.onAlarmHover, props.events);
  const selection = useSelectionDrag({
    timestamps,
    timeAt,
    selection: props.selection,
    onSelectionChange: props.onSelectionChange,
    disabled,
  });
  const jump = (ms: number) => onChange(frameAt(timestamps, ms));
  return { count, timeAt, canPlay, rootRef, playing, toggle, hiddenEvents, marks, hover, selection, jump };
};

type FrameSliderState = ReturnType<typeof useFrameSlider>;

/**
 * The frame of the heatmap / plan: "3/168: date" above a slider over the
 * frames, evenly spread time labels below it. "Start Animation" (or the space bar)
 * steps through the frames - from the start again when it is at the end -
 * and stops at the last one.
 */
const FrameSlider = (props: FrameSliderProps) => {
  const { timestamps, index, onChange, disabled = false, playKey = true, testId = 'frame-slider' } = props;
  const slider = useFrameSlider(props);
  const { count, marks, selection } = slider;

  return (
    <div ref={slider.rootRef} className="frame-slider pb-2 pt-2" data-testid={testId}>
      <div className="d-flex flex-wrap align-items-center gap-2">
        <PlayButton playing={slider.playing} onToggle={slider.toggle} canPlay={slider.canPlay} playKey={playKey} testId={testId} />
        <PositionLabel id={props.id} index={index} count={count} testId={testId} />
        {props.toolbar}
        <FrameTime timestamps={timestamps} index={index} testId={testId} />
        {props.end}
      </div>
      {/* The slider's body: the track, the selection strip, the time labels
          and below them, in a box of their own, a thin lane per
          Verdachtsstelle / measure event (hovering one tells it, a click
          jumps to its start). --fill-ratio: the played part of the track and
          the position line through the lanes (FrameSlider.css). */}
      <div
        className="frame-slider__body"
        style={{ '--fill-ratio': count > 1 ? index / (count - 1) : 0 } as CSSProperties}
      >
        <OfflineLayer offlineAt={marks.offlineAt} testId={testId} />
        <TrackLayer
          id={props.id}
          index={index}
          count={count}
          onChange={onChange}
          disabled={disabled}
          visibleAt={marks.visibleAt}
          selectionAt={selection.selectionAt}
          testId={testId}
        />
        {props.onSelectionChange && count > 1 && (
          <SelectionStrip drag={selection} selection={props.selection} label={props.selectionLabel} testId={testId} />
        )}
        <SliderAxis timestamps={timestamps} timeAt={slider.timeAt} testId={testId} />
        <SliderLanes slider={slider} onOpen={props.events?.onOpen} testId={testId} />
      </div>
      {/* At the very bottom: what the lanes and bands mean (the measure
          events' entries are switches). Empty: hidden by CSS. */}
      <div className="frame-slider__legends">
        <SliderLegends
          marks={marks}
          events={props.events}
          hiddenEvents={slider.hiddenEvents}
          offlineLabel={props.offlineLabel}
          testId={testId}
        />
      </div>
    </div>
  );
};

/** "3/168" before the toolbar. */
const PositionLabel = ({ id, index, count, testId }: { id: string; index: number; count: number; testId: string }) => (
  <label
    htmlFor={id}
    className="form-label small text-muted mb-0 frame-slider__position"
    // As wide as "count/count": the toolbar after it never moves while
    // the frame changes (the only inline value: the digits).
    style={{ minWidth: `${String(count).length * 2 + 1}ch` }}
    data-testid={childTestId(testId, 'position')}
  >
    {positionText(index, count)}
  </label>
);

/** The range input over the frames, with the bands on its track: the range
 * shown elsewhere and the selection. */
const TrackLayer = ({
  id,
  index,
  count,
  onChange,
  disabled,
  visibleAt,
  selectionAt,
  testId,
}: {
  id: string;
  index: number;
  count: number;
  onChange: (index: number) => void;
  disabled: boolean;
  visibleAt: Band | null;
  selectionAt: Band | null;
  testId: string;
}) => (
  <div className="frame-slider__layer">
    <input
      id={id}
      type="range"
      className="form-range d-block frame-slider__input"
      min={0}
      max={Math.max(count - 1, 0)}
      step={1}
      value={index}
      onChange={(event) => onChange(Number(event.target.value))}
      disabled={disabled}
      data-testid={childTestId(testId, 'input')}
    />
    <TrackBand at={visibleAt} className="frame-slider__visible" testId={childTestId(testId, 'visible-range')} />
    <TrackBand at={selectionAt} className="frame-slider__selection-shade" />
  </div>
);

/** The lanes of the Verdachtsstellen and the measure events and the hovered
 * lane's tooltip. */
const SliderLanes = ({
  slider,
  onOpen,
  testId,
}: {
  slider: FrameSliderState;
  onOpen?: (openId: number) => void;
  testId: string;
}) => {
  const { marks, hover, jump } = slider;
  return (
    <>
      {/* Empty (no lanes): hidden by CSS. */}
      <div className="frame-slider__lanes-box">
        <AlarmLanes
          marks={marks}
          highlighted={hover.highlighted}
          onHover={hover.hoverAlarm}
          onJump={jump}
          testId={testId}
        />
        <EventLaneRow
          marks={marks}
          hovered={hover.hoveredEvent}
          onHover={hover.setHoveredEvent}
          onJump={jump}
          onOpen={onOpen}
          testId={testId}
        />
      </div>
      <HoveredLaneTooltip
        marks={marks}
        hoveredAlarm={hover.hoveredAlarm}
        hoveredEvent={hover.hoveredEvent}
        testId={testId}
      />
    </>
  );
};

/** "Start Animation" / "Stop Animation" - with the space bar (`playKey`) named in its title. */
const PlayButton = ({
  playing,
  onToggle,
  canPlay,
  playKey,
  testId,
}: {
  playing: boolean;
  onToggle: () => void;
  canPlay: boolean;
  playKey: boolean;
  testId: string;
}) => {
  const { t } = useTranslation();
  const label = playing ? t('heatmap_animation_stop') : t('heatmap_animation_start');
  return (
    <Button
      size="sm"
      variant={playing ? 'primary' : 'outline-primary'}
      onClick={onToggle}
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
  );
};

const DAY_MS = 86_400_000;
/** One date per weekday (FrameTimeText's width). */
const WEEK_DAYS = [1, 2, 3, 4, 5, 6];

/** The frame's time, large - readable at a glance while it plays. */
const FrameTime = ({ timestamps, index, testId }: { timestamps: number[]; index: number; testId: string }) =>
  timestamps.length > 0 ? <FrameTimeText ms={timestamps[index] * 1000} testId={testId} /> : null;

const FrameTimeText = ({ ms, testId }: { ms: number; testId: string }) => (
  <div
    className="frame-slider__time ms-auto d-flex align-items-baseline gap-2 text-nowrap"
    data-testid={childTestId(testId, 'time')}
  >
    <span className="frame-slider__time-clock fw-semibold">{formatDate(ms, 'time')}</span>
    <span className="frame-slider__time-date text-muted">
      <span>{formatDate(ms, 'weekdayDate')}</span>
      {/* Invisible, in the same grid cell: the date on each weekday - the
          cell is as wide as the widest of the language, so nothing beside it
          moves when the weekday changes. */}
      {WEEK_DAYS.map((day) => (
        <span key={day} className="frame-slider__time-sizer" aria-hidden="true">
          {formatDate(ms + day * DAY_MS, 'weekdayDate')}
        </span>
      ))}
    </span>
  </div>
);

/** Gray behind the track: the spans without data for long. */
const OfflineLayer = ({ offlineAt, testId }: { offlineAt: ReturnType<typeof sliderMarks>['offlineAt']; testId: string }) =>
  offlineAt.length > 0 ? (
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
  ) : null;

/** The time labels under the track - with at least two frames. */
const SliderAxis = ({
  timestamps,
  timeAt,
  testId,
}: {
  timestamps: number[];
  timeAt: (fraction: number) => number;
  testId: string;
}) =>
  timestamps.length > 1 ? (
    // The thumb's centre travels half a thumb (--thumb-half) inside the input.
    <div className="frame-slider__layer frame-slider__axis">
      <TimeAxis
        from={timestamps[0] * 1000}
        to={timestamps[timestamps.length - 1] * 1000}
        timeAt={timeAt}
        testId={childTestId(testId, 'time-axis')}
      />
    </div>
  ) : null;

/** A band over the track (the range shown elsewhere, the selection) - none without `at`. */
const TrackBand = ({
  at,
  className,
  testId,
}: {
  at: Band | null;
  className: string;
  testId?: string;
}) =>
  at ? (
    <div className="frame-slider__visible-layer" aria-hidden="true">
      <span className={className} data-testid={testId} style={bandStyle(at)} />
    </div>
  ) : null;

export default FrameSlider;
