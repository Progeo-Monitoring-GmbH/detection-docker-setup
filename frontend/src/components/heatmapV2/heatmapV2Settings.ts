/* Heatmap v2: the viewer's display settings and their defaults - shared by
 * HeatmapV2.tsx, its controls (HeatmapV2Controls.tsx) and its hooks. */
import { DEFAULT_COLOR, type ColorSettings } from './heatmapV2Model';
import { DEFAULT_LAMBDA, DEFAULT_LOCAL_COUNT, type Method } from './potentialInterpolation';
import type { MapLayers } from './heatmapV2MapCanvas';

export const DAY_MS = 86_400_000;

export type Settings = ColorSettings & {
  method: Method;
  lambda: number;
  localCount: number;
  showSurface: boolean;
  transparency: number;
  fade: boolean;
  isolines: boolean;
  interval: number | 'auto';
  contourColor: MapLayers['contourColor'];
  contourWidth: number;
  peaks: boolean;
  /** The course of the stored maxima (staff). */
  tracks: boolean;
  showPoints: boolean;
};

export const DEFAULT_SETTINGS: Settings = {
  ...DEFAULT_COLOR,
  method: 'cubic',
  lambda: DEFAULT_LAMBDA,
  localCount: DEFAULT_LOCAL_COUNT,
  showSurface: true,
  transparency: 17.6,
  fade: false,
  isolines: false,
  interval: 'auto',
  contourColor: 'auto',
  contourWidth: 1,
  peaks: false,
  tracks: false,
  showPoints: false,
};

/** A partial update of the settings. */
export type ChangeSettings = (patch: Partial<Settings>) => void;
