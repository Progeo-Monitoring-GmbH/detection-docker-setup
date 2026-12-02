/* The interaction of MeasurementSamplesCompareChart's time plots: their
   measured places, legend toggles, hover highlight and tooltip, and the
   range selection (`s` + drag). */
import React from 'react';
import { announceKey } from '../ui/KeyHints';
import {
  type CompareTooltipData,
  TOOLTIP_WIDTH,
} from './MeasurementCompareTooltip';
import { plotGeometry, TOOLBAR_PX } from './measurementSamplesCompareData';
import {
  compareTooltipOf,
  nearestLine,
  timeAtPx,
  type TooltipInput,
} from './measurementSamplesCompareHover';
import {
  type Margin,
  OPTIONAL_TRACES,
  SUM_MODE_TRACES,
  type SumMode,
} from './measurementSamplesComparePlotly';

/** Held down, this key turns a drag over the time plots into a range selection. */
const RANGE_SELECT_KEY = 's';

/** A shorter drag (px) is a click, no selection. */
const MIN_RANGE_DRAG_PX = 4;

/** The tooltip's distance (px) from the plot's top corner. */
export const TOOLTIP_INSET_PX = 8;

/** How close (px) the cursor may come to the tooltip before it moves to the other side. */
const TOOLTIP_FLIP_DISTANCE_PX = 24;

/** Keys typed into these are text, not the selection key. */
const typesText = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    (target instanceof HTMLInputElement &&
      !['range', 'checkbox', 'radio', 'button'].includes(target.type)));

/** The figure's margins and the plots' places. The second plot's controls
 * sit in the figure, right above that plot - the plots make room for their
 * (measured) height. */
export const useFigureGeometry = (showSumDiff: boolean) => {
  const margin: Margin = {
    l: 64,
    r: showSumDiff ? 64 : 16,
    t: 16,
    b: 52,
  };
  const toolbarRef = React.useRef<HTMLDivElement | null>(null);
  const [toolbarPx, setToolbarPx] = React.useState(TOOLBAR_PX);
  React.useLayoutEffect(() => {
    const toolbar = toolbarRef.current;
    if (!toolbar || typeof ResizeObserver === 'undefined') {
      return undefined;
    }
    const observer = new ResizeObserver(() =>
      setToolbarPx(Math.ceil(toolbar.offsetHeight) || TOOLBAR_PX),
    );
    observer.observe(toolbar);
    return () => observer.disconnect();
  }, []);
  const geometry = React.useMemo(
    () => plotGeometry(toolbarPx, margin.t, margin.b),
    [toolbarPx, margin.t, margin.b],
  );
  // The time plots' place (px within the figure): from the second plot's
  // top to the third's bottom.
  const plotPx = geometry.height - margin.t - margin.b;
  const paperTop = (fraction: number) => margin.t + (1 - fraction) * plotPx;
  return {
    margin,
    toolbarRef,
    geometry,
    paperTop,
    timePlotsTop: paperTop(geometry.sensors[1]),
    timePlotsBottom: paperTop(geometry.sum[0]),
  };
};

export type FigureGeometry = ReturnType<typeof useFigureGeometry>;

/** EP + WP, WP - EP and the sum difference start hidden; a legend click
 * shows them. Kept here, not by Plotly: they widen the locked y-axis or
 * need their own axis. A click on the sum or average switches the third
 * plot's quantity. */
export const useTraceToggles = () => {
  const [shownOptional, setShownOptional] = React.useState<ReadonlySet<string>>(
    new Set(),
  );
  const [sumMode, setSumMode] = React.useState<SumMode>('sum');
  const toggleOptional = (uid: string) =>
    setShownOptional((shown) => {
      const next = new Set(shown);
      if (!next.delete(uid)) {
        next.add(uid);
      }
      return next;
    });
  const onLegendClick = (event: Readonly<Plotly.LegendClickEvent>) => {
    const uid = event.data[event.curveNumber]?.uid ?? '';
    if (SUM_MODE_TRACES[uid]) {
      setSumMode(SUM_MODE_TRACES[uid]);
      return false;
    }
    if (OPTIONAL_TRACES.has(uid)) {
      toggleOptional(uid);
      return false;
    }
    return true;
  };
  return {
    shownOptional,
    sumMode,
    showSumDiff: shownOptional.has('pair-sum-diff'),
    onLegendClick,
  };
};

/** Plotly has no legend hover event: listen on the legend items (g.traces,
 * whose d3 data holds the trace). */
const useLegendHighlight = (
  graphDiv: HTMLElement | null,
  setHighlighted: (uid: string | null) => void,
) =>
  React.useEffect(() => {
    if (!graphDiv) {
      return undefined;
    }
    const legendTrace = (target: EventTarget | null) => {
      const item =
        target instanceof Element
          ? target.closest('.legend .traces, .legend3 .traces')
          : null;
      const uid = (item as { __data__?: [{ trace?: { uid?: string } }] } | null)
        ?.__data__?.[0]?.trace?.uid;
      return uid || null;
    };
    const onOver = (event: MouseEvent) => {
      const uid = legendTrace(event.target);
      if (uid) {
        setHighlighted(uid);
      }
    };
    const onOut = (event: MouseEvent) => {
      if (legendTrace(event.target) && !legendTrace(event.relatedTarget)) {
        setHighlighted(null);
      }
    };
    graphDiv.addEventListener('mouseover', onOver);
    graphDiv.addEventListener('mouseout', onOut);
    return () => {
      graphDiv.removeEventListener('mouseover', onOver);
      graphDiv.removeEventListener('mouseout', onOut);
    };
  }, [graphDiv, setHighlighted]);

