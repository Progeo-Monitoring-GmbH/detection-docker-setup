import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react';
import { fitView, MAX_ZOOM, MIN_ZOOM, panBy, zoomAt, type View, type WorldRect } from './heatmapCanvas';
import { canvasHeightFor, COLORBAR_SPACE, compactCanvasWidth } from './heatmapChart';
import { isZoomWheel, useTwoFingerTouch } from '../ui/wheelZoom';
import { useLatestRef } from '../ui/useLatestRef';

/** The width of the wrapper (`wrapRef`), measured again whenever it resizes. */
const useAvailableWidth = (wrapRef: RefObject<HTMLDivElement | null>, hasChart: boolean) => {
  const [available, setAvailable] = useState(0);
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) {
      return undefined;
    }
    const measure = () => setAvailable(wrap.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(wrap);
    return () => observer.disconnect();
  }, [wrapRef, hasChart]);
  return available;
};

/** The user's zoom/pan, for the bounds it was made on - else the fitted view. */
const useUserView = (bounds: WorldRect | null, fitted: View | null) => {
  const boundsKey = bounds ? `${bounds.left}:${bounds.top}:${bounds.right}:${bounds.bottom}` : '';
  const [userView, setUserView] = useState<{ boundsKey: string; view: View } | null>(null);
  const zoomed = userView?.boundsKey === boundsKey ? userView.view : null;

  /** Sets the user's view; null: back to the fitted one. */
  const setView = useCallback(
    (next: View | null) => setUserView(next ? { boundsKey, view: next } : null),
    [boundsKey],
  );
  return { view: zoomed ?? fitted, isZoomed: zoomed != null, setView };
};

type HeatmapViewportOptions = {
  bounds: WorldRect | null;
  height: number;
  fitPlan: boolean;
  /** As wide as the content needs, not the whole card (default: with fitPlan). */
  compact?: boolean;
  /** Kept free on the right of the content - the colour scale; 0 without one. */
  reservedRight?: number;
};

/**
 * Size and view of the heatmap canvas: its width follows the wrapper
 * (`wrapRef`, the full width available), its height the content
 * (canvasHeightFor). `compact`: the canvas is only as wide as the fitted
 * content needs (compactCanvasWidth) - the caller sizes the plot to `width`,
 * left-aligned, while `wrapRef` keeps measuring the full width. `view` is the
 * user's zoom/pan, else the view fitted to `bounds` - new bounds (a new
 * plan, other sensors) start from the fitted view again. Null bounds: no
 * chart (nothing to measure).
 */
export const useHeatmapViewport = ({
  bounds,
  height,
  fitPlan,
  compact = fitPlan,
  reservedRight = COLORBAR_SPACE,
}: HeatmapViewportOptions) => {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const available = useAvailableWidth(wrapRef, bounds != null);

  const canvasHeight = canvasHeightFor(bounds, available, height, fitPlan, reservedRight);
  // A readable margin that follows the card's width (8-28 px) instead of a
  // fixed fraction of the plan: small in the narrow /status card, larger in
  // the wide /analyse card, never a huge empty band.
  const viewPadding = available > 0 ? Math.round(Math.min(28, Math.max(8, available * 0.02))) : 12;
  // Compact: no empty bands beside content that is tall for the card.
  const width = compact ? compactCanvasWidth(bounds, available, canvasHeight, viewPadding, reservedRight) : available;
  const fitted = useMemo(
    () =>
      bounds && width > 0
        ? fitView(bounds, width, canvasHeight, reservedRight, viewPadding)
        : null,
    [bounds, width, canvasHeight, viewPadding, reservedRight],
  );
  const { view, isZoomed, setView } = useUserView(bounds, fitted);

  /** Zooms by `factor` around (sx, sy) - from `from` (e.g. a just-panned view), else the current one. */
  const zoomBy = useCallback(
    (factor: number, sx?: number, sy?: number, from?: View) => {
      const start = from ?? view;
      if (!start) {
        return;
      }
      const fittedScale = fitted?.scale ?? 1;
      setView(
        zoomAt(
          start,
          factor,
          sx ?? width / 2,
          sy ?? canvasHeight / 2,
          fittedScale * MIN_ZOOM,
          fittedScale * MAX_ZOOM,
        ),
      );
    },
    [view, fitted, width, canvasHeight, setView],
  );

  return { wrapRef, width, canvasHeight, view, isZoomed, setView, zoomBy };
};

/** A dragged rectangle (screen pixels): start and current corner. */
export type AreaRect = [number, number, number, number];

/** How far (px) a drag must go to select an area - less is a click. */
const MIN_AREA_DRAG = 4;

type CanvasPointerEvent = ReactPointerEvent<HTMLCanvasElement>;
type Point = [number, number];

type AreaSelection = {
  starts: (event: { shiftKey: boolean }) => boolean;
  onChange: (rect: AreaRect | null) => void;
  onSelect: (rect: AreaRect) => void;
};

