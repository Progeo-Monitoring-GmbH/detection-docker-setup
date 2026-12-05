/**
 * Parts of the frame slider (FrameSlider): the legends of its top row, the
 * lanes of the Verdachtsstellen and the measure events, the selection strip
 * and the lanes' tooltips.
 */
import { useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent, ReactNode, RefObject } from 'react';
import { OverlayTrigger, Popover } from 'react-bootstrap';
import { Eye, EyeSlash } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import { formatDuration } from '../../main/alarmUtils';
import { formatDate } from '../../main/dateFormat';
import { TooltipRow } from '../ui/CursorTooltip';
import StateBadge from '../ui/kit/StateBadge';
import { childTestId } from '../../testIds';
import type { useHiddenEvents } from './useHiddenEvents';
import {
  bandStyle,
  isEventHidden,
  LANE_COLORS,
  laneHeight,
  markStyle,
  tooltipPlace,
  type AlarmSpan,
  type EventLanes,
  type sliderMarks,
  type SelectionDrag,
  type TimeSpan,
} from './frameSliderMath';

type Marks = ReturnType<typeof sliderMarks>;
type Band = { left: number; right: number };

/** The lanes' count and bar: their height (FrameSlider.css). */
const lanesStyle = (count: number) =>
  ({ '--lane-count': count, '--lane-height': `${laneHeight(count)}px` }) as CSSProperties;

/** The top row's legends: what the lanes are and what their colours mean,
 * the events' classes and the spans offline. */
