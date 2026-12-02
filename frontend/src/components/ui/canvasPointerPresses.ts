/**
 * The pieces of useCanvasPointer: what is under the mouse on the plan canvas
 * (hit tests) and what a press does in the mode in use (the presses, tried in
 * order - the first that takes the press wins, else it pans).
 */
import type { RefObject } from 'react';
import type { PinDrag } from './drawImageCanvas';
import {
  canvasToImage,
  canvasToNormalized,
  clientToCanvas,
  grabbedPoint,
  HOVER_TOLERANCE,
  nearestItem,
  normalizedToCanvas,
  normalizedToFraction,
  SENSOR_RADIUS,
  sensorAtPoint,
  type AlignmentValues,
  type CanvasLayout,
  type ImagePoint,
  type MarkerItem,
  type PlanImage,
  type PlanView,
  type PointTransform,
} from './imageCanvasGeometry';
import {
  alignKeyOf,
  canSelect,
  endKeyOf,
  insertingOf,
  pressSelectMode,
  type CanvasModes,
  type SensorPlacement,
} from './imageCanvasModes';
import type {
  useAreaSelection,
  useGroupAlign,
  usePlanScale,
  usePointCalibration,
} from './useImageCanvasEdits';
import type { SensorOrderRepair } from './useSensorOrderRepair';

export type CanvasMouseEvent = React.MouseEvent<HTMLCanvasElement>;
type ClientPoint = { clientX: number; clientY: number };

export type Hover = { index: number; x: number; y: number };

/** E + drag: one end of a dm sensor (its index in the items) being moved - `at` normalized. */
export type BandEndDrag = {
  index: number;
  which: 'start' | 'end';
  at: ImagePoint;
};

export type CanvasPointerInput = {
  canvasRef: RefObject<HTMLCanvasElement | null>;
  modes: CanvasModes;
  placement?: SensorPlacement;
  image: PlanImage | null;
  layout: CanvasLayout | null;
  transform: PointTransform | null;
  alignment: AlignmentValues;
  view: PlanView;
  /** Canvas units per screen pixel / screen pixels per canvas unit. */
  px: number;
  screenScale: number;
  panTo: (x: number, y: number) => void;
  /** A pan ends (its last move shown now). */
  endPan: () => void;
  /** F + drag: the area shown while dragging, and the one let go (canvas units). */
  fit: {
    setBox: (box: [ImagePoint, ImagePoint] | null) => void;
    onDone: (box: [ImagePoint, ImagePoint]) => void;
  };
  /** The measure points as stored / as shown (a group being aligned moved). */
  items: MarkerItem[];
  shownItems: MarkerItem[];
  area: ReturnType<typeof useAreaSelection>;
  calibration: ReturnType<typeof usePointCalibration>;
  groupAlign: ReturnType<typeof useGroupAlign>;
  scale: ReturnType<typeof usePlanScale>;
  setHover: (
    update: Hover | null | ((current: Hover | null) => Hover | null),
  ) => void;
  setInsertAt: (point: ImagePoint | null) => void;
  insertCut: (at: ImagePoint) => void;
  /** "Repair order": while it is on, the mouse is its own (areas, clicks, lines). */
  repair?: SensorOrderRepair;
  /** E + drag: the band end being moved, and what dropping it does. */
  bandEnd: {
    drag: BandEndDrag | null;
    setDrag: (drag: BandEndDrag | null) => void;
    drop: (drag: BandEndDrag) => void;
  };
};

// -- where the mouse is ------------------------------------------------------

