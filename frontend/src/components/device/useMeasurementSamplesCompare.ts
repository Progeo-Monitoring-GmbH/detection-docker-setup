/* The state of MeasurementSamplesCompareChart: its values on the reading
   unit, the slider's frame, the selected sensors and the time plots' zoom. */
import React from 'react';
import { useTranslation } from 'react-i18next';
import { frameAt } from './FrameSlider';
import { barWidthFor, signedBands } from './measurementBands';
import {
  activeSensorsOf,
  availableSensorsOf,
  type Frame,
  framesOf,
  type MeasurementCompareRow,
  sensorNumber,
  type TimeSeries,
  toDiffSeries,
  toggledSensor,
  toTimeSeries,
  withSensors,
} from './measurementSamplesCompareData';
import { fullAxisOf, zoomOfAxis } from './measurementSamplesCompareHover';
import { DISABLED_SENSOR_STROKE } from './disabledSensors';
import { ratioFactorOf, scaledBySensor, scaledRow } from './ratioScale';
import { assignSlots, sensorStyle } from './sensorPalette';
import type { SensorNaming } from './sensorNaming';
import useReadingUnit from './useReadingUnit';

/** The time plots' bars are never narrower (px) - thinner ones fade out. */
const MIN_BAR_PX = 2;

type MaskLines = { ep: number[]; wp: number[] } | null;

type RatioInput = {
  rows: MeasurementCompareRow[];
  sensorHistoryRows: MeasurementCompareRow[] | null;
  maskLines: MaskLines;
  threshold: number | null;
  sensorThresholds: ReadonlyMap<number, number> | null;
};

/** Customers (and staff by default) read every value as a multiple of its
 * sensor's threshold - the threshold is 1 (ratioScale.ts). Staff's mV / Ω:
 * the raw mV (a resistance has no meaningful difference or sum). */
const useRatioScaled = (raw: RatioInput) => {
  const { unit } = useReadingUnit();
  const ratioFactor = React.useMemo(
    () =>
      unit === 'ratio'
        ? ratioFactorOf(raw.threshold, raw.sensorThresholds)
        : null,
    [unit, raw.threshold, raw.sensorThresholds],
  );
  const rows = React.useMemo(
    () =>
      ratioFactor
        ? raw.rows.map((row) => scaledRow(row, ratioFactor))
        : raw.rows,
    [raw.rows, ratioFactor],
  );
  const sensorHistoryRows = React.useMemo(
    () =>
      ratioFactor && raw.sensorHistoryRows
        ? raw.sensorHistoryRows.map((row) => scaledRow(row, ratioFactor))
        : raw.sensorHistoryRows,
    [raw.sensorHistoryRows, ratioFactor],
  );
  const maskLines = React.useMemo(
    () =>
      ratioFactor && raw.maskLines
        ? {
            ep: scaledBySensor(raw.maskLines.ep, ratioFactor),
            wp: scaledBySensor(raw.maskLines.wp, ratioFactor),
          }
        : raw.maskLines,
    [raw.maskLines, ratioFactor],
  );
  return {
    ratioScale: ratioFactor != null,
    rows,
    sensorHistoryRows,
    maskLines,
    threshold: ratioFactor ? 1 : raw.threshold,
    sensorThresholds: ratioFactor ? null : raw.sensorThresholds,
  };
};

/** The time slider's frames and the selected one: by id, so the selection
 * survives reloads; the newest measurement by default. Coupled
 * (onTimeChange): the measurement at `time`. */
const useCompareFrames = (
  rows: MeasurementCompareRow[],
  frameSlider: boolean,
  time: number | null,
  onTimeChange: ((ms: number) => void) | undefined,
) => {
  const frames: Frame[] = React.useMemo(
    () => (frameSlider ? framesOf(rows) : []),
    [rows, frameSlider],
  );
  const sliderTimestamps = React.useMemo(
    () => frames.map((frame) => frame.ms / 1000),
    [frames],
  );
  const [selectedId, setSelectedId] = React.useState<number | null>(null);
  const selectedIndex = onTimeChange
    ? time == null
      ? -1
      : frameAt(sliderTimestamps, time)
    : frames.findIndex((frame) => frame.id === selectedId);
  const frameIndex = selectedIndex >= 0 ? selectedIndex : frames.length - 1;
  const selectFrame = (index: number) => {
    const frame = frames[index];
    if (!frame) {
      return;
    }
    if (onTimeChange) {
      onTimeChange(frame.ms);
    } else {
      setSelectedId(frame.id);
    }
  };
  return {
    frames,
    sliderTimestamps,
    frameIndex,
    currentFrame: frames[frameIndex] ?? null,
    selectFrame,
  };
};

