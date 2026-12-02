/**
 * The mouse on the plan canvas (ImageCanvasStage): what a press does in the
 * mode in use (insert, drag a group point, select an area, drag a dm band's
 * end, drag a sensor to align, set the reference / a calibration point, drag or place a sensor -
 * else pan), what moving and releasing do, and the hovered sensor. The
 * middle button and Space + drag pan in every mode, F + drag picks an area
 * to zoom to; the right button is the browser's.
 */
import { useRef, useState } from 'react';
import { canvasToFraction, clamp, CLICK_TOLERANCE } from './imageCanvasGeometry';
import { insertingOf } from './imageCanvasModes';
import { useWindowPointer } from './useImageCanvasView';
import { areaOpOf } from './useSensorOrderRepair';
import {
  canvasHitTests,
  PLAN_PRESSES,
  type CanvasMouseEvent,
  type CanvasPointerInput,
  type PointerContext,
  type PointerRefs,
} from './canvasPointerPresses';

export type { BandEndDrag, Hover } from './canvasPointerPresses';

/** The handlers' context: the press context plus the pan's render state. */
type HandlerContext = PointerContext & { setPanning: (panning: boolean) => void };

const startPan = ({ input, refs, setPanning }: HandlerContext, event: CanvasMouseEvent) => {
  refs.drag.current = {
    startX: event.clientX,
    startY: event.clientY,
    startOffsetX: input.view.offsetX,
    startOffsetY: input.view.offsetY,
  };
  setPanning(true);
};

// -- moving ------------------------------------------------------------------

/** A point being dragged onto its place (L, A) or a band end (E) follows the mouse - true if one is. */
const movePinDrag = ({ input, hits }: PointerContext, event: CanvasMouseEvent) => {
  const { drag: endDrag } = input.bandEnd;
  if (endDrag) {
    const at = hits.normalizedPointAt(event);
    if (at) {
      input.bandEnd.setDrag({ ...endDrag, at });
    }
    return true;
  }
  const { groupDrag } = input.groupAlign;
  const { alignDrag } = input.calibration;
  if (!groupDrag && !alignDrag) {
    return false;
  }
  const at = hits.canvasPointAt(event);
  if (at && groupDrag) {
    input.groupAlign.setGroupDrag({ ...groupDrag, at });
  } else if (at && alignDrag) {
    input.calibration.setAlignDrag({ ...alignDrag, at });
  }
  return true;
};

/** A placed sensor being dragged follows the mouse, on the plan. */
const moveSensor = ({ input, hits, refs }: PointerContext, event: CanvasMouseEvent) => {
  const { placement } = input;
  if (!placement || refs.sensorDrag.current === null) {
    return;
  }
  const at = hits.normalizedPointAt(event);
  if (at) {
    placement.onMove(refs.sensorDrag.current, clamp(at[0], 0, 1), clamp(at[1], 0, 1));
  }
};

/** The tooltip of the sensor under the mouse - none while panning. */
const updateHover = ({ input, hits, refs }: PointerContext, event: CanvasMouseEvent) => {
  const index = refs.drag.current ? null : hits.itemAt(event);
  if (index === null) {
    input.setHover((current) => (current ? null : current));
    return;
  }
  const bounds = event.currentTarget.getBoundingClientRect();
  input.setHover({ index, x: event.clientX - bounds.left, y: event.clientY - bounds.top });
};

// -- the mouse anywhere on the page ------------------------------------------

/** A selection being dragged moves its second corner, a pan follows the mouse. */
const onWindowMove = ({ input, hits, refs }: PointerContext, event: MouseEvent) => {
  if (refs.fit.current) {
    const at = hits.canvasPointAt(event);
    if (at) {
      refs.fit.current = [refs.fit.current[0], at];
      input.fit.setBox(refs.fit.current);
    }
    return;
  }
  if (input.repair?.draggingArea()) {
    const at = hits.imagePointAt(event, true);
    if (at) {
      input.repair.extendArea(at);
    }
    return;
  }
  if (input.area.selectingRef.current) {
    const at = hits.imagePointAt(event, true);
    if (at) {
      input.area.extendSelection(at);
    }
    return;
  }
  const drag = refs.drag.current;
  if (drag) {
    // Mouse travel in screen pixels -> canvas units: the plan follows the mouse.
    input.panTo(
      drag.startOffsetX + (event.clientX - drag.startX) / input.screenScale,
      drag.startOffsetY + (event.clientY - drag.startY) / input.screenScale,
    );
  }
};

/** Released: drags end (off the canvas the "Align" drag is dropped - on it, it is pinned first). */
const onWindowUp = ({ input, refs, setPanning }: HandlerContext) => {
  if (refs.drag.current) {
    refs.drag.current = null;
    setPanning(false);
    input.endPan();
  }
  if (refs.fit.current) {
    const box = refs.fit.current;
    refs.fit.current = null;
    input.fit.setBox(null);
    input.fit.onDone(box);
  }
  if (input.repair?.draggingArea()) {
    input.repair.finishArea();
  }
  input.area.endSelection();
  input.calibration.setAlignDrag(null);
  input.groupAlign.setGroupDrag(null);
  input.bandEnd.setDrag(null);
  refs.sensorDrag.current = null;
};

// -- the canvas's handlers ---------------------------------------------------

