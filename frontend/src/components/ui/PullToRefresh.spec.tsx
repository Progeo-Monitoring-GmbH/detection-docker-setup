// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PullToRefresh from './PullToRefresh';
import { MAX_OFFSET, pullArc, pullArmed, pullOffset, pullTurn, TRIGGER_DISTANCE } from './pullToRefreshLogic';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let page: HTMLDivElement;
let root: Root;
const onRefresh = vi.fn();

/** The window is 900 px high: the pull's zone ends at 300. */
const TOP = 100;

type Point = { x: number; y: number };

/** A touch event of one finger (`at` null: the finger is lifted). */
const touch = (type: string, target: Element, at: Point | null, fingers = 1) => {
  const event = new Event(type, { bubbles: true });
  const finger = at ? { identifier: 1, clientX: at.x, clientY: at.y } : null;
  const touches = finger ? Array.from({ length: fingers }, (_, index) => ({ ...finger, identifier: index + 1 })) : [];
  Object.defineProperty(event, 'touches', { value: touches });
  act(() => {
    target.dispatchEvent(event);
  });
};

/** Finger down at `from`, moved down by `distance` in steps; not lifted. */
const drag = (target: Element, from: Point, distance: number, sideways = 0) => {
  touch('touchstart', target, from);
  for (let step = 1; step <= 10; step += 1) {
    touch('touchmove', target, { x: from.x + (sideways * step) / 10, y: from.y + (distance * step) / 10 });
  }
};

const lift = (target: Element) => touch('touchend', target, null);

const indicator = () => container.querySelector<HTMLElement>('[data-testid="pull-refresh"]')!;

beforeEach(() => {
  onRefresh.mockClear();
  Object.defineProperty(window, 'innerHeight', { value: 900, configurable: true });
  Object.defineProperty(window, 'scrollY', { value: 0, configurable: true });
  document.body.className = '';
  container = document.createElement('div');
  page = document.createElement('div');
  document.body.append(page, container);
  root = createRoot(container);
  act(() => root.render(<PullToRefresh onRefresh={onRefresh} />));
});

afterEach(() => {
  vi.useRealTimers();
  act(() => root.unmount());
  container.remove();
  page.remove();
});

describe('PullToRefresh', () => {
  it('is hidden until a finger pulls', () => {
    expect(indicator().dataset.phase).toBe('idle');
    expect(indicator().style.getPropertyValue('--pull-offset')).toBe('0px');
  });

  it('follows the finger: comes down, turns and fills its arc', () => {
    drag(page, { x: 400, y: TOP }, 60);
    expect(indicator().dataset.phase).toBe('pulling');
    const offset = parseFloat(indicator().style.getPropertyValue('--pull-offset'));
    const turn = parseFloat(indicator().style.getPropertyValue('--pull-turn'));
    const arc = parseFloat(indicator().style.getPropertyValue('--pull-arc'));

    touch('touchmove', page, { x: 400, y: TOP + 100 });

    expect(parseFloat(indicator().style.getPropertyValue('--pull-offset'))).toBeGreaterThan(offset);
    expect(parseFloat(indicator().style.getPropertyValue('--pull-turn'))).toBeGreaterThan(turn);
    expect(parseFloat(indicator().style.getPropertyValue('--pull-arc'))).toBeGreaterThan(arc);
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it('reloads when the finger lets go beyond the trigger distance', () => {
    drag(page, { x: 400, y: TOP }, TRIGGER_DISTANCE + 20);
    expect(indicator().dataset.phase).toBe('armed');
    expect(onRefresh).not.toHaveBeenCalled();

    lift(page);

    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(indicator().dataset.phase).toBe('loading');
  });

  it('does not reload when the finger lets go early or goes back up', () => {
    drag(page, { x: 400, y: TOP }, TRIGGER_DISTANCE - 40);
    lift(page);
    expect(indicator().dataset.phase).toBe('idle');

    drag(page, { x: 400, y: TOP }, TRIGGER_DISTANCE + 20);
    touch('touchmove', page, { x: 400, y: TOP + 30 });
    expect(indicator().dataset.phase).toBe('pulling');
    lift(page);

    expect(onRefresh).not.toHaveBeenCalled();
    expect(indicator().dataset.phase).toBe('idle');
  });

  it('starts in the upper third of the window only', () => {
    drag(page, { x: 400, y: 320 }, TRIGGER_DISTANCE + 60);
    expect(indicator().dataset.phase).toBe('idle');
    lift(page);
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it('leaves a scrolled page, sideways drags and a second finger alone', () => {
    Object.defineProperty(window, 'scrollY', { value: 40, configurable: true });
    drag(page, { x: 400, y: TOP }, TRIGGER_DISTANCE + 20);
    lift(page);
    Object.defineProperty(window, 'scrollY', { value: 0, configurable: true });

    drag(page, { x: 400, y: TOP }, 60, 200);
    expect(indicator().dataset.phase).toBe('idle');
    lift(page);

    drag(page, { x: 400, y: TOP }, TRIGGER_DISTANCE + 20);
    touch('touchstart', page, { x: 500, y: TOP }, 2);
    expect(indicator().dataset.phase).toBe('idle');
    lift(page);

    expect(onRefresh).not.toHaveBeenCalled();
  });

  it('leaves elements with a drag of their own, scrolled boxes and open dialogs alone', () => {
    page.innerHTML =
      '<input id="field" /><div data-no-pull-refresh><span id="own"></span></div><div id="box"><span id="inner"></span></div>';
    Object.defineProperty(page.querySelector('#box')!, 'scrollTop', { value: 25 });
    for (const id of ['field', 'own', 'inner']) {
      const target = page.querySelector(`#${id}`)!;
      drag(target, { x: 400, y: TOP }, TRIGGER_DISTANCE + 20);
      expect(indicator().dataset.phase).toBe('idle');
      lift(target);
    }

    document.body.classList.add('modal-open');
    drag(page, { x: 400, y: TOP }, TRIGGER_DISTANCE + 20);
    lift(page);

    expect(onRefresh).not.toHaveBeenCalled();
  });

  it('gives up when the reload did not happen', () => {
    vi.useFakeTimers();
    drag(page, { x: 400, y: TOP }, TRIGGER_DISTANCE + 20);
    lift(page);
    expect(indicator().dataset.phase).toBe('loading');

    act(() => {
      vi.advanceTimersByTime(9000);
    });

    expect(indicator().dataset.phase).toBe('idle');
  });
});

describe('pullToRefreshLogic', () => {
  it('moves the indicator with the finger, up to a limit', () => {
    expect(pullOffset(-20)).toBe(0);
    expect(pullOffset(100)).toBe(80);
    expect(pullOffset(5000)).toBe(MAX_OFFSET);
  });

  it('keeps turning beyond the trigger while the arc is full there', () => {
    expect(pullTurn(TRIGGER_DISTANCE * 2)).toBeGreaterThan(pullTurn(TRIGGER_DISTANCE));
    expect(pullArc(TRIGGER_DISTANCE * 2)).toBe(pullArc(TRIGGER_DISTANCE));
    expect(pullArc(TRIGGER_DISTANCE / 2)).toBe(pullArc(TRIGGER_DISTANCE) / 2);
    expect(pullArmed(TRIGGER_DISTANCE - 1)).toBe(false);
    expect(pullArmed(TRIGGER_DISTANCE)).toBe(true);
  });
});
