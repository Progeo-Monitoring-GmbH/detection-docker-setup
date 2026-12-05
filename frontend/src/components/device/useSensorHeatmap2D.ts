/**
 * State of the Lageplan heatmap (SensorHeatmap2D): its props with their
 * defaults, the data shown and the canvas' input and drawing.
 */
import type { ReactNode } from 'react';
import { usePanZoomGestures, useHeatmapViewport } from './useHeatmapViewport';
import { GLOW_RESOLUTION } from './heatmapChart';
import type { AlarmSpan } from './FrameSlider';
import type { HeatProfile, HeatSpread, SensorHeatmapLocation, SensorHeatmapResponse } from './sensorHeatmapTypes';
import type { SuspicionPlanMarker } from './SuspicionMarkers';
import { useHeatmapFrames } from './useHeatmapFrames';
import { useHeatmapPlan, useStaffHeatSettings } from './useHeatmapPlan';
import { useHeatmapPointer } from './useHeatmapPointer';
import { useHeatmapDisplay, useHeatmapScene } from './useHeatmapScene';
import { useDrawnScene, useHeldHeight, useSceneOverlay, useSceneVideoExport } from './useSceneCanvas';
import { useWheelHint } from '../ui/wheelZoom';

export type SensorHeatmap2DProps = {
  response: SensorHeatmapResponse | null | undefined;
  title?: string;
  height?: number;
  /** Grid points per unit of the heat field - default 180, for the glow
   * GLOW_RESOLUTION (its narrow kernel needs the finer grid). */
  resolution?: number;
  /** How far the heat radiates - 'glow': a halo along the sensors only
   * (smartex® dm: the band lines' colour shows the reading). The glow
   * overrides the plan's kernel width, so staff get no width control then. */
  heatSpread?: HeatSpread;
  /** Overrides for the lageplan alignment (offset/scale) used in placement. */
  alignment?: SensorHeatmapLocation | null;
  /** Skip the component's own Card chrome so it can sit inside another panel wrapper. */
  hideChrome?: boolean;
  /** Called with the timestamp index the slider shows (also while exporting). */
  onTimestampChange?: (index: number) => void;
  /**
   * Couples the slider with another one (the measurements chart's): it shows
   * the frame holding `time` (epoch ms; the newest while null) and reports
   * the time picked here to `onTimeChange` instead of keeping it itself.
   */
  time?: number | null;
  onTimeChange?: (ms: number) => void;
  /** Leaves out the own slider - the page shows one for everything (with `time`). */
  hideFrameSlider?: boolean;
  /**
   * Not coupled (no `onTimeChange`): the frame shown until one is picked on
   * the slider - the one holding this time (epoch ms) while the frames reach
   * back to it, else the newest. E.g. the time of a notification's event.
   */
  focusTime?: number | null;
  /** Raised to show `focusTime` again although a frame was picked since
   * (e.g. the same moment asked for twice). */
  focusRevision?: number;
  /** Controls beside the slider's play button - e.g. the page's step width,
   * which only matters for the animation. */
  frameToolbar?: ReactNode;
  /** Controls of the page at the start of the toolbar row (e.g. its plan switcher). */
  toolbarStart?: ReactNode;
  /** Alarm periods, marked on the timestamp slider. */
  alarms?: AlarmSpan[];
  /**
   * Field mode, for readings that don't add up (smartex io humidity and
   * temperature): instead of summed heat around each sensor, the readings
   * are interpolated between the sensors (buildFieldGrid) on a min-max
   * colour scale over all frames, labelled with `unit`.
   */
  field?: { unit: string; decimals?: number };
  /**
   * Show the whole Lageplan, fitted to the full width (the canvas grows as
   * tall as the plan needs) instead of the area around the sensors with
   * `height` as the upper bound.
   */
  fitPlan?: boolean;
  /**
   * The canvas only as wide as the plan needs at its height, left-aligned -
   * no empty bands beside it in a wide card. Default: with fitPlan.
   */
  compact?: boolean;
  /** Device (sensor_points[].device) whose marker is highlighted - e.g. the
   * line hovered in the climate charts. */
  highlightedDevice?: number | null;
  /** Sensor (pos, sensor_order) highlighted like `highlightedDevice` - e.g.
   * the one hovered in a Verdachtsstelle's sensor list. */
  highlightedPosition?: number | null;
  /** Several sensors (pos) highlighted like `highlightedPosition` - e.g. those
   * of the measure event hovered on the frame slider. */
  highlightedPositions?: number[];
  /** The pos (sensor_order) of the selected (active) sensors - e.g. those
   * of the measurements' second plot - drawn with a lila ring. */
  selectedPositions?: number[];
  /** The pos of the one focused sensor (the one picked last) - a white ring. */
  focusedPosition?: number | null;
  /** Called with the device of the hovered marker, null when it is left. */
  onHoverDevice?: (device: number | null) => void;
  /** Called with the pos (sensor_order) of a clicked sensor marker. */
  onSensorClick?: (pos: number) => void;
  /**
   * Staff: the value per sensor `response` holds (?profile=) - the parent
   * loads it; picking another one calls `onProfileChange`. Without it the
   * profile isn't offered.
   */
  profile?: HeatProfile;
  onProfileChange?: (profile: HeatProfile) => void;
  /** While the picked profile loads. */
  profileLoading?: boolean;
  /**
   * Area selection: a rectangle dragged over the plan (in the select mode of
   * the controls, or with Shift) reports the pos (sensor_order) of the
   * sensors in it. Without it there is no area selection.
   */
  onAreaSelect?: (positions: number[]) => void;
  /** Title of the colour scale instead of the profile's (e.g. a change). */
  heatTitle?: string;
  /** The heat is always normalized (e.g. a change has no threshold). */
  forceNormalize?: boolean;
  /**
   * The parent picks the Lageplan (e.g. to load only its sensors) and shows
   * the switcher: the id of the shown one (none / unknown: the first). With
   * `onPlanChange` the own switcher is left out; without it the component
   * keeps the pick itself.
   */
  planId?: number | null;
  onPlanChange?: (planId: number) => void;
  /**
   * The parent loads other data (e.g. another plan): the plot stays as it is,
   * dimmed under a spinner, and takes no input - instead of collapsing.
   */
  busy?: boolean;
  /** The computed suspicion points, drawn as lettered rings over the heat
   * (SuspicionMarkers.tsx). */
  suspicions?: SuspicionPlanMarker[];
  /**
   * The heat - its field, colour scale, frame slider and video export. False
   * (no module_heatmap_advanced): the plan with its sensors and the
   * suspicion points only, at the newest frame.
   */
  heat?: boolean;
  /** The Verdachtsstelle pointed out (its id) - its marker and its lane on
   * the slider are highlighted; hovering a lane reports its id. */
  highlightedSuspicion?: string | null;
  onSuspicionHover?: (id: string | null) => void;
  /**
   * data-testid of the heatmap (its card); its parts are "<testId>-plot",
   * "-canvas", "-toolbar", "-frame-slider", "-zoom", ... With the default,
   * the area rectangle and the display controls keep their own ids
   * ("heatmap-area-rect", "heatmap-display-controls"); with another one they
   * are scoped under it too.
   */
  testId?: string;
};