/** Each selected sensor's style: its colour slot (sensorPalette) is kept
 * while it stays selected - adding or removing others never repaints it. */
const useSensorStyles = (
  selectedSensors: number[],
  disabledSensors: ReadonlySet<number> | null,
) => {
  const [slotState, setSlotState] = React.useState(() => ({
    selected: selectedSensors,
    slots: assignSlots(new Map(), selectedSensors),
  }));
  const sensorSlots =
    slotState.selected === selectedSensors
      ? slotState.slots
      : assignSlots(slotState.slots, selectedSensors);
  if (sensorSlots !== slotState.slots) {
    // A new selection: remember its slots for the next one (React's
    // "information from previous renders").
    setSlotState({ selected: selectedSensors, slots: sensorSlots });
  }
  // A disabled sensor keeps its slot's marker, but its line is gray.
  return React.useCallback(
    (sensor: number) => {
      const style = sensorStyle(sensorSlots.get(sensor) ?? 0);
      return disabledSensors?.has(sensor)
        ? { ...style, color: DISABLED_SENSOR_STROKE }
        : style;
    },
    [sensorSlots, disabledSensors],
  );
};

/** Sensors (pair index) whose values over time the second plot shows - a
 * click on the first plot adds or removes one. Kept outside with
 * onSensorsChange (shared with the heatmap). */
const useSensorSelection = (
  sensors: number[] | undefined,
  onSensorsChange: ((sensors: number[]) => void) | undefined,
  disabledSensors: ReadonlySet<number> | null,
  pairSumSeries: TimeSeries,
) => {
  const [ownSensors, setOwnSensors] = React.useState<number[]>([]);
  const selectedSensors = sensors ?? ownSensors;
  const styleOf = useSensorStyles(selectedSensors, disabledSensors);
  const updateSensors = (next: number[]) =>
    (onSensorsChange ?? setOwnSensors)(next);
  const activeSensors = React.useMemo(
    () => activeSensorsOf(pairSumSeries),
    [pairSumSeries],
  );
  const availableSensors = React.useMemo(
    () => availableSensorsOf(pairSumSeries),
    [pairSumSeries],
  );
  const randomCandidates = availableSensors.filter(
    (sensor) => !selectedSensors.includes(sensor),
  );
  const addRandomSensor = () => {
    const pool = randomCandidates.length ? randomCandidates : availableSensors;
    if (!pool.length) {
      return;
    }
    updateSensors(
      withSensors(selectedSensors, [
        pool[Math.floor(Math.random() * pool.length)],
      ]),
    );
  };
  // A button shows its group while all of it is shown; a click then removes
  // the group, else adds it.
  const groupShown = (group: number[]) =>
    group.length > 0 &&
    group.every((sensor) => selectedSensors.includes(sensor));
  const toggleGroup = (group: number[]) =>
    updateSensors(
      groupShown(group)
        ? selectedSensors.filter((sensor) => !group.includes(sensor))
        : withSensors(selectedSensors, group),
    );
  return {
    selectedSensors,
    styleOf,
    updateSensors,
    toggleSensor: (sensor: number) =>
      updateSensors(toggledSensor(selectedSensors, sensor)),
    activeSensors,
    canAddRandom: randomCandidates.length > 0,
    addRandomSensor,
    groupShown,
    toggleGroup,
  };
};

export type SensorSelection = ReturnType<typeof useSensorSelection>;

/** A sensor's name: from `sensorNaming` (several devices), else its number. */
const useSensorTitle = (sensorNaming: SensorNaming | null) => {
  const { t } = useTranslation();
  return React.useCallback(
    (sensor: number) =>
      sensorNaming
        ? sensorNaming.name(sensor)
        : `${t('measurement_compare_pair_label')} ${sensorNumber(sensor)}`,
    [sensorNaming, t],
  );
};