const releaseCapture = (event: CanvasPointerEvent) => {
  if (event.currentTarget.hasPointerCapture(event.pointerId)) {
    event.currentTarget.releasePointerCapture(event.pointerId);
  }
};

/**
 * The area being dragged (usePanZoomGestures' `area`): the pointer, its
 * start and the rectangle so far. `move` / `end` return whether the event
 * belonged to it.
 */
const useAreaDrag = (
  area: AreaSelection | undefined,
  onLeave: () => void,
  onTap: ((sx: number, sy: number) => void) | undefined,
) => {
  const areaDrag = useRef<{ pointerId: number; start: Point; rect: AreaRect } | null>(null);

  const start = (event: CanvasPointerEvent, point: Point) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    areaDrag.current = { pointerId: event.pointerId, start: point, rect: [...point, ...point] };
    onLeave();
  };

  const move = (pointerId: number, point: Point) => {
    const drag = areaDrag.current;
    if (!drag || drag.pointerId !== pointerId) {
      return false;
    }
    drag.rect = [...drag.start, ...point];
    area?.onChange(drag.rect);
    return true;
  };

  const end = (event: CanvasPointerEvent) => {
    const drag = areaDrag.current;
    if (!drag || drag.pointerId !== event.pointerId) {
      return false;
    }
    areaDrag.current = null;
    releaseCapture(event);
    area?.onChange(null);
    const [x0, y0, x1, y1] = drag.rect;
    if (event.type === 'pointerup' && Math.hypot(x1 - x0, y1 - y0) >= MIN_AREA_DRAG) {
      area?.onSelect(drag.rect);
    } else if (event.type === 'pointerup') {
      onTap?.(x1, y1);
    }
    return true;
  };

  return { start, move, end };
};

/**
 * The pressed pointers (mouse, pen, fingers) for dragging and pinching, and
 * whether they dragged. `up` returns whether it was a click (no drag, one
 * pointer).
 */
const usePressedPointers = () => {
  const pointers = useRef(new Map<number, Point>());
  const dragged = useRef(false);
  const [grabbing, setGrabbing] = useState(false);

  const down = (event: CanvasPointerEvent, point: Point) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    pointers.current.set(event.pointerId, point);
    dragged.current = false;
    setGrabbing(true);
  };

  const up = (event: CanvasPointerEvent) => {
    const tapped = !dragged.current && pointers.current.size === 1 && pointers.current.has(event.pointerId);
    pointers.current.delete(event.pointerId);
    releaseCapture(event);
    setGrabbing(pointers.current.size > 0);
    return tapped;
  };

  const isPressed = (pointerId: number) => pointers.current.has(pointerId);
  const isIdle = () => pointers.current.size === 0;

  return { pointers, dragged, grabbing, down, up, isPressed, isIdle };
};

type PressedPointers = ReturnType<typeof usePressedPointers>;

type PointerPanOptions = {
  view: View | null;
  setView: (view: View) => void;
  zoomBy: (factor: number, sx?: number, sy?: number, from?: View) => void;
  onLeave: () => void;
  oneFingerPans: boolean;
};

/**
 * Moving the plan with the pressed pointers: one drags (a mouse, a pen, a
 * finger with `oneFingerPans`), two also pinch. The pointer-move handler it
 * returns tells whether the moved pointer is pressed.
 */
const panMover = (
  { pointers, dragged }: PressedPointers,
  { view, setView, zoomBy, onLeave, oneFingerPans }: PointerPanOptions,
) => {
  /**
   * Two fingers: move with their middle (half of this finger's step), zoom
   * by the change of their distance, around their middle - in one step.
   */
  const twoFingers = (pointerId: number, point: Point, previous: Point, from: View) => {
    const [, other] = [...pointers.current.entries()].find(([id]) => id !== pointerId)!;
    const before = Math.hypot(previous[0] - other[0], previous[1] - other[1]);
    const after = Math.hypot(point[0] - other[0], point[1] - other[1]);
    pointers.current.set(pointerId, point);
    const moved = panBy(from, (point[0] - previous[0]) / 2, (point[1] - previous[1]) / 2);
    if (before > 0) {
      zoomBy(after / before, (point[0] + other[0]) / 2, (point[1] + other[1]) / 2, moved);
    } else {
      setView(moved);
    }
    dragged.current = true;
    onLeave();
  };

  return (event: CanvasPointerEvent, point: Point) => {
    const previous = pointers.current.get(event.pointerId);
    if (!previous) {
      return false;
    }
    if (!view) {
      return true;
    }
    if (pointers.current.size >= 2) {
      twoFingers(event.pointerId, point, previous, view);
      return true;
    }
    if (event.pointerType === 'touch' && !oneFingerPans) {
      // One finger scrolls the page (touch-action); the browser cancels the pointer.
      return true;
    }
    const dx = point[0] - previous[0];
    const dy = point[1] - previous[1];
    // A click shouldn't move the plan.
    if (!dragged.current && Math.hypot(dx, dy) < 3) {
      return true;
    }
    dragged.current = true;
    pointers.current.set(event.pointerId, point);
    onLeave();
    setView(panBy(view, dx, dy));
    return true;
  };
};

