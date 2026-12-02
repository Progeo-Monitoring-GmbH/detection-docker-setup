/**
 * The frame slider's measure events shown or hidden - all of them, or single
 * classes (their legend entries are the switches). They take room in the
 * slider, so the choice is remembered in this browser.
 */
import { useState } from 'react';
import { isEventHidden, NONE_HIDDEN, type HiddenEvents } from './frameSliderMath';

const STORAGE_KEY = 'progeo_frame_slider_hidden_events';

/** The stored choice - none hidden when there is none or it can't be read. */
const storedChoice = (): HiddenEvents => {
  try {
    const value = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');
    if (value && typeof value.all === 'boolean' && Array.isArray(value.kinds)) {
      return { all: value.all, kinds: value.kinds.filter((kind: unknown) => typeof kind === 'string') };
    }
  } catch {
    // Storage blocked or a broken value: show everything.
  }
  return NONE_HIDDEN;
};

export const useHiddenEvents = () => {
  const [hidden, setHidden] = useState(storedChoice);
  const update = (next: HiddenEvents) => {
    setHidden(next);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Not remembered - it still applies on this page.
    }
  };
  return {
    hidden,
    toggleAll: () => update({ ...hidden, all: !hidden.all }),
    // A hidden class (also while all are hidden) is shown - with the others
    // not hidden one by one; a shown one is hidden.
    toggleKind: (kind: string) =>
      update({
        all: false,
        kinds: isEventHidden(hidden, kind)
          ? hidden.kinds.filter((each) => each !== kind)
          : [...hidden.kinds, kind],
      }),
  };
};
