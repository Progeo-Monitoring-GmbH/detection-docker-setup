// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import {
  handleDetailKey,
  type DetailKeyTarget,
} from './measureEventDetailKeys';
import { EVENT_CLASSES } from './measureEvents';

const keyTarget = (
  changes: Partial<DetailKeyTarget> = {},
): DetailKeyTarget => ({
  activeClass: null,
  ratings: {},
  setRatings: vi.fn(),
  setActiveClass: vi.fn(),
  marking: false,
  markOpen: false,
  stopMarking: vi.fn(),
  confirmMark: vi.fn(),
  save: vi.fn(),
  step: vi.fn(),
  goNext: vi.fn(),
  ...changes,
});

/** A key pressed on `on` (default: the page background), handled like the window listener does. */
const press = (
  init: KeyboardEventInit,
  target: DetailKeyTarget,
  on: EventTarget = document.body,
) => {
  const event = new KeyboardEvent('keydown', {
    bubbles: true,
    cancelable: true,
    ...init,
  });
  const listener = (fired: Event) =>
    handleDetailKey(fired as KeyboardEvent, target);
  on.addEventListener('keydown', listener);
  on.dispatchEvent(event);
  on.removeEventListener('keydown', listener);
  return event;
};

describe('handleDetailKey', () => {
  it('1-7 pick a class row, then 0-4 set its level and release the row', () => {
    const target = keyTarget();
    expect(press({ key: '3' }, target).defaultPrevented).toBe(true);
    expect(target.setActiveClass).toHaveBeenCalledWith(EVENT_CLASSES[2]);

    const rating = keyTarget({ activeClass: 'leak', ratings: { step: 50 } });
    press({ key: '3' }, rating);
    expect(rating.setRatings).toHaveBeenCalledWith({ step: 50, leak: 75 });
    expect(rating.setActiveClass).toHaveBeenCalledWith(null);
  });

  it('a digit beyond the classes does nothing; the keypad counts as digits', () => {
    const target = keyTarget();
    expect(press({ key: '9' }, target).defaultPrevented).toBe(false);
    expect(target.setActiveClass).not.toHaveBeenCalled();

    // Num Lock off: the keypad's 4 reports ArrowLeft - still the level 100.
    const rating = keyTarget({ activeClass: 'box' });
    press({ key: 'ArrowLeft', code: 'Numpad4' }, rating);
    expect(rating.setRatings).toHaveBeenCalledWith({ box: 100 });
    expect(rating.step).not.toHaveBeenCalled();
  });

  it('[ ] and the arrows step through the sensors - [ ] also with AltGr', () => {
    const target = keyTarget();
    press({ key: '[' }, target);
    press({ key: ']', ctrlKey: true, altKey: true }, target);
    press({ key: 'ArrowRight' }, target);
    press({ key: 'ArrowLeft' }, target);
    expect(vi.mocked(target.step).mock.calls).toEqual([[-1], [1], [1], [-1]]);

    const modified = keyTarget();
    press({ key: ']', ctrlKey: true }, modified);
    press({ key: ']', metaKey: true }, modified);
    press({ key: 'ArrowRight', ctrlKey: true }, modified);
    expect(modified.step).not.toHaveBeenCalled();
  });

  it('N goes on to the next event, not while a marked region waits', () => {
    const target = keyTarget();
    press({ key: 'n' }, target);
    press({ key: 'N' }, target);
    expect(target.goNext).toHaveBeenCalledTimes(2);

    const marked = keyTarget({ marking: true, markOpen: true });
    press({ key: 'n' }, marked);
    expect(marked.goNext).not.toHaveBeenCalled();
  });

  it('Esc releases the class row first, then ends marking', () => {
    const active = keyTarget({ activeClass: 'step', marking: true });
    press({ key: 'Escape' }, active);
    expect(active.setActiveClass).toHaveBeenCalledWith(null);
    expect(active.stopMarking).not.toHaveBeenCalled();

    const marking = keyTarget({ marking: true });
    press({ key: 'Escape' }, marking);
    expect(marking.stopMarking).toHaveBeenCalled();
  });

  it('Enter saves on the page background, creates the marked region while its panel is open', () => {
    const target = keyTarget();
    expect(press({ key: 'Enter' }, target).defaultPrevented).toBe(true);
    expect(target.save).toHaveBeenCalled();

    const marked = keyTarget({ marking: true, markOpen: true });
    press({ key: 'Enter' }, marked);
    expect(marked.confirmMark).toHaveBeenCalled();
    expect(marked.save).not.toHaveBeenCalled();
  });

  it('Enter on a button outside the detail stays the button’s', () => {
    const button = document.createElement('button');
    document.body.append(button);
    const target = keyTarget();
    expect(press({ key: 'Enter' }, target, button).defaultPrevented).toBe(
      false,
    );
    expect(target.save).not.toHaveBeenCalled();

    const detail = document.createElement('div');
    detail.className = 'me-detail';
    const inside = document.createElement('button');
    detail.append(inside);
    document.body.append(detail);
    press({ key: 'Enter' }, target, inside);
    expect(target.save).toHaveBeenCalled();
    button.remove();
    detail.remove();
  });

  it('ignores held keys, typing and keys taken already', () => {
    const target = keyTarget();
    press({ key: '1', repeat: true }, target);
    const input = document.createElement('input');
    document.body.append(input);
    press({ key: '1' }, target, input);
    input.remove();
    const taken = new KeyboardEvent('keydown', { key: '1', cancelable: true });
    taken.preventDefault();
    handleDetailKey(taken, target);
    expect(target.setActiveClass).not.toHaveBeenCalled();
  });
});