/** The line under the cursor or its legend entry is highlighted (wider,
 * the other lines of its plot faded); the values at the cursor's x go to
 * the tooltip. */
export const useCompareHover = (
  input: TooltipInput,
  graphDiv: HTMLElement | null,
) => {
  const [highlighted, setHighlighted] = React.useState<string | null>(null);
  const [tooltip, setTooltip] = React.useState<CompareTooltipData | null>(null);
  useLegendHighlight(graphDiv, setHighlighted);
  const onHover = (event: Readonly<Plotly.PlotHoverEvent>) => {
    const nearest = nearestLine(event);
    setHighlighted(nearest);
    setTooltip(compareTooltipOf(input, event, nearest));
  };
  const onUnhover = () => {
    setHighlighted(null);
    setTooltip(null);
  };
  return { highlighted, setHighlighted, tooltip, onHover, onUnhover };
};

/** The tooltip sits top right - top left while the cursor comes near it,
 * so it never covers what is hovered. The side follows the cursor without
 * a re-render (the plot would redraw) - only when it changes. */
export const useTooltipPlacement = (
  marginRight: number,
  tooltipTop: number,
) => {
  const wrapRef = React.useRef<HTMLDivElement | null>(null);
  const tooltipRef = React.useRef<HTMLDivElement | null>(null);
  const [tooltipLeft, setTooltipLeft] = React.useState(false);
  const onMouseMove = (event: React.MouseEvent<HTMLDivElement>) => {
    const wrap = wrapRef.current;
    if (!wrap) {
      return;
    }
    const box = wrap.getBoundingClientRect();
    const x = event.clientX - box.left;
    const y = event.clientY - box.top;
    // Near the tooltip's place on the right (with its current height).
    const right = box.width - marginRight - TOOLTIP_INSET_PX;
    const bottom = tooltipTop + (tooltipRef.current?.offsetHeight ?? 0);
    setTooltipLeft(
      x >= right - TOOLTIP_WIDTH - TOOLTIP_FLIP_DISTANCE_PX &&
        y <= bottom + TOOLTIP_FLIP_DISTANCE_PX,
    );
  };
  return { wrapRef, tooltipRef, tooltipLeft, onMouseMove };
};

/** Whether the range selection key is held (only with `enabled`). */
const useRangeKeyHeld = (enabled: boolean) => {
  const [held, setHeld] = React.useState(false);
  React.useEffect(() => {
    if (!enabled) {
      return undefined;
    }
    const isKey = (event: KeyboardEvent) =>
      event.key.toLowerCase() === RANGE_SELECT_KEY;
    const onDown = (event: KeyboardEvent) => {
      if (
        isKey(event) &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.metaKey &&
        !typesText(event.target)
      ) {
        setHeld(true);
        announceKey('range-select');
      }
    };
    const onUp = (event: KeyboardEvent) => {
      if (isKey(event)) {
        setHeld(false);
      }
    };
    const release = () => setHeld(false);
    window.addEventListener('keydown', onDown);
    window.addEventListener('keyup', onUp);
    window.addEventListener('blur', release);
    return () => {
      window.removeEventListener('keydown', onDown);
      window.removeEventListener('keyup', onUp);
      window.removeEventListener('blur', release);
    };
  }, [enabled]);
  return held;
};

type RangeDrag = {
  axis: 'xaxis2' | 'xaxis3';
  start: number;
  end: number;
};

/** Range selection: while `s` is held an overlay over the two time plots
 * takes the drag (Plotly would zoom) - the span is reported on release. */
export const useRangeSelection = (
  onRangeSelect: ((range: { from: number; to: number }) => void) | null,
  graphDiv: HTMLElement | null,
  figure: FigureGeometry,
) => {
  const keyHeld = useRangeKeyHeld(onRangeSelect != null);
  const [drag, setDrag] = React.useState<RangeDrag | null>(null);
  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const y = event.clientY - box.top + figure.timePlotsTop;
    // Over the second plot its own axis (the history), else the sum's.
    const axis =
      y <= figure.paperTop(figure.geometry.sensors[0]) ? 'xaxis3' : 'xaxis2';
    const x = event.clientX - box.left;
    event.preventDefault();
    setDrag({ axis, start: x, end: x });
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // jsdom / old browsers: the drag still works while over the overlay.
    }
  };
  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (drag) {
      const box = event.currentTarget.getBoundingClientRect();
      setDrag({
        ...drag,
        end: Math.min(Math.max(event.clientX - box.left, 0), box.width),
      });
    }
  };
  const onPointerUp = () => {
    if (drag && Math.abs(drag.end - drag.start) >= MIN_RANGE_DRAG_PX) {
      const from = timeAtPx(
        graphDiv,
        drag.axis,
        Math.min(drag.start, drag.end),
      );
      const to = timeAtPx(graphDiv, drag.axis, Math.max(drag.start, drag.end));
      if (from != null && to != null && to > from) {
        onRangeSelect?.({ from, to });
      }
    }
    setDrag(null);
  };
  const shown = onRangeSelect != null && (keyHeld || drag != null);
  return {
    shown,
    drag,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onPointerCancel: () => setDrag(null),
  };
};

export type RangeSelection = ReturnType<typeof useRangeSelection>;
