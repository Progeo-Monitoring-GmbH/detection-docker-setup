import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  usePlotlyTouchScroll,
  usePlotlyWheelZoom,
  useWheelHint,
} from '../../components/ui/wheelZoom';
import {
  fullWindow,
  plotTime,
  roleMark,
  viewSpan,
  type ChartView,
  type MarkRange,
  type MeasureEventDetail,
  type MeasureEventSensorSeries,
} from './measureEvents';
import {
  climateTraces,
  heatTrace,
  meanTrace,
  pairTraces,
  paneSensor,
  plotMode,
  relayoutSpan,
  selectedSpan,
  type EventMarks,
  type RelayoutEvent,
  type SelectEvent,
} from './measureEventChartFigure';

/** Hovering a heat row shows its sensor below after this pause - no flicker while the pointer passes rows. */
const HOVER_DELAY_MS = 80;

/** "Mark a region": a drag selects a time span (onMark) instead of zooming. */
export type RegionMarking = {
  marking: boolean;
  onMarkingChange: (marking: boolean) => void;
  /** The span selected so far (dashed outline), and a new one. */
  draft: MarkRange | null;
  onMark: (range: MarkRange) => void;
};

/** The reviewer's selection as the chart shows it. */
export type ChartSelection = {
  /** The sensors being rated (outlined rows) and the one of them in the EP/WP pane. */
  sensors: number[];
  focus: number | null;
  /** Picked by the reviewer: the EP/WP pane stays on `focus` (else a hovered row shows there). */
  pinned: boolean;
  /** A click on a row: that sensor alone - `toggle` (Ctrl/⌘): added to or taken from the selection. */
  onSelect: (sensor: number, toggle: boolean) => void;
  onUnpin: () => void;
};

/**
 * Ctrl + wheel zooms the plot (the plain wheel scrolls the page, with a hint);
 * one finger scrolls the page over it - while marking it drags the region
 * instead (two fingers still reach Plotly either way).
 */
export const useChartGestures = (marking: boolean) => {
  const [graphDiv, setGraphDiv] = useState<HTMLElement | null>(null);
  const [wheelHint, showWheelHint] = useWheelHint();
  usePlotlyWheelZoom(graphDiv, showWheelHint);
  usePlotlyTouchScroll(marking ? null : graphDiv);
  return { wheelHint, setGraphDiv };
};

/**
 * The sensor in the EP/WP pane: the focus, or the heat row under the pointer
 * (after a short pause, HOVER_DELAY_MS) until the reviewer picked one -
 * `hover(null)`: elsewhere, a row only passed on the way doesn't switch.
 */
export const usePaneSensor = (
  sensors: MeasureEventSensorSeries[],
  { focus, pinned }: Pick<ChartSelection, 'focus' | 'pinned'>,
) => {
  const [hovered, setHovered] = useState<number | null>(null);
  const hoverTimer = useRef<number | undefined>(undefined);
  // The row whose timer runs - moving along it doesn't restart the timer.
  const pendingRow = useRef<number | null>(null);
  useEffect(() => () => window.clearTimeout(hoverTimer.current), []);
  // A new focus (picked, or the next sensor after a save) shows at once, not a row hovered before.
  const [shownFocus, setShownFocus] = useState(focus);
  if (shownFocus !== focus) {
    setShownFocus(focus);
    setHovered(null);
  }

  const cancel = () => {
    window.clearTimeout(hoverTimer.current);
    pendingRow.current = null;
  };

  const hover = (order: number | null) => {
    if (order == null) {
      cancel();
      return;
    }
    if (order === pendingRow.current) {
      return;
    }
    cancel();
    pendingRow.current = order;
    hoverTimer.current = window.setTimeout(() => {
      pendingRow.current = null;
      setHovered(order);
    }, HOVER_DELAY_MS);
  };

  const leave = () => {
    cancel();
    setHovered(null);
  };

  return { shown: paneSensor(sensors, focus, hovered, pinned), hover, leave };
};

type ChartViewArgs = {
  view: ChartView;
  onViewChange: (view: ChartView) => void;
  times: string[];
  marks: EventMarks;
  region: RegionMarking;
};

/**
 * Plotly's own selection box is dropped after each selection and when
 * marking ends - the dashed draft shape shows the region (selectionrevision).
 */
const useSelectionEpoch = (marking: boolean) => {
  const [selectionEpoch, setSelectionEpoch] = useState(0);
  const [wasMarking, setWasMarking] = useState(marking);
  if (wasMarking !== marking) {
    setWasMarking(marking);
    if (!marking) {
      setSelectionEpoch((epoch) => epoch + 1);
    }
  }
  const dropSelection = () => setSelectionEpoch((epoch) => epoch + 1);
  return { selectionEpoch, dropSelection };
};

/**
 * The span shown: the view's (zoomed to the event or the whole window) and a
 * zoom on top of it (Ctrl + wheel); a drag's box selection - the region of
 * "Mark a region", else a span whose duration is measured (`measured`).
 */
