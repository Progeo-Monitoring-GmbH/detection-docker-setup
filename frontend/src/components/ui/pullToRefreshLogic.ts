/** Pull-to-refresh (PullToRefresh.tsx): where a pull may start, and what its
 * distance means for the indicator. */

/** A pull starts in the upper third of the window. */
export const START_ZONE = 1 / 3;
/** Finger travel (px) from which letting go reloads the page. */
export const TRIGGER_DISTANCE = 140;
/** Travel (px) before the direction of a touch is judged. */
export const SLOP = 10;
/** The indicator follows the finger a little slower, this far (px) at most. */
export const MAX_OFFSET = 150;
const FOLLOW = 0.8;
/** Degrees the spinner turns per px of travel - also beyond the trigger. */
const TURN_PER_PX = 2.2;
/** The arc's length at the trigger, of 100 (a gap stays: its turning shows). */
const FULL_ARC = 75;

/** Where a drag belongs to the element: fields, drawings, maps, charts - and
 * whatever opts out with `data-no-pull-refresh`. */
const OWN_DRAG =
  'input, textarea, select, [contenteditable="true"], canvas, .leaflet-container, .js-plotly-plot, [data-no-pull-refresh]';

/** How far the indicator has come down (px). */
export const pullOffset = (distance: number) => Math.min(MAX_OFFSET, Math.max(0, distance) * FOLLOW);

/** The spinner's angle (deg): it turns with the finger. */
export const pullTurn = (distance: number) => Math.max(0, distance) * TURN_PER_PX;

/** The arc's length (of 100): it grows until the trigger is reached. */
export const pullArc = (distance: number) =>
  Math.min(1, Math.max(0, distance) / TRIGGER_DISTANCE) * FULL_ARC;

/** Letting go at this distance reloads the page. */
export const pullArmed = (distance: number) => distance >= TRIGGER_DISTANCE;

/** A vertical drag on the element scrolls (or would) - it is not the
 * element's own gesture (`touch-action: none` of pads, sliders, plans). */
const pansVertically = (element: Element) => {
  const action = window.getComputedStyle(element).touchAction;
  return !action || action === 'auto' || action === 'manipulation' || action.includes('pan-y');
};

/**
 * May a touch that starts on `target` at `clientY` become a pull? Only in the
 * upper third of the window, with nothing scrolled (there a drag down scrolls
 * back up), no dialog open and not on an element with a drag of its own.
 */
export const canStartPull = (target: EventTarget | null, clientY: number): boolean => {
  if (clientY > window.innerHeight * START_ZONE || window.scrollY > 0) {
    return false;
  }
  if (document.body.classList.contains('modal-open')) {
    return false;
  }
  if (!(target instanceof Element) || target.closest(OWN_DRAG)) {
    return false;
  }
  for (let element: Element | null = target; element; element = element.parentElement) {
    if (element.scrollTop > 0 || !pansVertically(element)) {
      return false;
    }
  }
  return true;
};
