import { describe, expect, it } from 'vitest';
import { framePosition } from './FrameSlider';
import {
  fitBox,
  fittedPlanHeight,
  fullBox,
  isFull,
  MAX_ZOOM,
  MIN_FITTED_HEIGHT,
  panBox,
  zoomBox,
} from './planViewBox';

const full = fullBox(1600, 1200);

describe('plan view box', () => {
  it('keeps the zoom point in place', () => {
    const box = zoomBox(full, 2, 400, 300, full);
    expect(box).toEqual({ x: 200, y: 150, w: 800, h: 600 });
    // (400, 300) sits at the same relative spot as before: a quarter in.
    expect((400 - box.x) / box.w).toBeCloseTo(400 / 1600);
  });

  it('never zooms out beyond the plan or in beyond MAX_ZOOM', () => {
    expect(isFull(zoomBox(full, 0.2, 800, 600, full), full)).toBe(true);
    expect(zoomBox(full, 1000, 800, 600, full).w).toBeCloseTo(1600 / MAX_ZOOM);
  });

  it('pans with the pointer and stops at the plan edge', () => {
    const box = zoomBox(full, 2, 800, 600, full); // 400..1200 x 300..900
    expect(panBox(box, 100, -50, full)).toEqual({ x: 300, y: 350, w: 800, h: 600 });
    expect(panBox(box, 5000, 5000, full)).toEqual({ x: 0, y: 0, w: 800, h: 600 });
    expect(panBox(box, -5000, -5000, full)).toEqual({ x: 800, y: 600, w: 800, h: 600 });
  });

  it('fits an area centred in the plan proportions, within the plan and MAX_ZOOM', () => {
    // A wide area: its width (with the margin) decides; centred on it.
    expect(fitBox({ x: 700, y: 500, w: 200, h: 20 }, full)).toEqual({ x: 650, y: 397.5, w: 300, h: 225 });
    // Near the edge: moved back onto the plan.
    expect(fitBox({ x: 0, y: 0, w: 100, h: 300 }, full, 0)).toEqual({ x: 0, y: 0, w: 400, h: 300 });
    // A dot: MAX_ZOOM.
    expect(fitBox({ x: 800, y: 600, w: 0, h: 0 }, full).w).toBeCloseTo(1600 / MAX_ZOOM);
  });
});

describe('framePosition', () => {
  // Frames at 0, 10, 40 s (a gap after the second).
  const timestamps = [0, 10, 40];

  it('places frames evenly on the slider and moments between them in between', () => {
    expect(framePosition(timestamps, 0)).toBe(0);
    expect(framePosition(timestamps, 10_000)).toBe(0.5);
    expect(framePosition(timestamps, 25_000)).toBe(0.75);
    expect(framePosition(timestamps, 40_000)).toBe(1);
  });

  it('has no place for moments outside the frames', () => {
    expect(framePosition(timestamps, -1000)).toBeNaN();
    expect(framePosition(timestamps, 41_000)).toBeNaN();
  });
});

describe('fittedPlanHeight', () => {
  it('makes a wide plan as tall as the width needs', () => {
    // 1600 x 1200 in a 800 px card: 600 px, no bands beside it.
    expect(fittedPlanHeight(800, full, 900)).toBe(600);
  });

  it('stops a tall plan at the maximum and a very wide one at the minimum', () => {
    expect(fittedPlanHeight(800, fullBox(600, 1200), 700)).toBe(700);
    expect(fittedPlanHeight(800, fullBox(4000, 200), 700)).toBe(MIN_FITTED_HEIGHT);
  });

  it('keeps the maximum while the width or the plan is unknown', () => {
    expect(fittedPlanHeight(0, full, 480)).toBe(480);
    expect(fittedPlanHeight(800, fullBox(1, 0), 480)).toBe(480);
  });
});
