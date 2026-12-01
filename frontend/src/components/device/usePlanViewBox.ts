/**
 * Zoom and pan of a plan drawn as an SVG over its image (planViewBox.ts) -
 * shared by LageplanZoneOverlay and the auto-repair overview: Ctrl (or ⌘) +
 * wheel zooms at the cursor, the plain wheel scrolls the page and shows the
 * hint (wheelZoom.tsx), a drag moves the plan, two fingers move and pinch it
 * (one scrolls the page), a double click shows it whole again.
 *
 * The SVG's viewBox is `box` (image pixels); spread `handlers` onto it and
 * give it `touchAction` as style. `ready`: the SVG is mounted (e.g. once the
 * image loaded) - the wheel and touch listeners need the element.
 */
import { type PointerEvent, type RefObject, useEffect, useRef, useState } from 'react';
import { isZoomWheel, TWO_FINGER_TOUCH_ACTION, useTwoFingerTouch, useWheelHint } from '../ui/wheelZoom';
import { fullBox, isFull, panBox, pinchFactor, type ViewBox, wheelZoomFactor, zoomBox } from './planViewBox';
import { useLatestRef } from '../ui/useLatestRef';

/** A zoom button's step. */
export const ZOOM_STEP = 1.5;
/** Pixels a pointer moves before a press is a drag. */
const DRAG_THRESHOLD = 4;

type PlanViewBoxOptions = {
  /** Pixels a pointer moves before a press is a drag (default DRAG_THRESHOLD). */
  dragThreshold?: number;
  /** The wheel zooms (and shows the hint) only over the plan image itself -
   * beside it, it just scrolls the page. */
  wheelOnPlanOnly?: boolean;
  /** Two fingers also move the plan with their middle, not only zoom it. */
  pinchPans?: boolean;
  /** A press became a drag (e.g. to end hover tooltips). */
  onDragStart?: () => void;
};

type ClientPoint = { x: number; y: number };

/** Client pixels -> plan units, and how many client pixels a unit is
 * (null where the browser can't tell, e.g. jsdom). */
const screenToPlan = (svg: SVGSVGElement | null, clientX: number, clientY: number) => {
  const matrix = svg?.getScreenCTM?.();
  if (!matrix) {
    return null;
  }
  const inverse = matrix.inverse();
  return {
    x: inverse.a * clientX + inverse.c * clientY + inverse.e,
    y: inverse.b * clientX + inverse.d * clientY + inverse.f,
    pixelsPerUnit: matrix.a,
  };
};

const clientPoint = (event: PointerEvent): ClientPoint => ({ x: event.clientX, y: event.clientY });

/**
 * Whether a pointer's move drags the plan: two fingers always do, one finger
 * scrolls the page (touch-action), and a short wiggle of the mouse or pen is
 * still a click (hovering keeps working).
 */
const isDragMove = (
  event: PointerEvent,
  previous: ClientPoint,
  pinching: boolean,
  dragging: boolean,
  threshold: number,
) => {
  if (pinching) {
    return true;
  }
  if (event.pointerType === 'touch') {
    return false;
  }
  return dragging || Math.hypot(event.clientX - previous.x, event.clientY - previous.y) >= threshold;
};

