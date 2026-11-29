import React from 'react';
import { Button, Card, Spinner } from 'react-bootstrap';
import Plot from 'react-plotly.js';
import { useTranslation } from 'react-i18next';
import { parseTimestamp } from '../../main/alarmUtils';
import {
  AXIS,
  GRID,
  hoverLabel,
  INK,
  LINE_WIDTH,
  SEMANTIC,
  SEMANTIC_LINE,
  SERIES,
  SURFACE,
  xAxisStyle,
  yAxisStyle,
} from '../../styles/chartTheme';
import { plotTheme } from '../../styles/plotTheme';
import { formatDate } from '../../main/dateFormat';
import FrameSlider, { frameAt } from './FrameSlider';
import { barWidthFor, potentialsOf, signedBands } from './measurementBands';
import { usePlotlyTouchScroll, usePlotlyWheelZoom, useWheelHint, WheelZoomHint } from '../ui/wheelZoom';
import PlotHelp from '../ui/PlotHelp';
import PlotResetButton, { PLOT_CONFIG_NO_MODEBAR } from '../ui/PlotResetButton';
import { announceKey } from '../ui/KeyHints';

/** No mode bar - only PlotResetButton; Ctrl + wheel zooms (wheelZoom). */
const PLOT_CONFIG = { ...PLOT_CONFIG_NO_MODEBAR, scrollZoom: true };
import { DISABLED_SENSOR_STROKE } from './disabledSensors';
import { assignSlots, type SensorStyle, sensorStyle } from './sensorPalette';
import SensorColumnsPlot from './SensorColumnsPlot';
import { THRESHOLD_AREA_FILL, thresholdAreaOf } from './sensorThresholdArea';

/** The help buttons' distance (px) above a plot's top edge. */
const HELP_ABOVE_PX = 28;
import MeasurementCompareTooltip, {
  type CompareTooltipData,
  TOOLTIP_WIDTH,
} from './MeasurementCompareTooltip';
import { childTestId } from '../../testIds';
import type { SensorNaming } from './sensorNaming';
import './MeasurementSamplesCompareChart.css';

export type MeasurementCompareRow = {
  id: number;
  device: number;
  last_fetched: string | null;
  samples: number[];
  pair_abs_values?: number[];
};

type DiffPoint = {
  pairIndex: number;
  value: number;
};

type DiffSeries = {
  id: number;
  lastFetched: string | null;
  points: DiffPoint[];
  /** EP / WP by sensor - empty without samples. */
  ep: number[];
  wp: number[];
};

type MeasurementSamplesCompareChartProps = {
  rows: MeasurementCompareRow[];
  onLoadCurrentYear?: (() => void) | null;
  isLoadingCurrentYear?: boolean;
  /**
   * Alarm start (epoch ms). Marks the measurement at which the alarm started
   * with a red transparent band on the measurement-time axis (x2).
   */
  alarmStartTime?: number | null;
  /**
   * Alarm duration (ms). The red band spans from the measurement closest to
   * `alarmStartTime` to the one closest to `alarmStartTime + alarmDurationMs`
   * (a single column when the duration is missing or zero).
   */
  alarmDurationMs?: number | null;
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
  /** data-testid of the chart (its Card; with `hideChrome` only its parts
   * carry ids), e.g. "<testId>-figure", "<testId>-sensor-chip". */
  testId?: string;
};

/** Held down, this key turns a drag over the time plots into a range selection. */
const RANGE_SELECT_KEY = 's';

/** The selected range: brand blue (orange means threshold, red alarm). */
const RANGE_FILL = SEMANTIC.selectionFill;
const RANGE_LINE = SEMANTIC.selection;
/** A shorter drag (px) is a click, no selection. */
const MIN_RANGE_DRAG_PX = 4;

/** Keys typed into these are text, not the selection key. */
const typesText = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    (target instanceof HTMLInputElement && !['range', 'checkbox', 'radio', 'button'].includes(target.type)));

/** `selected` with `sensor` added (sorted) or, if it was in there, removed. */
export const toggledSensor = (selected: number[], sensor: number) =>
  selected.includes(sensor)
    ? selected.filter((entry) => entry !== sensor)
    : [...selected, sensor].sort((a, b) => a - b);

/** The third plot shows one of these: the sensor sum or the sensor average
 * (the sum per sensor) - a legend click on the other switches. */
type SumMode = 'sum' | 'mean';
const SUM_MODE_TRACES: Record<string, SumMode> = { 'pair-sum': 'sum', 'pair-mean': 'mean' };

/** The change of each value since the one before (none for the first). */
const stepChanges = (values: number[]) =>
  values.map((value, index) => (index > 0 ? value - values[index - 1] : null));

/** Lines that start hidden, shown by a legend click. */
const OPTIONAL_TRACES = new Set(['pair-sum-diff']);

const EDGE_COLOR = 'rgba(0, 0, 0, 0)';
const PERIOD_COLOR = SEMANTIC.periodFill;
/** A device offline for over 24 h: gray on the third plot (and the slider). */
const OFFLINE_COLOR = SEMANTIC.offlineFill;
const NO_SPANS: readonly { from: number; to: number }[] = [];

/** How many sensors the "most / least active" buttons add. */
const ACTIVE_SENSOR_COUNT = 2;

/** Heights (px) of the time plots and of what lies between them, top to
 * bottom: the second plot's controls (measured), the second plot, its axis
 * and the third plot's legend, the third plot (its axis title is in the
 * bottom margin). The first plot is SensorColumnsPlot, above the figure. */
const SENSORS_PX = 150;
const SENSORS_AXIS_PX = 64;
const SUM_PX = 120;
/** The controls' height before they are measured (one row). */
const TOOLBAR_PX = 34;

type PlotGeometry = {
  /** The whole figure's height (px). */
  height: number;
  /** Paper heights (0..1) of the two time plots. */
  sensors: [number, number];
  sum: [number, number];
  /** Where the second plot's controls start (px from the figure's top). */
  toolbarTop: number;
};

/** The plots' places for the controls' height and the figure's margins. */
const plotGeometry = (toolbarPx: number, top: number, bottom: number): PlotGeometry => {
  const inner = toolbarPx + SENSORS_PX + SENSORS_AXIS_PX + SUM_PX;
  const at = (px: number) => px / inner;
  return {
    height: inner + top + bottom,
    sensors: [at(SUM_PX + SENSORS_AXIS_PX), at(SUM_PX + SENSORS_AXIS_PX + SENSORS_PX)],
    sum: [0, at(SUM_PX)],
    toolbarTop: top,
  };
};

/** Sensors are counted from 1 (as on the heatmap); their index from 0. */
const sensorNumber = (sensor: number) => sensor + 1;

/** Plotly visibility of an optional line: shown or only in the legend. */
const visibility = (shown: ReadonlySet<string>, uid: string) => ({
  visible: shown.has(uid) ? (true as const) : ('legendonly' as const),
});

const formatValue = (value: number) => value.toFixed(2);
const formatSigned = (value: number) => `${value > 0 ? '+' : ''}${value.toFixed(2)}`;

/** A legend swatch of a sensor's line - its colour and its marker. */
const LineSwatch = ({ style }: { style: SensorStyle }) => (
  <svg width={18} height={10} aria-hidden="true" className="measurement-samples-swatch">
    <line x1={1} x2={17} y1={5} y2={5} stroke={style.color} strokeWidth={2.5} strokeLinecap="round" />
    {style.marker === 'circle' && <circle cx={9} cy={5} r={3.5} fill={style.color} />}
    {style.marker === 'square' && <rect x={5.5} y={1.5} width={7} height={7} fill={style.color} />}
    {style.marker === 'diamond' && <polygon points="9,0.5 13.5,5 9,9.5 4.5,5" fill={style.color} />}
  </svg>
);

