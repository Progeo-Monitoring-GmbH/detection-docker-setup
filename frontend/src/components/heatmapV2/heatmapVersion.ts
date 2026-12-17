import { useState } from 'react';

export type HeatmapVersion = 'v1' | 'v2';

const STORAGE_KEY = 'progeo.heatmap.version';

/** smartex® dm has no v2 (its sensors are band lines) - mirrors heatmap_slices.NO_V2_TYPES. */
export const heatmapV2Available = (projectType: number | null | undefined) => projectType !== 1;

const stored = (): HeatmapVersion => {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'v1' ? 'v1' : 'v2';
  } catch {
    return 'v2';
  }
};

/**
 * Which heatmap the Analyse page shows: v2 is the default; only staff can
 * switch to v1 (kept in the browser). A product without v2 always gets v1.
 */
export const useHeatmapVersion = (isStaff: boolean, projectType: number | null | undefined) => {
  const [picked, setPicked] = useState<HeatmapVersion>(stored);
  const available = heatmapV2Available(projectType);
  const version: HeatmapVersion = !available ? 'v1' : isStaff ? picked : 'v2';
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