/**
 * Ctrl (or ⌘) + wheel (isZoomWheel) zooms around the cursor - only where
 * `wheelZoomsAt` says so; the plain wheel scrolls the page, there calling
 * `onPlainWheel`. While zooming it must not scroll the page (React's wheel
 * listener is passive, hence addEventListener).
 */
const useWheelZoom = (
  canvasRef: RefObject<HTMLCanvasElement | null>,
  enabled: boolean,
  callbacks: Pick<PanZoomGestureOptions, 'zoomBy' | 'wheelZoomsAt' | 'onPlainWheel'>,
) => {
  // The wheel listener stays registered; it reads the latest callbacks.
  const wheelRef = useLatestRef(callbacks);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!enabled || !canvas) {
      return undefined;
    }
    const onWheel = (event: WheelEvent) => {
      const rect = canvas.getBoundingClientRect();
      const sx = event.clientX - rect.left;
      const sy = event.clientY - rect.top;
      if (!wheelRef.current.wheelZoomsAt(sx, sy)) {
        return; // the page scrolls
      }
      if (!isZoomWheel(event)) {
        wheelRef.current.onPlainWheel?.();
        return; // the page scrolls
      }
      event.preventDefault();
      const delta = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY;
      wheelRef.current.zoomBy(Math.exp(-delta * 0.0015), sx, sy);
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onWheel);
  }, [canvasRef, enabled, wheelRef]);
};

type PanZoomGestureOptions = {
  /** Whether the canvas is rendered. */
  enabled: boolean;
  view: View | null;
  setView: (view: View) => void;
  zoomBy: (factor: number, sx?: number, sy?: number, from?: View) => void;
  /**
   * Whether one finger moves the plan (a one-finger tool is active - the
   * canvas then has touch-action none); otherwise one finger scrolls the
   * page and calls `onOneFingerTouch` (the hint), two fingers move the plan.
   */
  oneFingerPans?: boolean;
  onOneFingerTouch?: () => void;
  onHover: (sx: number, sy: number) => void;
  onLeave: () => void;
  onTap?: (sx: number, sy: number) => void;
  wheelZoomsAt: (sx: number, sy: number) => boolean;
  onPlainWheel?: () => void;
  /**
   * Area selection: a drag that `starts` (e.g. with Shift, or in a select
   * mode) draws a rectangle instead of moving the plan - `onChange` while
   * dragging (null when done), `onSelect` with the final one.
   */
  area?: AreaSelection;
};

/**
 * Pointer input of the heatmap canvas: drag to move (touch: with two
 * fingers - one scrolls the page, unless `oneFingerPans`), two fingers also
 * pinch to zoom (around their middle), hover reports to `onHover`, leaving
 * or dragging to `onLeave`, a click (no drag, one pointer) to `onTap`. Ctrl (or ⌘) + wheel
 * (isZoomWheel) zooms around the cursor - but only where `wheelZoomsAt` says
 * so (over the drawn plan); the plain wheel scrolls the page, over the plan
 * calling `onPlainWheel` (the hint how to zoom). While zooming it must not
 * scroll the page (React's wheel listener is passive, hence addEventListener).
 */
export const usePanZoomGestures = (options: PanZoomGestureOptions) => {
  const { enabled, onHover, onLeave, onTap, area, oneFingerPans = false, onOneFingerTouch } = options;
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const pressed = usePressedPointers();
  const panMove = panMover(pressed, { ...options, oneFingerPans });
  const areaDrag = useAreaDrag(area, onLeave, onTap);

  const localPoint = (event: { clientX: number; clientY: number }): Point => {
    const rect = canvasRef.current?.getBoundingClientRect();
    return rect ? [event.clientX - rect.left, event.clientY - rect.top] : [0, 0];
  };

  const onPointerDown = (event: CanvasPointerEvent) => {
    if (area && pressed.isIdle() && area.starts(event)) {
      areaDrag.start(event, localPoint(event));
      return;
    }
    pressed.down(event, localPoint(event));
  };

  const onPointerMove = (event: CanvasPointerEvent) => {
    const point = localPoint(event);
    if (!areaDrag.move(event.pointerId, point) && !panMove(event, point)) {
      onHover(point[0], point[1]);
    }
  };

  const onPointerUp = (event: CanvasPointerEvent) => {
    if (!areaDrag.end(event) && pressed.up(event) && event.type === 'pointerup') {
      const [sx, sy] = localPoint(event);
      onTap?.(sx, sy);
    }
  };

  const onPointerLeave = (event: CanvasPointerEvent) => {
    if (!pressed.isPressed(event.pointerId)) {
      onLeave();
    }
  };

  useWheelZoom(canvasRef, enabled, options);
  // Two fingers never scroll the page here; one does (and shows the hint).
  useTwoFingerTouch(canvasRef, onOneFingerTouch, enabled && !oneFingerPans);

  return {
    canvasRef,
    grabbing: pressed.grabbing,
    handlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel: onPointerUp,
      onPointerLeave,
    },
  };
};
