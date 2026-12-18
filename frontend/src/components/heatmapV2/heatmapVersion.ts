import { useState } from 'react';

export type HeatmapVersion = 'v1' | 'v2';

const STORAGE_KEY = 'progeo.heatmap.version';

/** smartex® dm has no v2 (its sensors are band lines) - mirrors heatmap_slices.NO_V2_TYPES. */
const heatmapV2Available = (projectType: number | null | undefined) => projectType !== 1;

const stored = (): HeatmapVersion => {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'v2' ? 'v2' : 'v1';
  } catch {
    return 'v1';
  }
};

/**
 * Which heatmap the Analyse page shows: v1 is the default for everyone;
 * only staff can switch to v2 (kept in the browser). A product without v2
 * always gets v1.
 */
export const useHeatmapVersion = (isStaff: boolean, projectType: number | null | undefined) => {
  const [picked, setPicked] = useState<HeatmapVersion>(stored);
  const available = heatmapV2Available(projectType);
  const version: HeatmapVersion = available && isStaff ? picked : 'v1';
  const pick = (next: HeatmapVersion) => {
    setPicked(next);
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // private mode: only for this page
    }
  };
  return { version, canSwitch: isStaff && available, pick };
};
