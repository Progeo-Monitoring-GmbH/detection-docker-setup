/**
 * The frame slider's animation (FrameSlider): steps through the frames,
 * toggled by its button or the space bar.
 */
import { type RefObject, useCallback, useEffect, useState } from 'react';
import { announceKey } from '../ui/KeyHints';
import { useLatestRef } from '../ui/useLatestRef';

/** Time per frame while the animation runs. */
export const ANIMATION_FRAME_MS = 200;

/** Keys typed into these go to them, not to the animation. */
const typesText = (target: EventTarget | null) => {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  if (
    target.isContentEditable ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement
  ) {
    return true;
  }
  return (
    target instanceof HTMLInputElement &&
    target.type !== 'range' &&
    target.type !== 'checkbox'
  );
};

/** The space bar toggles the animation - unless the user is typing, or a
 * button or link has the focus (space presses it; this one toggles via its
 * click). */
const isPlayToggleKey = (event: KeyboardEvent) =>
  (event.code === 'Space' || event.key === ' ') &&
  !event.repeat &&
  !event.ctrlKey &&
  !event.altKey &&
  !event.metaKey &&
  !typesText(event.target) &&
  !(
    event.target instanceof HTMLButtonElement ||
    event.target instanceof HTMLAnchorElement
  );

/**
 * Animation over `count` frames: `toggle` starts it - from the start again
 * when it is at the end - and stops it; it stops by itself at the last frame
 * and whenever it can't play. The space bar toggles it too.
 */
export const useFramePlayback = ({
  count,
  index,
  onChange,
  canPlay,
  playKey,
  rootRef,
}: {
  count: number;
  index: number;
  onChange: (index: number) => void;
  canPlay: boolean;
  playKey: boolean;
  /** The slider - inside a hidden part of the page (a preloaded tab) the
   * space bar is not its. */
  rootRef: RefObject<HTMLElement | null>;
}) => {
  const [playing, setPlaying] = useState(false);
  // Stops with the export (disabled) or when there's nothing to play - while
  // rendering, so it doesn't play on after the export.
  if (playing && !canPlay) {
    setPlaying(false);
  }
  // The interval and the key handler read the latest values.
  const latest = useLatestRef({ playing, index, onChange });

  const toggle = useCallback(() => {
    if (latest.current.playing) {
      setPlaying(false);
      return;
    }
    if (latest.current.index >= count - 1) {
      latest.current.onChange(0); // at the end: play from the start
    }
    setPlaying(true);
  }, [count, latest]);

  useAnimationTimer({ playing, setPlaying, count, latest });
  usePlayKey({ enabled: canPlay && playKey, rootRef, toggle });

  return { playing, toggle };
};

/** While `playing`: a step to the next frame every ANIMATION_FRAME_MS -
 * stopped at the last one. */
const useAnimationTimer = ({
  playing,
  setPlaying,
  count,
  latest,
}: {
  playing: boolean;
  setPlaying: (playing: boolean) => void;
  count: number;
  /** The frame shown and its change - the latest, read by each tick. */
  latest: RefObject<{ index: number; onChange: (index: number) => void }>;
}) => {
  useEffect(() => {
    if (!playing) {
      return undefined;
    }
    const timer = window.setInterval(() => {
      const next = latest.current.index + 1;
      if (next >= count) {
        setPlaying(false);
        return;
      }
      latest.current.index = next; // the next tick may come before the re-render
      latest.current.onChange(next);
      if (next === count - 1) {
        setPlaying(false);
      }
    }, ANIMATION_FRAME_MS);
    return () => window.clearInterval(timer);
  }, [playing, setPlaying, count, latest]);
};

/** The space bar calls `toggle` while `enabled` - not while the slider
 * (`rootRef`) is inside a hidden part of the page. */
const usePlayKey = ({
  enabled,
  rootRef,
  toggle,
}: {
  enabled: boolean;
  rootRef: RefObject<HTMLElement | null>;
  toggle: () => void;
}) => {
  useEffect(() => {
    if (!enabled) {
      return undefined;
    }
    const onKey = (event: KeyboardEvent) => {
      if (isPlayToggleKey(event) && !rootRef.current?.closest('[hidden]')) {
        event.preventDefault(); // no page scroll
        toggle();
        announceKey('play');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [enabled, rootRef, toggle]);
};