/** Markers on a line (sensors past the 4th): this many, evenly spread. */
const MARKERS_PER_LINE = 14;

/** A dotted line across the plot at the hovered x. */
const SPIKE = {
  showspikes: true,
  spikemode: 'across' as const,
  spikesnap: 'cursor' as const,
  spikethickness: 1,
  spikedash: 'dot',
  spikecolor: AXIS,
};

/** The theme's axes - with fixed margins: the controls above the plots and
 * plotGeometry rely on them, so the axes must not grow them (automargin). */
const FIXED_X_AXIS = { ...xAxisStyle, automargin: false };
const FIXED_Y_AXIS = { ...yAxisStyle, automargin: false };
const AXIS_TITLE = yAxisStyle.title;

/** What the tooltip reads of a hovered point's trace. */
type HoverTrace = {
  uid?: string;
  name?: string;
  xaxis?: string;
  line?: { color?: string };
  marker?: { color?: string; line?: { color?: string } };
  fillcolor?: string;
};

/** What onRelayout reads of Plotly's full (internal) axis. */
type PlotlyFullAxis = {
  range?: [unknown, unknown];
  r2l?: (value: unknown) => number;
  autorange?: boolean | string;
  /** The axis' length (px). */
  _length?: number;
};

/** The time plots' bars are never narrower (px) - thinner ones fade out. */
const MIN_BAR_PX = 2;

/** The full axis Plotly passes with hover points (the typings lack l2p). */
type PixelAxis = { l2p?: (value: number) => number };

/** How close (px) the cursor must be to a line to highlight it. */
const HIGHLIGHT_DISTANCE_PX = 12;

/** The tooltip's distance (px) from the plot's top corner. */
const TOOLTIP_INSET_PX = 8;

/** How close (px) the cursor may come to the tooltip before it moves to the other side. */
const TOOLTIP_FLIP_DISTANCE_PX = 24;

/** One measurement of the time slider, oldest first. */
type Frame = {
  id: number;
  /** Epoch ms. */
  ms: number;
  ep: number[];
  wp: number[];
};

/** EP / WP of the interleaved samples (measurementBands). */
const toPotentials = potentialsOf;

const toPairAbsDiff = (
  samples: number[] | null | undefined,
  pairAbsValues?: number[] | null,
): DiffPoint[] => {
  if (Array.isArray(pairAbsValues) && pairAbsValues.length) {
    return pairAbsValues.map((value, index) => ({
      pairIndex: index,
      value: Number(value || 0),
    }));
  }

  if (!Array.isArray(samples) || !samples.length) {
    return [];
  }

  const points: DiffPoint[] = [];
  const pairCount = Math.floor(samples.length / 2);
  for (let i = 0; i < pairCount; i += 1) {
    const left = Number(samples[i * 2] || 0);
    const right = Number(samples[i * 2 + 1] || 0);
    points.push({ pairIndex: i, value: Math.abs(left - right) });
  }
  return points;
};

const toDiffSeries = (row: MeasurementCompareRow): DiffSeries => {
  const { ep, wp } = toPotentials(row.samples);
  const points = toPairAbsDiff(row.samples, row.pair_abs_values);
  return {
    id: row.id,
    lastFetched: row.last_fetched,
    points,
    ep,
    wp,
  };
};

/** The measurements over time (oldest first) - the time plots' data. */
const toTimeSeries = (series: DiffSeries[]) => {
  // The time plots are date axes: x values are the measurement timestamps
  // (epoch ms), so the axis shows real dates instead of row indices.
  const orderedSeries = [...series].reverse();

  const x: number[] = [];
  const y: number[] = [];
  // The sum's mean per sensor - the sensor average.
  const mean: number[] = [];
  const measurementDateTime: string[] = [];
  // Per measurement: its id (a click moves the slider to it), its
  // |EP - WP| by sensor (the selected sensors' plot) and its EP / WP by
  // sensor (the tooltip of a hovered sensor line).
  const ids: number[] = [];
  const pairs: number[][] = [];
  const potentials: { ep: number[]; wp: number[] }[] = [];
  orderedSeries.forEach((entry) => {
    const ts = parseTimestamp(entry.lastFetched);
    if (ts == null) {
      return; // cannot be placed on the date axis
    }
    const sum = entry.points.reduce((acc, point) => acc + point.value, 0);
    x.push(ts);
    y.push(sum);
    mean.push(entry.points.length ? sum / entry.points.length : 0);
    measurementDateTime.push(formatDate(entry.lastFetched, 'dateTimeSeconds'));
    ids.push(entry.id);
    pairs.push(entry.points.map((point) => point.value));
    potentials.push({ ep: entry.ep, wp: entry.wp });
  });
  return { x, y, mean, measurementDateTime, ids, pairs, potentials };
};

