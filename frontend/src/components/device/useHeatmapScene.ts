import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { heatColorTable, type HeatColorScale } from './heatmapCanvas';
import {
  chartFrame,
  chartLayout,
  frameWeights,
  heatTop,
  locationThreshold,
  plotSensors,
  seriesPeak,
  thresholdFactors,
  type ChartFrame,
  type ChartLayout,
} from './heatmapChart';
import { areaFieldCanvases, heatFieldCanvas, type Scene } from './heatmapScene';
import {
  fieldScaleOf,
  heatNormalization,
  poweredMark,
  scaleTitle,
  sensorTexter,
  colorBarOf,
  thresholdMarks,
} from './heatmapScale';
import { gridBarriers, heatAreas, wholeField } from './heatAreas';
import { barrierLines, cutoutPolygons, limitPolygons } from './heatLimitations';
import {
  placeSuspicionMarkers,
  type SuspicionPlanMarker,
} from './SuspicionMarkers';
import type {
  HeatProfile,
  HeatSpread,
  SensorHeatmapLageplanData,
  SensorHeatmapLocation,
  SensorHeatmapResponse,
} from './sensorHeatmapTypes';

/** What SensorHeatmap2D draws besides the heat (its floating controls). */
type HeatmapDisplay = {
  showDots: boolean;
  showLabels: boolean;
  /** Staff: every sensor labelled with its name ("15-2") instead of its number. */
  showNames: boolean;
  showLines: boolean;
  /** Staff: the absolute scale (its ticks in mV). */
  normalize: boolean;
};

/**
 * What is drawn (the floating controls): the dots, their labels (off by
 * default - field mode names devices, so there they start on), the dm band
 * lines and - staff - the sensor names and the absolute scale; and the area
 * selection mode (a drag selects instead of moving the plan).
 */
export const useHeatmapDisplay = (fieldMode: boolean) => {
  const [showDots, setShowDots] = useState(true);
  const [showLabels, setShowLabels] = useState(fieldMode);
  const [showNames, setShowNames] = useState(false);
  const [showLines, setShowLines] = useState(true);
  const [normalize, setNormalize] = useState(false);
  const [areaMode, setAreaMode] = useState(false);
  return {
    showDots,
    setShowDots,
    showLabels,
    setShowLabels,
    showNames,
    setShowNames,
    showLines,
    setShowLines,
    normalize,
    setNormalize,
    areaMode,
    setAreaMode,
  };
};

export type HeatmapDisplayState = ReturnType<typeof useHeatmapDisplay>;

type HeatmapSceneOptions = {
  response: SensorHeatmapResponse | null | undefined;
  location: SensorHeatmapLocation | null;
  activePlan: SensorHeatmapLageplanData | null;
  image: HTMLImageElement | null;
  resolution: number;
  fitPlan: boolean;
  field: { unit: string; decimals?: number } | undefined;
  sigma: 'auto' | number;
  /** How far the heat radiates - the glow overrides `sigma` (chartFrame). */
  spread?: HeatSpread;
  frameIndex: number;
  frameCount: number;
  profile: HeatProfile;
  forceNormalize: boolean;
  heatTitle: string | undefined;
  display: HeatmapDisplay;
  suspicions: SuspicionPlanMarker[] | undefined;
  /** The heat field and its colour scale - false: the plan with its sensors
   * and the suspicion points only (no module_heatmap_advanced). */
  heat?: boolean;
  /** The "Potenzierungsfaktor" (1..HEAT_EXPONENT_MAX, the plan's): the
   * colours at heat^exponent - the larger, the more only the peaks stand out. */
  exponent?: number;
};

/**
 * The sensors on the plan and the plan's layout - the same for every frame
 * (only the heat field follows the slider).
 */