export const SliderLegends = ({
  marks,
  events,
  hiddenEvents,
  offlineLabel,
  testId,
}: {
  marks: Marks;
  events?: EventLanes | null;
  hiddenEvents: HiddenEventsSwitch;
  offlineLabel?: string;
  testId: string;
}) => {
  const { t } = useTranslation();
  return (
    <>
      {marks.marks.length > 0 && (
        // What the lanes are and what their colours mean.
        <span
          className="frame-slider__lane-legend small text-muted"
          data-testid={childTestId(testId, 'lane-legend')}
        >
          {t('frame_slider_lanes_title')}
          {marks.states.map((state) => (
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
      {marks.eventKinds.length > 0 && (
        <EventLegend marks={marks} title={events?.title} hiddenEvents={hiddenEvents} testId={testId} />
      )}
      {marks.offlineAt.length > 0 && offlineLabel && (
        <span
          className="frame-slider__offline-legend small text-muted"
          data-testid={childTestId(testId, 'offline-legend')}
        >
          <span className="frame-slider__offline-swatch" aria-hidden="true" />
          {offlineLabel}
        </span>
      )}
    </>
  );
};

type HiddenEventsSwitch = ReturnType<typeof useHiddenEvents>;

/** The measure events' legend - its entries are switches: the title shows or
 * hides all events, a class shows or hides its own (they take room in the
 * slider). A hidden one stays listed, struck through. */
const EventLegend = ({
  marks,
  title,
  hiddenEvents,
  testId,
}: {
  marks: Marks;
  title?: string;
  hiddenEvents: HiddenEventsSwitch;
  testId: string;
}) => {
  const { t } = useTranslation();
  const { hidden, toggleAll, toggleKind } = hiddenEvents;
  return (
    <span className="frame-slider__lane-legend small text-muted" data-testid={childTestId(testId, 'event-legend')}>
      <button
        type="button"
        className={`frame-slider__legend-toggle${hidden.all ? ' is-off' : ''}`}
        aria-pressed={!hidden.all}
        title={t('frame_slider_events_toggle')}
        data-testid={childTestId(testId, 'events-toggle')}
        onClick={toggleAll}
      >
        {hidden.all ? <EyeSlash aria-hidden="true" /> : <Eye aria-hidden="true" />}
        {title}
      </button>
      {marks.eventKinds.map((kind) => (
        <EventKindToggle
          key={kind.key}
          kind={kind}
          off={isEventHidden(hidden, kind.key)}
          onToggle={() => toggleKind(kind.key)}
          testId={testId}
        />
      ))}
    </span>
  );
};

/** A measure event class's switch in the legend - with its explanation
 * (`help`) in a popover. */
const EventKindToggle = ({
  kind,
  off,
  onToggle,
  testId,
}: {
  kind: Marks['eventKinds'][number];
  off: boolean;
  onToggle: () => void;
  testId: string;
}) => {
  const { t } = useTranslation();
  const toggleText = t('frame_slider_event_kind_toggle', { kind: kind.label });
  const button = (
    <button
      type="button"
      className={`frame-slider__lane-legend-item frame-slider__legend-toggle${off ? ' is-off' : ''}`}
      aria-pressed={!off}
      aria-label={toggleText}
      // With an explanation (its popover) no title - it would cover it.
      title={kind.help ? undefined : toggleText}
      data-testid={childTestId(testId, 'event-kind-toggle')}
      data-test-key={kind.key}
      onClick={onToggle}
    >
      <span
        className="frame-slider__lane-swatch"
        // The class's colour - the only inline value.
        style={{ background: kind.color }}
        aria-hidden="true"
      />
      {kind.label}
    </button>
  );
  return kind.help ? (
    <OverlayTrigger
      trigger={['hover', 'focus']}
      placement="top"
      delay={{ show: 250, hide: 0 }}
      overlay={
        <Popover id={`frame-slider-kind-help-${kind.key}`} className="frame-slider__help-popover">
          <Popover.Body>{kind.help}</Popover.Body>
        </Popover>
      }
    >
      {button}
    </OverlayTrigger>
  ) : (
    button
  );
};

/** A lane's classes: the alarm's state, highlighted (hovered or pointed out
 * elsewhere) or dimmed beside the highlighted one. */
const alarmLaneClass = (alarm: AlarmSpan, highlighted: string | null) => {
  const classes = [`frame-slider__lane frame-slider__lane--${alarm.state ?? 'neu'}`];
  if (alarm.key === highlighted) {
    classes.push('is-highlighted');
  }
  if (highlighted != null && alarm.key !== highlighted) {
    classes.push('is-dimmed');
  }
  return classes.join(' ');
};

/** A thin lane per Verdachtsstelle: hovering one tells it (`onHover`), a
 * click jumps to its start (`onJump`). */
export const AlarmLanes = ({
  marks,
  highlighted,
  onHover,
  onJump,
  testId,
}: {
  marks: Marks;
  highlighted: string | null;
  onHover: (key: string | null) => void;
  onJump: (ms: number) => void;
  testId: string;
}) =>
  marks.marks.length > 0 ? (
    <div
      className="frame-slider__lanes"
      style={lanesStyle(marks.alarmLanes.count)}
      data-testid={childTestId(testId, 'lanes')}
    >
      {marks.marks.map(({ alarm, at }) => (
        <button
          key={alarm.key}
          type="button"
          className={alarmLaneClass(alarm, highlighted)}
          style={
            {
              ...markStyle(at),
              '--lane': marks.alarmLanes.lanes.get(alarm.key) ?? 0,
            } as CSSProperties
          }
          aria-label={alarm.label}
          data-testid={childTestId(testId, 'alarm')}
          data-test-key={alarm.key}
          onClick={() => onJump(alarm.from)}
          onPointerEnter={() => onHover(alarm.key)}
          onPointerLeave={() => onHover(null)}
          onFocus={() => onHover(alarm.key)}
          onBlur={() => onHover(null)}
        />
      ))}
    </div>
  ) : null;

/** A lane per measure event, coloured by its class: a click jumps to its
 * start, Ctrl/⌘ + click opens it (`onOpen`, e.g. a modal). */
export const EventLaneRow = ({
  marks,
  hovered,
  onHover,
  onJump,
  onOpen,
  testId,
}: {
  marks: Marks;
  hovered: string | null;
  onHover: (key: string | null) => void;
  onJump: (ms: number) => void;
  /** Ctrl/⌘ + click on an event with an `openId`. */
  onOpen?: (openId: number) => void;
  testId: string;
}) =>
  marks.eventMarks.length > 0 ? (
    <div
      className="frame-slider__lanes"
      style={lanesStyle(marks.eventLanes.count)}
      data-testid={childTestId(testId, 'events')}
    >
      {marks.eventMarks.map(({ event, at }) => (
        <button
          key={event.key}
          type="button"
          className={`frame-slider__lane${event.key === hovered ? ' is-highlighted' : ''}`}
          style={
            {
              ...markStyle(at),
              '--lane': marks.eventLanes.lanes.get(event.key) ?? 0,
              '--lane-color': marks.eventColors.get(event.kind),
            } as CSSProperties
          }
          aria-label={event.label}
          data-testid={childTestId(testId, 'event')}
          data-test-key={event.key}
          onClick={(click) => {
            if ((click.ctrlKey || click.metaKey) && event.openId != null && onOpen) {
              onOpen(event.openId);
              return;
            }
            onJump(event.from);
          }}
          onPointerEnter={() => onHover(event.key)}
          onPointerLeave={() => onHover(null)}
          onFocus={() => onHover(event.key)}
          onBlur={() => onHover(null)}
        />
      ))}
    </div>
  ) : null;

/** The selection's drag (useSelectionDrag). */
type SelectionStripDrag = {
  stripRef: RefObject<HTMLDivElement | null>;
  selectionAt: Band | null;
  dragging: boolean;
  start: (event: ReactPointerEvent<HTMLElement>, mode: SelectionDrag['mode']) => void;
  move: (event: ReactPointerEvent<HTMLDivElement>) => void;
  end: () => void;
  onKey: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
};

type SelectionProps = {
  drag: SelectionStripDrag;
  selection?: TimeSpan | null;
  label?: string;
  testId: string;
};

/** The selection: a band to drag (move) with grips at its edges (resize);
 * on the empty strip a drag draws a new one (useSelectionDrag). */
export const SelectionStrip =({ drag, selection, label, testId }: SelectionProps) => {
  const { selectionAt } = drag;
  return (
    <div
      ref={drag.stripRef}
      className="frame-slider__selection-strip"
      data-testid={childTestId(testId, 'selection-strip')}
      title={selectionAt ? undefined : label}
      onPointerDown={(event) => drag.start(event, 'create')}
      onPointerMove={drag.move}
      onPointerUp={drag.end}
      onPointerCancel={drag.end}
    >
      {selectionAt && (
        <SelectionBand
          at={selectionAt}
          drag={drag}
          selection={selection}
          label={label}
          testId={testId}
        />
      )}
    </div>
  );
};

/** The selected span's band: dragged it moves, its grips resize it. */
const SelectionBand = ({ at, drag, selection, label, testId }: SelectionProps & { at: Band }) => (
  <div
    role="slider"
    tabIndex={0}
    aria-label={label}
    aria-valuetext={
      selection
        ? `${formatDate(selection.from, 'dateTime')} - ${formatDate(selection.to, 'dateTime')}`
        : undefined
    }
    className={`frame-slider__selection${drag.dragging ? ' frame-slider__selection--dragging' : ''}`}
    data-testid={childTestId(testId, 'selection')}
    title={label}
    style={bandStyle(at)}
    onPointerDown={(event) => drag.start(event, 'move')}
    onKeyDown={drag.onKey}
  >
    <span
      className="frame-slider__selection-grip frame-slider__selection-grip--start"
      data-testid={childTestId(testId, 'selection-start')}
      onPointerDown={(event) => drag.start(event, 'start')}
    />
    <span
      className="frame-slider__selection-grip frame-slider__selection-grip--end"
      data-testid={childTestId(testId, 'selection-end')}
      onPointerDown={(event) => drag.start(event, 'end')}
    />
  </div>
);

/** Whether `element` sits in a sticky (or fixed) container - e.g. the
 * Analyse page's frame slider, the page scrolls under it. */
export const insideStickyContainer = (element: HTMLElement) => {
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    const { position } = window.getComputedStyle(parent);
    if (position === 'sticky' || position === 'fixed') {
      return true;
    }
  }
  return false;
};

/**
 * Whether a lane's tooltip goes below the slider instead of above it: in a
 * sticky container (above it is the page's header or nothing visible) or
 * when it would reach above the window. Decided before it is painted.
 */
const useTooltipBelow = (ref: RefObject<HTMLElement | null>) => {
  const [below, setBelow] = useState(false);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || below) {
      return;
    }
    if (insideStickyContainer(element) || element.getBoundingClientRect().top < 0) {
      setBelow(true);
    }
  }, [ref, below]);
  return below;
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
  details?: LaneDetails;
  hint: string;
  style: CSSProperties;
  testId?: string;
}) => {
  // The lane's colour - the only inline value.
  const dot = { background: color, borderColor: color };
  const ref = useRef<HTMLDivElement>(null);
  const below = useTooltipBelow(ref);
  return (
    <div
      ref={ref}
      className={`alarm-tooltip frame-slider__lane-tooltip${below ? ' frame-slider__lane-tooltip--below' : ''}`}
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
      <LaneTooltipRows from={from} to={to} active={active} details={details} />
      <div className="alarm-tooltip-actions frame-slider__lane-tooltip-hint">
        {hint}
      </div>
    </div>
  );
};

