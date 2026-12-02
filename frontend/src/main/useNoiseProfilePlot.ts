import { type KeyboardEvent, type PointerEvent, type RefObject, useMemo, useRef, useState } from 'react';
import { announceKey } from '../components/ui/KeyHints';
import useElementWidth from '../components/ui/useElementWidth';
import {
  type Drag,
  type Focus,
  type Line,
  type Masks,
  MIN_COLUMN,
  nearestLine,
  nudged,
  painted,
  pointerIn,
  type Reference,
  scaleOf,
  seriesAt,
  tooltipFlips,
  valueAxis,
} from './noiseProfilePlotModel';

type PlotInput = {
  mask_e: number[];
  mask_w: number[];
  onChange: (masks: Masks) => void;
  reference: Reference | null;
};

const usePlotState = () => {
  // The masks while dragging - committed with the drag's end.
  const [live, setLive] = useState<Masks | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [frozenScale, setFrozenScale] = useState<number | null>(null);
  const [hovered, setHovered] = useState<number | null>(null);
  const [focus, setFocus] = useState<Focus | null>(null);
  const [focused, setFocused] = useState(false);
  // The line under the cursor, or whose legend entry is hovered.
  const [highlighted, setHighlighted] = useState<Line | null>(null);
  const [legendHover, setLegendHover] = useState<Line | null>(null);
  // The tooltip flips to the left while the cursor is near its corner.
  const [tooltipLeft, setTooltipLeft] = useState(false);
  return {
    live,
    setLive,
    drag,
    setDrag,
    frozenScale,
    setFrozenScale,
    hovered,
    setHovered,
    focus,
    setFocus,
    focused,
    setFocused,
    highlighted,
    setHighlighted,
    legendHover,
    setLegendHover,
    tooltipLeft,
    setTooltipLeft,
  };
};

type PlotState = ReturnType<typeof usePlotState>;

/** Column width, scale and value axis - the scale is fixed while dragging (it would move under the pointer). */
const usePlotGeometry = (input: PlotInput, state: PlotState, width: number) => {
  const { mask_e, mask_w, reference } = input;
  const masks = state.live ?? { mask_e, mask_w };
  const sensors = Math.max(masks.mask_e.length, masks.mask_w.length);
  const column = Math.max(MIN_COLUMN, width / Math.max(sensors, 1));
  const liveScale = useMemo(() => scaleOf(mask_e, mask_w, reference), [mask_e, mask_w, reference]);
  const scale = state.frozenScale ?? liveScale;
  return {
    masks,
    sensors,
    column,
    plotWidth: Math.max(width, column * sensors),
    xOf: (index: number) => (index + 0.5) * column,
    liveScale,
    scale,
    ...valueAxis(scale),
  };
};

type PlotGeometry = ReturnType<typeof usePlotGeometry>;

/** A press: grabs the line nearer to it (Shift: both) and paints the pressed sensor. */
const startDrag = (s: PlotState, g: PlotGeometry, index: number, y: number, shift: boolean) => {
  const series = seriesAt(g.masks, index, y, g.toY, shift);
  const value = g.valueAt(y);
  s.setFrozenScale(g.liveScale);
  s.setLive(painted(g.masks, series, index, index, value, value));
  s.setDrag({ series, index, value });
  s.setFocus({ series, index });
  s.setHighlighted(series === 'both' ? null : series);
};

/** Dragging across sensors paints them from the last one to `index`. */
const dragTo = (s: PlotState, g: PlotGeometry, drag: Drag, index: number, y: number) => {
  const value = g.valueAt(y);
  s.setLive((current) => painted(current ?? g.masks, drag.series, drag.index, index, drag.value, value));
  s.setDrag({ ...drag, index, value });
  s.setFocus({ series: drag.series, index });
  s.setHovered(index);
};

/**
 * Press near a line and drag: paints the masks; hovering highlights the
 * nearest line. `wrapRef` (the visible plot) places the tooltip.
 */
const usePlotPointer = (
  input: PlotInput,
  s: PlotState,
  g: PlotGeometry,
  scrollerRef: RefObject<HTMLDivElement | null>,
) => {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const pointerAt = (event: PointerEvent<SVGSVGElement>) =>
    pointerIn(event.currentTarget.getBoundingClientRect(), event.clientX, event.clientY, g.sensors, g.column);

  const onPointerDown = (event: PointerEvent<SVGSVGElement>) => {
    if (!g.sensors) {
      return;
    }
    event.preventDefault();
    scrollerRef.current?.focus({ preventScroll: true });
    const { index, y } = pointerAt(event);
    startDrag(s, g, index, y, event.shiftKey);
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // jsdom / old browsers: the drag still works while over the plot.
    }
  };

  const onPointerMove = (event: PointerEvent<SVGSVGElement>) => {
    const { index, y } = pointerAt(event);
    const box = wrapRef.current?.getBoundingClientRect();
    if (box) {
      s.setTooltipLeft(tooltipFlips(box, event.clientX, event.clientY));
    }
    if (s.drag) {
      dragTo(s, g, s.drag, index, y);
      return;
    }
    s.setHovered(index);
    s.setHighlighted(nearestLine(g.masks, input.reference, index, y, g.toY));
  };

  const endDrag = () => {
    if (s.drag && s.live) {
      input.onChange(s.live);
    }
    s.setDrag(null);
    s.setLive(null);
    s.setFrozenScale(null);
  };

  const onPointerLeave = () => {
    if (!s.drag) {
      s.setHovered(null);
      s.setHighlighted(null);
    }
  };

  return { wrapRef, onPointerDown, onPointerMove, endDrag, onPointerLeave };
};

/** ←/→: the sensor step; ↑/↓: the value's direction. */
const SENSOR_STEP: Partial<Record<string, number>> = { ArrowLeft: -1, ArrowRight: 1 };
const VALUE_STEP: Partial<Record<string, number>> = { ArrowUp: 1, ArrowDown: -1 };

/** ←/→ step to the next sensor, ↑/↓ nudge the last touched value (Shift: by 10). */
const keyHandler = (input: PlotInput, s: PlotState, g: PlotGeometry) => (event: KeyboardEvent<HTMLDivElement>) => {
  const { focus } = s;
  if (!focus || !g.sensors) {
    return;
  }
  const step = SENSOR_STEP[event.key];
  if (step) {
    event.preventDefault();
    announceKey('plot-sensor');
    const index = Math.min(g.sensors - 1, Math.max(0, focus.index + step));
    s.setFocus({ ...focus, index });
    s.setHovered(index);
    return;
  }
  const direction = VALUE_STEP[event.key];
  if (direction) {
    event.preventDefault();
    announceKey('plot-value');
    input.onChange(nudged(g.masks, focus, (event.shiftKey ? 10 : 1) * direction));
  }
};

/** State, geometry and the pointer / key handlers of the noise profile plot. */
const useNoiseProfilePlot = (input: PlotInput) => {
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const width = useElementWidth(scrollerRef);
  const state = usePlotState();
  const geometry = usePlotGeometry(input, state, width);
  return {
    scrollerRef,
    state,
    geometry,
    ...usePlotPointer(input, state, geometry, scrollerRef),
    onKeyDown: keyHandler(input, state, geometry),
    // A hovered legend entry wins over the line under the cursor.
    lit: state.legendHover ?? state.highlighted,
    shown: state.hovered ?? state.focus?.index ?? null,
  };
};

export type NoiseProfilePlotHandle = ReturnType<typeof useNoiseProfilePlot>;

export default useNoiseProfilePlot;