const MeasurementSamplesCompareChart = (
  props: MeasurementSamplesCompareChartProps,
) => {
  const {
    rows,
    onLoadCurrentYear = null,
    isLoadingCurrentYear = false,
    alarmStartTime = null,
    alarmDurationMs = null,
    frameSlider = false,
    hideFrameSlider = false,
    onVisibleRangeChange,
    sliderPlayKey = true,
    hideChrome = false,
    time = null,
    onTimeChange,
    sensors,
    onSensorsChange,
    sensorHistoryRows = null,
    onToggleSensorHistory = null,
    isLoadingSensorHistory = false,
    threshold = null,
    sensorThresholds = null,
    disabledSensors = null,
    maskLines = null,
    selectedRange = null,
    onRangeSelect = null,
    sensorNaming = null,
    offlineSpans = NO_SPANS,
    testId = 'measurement-compare',
  } = props;
  const { t } = useTranslation();
  const sensorTitle = (sensor: number) =>
    sensorNaming
      ? sensorNaming.name(sensor)
      : `${t('measurement_compare_pair_label')} ${sensorNumber(sensor)}`;
  // Read once on mount - the clock is impure during render.
  const [currentYear] = React.useState(() => new Date().getFullYear());

  const frames: Frame[] = React.useMemo(() => {
    if (!frameSlider) {
      return [];
    }
    return rows
      .flatMap((row) => {
        const ms = parseTimestamp(row.last_fetched);
        return ms == null ? [] : [{ id: row.id, ms, ...toPotentials(row.samples) }];
      })
      .sort((a, b) => a.ms - b.ms);
  }, [rows, frameSlider]);
  const sliderTimestamps = React.useMemo(() => frames.map((frame) => frame.ms / 1000), [frames]);
  // By id, so the selection survives reloads; the newest measurement by default.
  // Coupled (onTimeChange): the measurement at `time`.
  const [selectedId, setSelectedId] = React.useState<number | null>(null);
  const selectedIndex = onTimeChange
    ? time == null
      ? -1
      : frameAt(sliderTimestamps, time)
    : frames.findIndex((frame) => frame.id === selectedId);
  const frameIndex = selectedIndex >= 0 ? selectedIndex : frames.length - 1;
  const currentFrame = frames[frameIndex] ?? null;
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

  const series: DiffSeries[] = React.useMemo(() => rows.map(toDiffSeries), [rows]);

  // The pair-sum subplot (x2) is a date axis, so the alarm band is positioned
  // directly by the alarm's own start/end timestamps (no index mapping).
  const alarmBandX = React.useMemo(() => {
    if (alarmStartTime == null) {
      return null;
    }
    const hasDuration = alarmDurationMs != null && alarmDurationMs > 0;
    const end =
      hasDuration && alarmStartTime + alarmDurationMs > alarmStartTime
        ? alarmStartTime + alarmDurationMs
        : alarmStartTime;
    return { start: alarmStartTime, end };
  }, [alarmStartTime, alarmDurationMs]);

  // Per sensor: mean, deviation and range of WP - EP (measurementBands).
  const meanAndDeviationSeries = React.useMemo(() => signedBands(rows), [rows]);

  const overallMean = React.useMemo(() => {
    if (!meanAndDeviationSeries.mean.length) {
      return 0;
    }
    const sum = meanAndDeviationSeries.mean.reduce(
      (acc, value) => acc + value,
      0,
    );
    return sum / meanAndDeviationSeries.mean.length;
  }, [meanAndDeviationSeries]);

  const averageSigma = React.useMemo(() => {
    if (!meanAndDeviationSeries.sigma.length) {
      return 0;
    }
    const sum = meanAndDeviationSeries.sigma.reduce(
      (acc, value) => acc + value,
      0,
    );
    return sum / meanAndDeviationSeries.sigma.length;
  }, [meanAndDeviationSeries]);

  const pairSumSeries = React.useMemo(() => toTimeSeries(series), [series]);
  // Keeps zoom and legend toggles while the slider redraws the plot; new
  // rows reset them.
  const uiRevision = `${rows.length}:${rows[0]?.id}:${rows[rows.length - 1]?.id}`;
  // The time span the time plots show (zoomed, else all frames) - a band on
  // the slider. Read from Plotly's own axis: its range in ms, whichever of
  // the matched time axes was zoomed.
  const [zoom, setZoom] = React.useState<{ revision: string; from: number; to: number } | null>(null);
  // The time plots' width (px) - for the bars' minimum width.
  const [timeAxisPx, setTimeAxisPx] = React.useState<number | null>(null);
  const zoomSpan = zoom?.revision === uiRevision ? zoom.to - zoom.from : null;
  const barWidth = React.useMemo(() => {
    const width = barWidthFor(pairSumSeries.x);
    const { x } = pairSumSeries;
    const span = zoomSpan ?? (x.length > 1 ? x[x.length - 1] - x[0] : 0);
    // Zoomed out over many measurements the bars would shrink below a
    // pixel and fade out: never narrower than MIN_BAR_PX (they may touch).
    return width != null && timeAxisPx && span > 0 ? Math.max(width, (MIN_BAR_PX * span) / timeAxisPx) : width;
  }, [pairSumSeries, zoomSpan, timeAxisPx]);
  // The second plot's measurements: the loaded history, else the chart's.
  const historySeries = React.useMemo(
    () => (sensorHistoryRows ? toTimeSeries(sensorHistoryRows.map(toDiffSeries)) : null),
    [sensorHistoryRows],
  );
  const sensorSeries = historySeries ?? pairSumSeries;

  // Sensors (pair index) whose values over time the second plot shows - a
  // click on the first plot adds or removes one. Kept outside with
  // onSensorsChange (shared with the heatmap).
  const [ownSensors, setOwnSensors] = React.useState<number[]>([]);
  const selectedSensors = sensors ?? ownSensors;
  // Each selected sensor's colour slot (sensorPalette): kept while it stays
  // selected - adding or removing others never repaints it.
  const [slotState, setSlotState] = React.useState(() => ({
    selected: selectedSensors,
    slots: assignSlots(new Map(), selectedSensors),
  }));
  const sensorSlots =
    slotState.selected === selectedSensors ? slotState.slots : assignSlots(slotState.slots, selectedSensors);
  if (sensorSlots !== slotState.slots) {
    // A new selection: remember its slots for the next one (React's
    // "information from previous renders").
    setSlotState({ selected: selectedSensors, slots: sensorSlots });
  }
  // A disabled sensor keeps its slot's marker, but its line is gray.
  const styleOf = React.useCallback(
    (sensor: number) => {
      const style = sensorStyle(sensorSlots.get(sensor) ?? 0);
      return disabledSensors?.has(sensor) ? { ...style, color: DISABLED_SENSOR_STROKE } : style;
    },
    [sensorSlots, disabledSensors],
  );
  const updateSensors = (next: number[]) =>
    (onSensorsChange ?? setOwnSensors)(next);
  const toggleSensor = (sensor: number) =>
    updateSensors(toggledSensor(selectedSensors, sensor));

  // The most / least active sensors: by their mean |EP - WP| over the
  // measurements (the second plot's values). Sensors without any signal (0
  // throughout) are left out - they would always be the least active.
  const activeSensors = React.useMemo(() => {
    const sums: number[] = [];
    pairSumSeries.pairs.forEach((values) =>
      values.forEach((value, sensor) => {
        sums[sensor] = (sums[sensor] ?? 0) + Math.abs(value);
      }),
    );
    const ranked = sums
      .flatMap((sum, sensor) => (sum > 0 ? [{ sensor, sum }] : []))
      .sort((a, b) => b.sum - a.sum)
      .map(({ sensor }) => sensor);
    return {
      most: ranked.slice(0, ACTIVE_SENSOR_COUNT),
      least: ranked.slice(-ACTIVE_SENSOR_COUNT).reverse(),
    };
  }, [pairSumSeries]);
  // Every sensor that reported at least one measurement - the pool for
  // "Add random sensor".
  const availableSensors = React.useMemo(() => {
    const count = pairSumSeries.pairs.reduce(
      (highest, values) => Math.max(highest, values.length),
      0,
    );
    return Array.from({ length: count }, (_, sensor) => sensor).filter((sensor) =>
      pairSumSeries.pairs.some((values) => values[sensor] != null),
    );
  }, [pairSumSeries]);
  const randomCandidates = availableSensors.filter(
    (sensor) => !selectedSensors.includes(sensor),
  );
  const addRandomSensor = () => {
    const pool = randomCandidates.length ? randomCandidates : availableSensors;
    if (!pool.length) {
      return;
    }
    const sensor = pool[Math.floor(Math.random() * pool.length)];
    updateSensors(
      [...new Set([...selectedSensors, sensor])].sort((a, b) => a - b),
    );
  };
  // A button shows its group while all of it is shown; a click then removes
  // the group, else adds it.
  const groupShown = (group: number[]) =>
    group.length > 0 && group.every((sensor) => selectedSensors.includes(sensor));
  const toggleGroup = (group: number[]) =>
    updateSensors(
      groupShown(group)
        ? selectedSensors.filter((sensor) => !group.includes(sensor))
        : [...new Set([...selectedSensors, ...group])].sort((a, b) => a - b),
    );

  const sensorTraces = React.useMemo(() => {
    if (!selectedSensors.length) {
      // Keeps the (empty) plot with its hint.
      return [
        {
          type: 'scatter' as const,
          mode: 'lines' as const,
          uid: 'sensor-none',
          name: '',
          x: [] as number[],
          y: [] as number[],
          xaxis: 'x3' as const,
          yaxis: 'y4' as const,
          line: { color: EDGE_COLOR, width: 1 },
          hoverinfo: 'skip' as const,
          showlegend: false,
        },
      ];
    }
    return selectedSensors.map((sensor) => {
      const { color, marker } = styleOf(sensor);
      return {
        type: 'scatter' as const,
        // Always solid lines; past the 4 hues a few markers tell them apart.
        mode: marker ? ('lines+markers' as const) : ('lines' as const),
        uid: `sensor-${sensor}`,
        name: sensorTitle(sensor),
        x: sensorSeries.x,
        y: sensorSeries.pairs.map((values) => values[sensor] ?? null),
        xaxis: 'x3' as const,
        yaxis: 'y4' as const,
        // Listed (and removed) in the controls above the plot instead.
        showlegend: false,
        line: { color, width: 2, dash: 'solid' as const },
        ...(marker ? { marker: { symbol: marker, size: 7, color, maxdisplayed: MARKERS_PER_LINE } } : {}),
        hoverinfo: 'none' as const,
      };
    });
    // sensorTitle follows sensorNaming and t.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedSensors, sensorSeries, styleOf, sensorNaming, t]);

  // EP + WP, WP - EP and the sum difference start hidden; a legend click
  // shows them. Kept here, not by Plotly: they widen the locked y-axis or
  // need their own axis.
  const [shownOptional, setShownOptional] = React.useState<ReadonlySet<string>>(new Set());
  const toggleOptional = (uid: string) =>
    setShownOptional((shown) => {
      const next = new Set(shown);
      if (!next.delete(uid)) {
        next.add(uid);
      }
      return next;
    });
  const showSumDiff = shownOptional.has('pair-sum-diff');
  // The third plot's quantity: the sensor sum or the sensor average.
  const [sumMode, setSumMode] = React.useState<SumMode>('sum');

  const margin = {
    l: 64,
    r: showSumDiff ? 64 : 16,
    t: 16,
    b: 52,
  };
  // The second plot's controls sit in the figure, right above that plot -
  // the plots make room for their (measured) height.
  const toolbarRef = React.useRef<HTMLDivElement | null>(null);
  const [toolbarPx, setToolbarPx] = React.useState(TOOLBAR_PX);
  React.useLayoutEffect(() => {
    const toolbar = toolbarRef.current;
    if (!toolbar || typeof ResizeObserver === 'undefined') {
      return undefined;
    }
    const observer = new ResizeObserver(() => setToolbarPx(Math.ceil(toolbar.offsetHeight) || TOOLBAR_PX));
    observer.observe(toolbar);
    return () => observer.disconnect();
  }, []);
  const geometry = React.useMemo(
    () => plotGeometry(toolbarPx, margin.t, margin.b),
    [toolbarPx, margin.t, margin.b],
  );

  // No Plotly hover labels - the values go to the tooltip. The first plot
  // (per sensor) is SensorColumnsPlot; these are the time plots' traces.
  const traces = React.useMemo(() => {
    return [
      // Bars, one per measurement: where none were taken there is no bar,
      // so gaps in the data show (a line would bridge them).
      {
        type: 'bar' as const,
        uid: 'pair-sum',
        name: t('measurement_compare_pair_sum_label'),
        x: pairSumSeries.x,
        y: pairSumSeries.y,
        width: barWidth,
        xaxis: 'x2' as const,
        yaxis: 'y2' as const,
        // Their own legend, at the third plot.
        legend: 'legend3',
        marker: { color: SERIES },
        hoverinfo: 'none' as const,
        // Either the sum or the average - the other only in the legend.
        visible: sumMode === 'sum' ? (true as const) : ('legendonly' as const),
      },
      {
        type: 'bar' as const,
        uid: 'pair-mean',
        name: t('measurement_compare_pair_mean_label'),
        x: pairSumSeries.x,
        y: pairSumSeries.mean,
        width: barWidth,
        xaxis: 'x2' as const,
        yaxis: 'y2' as const,
        legend: 'legend3',
        marker: { color: SERIES },
        hoverinfo: 'none' as const,
        visible: sumMode === 'mean' ? (true as const) : ('legendonly' as const),
      },
      {
        type: 'scatter' as const,
        mode: 'lines' as const,
        uid: 'pair-sum-diff',
        // The change of the shown quantity since the measurement before.
        name: t(sumMode === 'sum' ? 'measurement_compare_pair_sum_diff_label' : 'measurement_compare_pair_mean_diff_label'),
        x: pairSumSeries.x,
        y: stepChanges(sumMode === 'sum' ? pairSumSeries.y : pairSumSeries.mean),
        xaxis: 'x2' as const,
        legend: 'legend3',
        // Own axis (right): far smaller than the sum and signed.
        yaxis: 'y3' as const,
        line: {
          color: plotTheme.contrastViolet,
          width: LINE_WIDTH,
        },
        hoverinfo: 'none' as const,
        ...visibility(shownOptional, 'pair-sum-diff'),
      },
    ];
  }, [pairSumSeries, barWidth, shownOptional, sumMode, t]);


  // The first plot's y-axis is locked to all measurements of the slider -
  // low (negative) as well as high - so it doesn't rescale with every step;
  // a second range includes WP + EP (shown on demand).
  const upperRanges = React.useMemo(() => {
    if (!frames.length) {
      return { base: null, withSum: null };
    }
    let low = 0;
    let high = 0;
    let sumLow = 0;
    let sumHigh = 0;
    const include = (value: number) => {
      low = Math.min(low, value);
      high = Math.max(high, value);
    };
    meanAndDeviationSeries.upper.forEach(include);
    meanAndDeviationSeries.lower.forEach(include);
    meanAndDeviationSeries.max.forEach(include);
    meanAndDeviationSeries.min.forEach(include);
    maskLines?.ep.forEach(include);
    maskLines?.wp.forEach(include);
    frames.forEach(({ ep, wp }) => {
      ep.forEach((value, i) => {
        include(value);
        include(wp[i]);
        sumLow = Math.min(sumLow, value + wp[i]);
        sumHigh = Math.max(sumHigh, value + wp[i]);
      });
    });
    const padded = (from: number, to: number): [number, number] | null => {
      if (to <= from) {
        return null;
      }
      const padding = (to - from) * 0.05;
      return [from < 0 ? from - padding : 0, to + padding];
    };
    return { base: padded(low, high), withSum: padded(Math.min(low, sumLow), Math.max(high, sumHigh)) };
  }, [frames, meanAndDeviationSeries, maskLines]);


  // The second plot's alarm threshold area (|WP − EP| below it: no alarm),
  // like the first plot's - for the selected sensors' thresholds.
  const thresholdArea = React.useMemo(
    () => thresholdAreaOf(selectedSensors, threshold, sensorThresholds),
    [selectedSensors, threshold, sensorThresholds],
  );
  const thresholdLineColors = thresholdArea.lines.map(({ sensor }) => styleOf(sensor).color).join('|');

  const shapes = React.useMemo(() => {
    const result: Partial<Plotly.Shape>[] = [];
    // The threshold area across the second plot - behind its lines. Its y is
    // data, so the plot's autorange keeps it in view.
    const acrossSensorPlot = { xref: 'x3 domain' as Plotly.XAxisName, yref: 'y4' as Plotly.YAxisName, x0: 0, x1: 1 };
    if (thresholdArea.top != null) {
      result.push({
        ...acrossSensorPlot,
        type: 'rect',
        layer: 'below',
        y0: 0,
        y1: thresholdArea.top,
        fillcolor: THRESHOLD_AREA_FILL,
        line: { width: 0 },
      });
    }
    const lineColors = thresholdLineColors.split('|');
    thresholdArea.lines.forEach(({ value }, index) => {
      result.push({
        ...acrossSensorPlot,
        type: 'line',
        layer: 'below',
        y0: value,
        y1: value,
        line: { color: lineColors[index], width: SEMANTIC_LINE.threshold.width, dash: SEMANTIC_LINE.threshold.dash },
      });
    });
    // With the history: the slider's period, shaded on the second plot.
    if (historySeries && frames.length) {
      result.push({
        type: 'rect',
        layer: 'below',
        xref: 'x3',
        yref: 'paper',
        x0: frames[0].ms,
        x1: frames[frames.length - 1].ms,
        y0: geometry.sensors[0],
        y1: geometry.sensors[1],
        fillcolor: PERIOD_COLOR,
        line: { width: 0 },
      });
    }
    // Offline over 24 h: gray on the third plot - behind its line.
    offlineSpans.forEach(({ from, to }) => {
      result.push({
        type: 'rect',
        layer: 'below',
        xref: 'x2',
        yref: 'paper',
        x0: from,
        x1: to,
        y0: geometry.sum[0],
        y1: geometry.sum[1],
        fillcolor: OFFLINE_COLOR,
        line: { width: 0 },
      });
    });
    // The alarm and the slider's time on both time plots.
    const timePlots: [string, [number, number]][] = [
      ['x3', geometry.sensors],
      ['x2', geometry.sum],
    ];
    timePlots.forEach(([xref, [y0, y1]]) => {
      const onPlot = { xref: xref as Plotly.XAxisName, yref: 'paper' as const, y0, y1 };
      if (selectedRange) {
        result.push({
          ...onPlot,
          type: 'rect',
          layer: 'below',
          x0: selectedRange.from,
          x1: selectedRange.to,
          fillcolor: RANGE_FILL,
          line: { color: RANGE_LINE, width: 1.5, dash: 'dash' },
        });
      }
      if (alarmBandX != null) {
        result.push(
          alarmBandX.end > alarmBandX.start
            ? {
                ...onPlot,
                type: 'rect',
                x0: alarmBandX.start,
                x1: alarmBandX.end,
                fillcolor: SEMANTIC.alarmFill,
                line: { width: 0 },
              }
            : {
                ...onPlot,
                type: 'line',
                x0: alarmBandX.start,
                x1: alarmBandX.start,
                line: {
                  color: SEMANTIC.alarmEdge,
                  width: 2,
                },
              },
        );
      }
      if (currentFrame) {
        result.push({
          ...onPlot,
          type: 'line',
          x0: currentFrame.ms,
          x1: currentFrame.ms,
          line: SEMANTIC_LINE.frame,
        });
      }
    });
    return result;
  }, [
    alarmBandX,
    currentFrame,
    historySeries,
    frames,
    geometry,
    offlineSpans,
    selectedRange,
    thresholdArea,
    thresholdLineColors,
  ]);

  // The line under the cursor or its legend entry is highlighted: wider,
  // the other lines of its plot faded.
  const [highlighted, setHighlighted] = React.useState<string | null>(null);
  const data = React.useMemo(() => {
    const all = [...traces, ...sensorTraces];
    const subplot = (trace: (typeof all)[number] | undefined) =>
      trace && 'xaxis' in trace ? trace.xaxis : 'x';
    const highlightedTrace = all.find((trace) => trace.uid === highlighted);
    if (!highlightedTrace) {
      return all;
    }
    return all.map((trace) => {
      if (subplot(trace) !== subplot(highlightedTrace)) {
        return trace;
      }
      if (trace !== highlightedTrace) {
        return { ...trace, opacity: 0.3 };
      }
      // A line gets wider; a bar trace stays as it is (the others fade).
      return 'line' in trace && trace.line ? { ...trace, line: { ...trace.line, width: trace.line.width + 2 } } : trace;
    });
  }, [traces, sensorTraces, highlighted]);

  // In 'x unified' hover every line reports its point at the cursor's x: the
  // nearest one within HIGHLIGHT_DISTANCE_PX is the hovered line. Compared
  // in pixels - the lower plot's lines have an axis each.
  const nearestLine = (event: Readonly<Plotly.PlotHoverEvent>) => {
    // Plotly passes the hovered subplot's axes too, the typings lack them.
    const { yaxes } = event as { yaxes?: PixelAxis[] };
    const cursor = event.yvals?.[0];
    const cursorPixel = typeof cursor === 'number' ? yaxes?.[0]?.l2p?.(cursor) : undefined;
    if (cursorPixel == null) {
      return null;
    }
    let nearest: string | null = null;
    let nearestDistance = HIGHLIGHT_DISTANCE_PX;
    event.points.forEach((point) => {
      const uid = (point.data as { uid?: string }).uid;
      const toPixel = (point.yaxis as unknown as PixelAxis | undefined)?.l2p;
      if (!uid || typeof point.y !== 'number' || !toPixel) {
        return;
      }
      const distance = Math.abs(toPixel(point.y) - cursorPixel);
      if (distance < nearestDistance) {
        nearest = uid;
        nearestDistance = distance;
      }
    });
    return nearest;
  };

  // The values at the cursor's x, shown in a corner of the plot.
  const [tooltip, setTooltip] = React.useState<CompareTooltipData | null>(null);
  const tooltipOf = (
    event: Readonly<Plotly.PlotHoverEvent>,
    hovered: string | null,
  ): CompareTooltipData | null => {
    const points = [...event.points].sort((a, b) => a.curveNumber - b.curveNumber);
    if (!points.length) {
      return null;
    }
    // The sensor line whose EP and WP are added: the hovered one, else the
    // only one there is.
    const detailed =
      hovered?.startsWith('sensor-')
        ? hovered
        : selectedSensors.length === 1
          ? `sensor-${selectedSensors[0]}`
          : null;
    const potentialRows = (uid: string, index: number) => {
      const sensor = Number(uid.slice('sensor-'.length));
      const { ep, wp } = sensorSeries.potentials[index] ?? { ep: [], wp: [] };
      if (ep[sensor] == null || wp[sensor] == null) {
        return [];
      }
      const of = `(${sensorTitle(sensor)})`;
      return [
        { key: `${uid}-ep`, name: `EP ${of}`, color: 'red', value: formatValue(ep[sensor]) },
        { key: `${uid}-wp`, name: `WP ${of}`, color: 'blue', value: formatValue(wp[sensor]) },
      ];
    };
    const rows = points.flatMap((point) => {
      const trace = point.data as HoverTrace;
      const uid = trace.uid ?? '';
      const index = point.pointIndex;
      const row = {
        key: uid,
        name: String(trace.name ?? ''),
        color: String(trace.line?.color ?? trace.marker?.color ?? ''),
      };
      if (typeof point.y !== 'number') {
        return [];
      }
      if (uid === detailed) {
        return [{ ...row, value: formatValue(point.y) }, ...potentialRows(uid, index)];
      }
      return [{ ...row, value: uid === 'pair-sum-diff' ? formatSigned(point.y) : formatValue(point.y) }];
    });
    const first = points[0];
    const timeSeries = (first.data as HoverTrace).xaxis === 'x3' ? sensorSeries : pairSumSeries;
    return { title: timeSeries.measurementDateTime[first.pointIndex] ?? '', rows };
  };

  const onHover = (event: Readonly<Plotly.PlotHoverEvent>) => {
    const nearest = nearestLine(event);
    setHighlighted(nearest);
    setTooltip(tooltipOf(event, nearest));
  };
  const onUnhover = () => {
    setHighlighted(null);
    setTooltip(null);
  };


  // The tooltip sits top right - top left while the cursor comes near it,
  // so it never covers what is hovered. The side follows the cursor without
  // a re-render (the plot would redraw) - only when it changes.
  const wrapRef = React.useRef<HTMLDivElement | null>(null);
  const tooltipRef = React.useRef<HTMLDivElement | null>(null);
  const cursorRef = React.useRef<{ x: number; y: number } | null>(null);
  const [tooltipLeft, setTooltipLeft] = React.useState(false);
  const onMouseMove = (event: React.MouseEvent<HTMLDivElement>) => {
    const wrap = wrapRef.current;
    if (!wrap) {
      return;
    }
    const box = wrap.getBoundingClientRect();
    const x = event.clientX - box.left;
    const y = event.clientY - box.top;
    cursorRef.current = { x, y };
    // Near the tooltip's place on the right (with its current height).
    const right = box.width - margin.r - TOOLTIP_INSET_PX;
    const bottom = tooltipTop + (tooltipRef.current?.offsetHeight ?? 0);
    setTooltipLeft(
      x >= right - TOOLTIP_WIDTH - TOOLTIP_FLIP_DISTANCE_PX && y <= bottom + TOOLTIP_FLIP_DISTANCE_PX,
    );
  };

  // The third plot's legend: right above it, on the left (the second
  // plot's sensors are listed in its controls).
  // Spread into the layout - the typings know only one legend.
  const plotLegend = (top: number) => ({
    orientation: 'h' as const,
    x: 0,
    xanchor: 'left' as const,
    y: top,
    yanchor: 'bottom' as const,
    itemdoubleclick: false as const,
    bgcolor: SURFACE,
    bordercolor: GRID,
    borderwidth: 1,
  });
  const plotLegends = {
    legend3: plotLegend(geometry.sum[1]),
  };

  // Plotly has no legend hover event: listen on the legend items (g.traces,
  // whose d3 data holds the trace).
  const [graphDiv, setGraphDiv] = React.useState<HTMLElement | null>(null);
  const [wheelHint, showWheelHint] = useWheelHint();
  React.useEffect(() => {
    if (!graphDiv) {
      return undefined;
    }
    const legendTrace = (target: EventTarget | null) => {
      const item =
        target instanceof Element
          ? target.closest('.legend .traces, .legend3 .traces')
          : null;
      const uid = (item as { __data__?: [{ trace?: { uid?: string } }] } | null)?.__data__?.[0]
        ?.trace?.uid;
      return uid || null;
    };
    const onOver = (event: MouseEvent) => {
      const uid = legendTrace(event.target);
      if (uid) {
        setHighlighted(uid);
      }
    };
    const onOut = (event: MouseEvent) => {
      if (legendTrace(event.target) && !legendTrace(event.relatedTarget)) {
        setHighlighted(null);
      }
    };
    graphDiv.addEventListener('mouseover', onOver);
    graphDiv.addEventListener('mouseout', onOut);
    return () => {
      graphDiv.removeEventListener('mouseover', onOver);
      graphDiv.removeEventListener('mouseout', onOut);
    };
  }, [graphDiv]);
  // Over every subplot only Ctrl (or ⌘) + wheel zooms (wheelZoom).
  usePlotlyWheelZoom(graphDiv, showWheelHint);
  usePlotlyTouchScroll(graphDiv);

  // A click on a time plot moves the slider to that measurement (a click on
  // a sensor of the first plot follows it: SensorColumnsPlot).
  const onClick = (event: Readonly<Plotly.PlotMouseEvent>) => {
    const point = event.points[0];
    if (!point) {
      return;
    }
    const xaxis = (point.data as HoverTrace).xaxis;
    if (xaxis === 'x2' || xaxis === 'x3') {
      const timeSeries = xaxis === 'x3' ? sensorSeries : pairSumSeries;
      const id = timeSeries.ids[point.pointIndex];
      const ms = timeSeries.x[point.pointIndex];
      const index = frames.findIndex((frame) => frame.id === id);
      // A history point: the slider's measurement at its time - none
      // outside the slider's period.
      const inPeriod = frames.length > 0 && ms >= frames[0].ms && ms <= frames[frames.length - 1].ms;
      selectFrame(index >= 0 ? index : inPeriod ? frameAt(sliderTimestamps, ms) : -1);
    }
  };

  const onRelayout = () => {
    const fullLayout = (graphDiv as { _fullLayout?: { xaxis2?: PlotlyFullAxis } } | null)?._fullLayout;
    const axis = fullLayout?.xaxis2;
    if (axis?._length) {
      setTimeAxisPx(axis._length);
    }
    if (!axis?.r2l || !axis.range) {
      return;
    }
    setZoom(
      axis.autorange
        ? null
        : { revision: uiRevision, from: axis.r2l(axis.range[0]), to: axis.r2l(axis.range[1]) },
    );
  };
  const visibleRange =
    zoom?.revision === uiRevision
      ? zoom
      : frames.length
        ? { from: frames[0].ms, to: frames[frames.length - 1].ms }
        : null;
  // Reported to the page's slider (its band) - only a zoom, as primitives.
  const zoomFrom = zoom?.revision === uiRevision ? zoom.from : null;
  const zoomTo = zoom?.revision === uiRevision ? zoom.to : null;
  React.useEffect(() => {
    onVisibleRangeChange?.(zoomFrom != null && zoomTo != null ? { from: zoomFrom, to: zoomTo } : null);
  }, [onVisibleRangeChange, zoomFrom, zoomTo]);

  // Range selection: while `s` is held an overlay over the two time plots
  // takes the drag (Plotly would zoom) - the span is reported on release.
  const [rangeKeyHeld, setRangeKeyHeld] = React.useState(false);
  const [rangeDrag, setRangeDrag] = React.useState<{ axis: 'xaxis2' | 'xaxis3'; start: number; end: number } | null>(
    null,
  );
  React.useEffect(() => {
    if (!onRangeSelect) {
      return undefined;
    }
    const isKey = (event: KeyboardEvent) => event.key.toLowerCase() === RANGE_SELECT_KEY;
    const onDown = (event: KeyboardEvent) => {
      if (isKey(event) && !event.ctrlKey && !event.altKey && !event.metaKey && !typesText(event.target)) {
        setRangeKeyHeld(true);
        announceKey('range-select');
      }
    };
    const onUp = (event: KeyboardEvent) => {
      if (isKey(event)) {
        setRangeKeyHeld(false);
      }
    };
    const release = () => setRangeKeyHeld(false);
    window.addEventListener('keydown', onDown);
    window.addEventListener('keyup', onUp);
    window.addEventListener('blur', release);
    return () => {
      window.removeEventListener('keydown', onDown);
      window.removeEventListener('keyup', onUp);
      window.removeEventListener('blur', release);
    };
  }, [onRangeSelect]);
  // The time plots' place (px within the figure): from the second plot's
  // top to the third's bottom.
  const plotPx = geometry.height - margin.t - margin.b;
  const paperTop = (fraction: number) => margin.t + (1 - fraction) * plotPx;
  const rangeOverlayTop = paperTop(geometry.sensors[1]);
  const tooltipTop = rangeOverlayTop + TOOLTIP_INSET_PX;
  const rangeOverlayBottom = paperTop(geometry.sum[0]);
  /** The time (ms) at `px` from the time axis' start. */
  const timeAtPx = (axisName: 'xaxis2' | 'xaxis3', px: number) => {
    const axis = (graphDiv as { _fullLayout?: Record<string, PlotlyFullAxis | undefined> } | null)?._fullLayout?.[
      axisName
    ];
    if (!axis?.range || !axis.r2l || !axis._length) {
      return null;
    }
    const from = axis.r2l(axis.range[0]);
    const to = axis.r2l(axis.range[1]);
    return from + (Math.min(Math.max(px, 0), axis._length) / axis._length) * (to - from);
  };
  const onRangePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const y = event.clientY - box.top + rangeOverlayTop;
    // Over the second plot its own axis (the history), else the sum's.
    const axis = y <= paperTop(geometry.sensors[0]) ? 'xaxis3' : 'xaxis2';
    const x = event.clientX - box.left;
    event.preventDefault();
    setRangeDrag({ axis, start: x, end: x });
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // jsdom / old browsers: the drag still works while over the overlay.
    }
  };
  const onRangePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (rangeDrag) {
      const box = event.currentTarget.getBoundingClientRect();
      setRangeDrag({ ...rangeDrag, end: Math.min(Math.max(event.clientX - box.left, 0), box.width) });
    }
  };
  const onRangePointerUp = () => {
    if (rangeDrag && Math.abs(rangeDrag.end - rangeDrag.start) >= MIN_RANGE_DRAG_PX) {
      const from = timeAtPx(rangeDrag.axis, Math.min(rangeDrag.start, rangeDrag.end));
      const to = timeAtPx(rangeDrag.axis, Math.max(rangeDrag.start, rangeDrag.end));
      if (from != null && to != null && to > from) {
        onRangeSelect?.({ from, to });
      }
    }
    setRangeDrag(null);
  };
  const showRangeOverlay = onRangeSelect != null && (rangeKeyHeld || rangeDrag != null);

  const content = (
    <>
      <div className="d-flex flex-wrap justify-content-between align-items-center mb-2">
        <div className="d-flex flex-wrap align-items-center gap-2">
          <small className="text-muted" data-testid={childTestId(testId, 'count')}>
            {t('measurement_compare_measurements_included')}: {series.length}
          </small>
          <PlotResetButton graphDiv={graphDiv} testId={childTestId(testId, 'reset-scale')} />
          {onLoadCurrentYear && (
            <Button
              size="sm"
              variant="outline-primary"
              onClick={onLoadCurrentYear}
              disabled={isLoadingCurrentYear}
              data-testid={childTestId(testId, 'load-year')}
            >
              {isLoadingCurrentYear
                ? `Loading ${currentYear}...`
                : `Load ${currentYear}`}
            </Button>
          )}
        </div>
        <small className="fw-semibold text-dark" data-testid={childTestId(testId, 'summary')}>
          {t('measurement_compare_mean_avg_sigma_summary', {
            mean: overallMean.toFixed(2),
            avgSigma: averageSigma.toFixed(2),
          })}
        </small>
      </div>

      {frameSlider && !hideFrameSlider && frames.length > 0 && (
        <FrameSlider
          id="measurement-compare-timestamp"
          timestamps={sliderTimestamps}
          index={frameIndex}
          onChange={selectFrame}
          playKey={sliderPlayKey}
          visibleRange={visibleRange}
          testId={childTestId(testId, 'frame-slider')}
        />
      )}

      {/* The first plot: per sensor the period's spread - and, with the
          slider, its measurement. */}
      {(meanAndDeviationSeries.mean.length > 0 || currentFrame != null) && (
        <SensorColumnsPlot
          count={meanAndDeviationSeries.mean.length || currentFrame?.ep.length || 0}
          spread={meanAndDeviationSeries}
          current={currentFrame}
          currentLabel={
            currentFrame
              ? `${t('measurement_compare_measurement_datetime_label')}: ${formatDate(currentFrame.ms, 'dateTimeSeconds')}`
              : null
          }
          masks={maskLines}
          threshold={threshold}
          sensorThresholds={sensorThresholds}
          disabledSensors={disabledSensors}
          selected={selectedSensors}
          colorOf={(sensor) => styleOf(sensor).color}
          onToggleSensor={toggleSensor}
          yRange={upperRanges.base}
          yRangeWithSum={upperRanges.withSum}
          naming={sensorNaming}
          testId={childTestId(testId, 'columns')}
        />
      )}

      <div
        ref={wrapRef}
        className="measurement-samples-figure"
        onMouseMove={onMouseMove}
        data-testid={childTestId(testId, 'figure')}
      >
        {/* The second plot's controls, right above it in the figure (the plots
            make room for their measured height, however many rows they wrap
            to): the buttons that pick sensors, below them the shown ones. */}
        <div
          ref={toolbarRef}
          className="measurement-samples-toolbar d-flex flex-column gap-1 pb-2"
          data-testid={childTestId(testId, 'sensor-toolbar')}
          style={{
            top: geometry.toolbarTop,
            left: margin.l,
            right: margin.r,
          }}
        >
          {/* The buttons that pick sensors ... */}
          <div className="d-flex flex-wrap align-items-center gap-2">
            <Button
              size="sm"
              variant="outline-secondary"
              className="measurement-samples-button py-0"
              onClick={() => updateSensors([])}
              disabled={selectedSensors.length === 0}
              data-testid={childTestId(testId, 'clear-sensors')}
            >
              {t('measurement_compare_clear_sensors')}
            </Button>
            <Button
              size="sm"
              variant="outline-secondary"
              className="measurement-samples-button py-0"
              onClick={addRandomSensor}
              disabled={randomCandidates.length === 0}
              title={t('measurement_compare_add_random_hint')}
              data-testid={childTestId(testId, 'add-random')}
            >
              {t('measurement_compare_add_random')}
            </Button>
            {activeSensors.most.length > 0 && (
              <>
                {(
                  [
                    ['most', 'measurement_compare_add_most_active'],
                    ['least', 'measurement_compare_add_least_active'],
                  ] as const
                ).map(([group, label]) => {
                  const shown = groupShown(activeSensors[group]);
                  return (
                    <Button
                      key={group}
                      size="sm"
                      variant={shown ? 'primary' : 'outline-primary'}
                      aria-pressed={shown}
                      title={t('measurement_compare_activity_hint')}
                      className="measurement-samples-button py-0"
                      onClick={() => toggleGroup(activeSensors[group])}
                      data-testid={childTestId(testId, 'active-group')}
                      data-test-key={group}
                    >
                      {t(label, { n: ACTIVE_SENSOR_COUNT })}
                    </Button>
                  );
                })}
              </>
            )}
            {onToggleSensorHistory && (
              <Button
                size="sm"
                variant={historySeries ? 'primary' : 'outline-primary'}
                aria-pressed={historySeries != null}
                title={t('measurement_compare_sensor_history_hint')}
                className="measurement-samples-button py-0"
                onClick={onToggleSensorHistory}
                disabled={isLoadingSensorHistory || (!historySeries && selectedSensors.length === 0)}
                data-testid={childTestId(testId, 'sensor-history')}
              >
                {isLoadingSensorHistory && <Spinner size="sm" animation="border" className="me-1" />}
                {t('measurement_compare_sensor_history')}
              </Button>
            )}
            <PlotHelp
              topic="sensors_over_time"
              className="ms-auto"
              testId={childTestId(testId, 'help-sensors-over-time')}
            />
          </div>
          {/* ... then the shown sensors - hover highlights one, ✕ removes it. */}
          <div className="d-flex flex-wrap align-items-center gap-2">
            <small className="text-muted me-1" data-testid={childTestId(testId, 'selected-count')}>
              {t('measurement_compare_selected_sensors', {
                count: selectedSensors.length,
              })}
            </small>
            {selectedSensors.map((sensor) => (
              <span
                key={sensor}
                className="measurement-samples-chip d-inline-flex align-items-center gap-1 rounded-pill bg-white"
                data-testid={childTestId(testId, 'sensor-chip')}
                data-test-key={sensor}
                style={{ borderColor: styleOf(sensor).color }}
                onMouseEnter={() => setHighlighted(`sensor-${sensor}`)}
                onMouseLeave={() => setHighlighted(null)}
              >
                <LineSwatch style={styleOf(sensor)} />
                {sensorTitle(sensor)}
                <button
                  type="button"
                  className="measurement-samples-chip-remove btn btn-link p-0 px-1 text-muted text-decoration-none lh-1"
                  title={t('measurement_compare_sensor_click_remove', { sensor: sensorNumber(sensor) })}
                  aria-label={t('measurement_compare_sensor_click_remove', { sensor: sensorNumber(sensor) })}
                  onClick={() => {
                    setHighlighted(null);
                    toggleSensor(sensor);
                  }}
                  data-testid={childTestId(testId, 'sensor-chip-remove')}
                  data-test-key={sensor}
                >
                  ✕
                </button>
              </span>
            ))}
          </div>
        </div>
        <WheelZoomHint visible={wheelHint} radius={0} testId={childTestId(testId, 'wheel-hint')} />
        {/* Help of the third plot, right above it (the second's sits in its
            controls, the first's in SensorColumnsPlot). */}
        <PlotHelp
          topic="sensor_sum"
          className="measurement-samples-help"
          testId={childTestId(testId, 'help-sensor-sum')}
          style={{
            right: margin.r,
            top: margin.t + (1 - geometry.sum[1]) * (geometry.height - margin.t - margin.b) - HELP_ABOVE_PX,
          }}
        />
        {tooltip && (
          // Top right of the second plot - top left while the cursor is near.
          <MeasurementCompareTooltip
            ref={tooltipRef}
            tooltip={tooltip}
            activeKey={highlighted}
            testId={childTestId(testId, 'tooltip')}
            style={
              tooltipLeft
                ? { top: tooltipTop, left: margin.l + TOOLTIP_INSET_PX }
                : { top: tooltipTop, right: margin.r + TOOLTIP_INSET_PX }
            }
          />
        )}
        {showRangeOverlay && (
          <div
            data-testid={childTestId(testId, 'range-overlay')}
            onPointerDown={onRangePointerDown}
            onPointerMove={onRangePointerMove}
            onPointerUp={onRangePointerUp}
            onPointerCancel={() => setRangeDrag(null)}
            className="measurement-samples-range"
            style={{
              left: margin.l,
              right: margin.r,
              top: rangeOverlayTop,
              height: rangeOverlayBottom - rangeOverlayTop,
            }}
          >
            <span
              className="measurement-samples-hint measurement-samples-hint--range position-absolute bg-dark text-white rounded px-2 py-1 text-nowrap"
            >
              {t('measurement_compare_range_select_hint')}
            </span>
            {rangeDrag && (
              <div
                className="measurement-samples-range-drag"
                data-testid={childTestId(testId, 'range-drag')}
                style={{
                  left: Math.min(rangeDrag.start, rangeDrag.end),
                  width: Math.abs(rangeDrag.end - rangeDrag.start),
                }}
              />
            )}
          </div>
        )}
        <Plot
          data={data}
          onInitialized={(_, graphDiv) => {
            setGraphDiv(graphDiv as HTMLElement);
            const length = (graphDiv as { _fullLayout?: { xaxis2?: PlotlyFullAxis } })._fullLayout?.xaxis2?._length;
            if (length) {
              setTimeAxisPx(length);
            }
          }}
          onHover={onHover}
          onUnhover={onUnhover}
          onClick={onClick}
          onRelayout={onRelayout}
          onLegendClick={(event) => {
            const uid = event.data[event.curveNumber]?.uid ?? '';
            if (SUM_MODE_TRACES[uid]) {
              setSumMode(SUM_MODE_TRACES[uid]);
              return false;
            }
            if (OPTIONAL_TRACES.has(uid)) {
              toggleOptional(uid);
              return false;
            }
            return true;
          }}
          useResizeHandler
          style={{ width: '100%', height: `${geometry.height}px` }}
          config={PLOT_CONFIG}
          layout={{
            autosize: true,
            margin,
            font: { color: INK, size: 12 },
            plot_bgcolor: SURFACE,
            paper_bgcolor: SURFACE,
            hoverlabel: hoverLabel,
            uirevision: uiRevision,
            shapes,
            annotations: selectedSensors.length
              ? []
              : [
                  {
                    xref: 'paper',
                    yref: 'paper',
                    x: 0.5,
                    y: (geometry.sensors[0] + geometry.sensors[1]) / 2,
                    text: t('measurement_compare_sensor_hint'),
                    showarrow: false,
                    opacity: 0.7,
                  },
                ],
            xaxis2: {
              ...FIXED_X_AXIS,
              type: 'date',
              title: { ...AXIS_TITLE, text: t('measurement_compare_measurement_datetime_label') },
              domain: [0, 1],
              anchor: 'y2',
              ...SPIKE,
            },
            yaxis2: {
              ...FIXED_Y_AXIS,
              title: {
                ...AXIS_TITLE,
                text: t(sumMode === 'sum' ? 'measurement_compare_pair_sum_axis' : 'measurement_compare_pair_mean_label'),
              },
              domain: geometry.sum,
              anchor: 'x2',
              side: 'left',
            },
            // The selected sensors over time - zoomed together with the sum,
            // or on its own while it shows the longer history.
            xaxis3: {
              ...FIXED_X_AXIS,
              type: 'date',
              ...(historySeries ? {} : { matches: 'x2' }),
              uirevision: `${uiRevision}:${historySeries ? 'history' : 'period'}`,
              domain: [0, 1],
              anchor: 'y4',
              ...SPIKE,
            },
            yaxis4: {
              ...FIXED_Y_AXIS,
              title: { ...AXIS_TITLE, text: t('measurement_compare_absolute_delta_axis') },
              domain: geometry.sensors,
              anchor: 'x3',
              rangemode: 'tozero',
              zeroline: true,
              zerolinecolor: AXIS,
            },
            yaxis3: {
              ...FIXED_Y_AXIS,
              visible: showSumDiff,
              title: {
                ...AXIS_TITLE,
                text: t(
                  sumMode === 'sum' ? 'measurement_compare_pair_sum_diff_label' : 'measurement_compare_pair_mean_diff_label',
                ),
              },
              overlaying: 'y2',
              side: 'right',
              anchor: 'x2',
              showgrid: false,
              zeroline: true,
              zerolinecolor: AXIS,
            },
            ...plotLegends,
            hovermode: 'x unified',
            // The third plot shows one bar trace at a time (sum or average).
            barmode: 'overlay',
          }}
        />
      </div>
    </>
  );

  if (hideChrome) {
    return content;
  }
  return (
    <Card className="border-0 shadow-sm p-3" data-testid={testId}>
      <Card.Body>{content}</Card.Body>
    </Card>
  );
};

export default MeasurementSamplesCompareChart;