/** The time plots' bar width (ms) for the shown span (`zoomSpan`, else all
 * of `x`) over `timeAxisPx`. */
const barWidthOf = (
  x: number[],
  zoomSpan: number | null,
  timeAxisPx: number | null,
) => {
  const width = barWidthFor(x);
  const span = zoomSpan ?? (x.length > 1 ? x[x.length - 1] - x[0] : 0);
  // Zoomed out over many measurements the bars would shrink below a
  // pixel and fade out: never narrower than MIN_BAR_PX (they may touch).
  return width != null && timeAxisPx && span > 0
    ? Math.max(width, (MIN_BAR_PX * span) / timeAxisPx)
    : width;
};

/** The span (ms) of all frames - null without any. */
const frameSpan = (frames: Frame[]) =>
  frames.length
    ? { from: frames[0].ms, to: frames[frames.length - 1].ms }
    : null;

/** A zoom of the time plots (ms) - for the rows of `revision` only. */
type Zoom = { revision: string; from: number; to: number };

/** The time span the time plots show (zoomed, else all frames) - a band on
 * the slider - and their bars' width. Read from Plotly's own axis: its range
 * in ms, whichever of the matched time axes was zoomed. New rows
 * (`uiRevision`) reset it. */
const useTimeZoom = (
  uiRevision: string,
  frames: Frame[],
  pairSumSeries: TimeSeries,
  onVisibleRangeChange:
    ((range: { from: number; to: number } | null) => void) | undefined,
) => {
  const [zoom, setZoom] = React.useState<Zoom | null>(null);
  // The time plots' width (px) - for the bars' minimum width.
  const [timeAxisPx, setTimeAxisPx] = React.useState<number | null>(null);
  const current = zoom?.revision === uiRevision ? zoom : null;
  const zoomSpan = current ? current.to - current.from : null;
  const barWidth = React.useMemo(
    () => barWidthOf(pairSumSeries.x, zoomSpan, timeAxisPx),
    [pairSumSeries, zoomSpan, timeAxisPx],
  );
  // Reported to the page's slider (its band) - only a zoom, as primitives.
  const zoomFrom = current?.from ?? null;
  const zoomTo = current?.to ?? null;
  React.useEffect(() => {
    onVisibleRangeChange?.(
      zoomFrom != null && zoomTo != null
        ? { from: zoomFrom, to: zoomTo }
        : null,
    );
  }, [onVisibleRangeChange, zoomFrom, zoomTo]);
  const relayout = (graphDiv: HTMLElement | null) => {
    const axis = fullAxisOf(graphDiv, 'xaxis2');
    if (axis?._length) {
      setTimeAxisPx(axis._length);
    }
    const next = zoomOfAxis(axis);
    if (next !== undefined) {
      setZoom(next && { revision: uiRevision, ...next });
    }
  };
  const visibleRange = current ?? frameSpan(frames);
  return { barWidth, visibleRange, setTimeAxisPx, relayout };
};