const useHeatmapGeometry = (
  { response, location, image, resolution, fitPlan, field }: HeatmapSceneOptions,
  spread: HeatSpread,
) => {
  // Primitives, so a new `field` object per render doesn't recompute.
  const fieldUnit = field?.unit ?? null;
  const fieldDecimals = field?.decimals ?? 1;
  const fieldMode = fieldUnit != null;
  const imageSize = useMemo(
    () =>
      image ? { width: image.naturalWidth, height: image.naturalHeight } : null,
    [image],
  );

  const flipY = Boolean(location?.flip_y);
  const sensors = useMemo(
    () => plotSensors(response, flipY),
    [response, flipY],
  );
  // Field mode: one colour scale for every frame, so the frames compare.
  const fieldScale = useMemo(
    () => fieldScaleOf(sensors, fieldUnit, fieldDecimals),
    [fieldUnit, fieldDecimals, sensors],
  );
  const layout = useMemo(
    () =>
      chartLayout({
        sensors,
        resolution,
        location,
        imageSize,
        fitPlan,
        fieldMode,
        spread,
      }),
    [sensors, resolution, location, imageSize, fitPlan, fieldMode, spread],
  );
  const hasLines = Boolean(layout?.lines.some((line) => line != null));
  const hasNames = useMemo(() => sensors.some((sensor) => Boolean(sensor.name)), [sensors]);
  return { fieldMode, fieldScale, imageSize, flipY, sensors, layout, hasLines, hasNames };
};

type HeatmapGeometry = ReturnType<typeof useHeatmapGeometry>;

/**
 * The heat's scale. With the alarm threshold (|WP - EP|) it is gauged on the
 * real readings: heat 1 is the period's highest reading, at least the
 * threshold (heatTop) - `topRatio` that top as a multiple of the threshold,
 * the frames stay comparable; staff's absolute scale only reads it in mV.
 * Each sensor's reading counts against its own threshold (`heatFactors`,
 * thresholdFactors): one above its own threshold reads above 1x even when
 * the location's is higher.
 * Without a threshold to scale against (WP, EP, WP + EP, a change -
 * heatNormalization's `forced`): relative to the period's highest reading,
 * in mV; without any: relative to each frame's. Field mode has its own.
 */
const useHeatScale = (
  { location, display, profile, forceNormalize }: HeatmapSceneOptions,
  { sensors, fieldMode }: HeatmapGeometry,
) => {
  const { normalize } = display;
  const { forced: normalizeForced, normalized } = heatNormalization({
    fieldMode,
    normalize,
    profile,
    forceNormalize,
  });
  const threshold = locationThreshold(location);
  const byThreshold = !fieldMode && !normalizeForced && threshold != null;
  const heatFactors = useMemo(
    () => (byThreshold ? thresholdFactors(sensors, threshold) : null),
    [byThreshold, sensors, threshold],
  );
  const peak = useMemo(() => seriesPeak(sensors, heatFactors), [sensors, heatFactors]);
  const heatScale = byThreshold ? heatTop(threshold, peak) : normalized ? peak : null;
  const topRatio = byThreshold && heatScale != null ? heatScale / threshold : 1;
  const absoluteScale = (byThreshold ? normalize : normalized) && heatScale != null ? heatScale : null;
  const colorScale: HeatColorScale = fieldMode ? 'field' : byThreshold ? 'ratio' : 'linear';
  const scaleMarks = useMemo(
    () =>
      thresholdMarks({
        absoluteScale,
        threshold,
        profile,
        forceNormalize,
      }),
    [absoluteScale, forceNormalize, threshold, profile],
  );
  return { heatScale, heatFactors, absoluteScale, normalizeForced, scaleMarks, topRatio, colorScale };
};

type HeatScale = ReturnType<typeof useHeatScale>;

/**
 * The plan's heat limitations (world coordinates) and, from them, each
 * area's own sensors and the hard borders the heat stops at.
 */