export const useChartView = ({
  view,
  onViewChange,
  times,
  marks: { onsetAt, peakAt, endAt },
  region: { marking, onMark },
}: ChartViewArgs) => {
  // The span of the view, and the one shown now (a zoom on top of it).
  const viewed = useMemo(
    () => viewSpan(view, times, onsetAt, peakAt, endAt),
    [view, times, onsetAt, peakAt, endAt],
  );
  const [zoom, setZoom] = useState<{
    key: string;
    span: MarkRange | null;
  } | null>(null);
  // Each click on the view toggle starts afresh: Plotly drops a user zoom (uirevision).
  const [viewEpoch, setViewEpoch] = useState(0);
  const { selectionEpoch, dropSelection } = useSelectionEpoch(marking);
  // The span of the last measuring drag - of this event only.
  const [measure, setMeasure] = useState<{
    onsetAt: string;
    span: MarkRange;
  } | null>(null);
  const measured = measure?.onsetAt === onsetAt ? measure.span : null;
  const clearMeasure = useCallback(() => setMeasure(null), []);
  const zoomKey = `${view}|${onsetAt}|${viewEpoch}`;
  const visible = (zoom?.key === zoomKey ? zoom.span : null) ?? viewed;
  const visibleMs = visible ? visible.to - visible.from : null;

  // Zoomed by Ctrl + wheel (or reset by a double click): the points and the span's least width follow.
  const onRelayout = (event: RelayoutEvent) => {
    const span = relayoutSpan(event);
    if (span === undefined) {
      return;
    }
    setZoom({ key: zoomKey, span: span ?? fullWindow(times) });
  };

  const onSelected = (event: SelectEvent) => {
    const span = selectedSpan(event);
    if (!span) {
      return;
    }
    if (marking) {
      onMark(span);
    } else {
      setMeasure({ onsetAt, span });
    }
    dropSelection();
  };

  const changeView = (next: ChartView) => {
    setZoom(null);
    setMeasure(null);
    setViewEpoch((epoch) => epoch + 1);
    onViewChange(next);
  };

  return {
    viewed,
    visibleMs,
    viewEpoch,
    selectionEpoch,
    measured,
    clearMeasure,
    onRelayout,
    onSelected,
    changeView,
  };
};

/**
 * The span of a drag while it lasts (onSelecting) - shown with its duration
 * above the chart; Plotly draws the box itself, so the figure isn't built
 * again on every pointer move. `end()` when the drag is over.
 */
export const useLiveSpan = () => {
  const [live, setLive] = useState<MarkRange | null>(null);
  const onSelecting = useCallback((event: SelectEvent) => {
    const span = selectedSpan(event);
    setLive((previous) =>
      previous && span && previous.from === span.from && previous.to === span.to
        ? previous
        : span,
    );
  }, []);
  const end = useCallback(() => setLive(null), []);
  return { live, onSelecting, end };
};

/** "S 12 ●" (founder) / "S 12 ○" (recruit), a check mark once I rated it. */
export const useSensorLabel = (
  sensors: MeasureEventSensorSeries[],
  rated: number[],
) => {
  const { t } = useTranslation();
  const roles = useMemo(
    () => new Map(sensors.map((sensor) => [sensor.sensor_order, sensor.role])),
    [sensors],
  );
  return useCallback(
    (order: number) =>
      `${t('me_chart_sensor_short', { order })}${roleMark(roles.get(order))}${
        rated.includes(order) ? ' ✓' : ''
      }`,
    [t, roles, rated],
  );
};

type ChartDataArgs = {
  series: MeasureEventDetail['series'];
  /** The heat strip's rows. */
  sensors: MeasureEventSensorSeries[];
  onsetAt: string;
  /** The sensor in the EP/WP pane. */
  shown: MeasureEventSensorSeries | null;
  label: (order: number) => string;
  visibleMs: number | null;
  hasClimate: boolean;
};

/** The figure's traces: the mean, the heat strip, EP/WP of the shown sensor and the climate. */
export const useChartData = ({
  series,
  sensors,
  onsetAt,
  shown,
  label,
  visibleMs,
  hasClimate,
}: ChartDataArgs) => {
  const { t, i18n } = useTranslation();
  const mode = plotMode(visibleMs);
  const x = useMemo(() => series.times.map(plotTime), [series.times]);
  const mean = useMemo(
    () => meanTrace(x, series.mean, mode, t),
    [x, series.mean, t, mode],
  );
  // The heat strip: built once per answer - hovering only swaps the EP/WP traces.
  const heat = useMemo(
    () =>
      heatTrace({
        sensors,
        times: series.times,
        onsetAt,
        x,
        label,
        t,
        language: i18n.language,
        hasClimate,
      }),
    [sensors, series.times, onsetAt, x, label, t, i18n.language, hasClimate],
  );
  const pair = useMemo(
    () => pairTraces(shown, shown ? label(shown.sensor_order) : '', x, mode),
    [shown, x, label, mode],
  );
  const climate = useMemo(
    () => climateTraces(series, x, mode, t),
    [series, x, mode, t],
  );
  return useMemo(
    () => [mean, heat, ...pair, ...climate],
    [mean, heat, pair, climate],
  );
};