export type MeasurementSamplesCompareChartProps = {
  rows: MeasurementCompareRow[];
  /**
   * Time slider over the measurements (as on the heatmap): the selected
   * measurement's EP and WP (optional EP + WP) are drawn on the upper plot,
   * its time is marked on the lower ones. Legend on top.
   */
  frameSlider?: boolean;
  /** With `frameSlider` and `time`: leaves out the own slider - the page
   * shows one for everything. */
  hideFrameSlider?: boolean;
  /** The time span (ms) the time plots are zoomed to - null: not zoomed. */
  onVisibleRangeChange?: (range: { from: number; to: number } | null) => void;
  /** Whether the space bar plays the time slider - off next to a heatmap, whose slider has it. */
  sliderPlayKey?: boolean;
  /**
   * Couples the time slider with another one (the heatmap's): it shows the
   * measurement at `time` (epoch ms; the newest while null) and reports the
   * time picked here to `onTimeChange` instead of keeping it itself.
   */
  time?: number | null;
  onTimeChange?: (ms: number) => void;
  /** Skip the component's own Card chrome so it can sit inside another panel wrapper. */
  hideChrome?: boolean;
  /**
   * The sensors (pair index) the second plot shows, kept outside - e.g. also
   * picked on the heatmap. Without them the chart keeps its own.
   */
  sensors?: number[];
  onSensorsChange?: (sensors: number[]) => void;
  /**
   * Sensors (pair index) pointed out from outside - a hovered measure
   * event's: framed on the first plot, their lines stressed on the second
   * (only those it shows).
   */
  highlightedSensors?: readonly number[] | null;
  /**
   * Staff: a longer history (the last 3 months) for the second plot only -
   * its sensor lines then follow these rows on their own time axis instead
   * of `rows`. null: `rows`.
   */
  sensorHistoryRows?: MeasurementCompareRow[] | null;
  /** Shows the history button: loads the history, or drops it while shown. */
  onToggleSensorHistory?: (() => void) | null;
  isLoadingSensorHistory?: boolean;
  /** The location's alarm threshold (for |WP − EP|): the first plot shows
   * ±it as a green band - inside it a sensor raises no alarm. */
  threshold?: number | null;
  /** Sensors (pair index) with an own threshold: the threshold area spans ±it there. */
  sensorThresholds?: ReadonlyMap<number, number> | null;
  /** Disabled sensors (pair index, like sensorThresholds): drawn gray. */
  disabledSensors?: ReadonlySet<number> | null;
  /** A Störungsprofil's masks (per sensor) as dashed EP / WP lines on the first plot. */
  maskLines?: { ep: number[]; wp: number[] } | null;
  /**
   * A time span picked on the time plots: holding `s` and dragging over the
   * second or third plot reports it (instead of zooming) - shaded on both.
   */
  selectedRange?: { from: number; to: number } | null;
  onRangeSelect?: ((range: { from: number; to: number }) => void) | null;
  /** The pairs of several devices: their names and dividers (sensorNaming.ts). */
  sensorNaming?: SensorNaming | null;
  /** Spans (ms) a device sent nothing for over 24 h - gray on the third plot. */
  offlineSpans?: readonly { from: number; to: number }[];
  /** When the location's threshold or a device's pull resistance changed
   * (main/settingChanges.ts): a vertical line on the third plot each. */
  changeLines?: readonly { key: string; time: number; label: string }[];
  /** data-testid of the chart (its Card; with `hideChrome` only its parts
   * carry ids), e.g. "<testId>-figure", "<testId>-sensor-chip". */
  testId?: string;
};

/** The chart's data and state, shared by its sections. */
export const useCompareModel = (props: MeasurementSamplesCompareChartProps) => {
  const scaled = useRatioScaled({
    rows: props.rows,
    sensorHistoryRows: props.sensorHistoryRows ?? null,
    maskLines: props.maskLines ?? null,
    threshold: props.threshold ?? null,
    sensorThresholds: props.sensorThresholds ?? null,
  });
  const { rows } = scaled;
  const slider = useCompareFrames(
    rows,
    props.frameSlider ?? false,
    props.time ?? null,
    props.onTimeChange,
  );
  const series = React.useMemo(() => rows.map(toDiffSeries), [rows]);
  // Per sensor: mean, deviation and range of WP - EP (measurementBands).
  const bands = React.useMemo(() => signedBands(rows), [rows]);
  const pairSumSeries = React.useMemo(() => toTimeSeries(series), [series]);
  // Keeps zoom and legend toggles while the slider redraws the plot; new
  // rows reset them.
  const uiRevision = `${rows.length}:${rows[0]?.id}:${rows[rows.length - 1]?.id}`;
  const zoom = useTimeZoom(
    uiRevision,
    slider.frames,
    pairSumSeries,
    props.onVisibleRangeChange,
  );
  const disabledSensors = props.disabledSensors ?? null;
  const selection = useSensorSelection(
    props.sensors,
    props.onSensorsChange,
    disabledSensors,
    pairSumSeries,
  );
  const sensorTitle = useSensorTitle(props.sensorNaming ?? null);
  const [graphDiv, setGraphDiv] = React.useState<HTMLElement | null>(null);
  return {
    scaled,
    slider,
    measurementCount: series.length,
    bands,
    pairSumSeries,
    uiRevision,
    zoom,
    selection,
    sensorTitle,
    graphDiv,
    setGraphDiv,
  };
};

export type CompareModel = ReturnType<typeof useCompareModel>;