/** A prop's value - the fallback when it is not given (undefined). */
const orDefault = <T>(value: T | undefined, fallback: T): T => (value === undefined ? fallback : value);

/** The props with their defaults - the heat field's resolution follows the
 * spread (the glow's narrow kernel needs the finer grid). */
const withDefaults = (props: SensorHeatmap2DProps) => {
  const heatSpread = orDefault(props.heatSpread, 'field');
  const fitPlan = orDefault(props.fitPlan, false);
  return {
    ...props,
    height: orDefault(props.height, 800),
    heatSpread,
    resolution: orDefault(props.resolution, heatSpread === 'glow' ? GLOW_RESOLUTION : 180),
    alignment: orDefault(props.alignment, null),
    time: orDefault(props.time, null),
    focusTime: orDefault(props.focusTime, null),
    focusRevision: orDefault(props.focusRevision, 0),
    fitPlan,
    compact: orDefault(props.compact, fitPlan),
    highlightedDevice: orDefault(props.highlightedDevice, null),
    highlightedPosition: orDefault(props.highlightedPosition, null),
    focusedPosition: orDefault(props.focusedPosition, null),
    profile: orDefault(props.profile, 'diff'),
    forceNormalize: orDefault(props.forceNormalize, false),
    planId: orDefault(props.planId, null),
    heat: orDefault(props.heat, true),
    hideFrameSlider: orDefault(props.hideFrameSlider, false),
    profileLoading: orDefault(props.profileLoading, false),
    busy: orDefault(props.busy, false),
    highlightedSuspicion: orDefault(props.highlightedSuspicion, null),
  };
};

/** The data shown: the frames (slider), the Lageplan and its image, the
 * staff's heat settings and the scene drawn from them. */