/** Where the mouse is - in canvas units, image pixels or normalized. */
const canvasPositions = (input: CanvasPointerInput) => {
  const { canvasRef, layout, transform } = input;
  /** Canvas unit (logical) under the mouse - the canvas is shown at any width. */
  const canvasPointAt = (event: ClientPoint) => {
    const canvas = canvasRef.current;
    return canvas
      ? clientToCanvas(event, canvas.getBoundingClientRect())
      : null;
  };
  /** Image pixel under the mouse: null outside the plan - or moved onto it (a selection ends at its edge). */
  const imagePointAt = (event: ClientPoint, onPlan = false) => {
    const at = canvasPointAt(event);
    return at && layout && input.image
      ? canvasToImage(at, layout, input.image, onPlan)
      : null;
  };
  /** Normalized position (nx/ny) under the mouse. */
  const normalizedPointAt = (event: ClientPoint) => {
    const at = canvasPointAt(event);
    return at && transform ? canvasToNormalized(at, transform) : null;
  };
  return { canvasPointAt, imagePointAt, normalizedPointAt };
};

/** What is under the mouse: a placed sensor, a measure point / dm line. */
const canvasTargets = (
  input: CanvasPointerInput,
  canvasPointAt: (event: ClientPoint) => ImagePoint | null,
) => {
  const { transform, placement } = input;
  /** The placed sensor under the mouse (topmost), if any. */
  const sensorAt = (event: ClientPoint) => {
    const at = canvasPointAt(event);
    return placement && transform && at
      ? sensorAtPoint(
          placement.sensors,
          at,
          transform,
          (SENSOR_RADIUS + 3) * input.px,
        )
      : null;
  };
  /** Index (into items) of the measure point / dm line under the mouse - the
   * closest within HOVER_TOLERANCE screen pixels - or null. */
  const itemAt = (event: ClientPoint) => {
    const at = canvasPointAt(event);
    return placement || !transform || !at
      ? null
      : nearestItem(
          input.shownItems,
          at,
          transform,
          HOVER_TOLERANCE * input.px,
        );
  };
  /** "Align" (A, L): the sensor under the mouse (as shown) and the grabbed
   * point on it - normalized, as stored; on a dm line where it was grabbed. */
  const grabAt = (event: ClientPoint): PinDrag<'index'> | null => {
    const index = itemAt(event);
    const at = canvasPointAt(event);
    if (index === null || !transform || !at) {
      return null;
    }
    return {
      index,
      source: grabbedPoint(
        input.items[index],
        input.shownItems[index],
        at,
        transform,
      ),
      at,
    };
  };
  return { sensorAt, itemAt, grabAt };
};

/** The hit tests of the canvas: where the mouse is, and what is under it. */
export const canvasHitTests = (input: CanvasPointerInput) => {
  const positions = canvasPositions(input);
  return {
    ...positions,
    ...canvasTargets(input, positions.canvasPointAt),
  };
};

/** The pointer's own state between press, moves and release (refs: read by the handlers). */
export type PointerRefs = {
  /** Panning: where the press started and the pan then. */
  drag: RefObject<{
    startX: number;
    startY: number;
    startOffsetX: number;
    startOffsetY: number;
  } | null>;
  /** Placement: the sensor being dragged. */
  sensorDrag: RefObject<number | null>;
  /** Where a press on the plan started (a click places / acts, a drag pans). */
  press: RefObject<{ x: number; y: number } | null>;
  /** F + drag: the area being dragged (canvas units). */
  fit: RefObject<[ImagePoint, ImagePoint] | null>;
};

export type PointerContext = {
  input: CanvasPointerInput;
  hits: ReturnType<typeof canvasHitTests>;
  refs: PointerRefs;
};

// -- pressing on the plan: the first of these that takes the press, else it pans --

// I held: a click inserts the cut points there.
const pressInsert = (
  { input, hits }: PointerContext,
  event: CanvasMouseEvent,
) => {
  if (!insertingOf(input.modes)) {
    return false;
  }
  const at = hits.normalizedPointAt(event);
  if (at && !input.area.editBusy) {
    input.setInsertAt(at);
    input.insertCut(at);
  }
  return true;
};