type LaneDetails = Array<{ label: string; value: string }>;

/** The lane tooltip's rows: its period ("since <from>" while `active`), its
 * duration and its details. */
const LaneTooltipRows = ({
  from,
  to,
  active,
  details,
}: {
  from: number;
  to: number;
  active: boolean;
  details?: LaneDetails;
}) => {
  const { t } = useTranslation();
  const period = active
    ? t('frame_slider_lane_since', { from: formatDate(from, 'dayMonthTime') })
    : `${formatDate(from, 'dayMonthTime')} – ${formatDate(to, 'dayMonthTime')}`;
  return (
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

/** The tooltip of the hovered (or focused) lane - a Verdachtsstelle's or
 * a measure event's - above its mark's centre. */
export const HoveredLaneTooltip = ({
  marks,
  hoveredAlarm,
  hoveredEvent,
  testId,
}: {
  marks: Marks;
  hoveredAlarm: string | null;
  hoveredEvent: string | null;
  testId: string;
}) => {
  const { t } = useTranslation();
  const alarm = marks.marks.find((mark) => mark.alarm.key === hoveredAlarm);
  const event = marks.eventMarks.find((mark) => mark.event.key === hoveredEvent);
  return (
    <>
      {alarm && (
        <AlarmLaneTooltip
          // Its own per lane: where it fits is decided anew.
          key={alarm.alarm.key}
          alarm={alarm.alarm}
          style={tooltipPlace((alarm.at.left + alarm.at.right) / 2)}
          testId={childTestId(testId, 'alarm-tooltip')}
        />
      )}
      {event && (
        <LaneTooltip
          key={event.event.key}
          title={event.event.label}
          color={marks.eventColors.get(event.event.kind) ?? LANE_COLORS.geloest}
          from={event.event.from}
          to={event.event.to}
          details={event.event.details}
          hint={t(event.event.openId != null ? 'frame_slider_event_hint' : 'frame_slider_alarm_jump')}
          style={tooltipPlace((event.at.left + event.at.right) / 2)}
          testId={childTestId(testId, 'event-tooltip')}
        />
      )}
    </>
  );
};