const usePlanLimitations = (
  layout: ChartLayout | null,
  image: HTMLImageElement | null,
  planAreas: SensorHeatmapLageplanData['heat_limitations'] | undefined,
) => {
  // Only on the plan image - without one the areas have nothing to refer to.
  const limits = useMemo(
    () => (layout && image ? limitPolygons(planAreas, layout.world) : []),
    [layout, image, planAreas],
  );
  const cutouts = useMemo(
    () => (layout && image ? cutoutPolygons(planAreas, layout.world) : []),
    [layout, image, planAreas],
  );
  // Each area its own field, from its own sensors (the same for every frame);
  // cut-outs without areas: the whole field is the one area.
  const areas = useMemo(() => {
    if (!layout || (limits.length === 0 && cutouts.length === 0)) {
      return null;
    }
    return heatAreas(layout, limits.length > 0 ? limits : [wholeField(layout)], cutouts);
  }, [layout, limits, cutouts]);
  const barriers = useMemo(
    () => (layout && image ? gridBarriers(layout, barrierLines(planAreas, layout.world)) : []),
    [layout, image, planAreas],
  );
  return { limits, cutouts, areas, barriers };
};

/** The heat field of the shown frame, within the plan's heat limitations. */
const useHeatFrame = (
  { image, activePlan, sigma, frameIndex, frameCount }: HeatmapSceneOptions,
  { layout, sensors, fieldMode, fieldScale }: HeatmapGeometry,
  spread: HeatSpread,
  { heatScale, heatFactors }: Pick<HeatScale, 'heatScale' | 'heatFactors'>,
) => {
  const { limits, cutouts, areas, barriers } = usePlanLimitations(
    layout,
    image,
    activePlan?.heat_limitations,
  );
  const frame = useMemo(
    () =>
      layout && frameCount > 0
        ? chartFrame(layout, frameWeights(sensors, frameIndex, fieldMode), {
            sigma,
            heatReference: heatScale,
            heatFactors,
            fieldRange: fieldScale?.range ?? null,
            areas,
            barriers,
            spread,
          })
        : null,
    [
      layout,
      frameCount,
      sensors,
      frameIndex,
      fieldMode,
      sigma,
      spread,
      heatScale,
      heatFactors,
      fieldScale,
      areas,
      barriers,
    ],
  );
  return { frame, limits, cutouts };
};

type HeatFrame = ReturnType<typeof useHeatFrame>;

/** The computed suspicion points on the plan (same alignment as the sensors). */
const usePlacedSuspicions = (
  { suspicions, location }: HeatmapSceneOptions,
  { layout, imageSize, flipY }: HeatmapGeometry,
) =>
  useMemo(
    () =>
      layout
        ? placeSuspicionMarkers(
            suspicions,
            location,
            imageSize,
            flipY,
            layout.world,
          )
        : [],
    [suspicions, layout, location, imageSize, flipY],
  );

/**
 * The heat's colours at the "Potenzierungsfaktor", the frame's heat field
 * painted in them and the scale's marks at the same power.
 */
const useHeatColors = (
  { colorScale, topRatio, scaleMarks }: HeatScale,
  exponent: number,
  frame: ChartFrame | null,
  heat: boolean,
  layout: ChartLayout | null,
) => {
  const colorTable = useMemo(
    () => heatColorTable(colorScale, exponent, topRatio),
    [colorScale, exponent, topRatio],
  );
  const heatCanvas = useMemo(
    () => (frame && heat ? heatFieldCanvas(frame, colorTable, layout?.rimCells ?? 0) : null),
    [frame, heat, colorTable, layout],
  );
  // Several heat limitations: each area drawn on its own, within its outline.
  const areaCanvases = useMemo(
    () => (frame && heat ? areaFieldCanvases(frame, colorTable, layout?.rimCells ?? 0) : null),
    [frame, heat, colorTable, layout],
  );
  const poweredMarks = useMemo(
    () => scaleMarks.map((mark) => poweredMark(mark, exponent)),
    [scaleMarks, exponent],
  );
  return { colorTable, heatCanvas, areaCanvases, poweredMarks };
};

