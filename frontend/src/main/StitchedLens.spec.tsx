// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ScreenImage } from './screenReview';
import StitchedScreenshot from './StitchedScreenshot';
import { wheelFactorOf } from './useScreenZoom';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

// Two parts of 900 page px; shown 450 px tall: scale 0.5.
const page: ScreenImage = {
  file: 'pc-staff-de-demo-page.png',
  device: 'pc',
  role: 'staff',
  language: 'de',
  action: 'Demo page',
  path: '/demo/',
  viewport: [1000, 900],
  width: 1000,
  height: 1800,
  errors: [],
};

const show = (lens: number | null) =>
  act(() =>
    root.render(
      <StitchedScreenshot
        src="blob:demo"
        image={page}
        partHeight={450}
        lens={lens}
      />,
    ),
  );

const lensElement = () =>
  container.querySelector<HTMLElement>('[data-testid="stitched-lens"]');

// jsdom lays nothing out: every box is at 0,0 - the point is the pointer / scale.
const pointAt = (target: Element, clientX: number, clientY: number) =>
  act(() => {
    target.dispatchEvent(
      new MouseEvent('pointermove', { bubbles: true, clientX, clientY }),
    );
  });

const part = (index: number) =>
  container.querySelector(`[data-slice-index="${index}"]`) as Element;

describe('StitchedScreenshot lens', () => {
  it('shows nothing without the lens', () => {
    show(null);
    pointAt(part(0), 100, 50);
    expect(lensElement()).toBeNull();
  });

  it('magnifies the page point under the pointer - on the second part too', () => {
    show(3);
    pointAt(part(1), 100, 50);
    const lens = lensElement();
    expect(lens).not.toBeNull();
    // Page point (200, 900 + 100), lens scale 0.5 × 3 = 1.5, lens 240 px.
    expect(lens?.style.backgroundSize).toBe('1500px 2700px');
    expect(lens?.style.backgroundPosition).toBe('-180px -1380px');
    expect(lens?.style.left).toBe('-20px');
    expect(lens?.textContent).toContain('3×');
  });

  it('hides off the parts and when switched off', () => {
    show(3);
    pointAt(part(0), 100, 50);
    expect(lensElement()).not.toBeNull();
    pointAt(container.querySelector('.stitched') as Element, 100, 50);
    expect(lensElement()).toBeNull();
    pointAt(part(0), 100, 50);
    show(null);
    expect(lensElement()).toBeNull();
    show(3);
    expect(lensElement()).toBeNull();
  });
});

describe('wheelFactorOf', () => {
  it('zooms in up, out down - at most 25 % a turn', () => {
    expect(wheelFactorOf(-100)).toBeGreaterThan(1);
    expect(wheelFactorOf(100)).toBeLessThan(1);
    expect(wheelFactorOf(-5000)).toBe(1.25);
    expect(wheelFactorOf(5000)).toBe(0.8);
  });
});
