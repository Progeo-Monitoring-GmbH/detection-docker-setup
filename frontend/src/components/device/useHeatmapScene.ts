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
  type PlotSensor,
} from './heatmapChart';
import { heatFieldCanvas, type Scene } from './heatmapScene';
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
export type HeatmapDisplay = {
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

/**
 * The heat's scale. With the alarm threshold (|WP - EP|) it is gauged on the
 * real readings: heat 1 is the period's highest reading, at least the
 * threshold (heatTop) - `topRatio` that top as a multiple of the threshold,
 * the frames stay comparable; staff's absolute scale only reads it in mV.
 * Without a threshold to scale against (WP, EP, WP + EP, a change -
 * heatNormalization's `forced`): relative to the period's highest reading,
 * in mV; without any: relative to each frame's. Field mode has its own.
 */
const useHeatScale = ({
  sensors,
  location,
  fieldMode,
  normalize,
  profile,
  forceNormalize,
}: {
  sensors: PlotSensor[];
  location: SensorHeatmapLocation | null;
  fieldMode: boolean;
  normalize: boolean;
  profile: HeatProfile;
  forceNormalize: boolean;
}) => {
  const { forced: normalizeForced, normalized } = heatNormalization({
    fieldMode,
    normalize,
    profile,
    forceNormalize,
  });
  const threshold = locationThreshold(location);
  const peak = useMemo(() => seriesPeak(sensors), [sensors]);
  const byThreshold = !fieldMode && !normalizeForced && threshold != null;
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
  return { heatScale, absoluteScale, normalizeForced, scaleMarks, topRatio, colorScale };
};

/**
 * The scene SensorHeatmap2D draws (heatmapScene.ts) for the shown frame:
 * the sensors on the plan (the same for every frame - only the heat field
 * follows the slider), the heat field, its colour scale and the plan's heat
 * limitations. Null without sensors or frames.
 */
export const useHeatmapScene = ({
  response,
  location,
  activePlan,
  image,
  resolution,
  fitPlan,
  field,
  sigma,
  spread = 'field',
  frameIndex,
  frameCount,
  profile,
  forceNormalize,
  heatTitle,
  display,
  suspicions,
  heat = true,
  exponent: pickedExponent = 1,
}: {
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
}) => {
  const { t } = useTranslation();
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

  const { heatScale, absoluteScale, normalizeForced, scaleMarks, topRatio, colorScale } =
    useHeatScale({
      sensors,
      location,
      fieldMode,
      normalize: display.normalize,
      profile,
      forceNormalize,
    });
  // Only on the plan image - without one the areas have nothing to refer to.
  const planAreas = activePlan?.heat_limitations;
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
  const frame = useMemo(
    () =>
      layout && frameCount > 0
        ? chartFrame(layout, frameWeights(sensors, frameIndex, fieldMode), {
            sigma,
            heatReference: heatScale,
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
      fieldScale,
      areas,
      barriers,
    ],
  );
  const hasLines = Boolean(layout?.lines.some((line) => line != null));
  // The computed suspicion points on the plan (same alignment as the sensors).
  const placedSuspicions = useMemo(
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

  // The "Potenzierungsfaktor" - not for field mode's readings.
  const exponent = fieldMode ? 1 : pickedExponent;
  const colorTable = useMemo(
    () => heatColorTable(colorScale, exponent, topRatio),
    [colorScale, exponent, topRatio],
  );
  const heatCanvas = useMemo(
    () => (frame && heat ? heatFieldCanvas(frame, colorTable, layout?.rimCells ?? 0) : null),
    [frame, heat, colorTable, layout],
  );
  const poweredMarks = useMemo(
    () => scaleMarks.map((mark) => poweredMark(mark, exponent)),
    [scaleMarks, exponent],
  );
  const { showDots, showLabels, showLines } = display;
  // The names are labels: shown on every sensor, whatever the labels toggle.
  const showNames = display.showNames && !fieldMode;
  const hasNames = useMemo(() => sensors.some((sensor) => Boolean(sensor.name)), [sensors]);
  const scene = useMemo<Scene | null>(
    () =>
      layout && frame
        ? {
            layout,
            frame,
            image,
            heatCanvas,
            colorTable,
            sensorText: sensorTexter(layout, fieldMode, showNames),
            scaleTitle: scaleTitle({
              fieldScale,
              heatTitle,
              profile,
              absoluteScale,
              t,
            }),
            colorBar: colorBarOf(colorScale, fieldScale, absoluteScale, exponent, topRatio),
            heatTopRatio: topRatio,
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
      colorTable,
      colorScale,
      fieldMode,
      fieldScale,
      t,
      limits,
      cutouts,
      profile,
      heatTitle,
      absoluteScale,
      exponent,
      topRatio,
      poweredMarks,
      heat,
      showDots,
      showLabels,
      showNames,
      hasLines,
      showLines,
    ],
  );

  return {
    scene,
    frame,
    imageSize,
    placedSuspicions,
    fieldMode,
    fieldScale,
    absoluteScale,
    normalizeForced,
    hasLines,
    hasNames,
    colorTable,
  };
};
