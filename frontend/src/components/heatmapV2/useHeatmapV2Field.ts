/* Heatmap v2: the frame's points and the field on the main thread - the rows
 * and sites (useFrameRows), the visible part of the plan with its markers
 * (usePlanView), the fitted field (useFittedField) and what the raster shows
 * beside the heat (useOverlays). */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { NO_LIMITS, limitsOf } from './heatField';
import { fullView } from './HeatmapV2Map';
import { estimatesOf, fitField, overlaysOf } from './heatmapV2Derived';
import { EMPTY_MARKERS, type Markers } from './heatmapV2Markers';
import { rowsOf, sitesOf, thresholdOf, valueRange, type Display, type Row } from './heatmapV2Model';
import type { Settings } from './heatmapV2Settings';
import type { Exclusions, V2Frame, V2Plan, V2Response } from './heatmapV2Types';
import type { GridResult } from './interpolationJobs';
import type { Peak, Site, View } from './potentialInterpolation';

/** The frame's rows (exclusions and display applied), the model's sites, the value range and the page's selection. */
export const useFrameRows = (
  data: V2Response | null,
  frame: V2Frame | null,
  exclusions: Exclusions | null,
  selectedPositions: number[],
  display: Display,
) => {
  const excluded = useMemo(() => new Set(exclusions?.points ?? []), [exclusions]);
  const selected = useMemo(() => new Set(selectedPositions), [selectedPositions]);
  const rows = useMemo(() => (data && frame ? rowsOf(data, frame, excluded, display) : []), [data, frame, excluded, display]);
  const sites = useMemo(() => sitesOf(rows), [rows]);
  const range = useMemo(() => valueRange(rows), [rows]);
  return { excluded, selected, rows, sites, range };
};

/**
 * The visible part of the plan - a new plan starts with all of it - and the
 * markers for the on-site check: kept while the viewer is open (frames and
 * times change underneath them), dropped with another plan.
 */
export const usePlanView = (plan: V2Plan | null) => {
  const [view, setView] = useState<View | null>(null);
  const [markers, setMarkers] = useState<Markers>(EMPTY_MARKERS);
  const planKey = plan ? `${plan.id}:${plan.width}x${plan.height}` : null;
  useEffect(() => {
    setView(plan ? fullView(plan) : null);
    setMarkers(EMPTY_MARKERS);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [planKey]);
  return { view, setView, markers, setMarkers };
};

/** The plan's heat limitations (in metres) and the field on the main thread: the table's estimates and the pointer's value. */
export const useFittedField = (
  surface: boolean,
  plan: V2Plan | null,
  sites: Site[],
  rows: Row[],
  settings: Pick<Settings, 'method' | 'lambda' | 'localCount'>,
) => {
  const { method, lambda, localCount } = settings;
  const limits = useMemo(() => (plan ? limitsOf(plan) : NO_LIMITS), [plan]);
  const fitted = useMemo(
    () => fitField(surface, sites, { method, lambda, count: localCount }, limits),
    [surface, sites, method, lambda, localCount, limits],
  );
  const estimates = useMemo(() => estimatesOf(fitted.field, rows), [fitted.field, rows]);
  const valueAt = useCallback((x: number, y: number) => fitted.field?.evaluate(x, y) ?? null, [fitted.field]);
  return { limits, fitted, estimates, valueAt };
};

type OverlayArgs = {
  grid: GridResult | null;
  plan: V2Plan | null;
  view: View | null;
  range: { min: number; max: number } | null;
  settings: Settings;
  peaks: Peak[] | null;
};

/** The filter's threshold, the maxima above it (null on the map when they are off) and the raster's gradient and isolines. */
export const useOverlays = ({ grid, plan, view, range, settings, peaks }: OverlayArgs) => {
  const { t } = useTranslation();
  const threshold = range ? thresholdOf(settings, range.max) : null;
  const shownPeaks = useMemo(
    () => (peaks ?? []).filter((peak) => threshold == null || peak.value >= threshold),
    [peaks, threshold],
  );
  const { display, gradientLimit, isolines, interval } = settings;
  const overlays = useMemo(
    () => overlaysOf({ grid, plan, view, range, display, gradientLimit, isolines, interval, threshold }, t),
    [grid, plan, view, range, display, gradientLimit, isolines, interval, threshold, t],
  );
  return { threshold, shownPeaks, mapPeaks: settings.peaks ? shownPeaks : null, overlays };
};