type HeatColors = ReturnType<typeof useHeatColors>;

/** The colour scale's title and bar. */
const useScaleLegend = (
  { heatTitle, profile }: HeatmapSceneOptions,
  { fieldScale }: HeatmapGeometry,
  { colorScale, absoluteScale, topRatio }: HeatScale,
  exponent: number,
) => {
  const { t } = useTranslation();
  return useMemo(
    () => ({
      scaleTitle: scaleTitle({
        fieldScale,
        heatTitle,
        profile,
        absoluteScale,
        t,
      }),
      colorBar: colorBarOf(colorScale, fieldScale, absoluteScale, exponent, topRatio),
      heatTopRatio: topRatio,
    }),
    [t, fieldScale, heatTitle, profile, absoluteScale, colorScale, exponent, topRatio],
  );
};

/** The scene of the shown frame, with what the floating controls show. */
const useSceneOf = (
  { image, display }: HeatmapSceneOptions,
  { layout, fieldMode, hasLines }: HeatmapGeometry,
  { frame, limits, cutouts }: HeatFrame,
  { heatCanvas, areaCanvases, colorTable, poweredMarks }: HeatColors,
  legend: ReturnType<typeof useScaleLegend>,
  heat: boolean,
) => {
  const { showDots, showLabels, showLines } = display;
  // The names are labels: shown on every sensor, whatever the labels toggle.
  const showNames = display.showNames && !fieldMode;
  return useMemo<Scene | null>(
    () =>
      layout && frame
        ? {
            layout,
            frame,
            image,
            heatCanvas,
            areaCanvases,
            colorTable,
            sensorText: sensorTexter(layout, fieldMode, showNames),
            ...legend,
            scaleMarks: poweredMarks,
            showHeat: heat,
            limits,
            cutouts,
            showSensors: showDots,
            showLabels: showLabels || showNames,
            showLines: hasLines && showLines,
          }
        : null,
    [
      layout,
      frame,
      image,
      heatCanvas,
      areaCanvases,
      colorTable,
      fieldMode,
      legend,
      limits,
      cutouts,
      poweredMarks,
      heat,
      showDots,
      showLabels,
      showNames,
      hasLines,
      showLines,
    ],
  );
};

/**
 * The scene SensorHeatmap2D draws (heatmapScene.ts) for the shown frame:
 * the sensors on the plan (the same for every frame - only the heat field
 * follows the slider), the heat field, its colour scale and the plan's heat
 * limitations. Null without sensors or frames.
 */
export const useHeatmapScene = (options: HeatmapSceneOptions) => {
  const spread = options.spread ?? 'field';
  const heat = options.heat ?? true;
  const geometry = useHeatmapGeometry(options, spread);
  const scale = useHeatScale(options, geometry);
  const heatFrame = useHeatFrame(options, geometry, spread, scale);
  const placedSuspicions = usePlacedSuspicions(options, geometry);

  // The "Potenzierungsfaktor" - not for field mode's readings.
  const exponent = geometry.fieldMode ? 1 : (options.exponent ?? 1);
  const colors = useHeatColors(scale, exponent, heatFrame.frame, heat, geometry.layout);
  const legend = useScaleLegend(options, geometry, scale, exponent);
  const scene = useSceneOf(options, geometry, heatFrame, colors, legend, heat);

  return {
    scene,
    frame: heatFrame.frame,
    imageSize: geometry.imageSize,
    placedSuspicions,
    fieldMode: geometry.fieldMode,
    fieldScale: geometry.fieldScale,
    absoluteScale: scale.absoluteScale,
    normalizeForced: scale.normalizeForced,
    hasLines: geometry.hasLines,
    hasNames: geometry.hasNames,
    colorTable: colors.colorTable,
  };
};