export const usePlanViewBox = (
  svgRef: RefObject<SVGSVGElement | null>,
  width: number,
  height: number,
  ready = true,
  { dragThreshold = DRAG_THRESHOLD, wheelOnPlanOnly = false, pinchPans = false, onDragStart }: PlanViewBoxOptions = {},
) => {
  const full = fullBox(width, height);
  // null: the whole plan (it follows a new image size).
  const [userBox, setUserBox] = useState<ViewBox | null>(null);
  const box = userBox ?? full;
  const [dragging, setDragging] = useState(false);
  // Pointers pressed on the plan (drag: one, pinch: two).
  const pointers = useRef(new Map<number, ClientPoint>());
  // Whether the current press became a drag - its click then isn't one.
  const dragged = useRef(false);

  const toPlan = (clientX: number, clientY: number) => screenToPlan(svgRef.current, clientX, clientY);

  const zoomBy = (factor: number, clientX?: number, clientY?: number) => {
    const at = clientX != null && clientY != null ? toPlan(clientX, clientY) : null;
    setUserBox((current) => {
      const from = current ?? full;
      const next = zoomBox(from, factor, at?.x ?? from.x + from.w / 2, at?.y ?? from.y + from.h / 2, full);
      return isFull(next, full) ? null : next;
    });
  };

  /** A pointer step of (dx, dy) client pixels, `scale` pixels per plan unit. */
  const panByPixels = (dx: number, dy: number, scale: number) => {
    setUserBox((current) => (current ? panBox(current, dx / scale, dy / scale, full) : current));
  };

  /** Whether the wheel event is one for the plan (wheelOnPlanOnly). */
  const isPlanWheel = (event: WheelEvent) => {
    if (!wheelOnPlanOnly) {
      return true;
    }
    const at = toPlan(event.clientX, event.clientY);
    return Boolean(at && at.x >= 0 && at.y >= 0 && at.x <= width && at.y <= height);
  };

  // The latest handlers for the native wheel listener (registered once).
  const zoomByRef = useLatestRef(zoomBy);
  const isPlanWheelRef = useLatestRef(isPlanWheel);
  const [wheelHint, showWheelHint] = useWheelHint();
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg || !ready) {
      return undefined;
    }
    const onWheel = (event: WheelEvent) => {
      if (!isPlanWheelRef.current(event)) {
        return;
      }
      if (!isZoomWheel(event)) {
        showWheelHint();
        return;
      }
      event.preventDefault();
      zoomByRef.current(wheelZoomFactor(event), event.clientX, event.clientY);
    };
    svg.addEventListener('wheel', onWheel, { passive: false });
    return () => svg.removeEventListener('wheel', onWheel);
  }, [svgRef, showWheelHint, ready, zoomByRef, isPlanWheelRef]);
  // Two fingers never scroll the page over the plan; one does (and shows the hint).
  useTwoFingerTouch(svgRef, () => showWheelHint('touch'), ready);

  const onPointerDown = (event: PointerEvent<SVGSVGElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) {
      return;
    }
    pointers.current.set(event.pointerId, clientPoint(event));
    dragged.current = false;
  };

  /** Two fingers: zoom by the change of their distance, around their middle
   * (pinchPans: first move with their middle - half of this finger's step). */
  const pinch = (event: PointerEvent, previous: ClientPoint, other: ClientPoint, scale: number | undefined) => {
    if (pinchPans && scale) {
      panByPixels((event.clientX - previous.x) / 2, (event.clientY - previous.y) / 2, scale);
    }
    const factor = pinchFactor(previous, clientPoint(event), other);
    if (factor) {
      zoomBy(factor, (event.clientX + other.x) / 2, (event.clientY + other.y) / 2);
    }
  };

  const startDrag = (event: PointerEvent<SVGSVGElement>) => {
    // Only now: a captured pointer would end hover tooltips at once.
    event.currentTarget.setPointerCapture?.(event.pointerId);
    setDragging(true);
    onDragStart?.();
  };

  const onPointerMove = (event: PointerEvent<SVGSVGElement>) => {
    const previous = pointers.current.get(event.pointerId);
    if (!previous) {
      return;
    }
    const other = [...pointers.current.entries()].find(([id]) => id !== event.pointerId)?.[1];
    if (!isDragMove(event, previous, other != null, dragging, dragThreshold)) {
      return;
    }
    if (!dragging) {
      startDrag(event);
    }
    dragged.current = true;
    pointers.current.set(event.pointerId, clientPoint(event));
    const scale = toPlan(event.clientX, event.clientY)?.pixelsPerUnit;
    if (other) {
      pinch(event, previous, other, scale);
    } else if (scale) {
      panByPixels(event.clientX - previous.x, event.clientY - previous.y, scale);
    }
  };

  const onPointerUp = (event: PointerEvent<SVGSVGElement>) => {
    pointers.current.delete(event.pointerId);
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (pointers.current.size === 0) {
      setDragging(false);
    }
  };

  const reset = () => setUserBox(null);

  return {
    box,
    zoomed: userBox !== null,
    dragging,
    /** Whether the last press became a drag (for click handlers). */
    wasDragged: () => dragged.current,
    wheelHint,
    zoomBy,
    reset,
    touchAction: TWO_FINGER_TOUCH_ACTION,
    handlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel: onPointerUp,
      onDoubleClick: reset,
    },
  };
};
