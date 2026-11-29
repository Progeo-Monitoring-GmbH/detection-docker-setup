import { useCallback, useSyncExternalStore } from 'react';
import { useAuth } from '../../../hooks/CoreAuthProvider.tsx';
import { staffFlags } from '../../main/access';
import { READING_UNITS, type ReadingUnit } from './readingUnit';

/**
 * The unit readings are shown in (readingUnit.ts). Everyone sees ratios to
 * the threshold; staff (not while viewing as a user) can switch to mV or Ω.
 * The staff choice is a convenience of this browser (localStorage) and is
 * shared by every component on the page.
 */

const STORAGE_KEY = 'progeo.readingUnit';

const listeners = new Set<() => void>();

const readStored = (): ReadingUnit => {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    return READING_UNITS.includes(stored as ReadingUnit) ? (stored as ReadingUnit) : 'ratio';
  } catch {
    return 'ratio';
  }
};

let current: ReadingUnit | null = null;

const snapshot = (): ReadingUnit => {
  if (current === null) {
    current = readStored();
  }
  return current;
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** Sets the staff unit for every component (and remembers it). */
const setStoredReadingUnit = (unit: ReadingUnit) => {
  current = unit;
  try {
    window.localStorage.setItem(STORAGE_KEY, unit);
  } catch {
    // Without storage the choice lasts until the page is reloaded.
  }
  listeners.forEach((listener) => listener());
};

/** The next unit of the staff toggle: ratio -> mV -> Ω -> ratio. */
export const nextReadingUnit = (unit: ReadingUnit): ReadingUnit =>
  READING_UNITS[(READING_UNITS.indexOf(unit) + 1) % READING_UNITS.length];

const useReadingUnit = () => {
  // Cleared while a staff member views the portal as a user (auth.user).
  const { isStaffOrSuperuser } = staffFlags(useAuth()?.user);
  const stored = useSyncExternalStore(subscribe, snapshot, () => 'ratio' as ReadingUnit);
  const setUnit = useCallback((unit: ReadingUnit) => setStoredReadingUnit(unit), []);
  return {
    /** The unit to show - always "ratio" for non-staff. */
    unit: isStaffOrSuperuser ? stored : ('ratio' as ReadingUnit),
    /** Staff may switch (TopBar). */
    canSwitch: isStaffOrSuperuser,
    setUnit,
  };
};

export default useReadingUnit;
