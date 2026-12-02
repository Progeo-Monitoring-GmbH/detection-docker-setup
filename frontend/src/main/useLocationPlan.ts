/**
 * The state and data of LocationPlanPanel: the plan picked, the frame shown,
 * the shown view's sensors and marks, and the sensor table's rows.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { TFunction } from 'i18next';
import { focusFrameIndex } from '../components/device/FrameSlider';
import { mxFieldsOf } from '../components/device/mxFields';
import type { SensorHeatmapResponse } from '../components/device/sensorHeatmapTypes';
import { useLatestRef } from '../components/ui/useLatestRef';
import { suspicionsAtFrame, suspicionsOnPlan } from './computedSuspicion';
import type { LocationPlanPanelProps } from './locationPlanProps';
import type { PlanVisualization } from './projectType';
import {
  planViewsOf,
  sensorLinesOf,
  sensorRowsOf,
  sensorStatsOf,
  viewHeatmapOf,
  viewPointsOf,
  zonePointsOf,
} from './locationStatusData';

/**
 * The tallest the plan gets: it fills the card's width (height from the
 * plan's aspect), but stays within about three quarters of the window - a
 * tall plan keeps empty bands beside it instead of needing a scroll.
 */
const planMaxHeight = (windowHeight: number) =>
  Math.round(Math.min(900, Math.max(420, windowHeight * 0.75)));