/** A press that is not the plan's: a pan, F + drag, or the repair's area. True if it took the press. */
const pressSpecial = (ctx: HandlerContext, event: CanvasMouseEvent) => {
  const { input, hits, refs } = ctx;
  // The middle button (not the browser's auto-scroll) or Space: pan, in every mode.
  if (event.button === 1 || input.modes.heldKey === 'space') {
    event.preventDefault();
    startPan(ctx, event);
    input.setHover(null);
    return true;
  }
  // F + drag: the area to zoom to.
  if (input.modes.heldKey === 'f') {
    const at = hits.canvasPointAt(event);
    if (at) {
      refs.fit.current = [at, at];
      input.fit.setBox(refs.fit.current);
      input.setHover(null);
    }
    return true;
  }
  const { repair } = input;
  if (repair?.active && repair.tool === 'area') {
    // Repair order, Area: a drag selects (Shift adds, Alt / Ctrl takes out).
    const at = hits.imagePointAt(event, true);
    if (at) {
      repair.startArea(at, areaOpOf(event));
      input.setHover(null);
    }
    return true;
  }
  return false;
};

const onMouseDown = (ctx: HandlerContext, event: CanvasMouseEvent) => {
  const { input, refs } = ctx;
  refs.press.current = null;
  if (event.button > 1) {
    // The right button: the browser's context menu.
    return;
  }
  if (pressSpecial(ctx, event)) {
    return;
  }
  // Repair order, the other tools: a click acts (see onClick), a drag pans.
  if (input.repair?.active) {
    refs.press.current = { x: event.clientX, y: event.clientY };
  }
  const presses = input.repair?.active ? [] : PLAN_PRESSES;
  if (!presses.some((press) => press(ctx, event))) {
    startPan(ctx, event);
  }
};

const onMouseMove = (ctx: PointerContext, event: CanvasMouseEvent) => {
  const { input, hits, refs } = ctx;
  if (input.area.selectingRef.current || refs.fit.current) {
    return;
  }
  if (insertingOf(input.modes)) {
    input.setInsertAt(hits.normalizedPointAt(event));
  }
  if (input.repair?.active && input.repair.lineStart) {
    input.repair.setMouse(hits.normalizedPointAt(event));
  }
  if (movePinDrag(ctx, event)) {
    return;
  }
  moveSensor(ctx, event);
  updateHover(ctx, event);
};

// A dragged sensor dropped on the plan: pinned there (again, if it was).
const onMouseUp = ({ input }: PointerContext) => {
  const { groupAlign, calibration, layout } = input;
  if (input.bandEnd.drag) {
    input.bandEnd.drop(input.bandEnd.drag);
    return;
  }
  const drag = groupAlign.groupDrag ?? calibration.alignDrag;
  const target = drag && layout ? canvasToFraction(drag.at, layout) : null;
  if (groupAlign.groupDrag) {
    groupAlign.drop(target);
  } else if (calibration.alignDrag) {
    calibration.drop(target);
  }
};

// A click (not a pan) on the plan places the active sensor.
const onClick = ({ input, hits, refs }: PointerContext, event: CanvasMouseEvent) => {
  const press = refs.press.current;
  refs.press.current = null;
  const clicked = press != null && Math.hypot(event.clientX - press.x, event.clientY - press.y) <= CLICK_TOLERANCE;
  if (input.repair?.active) {
    // Only a click pressed in this tool - not the end of an area's drag.
    if (clicked) {
      input.repair.click(hits.itemAt(event), hits.normalizedPointAt(event));
    }
    return;
  }
  const { placement } = input;
  if (
    !placement ||
    placement.activeDeviceId === null ||
    !press ||
    Math.hypot(event.clientX - press.x, event.clientY - press.y) > CLICK_TOLERANCE
  ) {
    return;
  }
  const at = hits.normalizedPointAt(event);
  if (at && at.every((value) => value >= 0 && value <= 1)) {
    placement.onPlace(at[0], at[1]);
  }
};

export const useCanvasPointer = (input: CanvasPointerInput) => {
  const refs: PointerRefs = {
    drag: useRef<PointerRefs['drag']['current']>(null),
    sensorDrag: useRef<number | null>(null),
    press: useRef<PointerRefs['press']['current']>(null),
    fit: useRef<PointerRefs['fit']['current']>(null),
  };
  // Whether a pan is going on - for the render (the cursor); the ref is for the handlers.
  const [panning, setPanning] = useState(false);
  const ctx: HandlerContext = { input, hits: canvasHitTests(input), refs, setPanning };

  // The mouse anywhere on the page: a selection being dragged moves its
  // second corner, a pan follows the mouse; released, drags end.
  useWindowPointer(
    (event) => onWindowMove(ctx, event),
    () => onWindowUp(ctx),
  );

  return {
    /** Panning, or dragging a point onto its place. */
    dragging: Boolean(panning || input.calibration.alignDrag || input.groupAlign.groupDrag || input.bandEnd.drag),
    onMouseDown: (event: CanvasMouseEvent) => onMouseDown(ctx, event),
    onMouseMove: (event: CanvasMouseEvent) => onMouseMove(ctx, event),
    onMouseUp: () => onMouseUp(ctx),
    onMouseLeave: () => input.setHover(null),
    onClick: (event: CanvasMouseEvent) => onClick(ctx, event),
  };
};
