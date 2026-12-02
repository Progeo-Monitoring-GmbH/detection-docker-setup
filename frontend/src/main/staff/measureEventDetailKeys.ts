import { useEffect } from 'react';
import { isTypingTarget } from '../../components/ui/keys';
import { useLatestRef } from '../../components/ui/useLatestRef';
import {
  EVENT_CLASSES,
  pressedDigit,
  type EventClass,
  type RatingLevel,
  type Ratings,
} from './measureEvents';

/** What the detail's keys read and do - the newest state, read on each key. */
export type DetailKeyTarget = {
  activeClass: EventClass | null;
  ratings: Ratings;
  setRatings: (ratings: Ratings) => void;
  setActiveClass: (cls: EventClass | null) => void;
  marking: boolean;
  /** A marked region waits for "create" (the mark panel is open). */
  markOpen: boolean;
  stopMarking: () => void;
  confirmMark: () => void;
  save: () => void;
  step: (delta: number) => void;
  goNext: () => void;
};

type KeyAction = (event: KeyboardEvent, target: DetailKeyTarget) => void;

/** The keys picking a class row: 1 to the number of classes (1-7). */
const CLASS_KEYS = new RegExp(`^[1-${EVENT_CLASSES.length}]$`);

const KEY_LEVELS: Record<string, RatingLevel> = {
  '0': 0,
  '1': 25,
  '2': 50,
  '3': 75,
  '4': 100,
};

const BRACKET_STEPS = new Map([
  ['[', -1],
  [']', 1],
]);

/** [ ] step through the sensors - on a German keyboard they come with AltGr (Ctrl + Alt). */
const bracketAllowed = (event: KeyboardEvent) => {
  const altGr = event.ctrlKey && event.altKey;
  return !event.metaKey && (altGr || !(event.ctrlKey || event.altKey));
};

const onDigit = (
  event: KeyboardEvent,
  digit: string,
  target: DetailKeyTarget,
) => {
  const active = target.activeClass;
  if (active && digit in KEY_LEVELS) {
    // 1-7 always pick a row, then 0-4 set a level in it and release the
    // row: the next digit picks a row again (1 3 2 2 = leak 75, step 50).
    event.preventDefault();
    target.setRatings({ ...target.ratings, [active]: KEY_LEVELS[digit] });
    target.setActiveClass(null);
  } else if (CLASS_KEYS.test(digit)) {
    event.preventDefault();
    target.setActiveClass(EVENT_CLASSES[Number(digit) - 1]);
  }
};

const arrow =
  (delta: number): KeyAction =>
  (event, target) => {
    event.preventDefault();
    target.step(delta);
  };

const nextEvent: KeyAction = (_event, target) => {
  // Not while a marked region waits for "create".
  if (!target.markOpen) {
    target.goNext();
  }
};

const escape: KeyAction = (_event, target) => {
  if (target.activeClass) {
    target.setActiveClass(null);
  } else if (target.marking) {
    target.stopMarking();
  }
};

const enter: KeyAction = (event, target) => {
  // Only on the page background or inside the detail: elsewhere a focused
  // button or select keeps its own Enter. In the detail a clicked level
  // button must not toggle again, so the click is prevented.
  const element = event.target;
  if (
    element === document.body ||
    (element instanceof Element &&
      element.closest('.me-detail, .me-keys-scope'))
  ) {
    event.preventDefault();
    // The open mark panel takes Enter: it creates the event, no rating is saved.
    if (target.markOpen) {
      target.confirmMark();
    } else {
      target.save();
    }
  }
};

/** The keys without Ctrl, Alt or ⌘ besides the digits. */
const PLAIN_KEYS = new Map<string, KeyAction>([
  ['ArrowLeft', arrow(-1)],
  ['ArrowRight', arrow(1)],
  ['n', nextEvent],
  ['N', nextEvent],
  ['Escape', escape],
  ['Enter', enter],
]);

/** Taken by someone else already (a focused widget), typed, or held down. */
const ignored = (event: KeyboardEvent) =>
  event.defaultPrevented || event.repeat || isTypingTarget(event.target);

const withModifier = (event: KeyboardEvent) =>
  event.ctrlKey || event.metaKey || event.altKey;

/** One key on the detail: 1-7 and 0-4 rate, [ ] ← → step, N next event, Esc, Enter. */
export const handleDetailKey = (
  event: KeyboardEvent,
  target: DetailKeyTarget,
) => {
  if (ignored(event)) {
    return;
  }
  const bracket = BRACKET_STEPS.get(event.key);
  if (bracket !== undefined) {
    if (bracketAllowed(event)) {
      event.preventDefault();
      target.step(bracket);
    }
    return;
  }
  if (withModifier(event)) {
    return;
  }
  // Before the arrows: with Num Lock off the keypad's 4 and 6 report ArrowLeft/Right.
  const digit = pressedDigit(event);
  if (digit !== null) {
    onDigit(event, digit, target);
    return;
  }
  PLAIN_KEYS.get(event.key)?.(event, target);
};

/** Keys, like the Analyse page's: one listener on the window, reading the newest state. */
export const useDetailKeys = (target: DetailKeyTarget) => {
  const latest = useLatestRef(target);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) =>
      handleDetailKey(event, latest.current);
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [latest]);
};