export const usePlanMaxHeight = () => {
  const [maxHeight, setMaxHeight] = useState(() =>
    planMaxHeight(window.innerHeight),
  );
  useEffect(() => {
    const onResize = () => setMaxHeight(planMaxHeight(window.innerHeight));
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return maxHeight;
};

/** smartex® dm too shows the heat (as a glow), with its band lines (SensorHeatmap2D). */
export const isHeatView = (visualization: PlanVisualization): visualization is 'heatmap' | 'lines' =>
  visualization === 'heatmap' || visualization === 'lines';

/**
 * A plan picked here wins - until another one is asked for (preferredPlanId,
 * or a jump's focusPlanId - the newer one).
 */
const usePlanSelection = ({
  preferredPlanId = null,
  focusPlanId = null,
  focusPlanRevision = 0,
}: Pick<LocationPlanPanelProps, 'preferredPlanId' | 'focusPlanId' | 'focusPlanRevision'>) => {
  const [pickedPlan, setPickedPlan] = useState<{
    from: number | null;
    focus: number;
    id: number;
  } | null>(null);
  const selectedPlanId =
    pickedPlan &&
    pickedPlan.from === preferredPlanId &&
    pickedPlan.focus === focusPlanRevision
      ? pickedPlan.id
      : (focusPlanId ?? preferredPlanId);
  return {
    selectedPlanId,
    pickPlan: (id: number) =>
      setPickedPlan({ from: preferredPlanId, focus: focusPlanRevision, id }),
  };
};

/**
 * The frame the plan shows (its slider). The heatmap (`withHeat`) reports
 * its own; the overlays show the newest whenever the frames change
 * (`picked.heatmap`). Its time is told to the page.
 */
export const usePlanFrame = (
  heatmap: SensorHeatmapResponse | null,
  withHeat: boolean,
  {
    focusTime = null,
    focusRevision = 0,
    onFrameTimeChange,
  }: Pick<LocationPlanPanelProps, 'focusTime' | 'focusRevision' | 'onFrameTimeChange'>,
) => {
  const [picked, setPicked] = useState<{
    heatmap: SensorHeatmapResponse | null;
    focus: number;
    index: number | null;
  }>({ heatmap: null, focus: 0, index: null });
  const frameTotal = heatmap?.timestamps.length ?? 0;
  // Until a frame is picked: the one of the time of interest, else the newest.
  const startFrame =
    (heatmap ? focusFrameIndex(heatmap.timestamps, focusTime) : null) ??
    (frameTotal > 0 ? frameTotal - 1 : null);
  const frameIndex =
    withHeat || (picked.heatmap === heatmap && picked.focus === focusRevision)
      ? picked.index
      : startFrame;
  // Stable per heatmap: SensorHeatmap2D reports its frame from an effect on it.
  const setFrameIndex = useCallback(
    (index: number | null) =>
      setPicked((prev) =>
        prev.heatmap === heatmap &&
        prev.focus === focusRevision &&
        prev.index === index
          ? prev
          : { heatmap, focus: focusRevision, index },
      ),
    [focusRevision, heatmap],
  );

  // The frame's time, told to the page (its timestamps are seconds).
  const frameTime =
    heatmap && frameIndex != null
      ? (heatmap.timestamps[frameIndex] ?? null)
      : null;
  const onFrameTimeRef = useLatestRef(onFrameTimeChange);
  useEffect(() => {
    onFrameTimeRef.current?.(frameTime != null ? frameTime * 1000 : null);
  }, [frameTime, onFrameTimeRef]);

  return { frameIndex, frameTotal, setFrameIndex };
};

/** The plan views (Lageplans), the one shown and the sensors' positions on it. */
const useShownPlan = (
  heatmap: SensorHeatmapResponse | null,
  selectedPlanId: number | null,
) => {
  const planViews = useMemo(() => planViewsOf(heatmap), [heatmap]);
  const shownPlan =
    planViews.find((plan) => plan.id === selectedPlanId) ??
    planViews[0] ??
    null;
  const sensorPoints = useMemo(() => heatmap?.sensor_points ?? [], [heatmap]);
  const viewPoints = useMemo(
    () => viewPointsOf(sensorPoints, planViews, shownPlan),
    [planViews, sensorPoints, shownPlan],
  );
  return { planViews, shownPlan, sensorPoints, viewPoints };
};

export type ShownPlan = ReturnType<typeof useShownPlan>;

/** What the shown view draws: its suspicions, its heat, its lines and its zones' points. */
export const usePlanMarks = (
  {
    heatmap,
    profileHeatmap = null,
    product,
    threshold,
    suspicions,
    advancedHeat = true,
  }: Pick<
    LocationPlanPanelProps,
    'heatmap' | 'profileHeatmap' | 'product' | 'threshold' | 'suspicions' | 'advancedHeat'
  >,
  { planViews, shownPlan, viewPoints }: ShownPlan,
  frameIndex: number | null,
  t: TFunction,
) => {
  const { visualization } = product;
  // The suspected leaks of the shown view - with the frames only on those
  // they were detected in; without them (no module_heatmap_advanced) all.
  const shownSuspicions = useMemo(() => {
    const onPlan = suspicionsOnPlan(suspicions, shownPlan?.id ?? null);
    return advancedHeat
      ? suspicionsAtFrame(onPlan, heatmap?.timestamps, frameIndex)
      : onPlan;
  }, [advancedHeat, suspicions, shownPlan, heatmap, frameIndex]);
  // The heat: the picked profile's frames, else the plan's.
  const viewHeatmap = useMemo(
    () =>
      viewHeatmapOf(
        profileHeatmap ?? heatmap,
        planViews,
        shownPlan,
        viewPoints,
      ),
    [heatmap, profileHeatmap, planViews, shownPlan, viewPoints],
  );
  const sensorLines = useMemo(
    () =>
      visualization === 'lines'
        ? sensorLinesOf(viewPoints, (row) =>
            t('status_line_label', { line: row + 1 }),
          )
        : [],
    [t, viewPoints, visualization],
  );
  // smartex® mx-va: the measuring fields read from the plan PDF are the segments.
  const fields = useMemo(
    () =>
      visualization === 'segments'
        ? mxFieldsOf(shownPlan?.heat_limitations)
        : null,
    [shownPlan, visualization],
  );
  const zonePoints = useMemo(
    () =>
      zonePointsOf({
        points: viewPoints,
        lines: visualization === 'lines' ? sensorLines : null,
        fields,
        heatmap,
        frameIndex,
        threshold,
      }),
    [fields, frameIndex, heatmap, sensorLines, threshold, viewPoints, visualization],
  );
  return { shownSuspicions, viewHeatmap, sensorLines, zonePoints };
};

/**
 * The sensor table's rows at the shown frame and - "Sensoransicht"
 * (`asTiles`) - a status tile's per sensor (each once, every view's).
 */
export const useSensorRows = ({
  heatmap,
  threshold,
  frameIndex,
  sensorPoints,
  viewPoints,
  sensorLines,
  asTiles,
}: Pick<LocationPlanPanelProps, 'heatmap' | 'threshold'> &
  Pick<ShownPlan, 'sensorPoints' | 'viewPoints'> & {
    frameIndex: number | null;
    sensorLines: ReturnType<typeof usePlanMarks>['sensorLines'];
    asTiles: boolean;
  }) => {
  // Once per loaded heatmap - moving the slider then only looks values up.
  const sensorStats = useMemo(() => sensorStatsOf(heatmap), [heatmap]);
  const sensorRows = useMemo(
    () =>
      sensorRowsOf({
        heatmap,
        frameIndex,
        stats: sensorStats,
        hasMeasurePoints: sensorPoints.length > 0,
        points: viewPoints,
        lines: sensorLines,
        threshold,
      }),
    [
      frameIndex,
      heatmap,
      sensorLines,
      sensorPoints.length,
      sensorStats,
      threshold,
      viewPoints,
    ],
  );
  const tileRows = useMemo(() => {
    if (!asTiles) {
      return [];
    }
    const seen = new Set<number>();
    const points = sensorPoints.filter(
      (point) => !seen.has(point.pos) && Boolean(seen.add(point.pos)),
    );
    return sensorRowsOf({
      heatmap,
      frameIndex: null, // the newest reading of each sensor
      stats: sensorStats,
      hasMeasurePoints: points.length > 0,
      points,
      lines: [],
      threshold,
    });
  }, [asTiles, heatmap, sensorPoints, sensorStats, threshold]);
  return { sensorRows, tileRows };
};

/**
 * Everything the plan panel shows: the picked plan, the frame, the shown
 * view, its marks and the sensor rows - and whether it is the "Sensoransicht"
 * (`asTiles`: smartex® is, and every product while the location has no
 * Lageplan - a status tile per sensor, each once, every view's).
 */
export const usePlanPanel = (props: LocationPlanPanelProps, t: TFunction) => {
  const { heatmap, product, denied, threshold } = props;
  const { visualization } = product;
  const { selectedPlanId, pickPlan } = usePlanSelection(props);
  const frame = usePlanFrame(heatmap, isHeatView(visualization), props);
  const shown = useShownPlan(heatmap, selectedPlanId);
  const marks = usePlanMarks(props, shown, frame.frameIndex, t);
  const asTiles = !denied && (visualization === 'tiles' || (heatmap != null && !shown.shownPlan));
  const rows = useSensorRows({
    heatmap,
    threshold,
    frameIndex: frame.frameIndex,
    sensorPoints: shown.sensorPoints,
    viewPoints: shown.viewPoints,
    sensorLines: marks.sensorLines,
    asTiles,
  });
  return { pickPlan, frame, shown, marks, asTiles, rows };
};
