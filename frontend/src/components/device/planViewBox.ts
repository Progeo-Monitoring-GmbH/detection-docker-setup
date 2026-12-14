/**
 * Zoom and pan of the plan overlay (LageplanZoneOverlay) as its SVG viewBox:
 * the part of the plan image (image pixels) that is shown. Zooming keeps the
 * point under the cursor in place; the box never leaves the image.
 */

export type ViewBox = { x: number; y: number; w: number; h: number };

/** How far in the plan can be zoomed (box width : image width). */
export const MAX_ZOOM = 20;

export const fullBox = (width: number, height: number): ViewBox => ({ x: 0, y: 0, w: width, h: height });

export const isFull = (box: ViewBox, full: ViewBox) => box.w >= full.w && box.h >= full.h;

const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high);

/** The box moved back onto the image. */
const keepInside = (box: ViewBox, full: ViewBox): ViewBox => ({
  ...box,
  x: clamp(box.x, full.x, full.x + full.w - box.w),
  y: clamp(box.y, full.y, full.y + full.h - box.h),
});

/** Zoomed by `factor` (> 1: in) around the plan point (px, py). */
export const zoomBox = (box: ViewBox, factor: number, px: number, py: number, full: ViewBox): ViewBox => {
  const w = clamp(box.w / factor, full.w / MAX_ZOOM, full.w);
  const ratio = w / box.w;
  return keepInside(
    { x: px - (px - box.x) * ratio, y: py - (py - box.y) * ratio, w, h: box.h * ratio },
    full,
  );
};

/**
 * The box that shows `area` (plan units) whole, centred, with `margin` (share
 * of its size) around it - in the plan's proportions, at most MAX_ZOOM, never
 * off the image.
 */
export const fitBox = (area: ViewBox, full: ViewBox, margin = 0.25): ViewBox => {
  const aspect = full.h / full.w;
  const w = clamp(Math.max(area.w, area.h / aspect) * (1 + 2 * margin), full.w / MAX_ZOOM, full.w);
  const h = w * aspect;
  return keepInside({ x: area.x + area.w / 2 - w / 2, y: area.y + area.h / 2 - h / 2, w, h }, full);
};

/** Moved by (dx, dy) plan units - the plan follows the pointer. */
export const panBox = (box: ViewBox, dx: number, dy: number, full: ViewBox): ViewBox =>
  keepInside({ ...box, x: box.x - dx, y: box.y - dy }, full);

export const viewBoxAttribute = (box: ViewBox) => `${box.x} ${box.y} ${box.w} ${box.h}`;

/** The lowest overlay a fitted plan gets - very wide plans stay usable. */
export const MIN_FITTED_HEIGHT = 240;

/**
 * The overlay height at which the whole plan (`full`) fills `width` - so a
 * plan that is wide for its card leaves no empty bands beside it - between
 * MIN_FITTED_HEIGHT and `maxHeight` (a tall plan keeps bands instead of
 * growing past it). `maxHeight` while the width or the plan is unknown.
 */
export const fittedPlanHeight = (width: number, full: ViewBox, maxHeight: number) => {
  if (!(width > 0) || !(full.w > 0) || !(full.h > 0)) {
    return maxHeight;
  }
  return Math.round(clamp((width * full.h) / full.w, Math.min(MIN_FITTED_HEIGHT, maxHeight), maxHeight));
};

/** Zoom factor of one wheel step (lines count as 16 pixels). */
export const wheelZoomFactor = (event: Pick<WheelEvent, 'deltaMode' | 'deltaY'>) => {
  const delta = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY;
  return Math.exp(-delta * 0.0015);
};

type ClientPoint = { x: number; y: number };

/**
 * Two fingers: the zoom by how far apart they moved (`previous` -> `moved`,
 * the other finger at `other`); null while they touch.
 */
export const pinchFactor = (previous: ClientPoint, moved: ClientPoint, other: ClientPoint) => {
  const before = Math.hypot(previous.x - other.x, previous.y - other.y);
  const after = Math.hypot(moved.x - other.x, moved.y - other.y);
  return before > 0 && after > 0 ? after / before : null;
};