const useHeatmapData = (props: ReturnType<typeof withDefaults>) => {
  const { response, alignment } = props;
  const display = useHeatmapDisplay(props.field?.unit != null);
  const frames = useHeatmapFrames({
    response,
    time: props.time,
    onTimeChange: props.onTimeChange,
    focusTime: props.focusTime,
    focusRevision: props.focusRevision,
    onTimestampChange: props.onTimestampChange,
  });
  const plan = useHeatmapPlan({ response, alignment, planId: props.planId, onPlanChange: props.onPlanChange });
  const settings = useStaffHeatSettings({ activePlan: plan.activePlan, alignment });
  const scene = useHeatmapScene({
    response,
    location: plan.location,
    activePlan: plan.activePlan,
    image: plan.image,
    resolution: props.resolution,
    fitPlan: props.fitPlan,
    field: props.field,
    sigma: settings.sigma,
    spread: props.heatSpread,
    frameIndex: frames.frameIndex,
    frameCount: frames.timestamps.length,
    profile: props.profile,
    forceNormalize: props.forceNormalize,
    heatTitle: props.heatTitle,
    display,
    suspicions: props.suspicions,
    heat: props.heat,
    exponent: settings.exponent,
  });
  return { display, frames, plan, settings, ...scene };
};

type HeatmapProps = ReturnType<typeof withDefaults>;
type HeatmapData = ReturnType<typeof useHeatmapData>;

/**
 * The pointer over the plot: what it points at (hover, clicks, area
 * selection), pan and zoom, the zoom hint - and the height the placeholder
 * keeps while a plan image loads.
 */
const useHeatmapInput = (
  props: HeatmapProps,
  { display, plan, scene, imageSize }: HeatmapData,
  { view, width, canvasHeight, setView, zoomBy }: ReturnType<typeof useHeatmapViewport>,
) => {
  const pointer = useHeatmapPointer({
    scene,
    view,
    location: plan.location,
    imageSize,
    onHoverDevice: props.onHoverDevice,
    onSensorClick: props.onSensorClick,
    onAreaSelect: props.onAreaSelect,
    areaMode: display.areaMode,
  });

  // Ctrl + wheel zooms; the plain wheel over the plan shows how (wheelZoom).
  const [wheelHint, showWheelHint] = useWheelHint();
  // The canvas is there - not while a plan image loads (the placeholder holds its place).
  const plotShown = scene != null && !plan.imagePending;
  // The height of the last plot shown - the placeholder keeps it.
  const heldHeight = useHeldHeight(plotShown && width > 0, canvasHeight);
  const gestures = usePanZoomGestures({
    enabled: plotShown,
    view,
    setView,
    zoomBy,
    ...pointer.gestures,
    onPlainWheel: showWheelHint,
    // Selecting an area: one finger is the tool. Otherwise one finger scrolls
    // the page, two move the plan.
    oneFingerPans: display.areaMode,
    onOneFingerTouch: () => showWheelHint('touch'),
  });
  return { pointer, wheelHint, heldHeight, gestures };
};

/**
 * Everything SensorHeatmap2D shows and does: its data (useHeatmapData), the
 * viewport, the pointer (hover, clicks, area selection), pan and zoom, the
 * drawing and the video export.
 */
export const useSensorHeatmap2D = (rawProps: SensorHeatmap2DProps) => {
  const props = withDefaults(rawProps);
  const data = useHeatmapData(props);
  const { frames, scene } = data;

  const viewport = useHeatmapViewport({
    bounds: scene?.layout.bounds ?? null,
    height: props.height,
    fitPlan: props.fitPlan,
    compact: props.compact,
  });
  const { view, width, canvasHeight } = viewport;
  const { pointer, wheelHint, heldHeight, gestures } = useHeatmapInput(props, data, viewport);

  const overlay = useSceneOverlay(scene, pointer.hover, {
    highlightedDevice: props.highlightedDevice,
    highlightedPosition: props.highlightedPosition,
    highlightedPositions: props.highlightedPositions,
    selectedPositions: props.selectedPositions,
    focusedPosition: props.focusedPosition,
  });
  useDrawnScene(gestures.canvasRef, scene, view, width, canvasHeight, overlay);

  const videoExport = useSceneVideoExport({
    scene,
    frame: data.frame,
    view,
    width,
    height: canvasHeight,
    timestamps: frames.timestamps,
    frameIndex: frames.frameIndex,
    setFrameIndex: frames.setFrameIndex,
  });

  return { props, data, viewport, pointer, wheelHint, heldHeight, gestures, overlay, videoExport };
};