// Group alignment (L): a press on one of its points drags it to its
// place (elsewhere, or with Shift, it pans).
const pressGroupPoint = (
  { input, hits }: PointerContext,
  event: CanvasMouseEvent,
) => {
  const { group } = input.groupAlign;
  if (!group || event.shiftKey || !input.image) {
    return false;
  }
  const grabbed = hits.grabAt(event);
  const id = grabbed ? Number(input.items[grabbed.index].point.id) : NaN;
  if (!grabbed || !group.ids.has(id)) {
    return false;
  }
  const source = normalizedToFraction(
    grabbed.source,
    input.alignment,
    input.image,
  );
  input.groupAlign.setGroupDrag({ id, source, at: grabbed.at });
  input.setHover(null);
  return true;
};

// Image edit (C / X) or a point selection (D / O / L held, then on until
// its button, Cancel or Esc): a drag selects the area - a new one
// replaces it, Shift + drag still pans.
const pressSelect = (
  { input, hits }: PointerContext,
  event: CanvasMouseEvent,
) => {
  const { modes, area } = input;
  const mode = pressSelectMode(modes);
  if (
    !mode ||
    !canSelect(modes.caps, mode) ||
    area.editBusy ||
    event.shiftKey
  ) {
    return false;
  }
  const at = hits.imagePointAt(event, true);
  if (at) {
    area.startSelection(mode, at);
    input.setHover(null);
  }
  return true;
};

// E held (dm plan): a press on a band drags its nearer end - start or end.
const pressBandEnd = (
  { input, hits }: PointerContext,
  event: CanvasMouseEvent,
) => {
  const { transform } = input;
  if (!endKeyOf(input.modes)) {
    return false;
  }
  const index = hits.itemAt(event);
  const at = hits.canvasPointAt(event);
  const shown = index === null ? null : input.shownItems[index];
  if (index === null || !at || !transform || !shown?.end) {
    return false;
  }
  const distance = (point: ImagePoint) => {
    const [x, y] = normalizedToCanvas(point, transform);
    return Math.hypot(x - at[0], y - at[1]);
  };
  const which = distance(shown.start) <= distance(shown.end) ? 'start' : 'end';
  input.bandEnd.setDrag({
    index,
    which,
    at: canvasToNormalized(at, transform),
  });
  input.setHover(null);
  return true;
};

// A held: a press on a sensor drags it to its place (elsewhere it pans).
const pressAlign = (
  { input, hits }: PointerContext,
  event: CanvasMouseEvent,
) => {
  const grabbed =
    alignKeyOf(input.modes) &&
    !input.groupAlign.group &&
    input.scale.tool !== 'reference'
      ? hits.grabAt(event)
      : null;
  if (!grabbed) {
    return false;
  }
  input.calibration.grab(grabbed);
  input.setHover(null);
  return true;
};

// R held (or the reference tool): a press sets the reference point;
// M held: a press picks a calibration point.
const pressScale = (
  { input, hits }: PointerContext,
  event: CanvasMouseEvent,
) => {
  const { modes, scale } = input;
  const reference = modes.heldKey === 'r' || scale.tool === 'reference';
  if (!modes.caps.canScale || !(reference || modes.heldKey === 'm')) {
    return false;
  }
  const at = hits.imagePointAt(event);
  if (at) {
    (reference ? scale.setReference : scale.pickCalibration)(at);
  }
  return true;
};

// Placing sensors: a press on a placed one drags it; elsewhere a click
// places the active one (see onClick) and a drag pans.
const pressPlacement = (
  { input, hits, refs }: PointerContext,
  event: CanvasMouseEvent,
) => {
  const { placement } = input;
  if (!placement || input.scale.tool !== 'pan') {
    return false;
  }
  const sensor = hits.sensorAt(event);
  if (sensor) {
    refs.sensorDrag.current = sensor.deviceId;
    placement.onSelect(sensor.deviceId);
    return true;
  }
  refs.press.current = { x: event.clientX, y: event.clientY };
  return false;
};

/** The presses of the plan's modes, in the order they are tried. */
export const PLAN_PRESSES = [
  pressInsert,
  pressGroupPoint,
  pressSelect,
  pressBandEnd,
  pressAlign,
  pressScale,
  pressPlacement,
];
