/* The Plotly figure of MeasurementSamplesCompareChart's time plots: its
   traces, shapes and layout - pure, no React. */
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
import {
  type Frame,
  type PlotGeometry,
  stepChanges,
  type TimeSeries,
} from './measurementSamplesCompareData';
import type { SensorStyle } from './sensorPalette';
import { THRESHOLD_AREA_FILL } from './sensorThresholdArea';

/** A translation (i18next's t). */
type Translate = (key: string) => string;

/** The third plot shows one of these: the sensor sum or the sensor average
 * (the sum per sensor) - a legend click on the other switches. */
export type SumMode = 'sum' | 'mean';
export const SUM_MODE_TRACES: Record<string, SumMode> = {
  'pair-sum': 'sum',
  'pair-mean': 'mean',
};

/** Lines that start hidden, shown by a legend click. */
export const OPTIONAL_TRACES = new Set(['pair-sum-diff']);

/** The selected range: brand blue (orange means threshold, red alarm). */
const RANGE_FILL = SEMANTIC.selectionFill;
const RANGE_LINE = SEMANTIC.selection;

const EDGE_COLOR = 'rgba(0, 0, 0, 0)';
const PERIOD_COLOR = SEMANTIC.periodFill;
/** A device offline for over 24 h: gray on the third plot (and the slider). */
const OFFLINE_COLOR = SEMANTIC.offlineFill;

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

/** Plotly visibility of an optional line: shown or only in the legend. */
const visibility = (shown: ReadonlySet<string>, uid: string) => ({
  visible: shown.has(uid) ? (true as const) : ('legendonly' as const),
});

export type Margin = { l: number; r: number; t: number; b: number };

/** A sensor line's trace uid (pair index). */
export const sensorUid = (sensor: number) => `sensor-${sensor}`;

/** The second plot's lines: one per selected sensor. */
export const sensorTracesOf = (
  selectedSensors: number[],
  sensorSeries: TimeSeries,
  styleOf: (sensor: number) => SensorStyle,
  sensorTitle: (sensor: number) => string,
) => {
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
      uid: sensorUid(sensor),
      name: sensorTitle(sensor),
      x: sensorSeries.x,
      y: sensorSeries.pairs.map((values) => values[sensor] ?? null),
      xaxis: 'x3' as const,
      yaxis: 'y4' as const,
      // Listed (and removed) in the controls above the plot instead.
      showlegend: false,
      line: { color, width: 2, dash: 'solid' as const },
      ...(marker
        ? {
            marker: {
              symbol: marker,
              size: 7,
              color,
              maxdisplayed: MARKERS_PER_LINE,
            },
          }
        : {}),
      hoverinfo: 'none' as const,
    };
  });
};

/** One of the third plot's bar traces, one bar per measurement: where none
 * were taken there is no bar, so gaps in the data show (a line would bridge
 * them). Either the sum or the average - the other only in the legend. */
const sumBars = (
  uid: 'pair-sum' | 'pair-mean',
  name: string,
  x: number[],
  y: number[],
  width: number | undefined,
  shown: boolean,
) => ({
  type: 'bar' as const,
  uid,
  name,
  x,
  y,
  width,
  xaxis: 'x2' as const,
  yaxis: 'y2' as const,
  // Their own legend, at the third plot.
  legend: 'legend3',
  marker: { color: SERIES },
  hoverinfo: 'none' as const,
  visible: shown ? (true as const) : ('legendonly' as const),
});

/** The third plot's traces: the sensor sum, the sensor average and the
 * change of the shown one. No Plotly hover labels - the values go to the
 * tooltip. */
export const sumTracesOf = (
  series: TimeSeries,
  barWidth: number | undefined,
  shownOptional: ReadonlySet<string>,
  sumMode: SumMode,
  t: Translate,
) => [
  sumBars(
    'pair-sum',
    t('measurement_compare_pair_sum_label'),
    series.x,
    series.y,
    barWidth,
    sumMode === 'sum',
  ),
  sumBars(
    'pair-mean',
    t('measurement_compare_pair_mean_label'),
    series.x,
    series.mean,
    barWidth,
    sumMode === 'mean',
  ),
  {
    type: 'scatter' as const,
    mode: 'lines' as const,
    uid: 'pair-sum-diff',
    // The change of the shown quantity since the measurement before.
    name: t(
      sumMode === 'sum'
        ? 'measurement_compare_pair_sum_diff_label'
        : 'measurement_compare_pair_mean_diff_label',
    ),
    x: series.x,
    y: stepChanges(sumMode === 'sum' ? series.y : series.mean),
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

type AnyTrace = {
  uid: string;
  xaxis?: string;
  line?: { width: number };
  opacity?: number;
};

/**
 * The highlighted line (uid) wider, the other lines of its plot faded - or
 * several (a hovered measure event's sensors): each wider, the rest of their
 * plots faded. Uids without a trace are left out.
 */
export const highlightedTraces = <T extends AnyTrace>(
  all: T[],
  highlighted: string | readonly string[] | null,
): T[] => {
  const subplot = (trace: T) => ('xaxis' in trace ? trace.xaxis : 'x');
  const uids = new Set(typeof highlighted === 'string' ? [highlighted] : (highlighted ?? []));
  const stressed = all.filter((trace) => uids.has(trace.uid));
  if (!stressed.length) {
    return all;
  }
  const subplots = new Set(stressed.map(subplot));
  return all.map((trace) => {
    if (!subplots.has(subplot(trace))) {
      return trace;
    }
    if (!uids.has(trace.uid)) {
      return { ...trace, opacity: 0.3 };
    }
    // A line gets wider; a bar trace stays as it is (the others fade).
    return 'line' in trace && trace.line
      ? { ...trace, line: { ...trace.line, width: trace.line.width + 2 } }
      : trace;
  });
};

type Shape = Partial<Plotly.Shape>;

/** The threshold area across the second plot - behind its lines. Its y is
 * data, so the plot's autorange keeps it in view. */
const thresholdShapes = (
  area: { top: number | null; lines: { value: number }[] },
  lineColors: string[],
): Shape[] => {
  const acrossSensorPlot = {
    xref: 'x3 domain' as Plotly.XAxisName,
    yref: 'y4' as Plotly.YAxisName,
    x0: 0,
    x1: 1,
  };
  const result: Shape[] = [];
  if (area.top != null) {
    result.push({
      ...acrossSensorPlot,
      type: 'rect',
      layer: 'below',
      y0: 0,
      y1: area.top,
      fillcolor: THRESHOLD_AREA_FILL,
      line: { width: 0 },
    });
  }
  area.lines.forEach(({ value }, index) => {
    result.push({
      ...acrossSensorPlot,
      type: 'line',
      layer: 'below',
      y0: value,
      y1: value,
      line: {
        color: lineColors[index],
        width: SEMANTIC_LINE.threshold.width,
        dash: SEMANTIC_LINE.threshold.dash,
      },
    });
  });
  return result;
};

/** A gray band (`fillcolor`) over a time plot (`xref`) from `x0` to `x1`. */
const timeBand = (
  xref: 'x2' | 'x3',
  [y0, y1]: [number, number],
  x0: number,
  x1: number,
  fillcolor: string,
): Shape => ({
  type: 'rect',
  layer: 'below',
  xref,
  yref: 'paper',
  x0,
  x1,
  y0,
  y1,
  fillcolor,
  line: { width: 0 },
});

/** The picked range and the slider's time on both time plots. */
const timeMarkerShapes = (
  geometry: PlotGeometry,
  selectedRange: { from: number; to: number } | null,
  currentFrame: Frame | null,
): Shape[] => {
  const timePlots: [string, [number, number]][] = [
    ['x3', geometry.sensors],
    ['x2', geometry.sum],
  ];
  return timePlots.flatMap(([xref, [y0, y1]]) => {
    const onPlot = {
      xref: xref as Plotly.XAxisName,
      yref: 'paper' as const,
      y0,
      y1,
    };
    const result: Shape[] = [];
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
    if (currentFrame) {
      result.push({
        ...onPlot,
        type: 'line',
        x0: currentFrame.ms,
        x1: currentFrame.ms,
        line: SEMANTIC_LINE.frame,
      });
    }
    return result;
  });
};

/** A vertical line at `time` (epoch ms) - a changed threshold or pull
 * resistance (main/settingChanges.ts); `label` is its hover text. */
export type ChangeLine = { key: string; time: number; label: string };

/** The setting changes' lines across the third (lowest) plot - above its
 * bars, which would hide them. */
const changeShapes = (geometry: PlotGeometry, lines: readonly ChangeLine[]): Shape[] =>
  lines.map(({ time }) => ({
    type: 'line',
    layer: 'above',
    xref: 'x2',
    yref: 'paper',
    x0: time,
    x1: time,
    y0: geometry.sum[0],
    y1: geometry.sum[1],
    line: SEMANTIC_LINE.settingChange,
  }));

/** A small triangle at the top of each change line - hovering it names the
 * change (shapes have no hover text). */
const changeAnnotations = (geometry: PlotGeometry, lines: readonly ChangeLine[]) =>
  lines.map(({ time, label }) => ({
    xref: 'x2',
    yref: 'paper',
    x: time,
    y: geometry.sum[1],
    yanchor: 'top' as const,
    text: '▼',
    showarrow: false,
    font: { color: SEMANTIC.settingChange, size: 12 },
    hovertext: label,
  }));

type ShapeInput = {
  thresholdArea: { top: number | null; lines: { value: number }[] };
  /** The threshold lines' colours, joined by "|" (a stable memo key). */
  thresholdLineColors: string;
  /** With the history: the slider's period, shaded on the second plot. */
  period: { from: number; to: number } | null;
  geometry: PlotGeometry;
  offlineSpans: readonly { from: number; to: number }[];
  /** Setting changes within the plotted period - a line on the third plot. */
  changeLines: readonly ChangeLine[];
  selectedRange: { from: number; to: number } | null;
  currentFrame: Frame | null;
};

/** The time plots' shapes, all behind their lines but the slider's time. */
export const compareShapes = (input: ShapeInput): Shape[] => {
  const { geometry, period } = input;
  return [
    ...thresholdShapes(
      input.thresholdArea,
      input.thresholdLineColors.split('|'),
    ),
    ...(period
      ? [timeBand('x3', geometry.sensors, period.from, period.to, PERIOD_COLOR)]
      : []),
    // Offline over 24 h: gray on the third plot - behind its line.
    ...input.offlineSpans.map(({ from, to }) =>
      timeBand('x2', geometry.sum, from, to, OFFLINE_COLOR),
    ),
    ...changeShapes(geometry, input.changeLines),
    ...timeMarkerShapes(geometry, input.selectedRange, input.currentFrame),
  ];
};

/** The third plot's legend: right above it, on the left (the second
 * plot's sensors are listed in its controls). */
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

type LayoutInput = {
  margin: Margin;
  uiRevision: string;
  shapes: Shape[];
  geometry: PlotGeometry;
  /** No sensor selected: the second plot shows a hint instead. */
  noSensors: boolean;
  /** The setting changes on the third plot (compareShapes): their hover markers. */
  changeLines: readonly ChangeLine[];
  sumMode: SumMode;
  showSumDiff: boolean;
  /** The second plot shows the longer history on its own time axis. */
  history: boolean;
  t: Translate;
  /** An axis title - "(× threshold)" added on the ratio scale. */
  axisTitle: (text: string) => string;
};

/** The third plot's axes: time, the sum (or average) and its change (right). */
const sumAxes = ({
  geometry,
  sumMode,
  showSumDiff,
  t,
  axisTitle,
}: LayoutInput) => ({
  xaxis2: {
    ...FIXED_X_AXIS,
    type: 'date' as const,
    title: {
      ...AXIS_TITLE,
      text: t('measurement_compare_measurement_datetime_label'),
    },
    domain: [0, 1],
    anchor: 'y2' as const,
    ...SPIKE,
  },
  yaxis2: {
    ...FIXED_Y_AXIS,
    title: {
      ...AXIS_TITLE,
      text: axisTitle(
        t(
          sumMode === 'sum'
            ? 'measurement_compare_pair_sum_axis'
            : 'measurement_compare_pair_mean_label',
        ),
      ),
    },
    domain: geometry.sum,
    anchor: 'x2' as const,
    side: 'left' as const,
  },
  yaxis3: {
    ...FIXED_Y_AXIS,
    visible: showSumDiff,
    title: {
      ...AXIS_TITLE,
      text: axisTitle(
        t(
          sumMode === 'sum'
            ? 'measurement_compare_pair_sum_diff_label'
            : 'measurement_compare_pair_mean_diff_label',
        ),
      ),
    },
    overlaying: 'y2' as const,
    side: 'right' as const,
    anchor: 'x2' as const,
    showgrid: false,
    zeroline: true,
    zerolinecolor: AXIS,
  },
});

/** The second plot's axes: the selected sensors over time - zoomed together
 * with the sum, or on its own while it shows the longer history. */
const sensorAxes = ({
  geometry,
  uiRevision,
  history,
  t,
  axisTitle,
}: LayoutInput) => ({
  xaxis3: {
    ...FIXED_X_AXIS,
    type: 'date' as const,
    ...(history ? {} : { matches: 'x2' as const }),
    uirevision: `${uiRevision}:${history ? 'history' : 'period'}`,
    domain: [0, 1],
    anchor: 'y4' as const,
    ...SPIKE,
  },
  yaxis4: {
    ...FIXED_Y_AXIS,
    title: {
      ...AXIS_TITLE,
      text: axisTitle(t('measurement_compare_absolute_delta_axis')),
    },
    domain: geometry.sensors,
    anchor: 'x3' as const,
    rangemode: 'tozero' as const,
    zeroline: true,
    zerolinecolor: AXIS,
  },
});

/** The time plots' layout. */
export const compareLayout = (input: LayoutInput) => {
  const { geometry, noSensors, t } = input;
  return {
    autosize: true,
    margin: input.margin,
    font: { color: INK, size: 12 },
    plot_bgcolor: SURFACE,
    paper_bgcolor: SURFACE,
    hoverlabel: hoverLabel,
    uirevision: input.uiRevision,
    shapes: input.shapes,
    annotations: [
      ...(noSensors
        ? [
            {
              xref: 'paper',
              yref: 'paper',
              x: 0.5,
              y: (geometry.sensors[0] + geometry.sensors[1]) / 2,
              text: t('measurement_compare_sensor_hint'),
              showarrow: false,
              opacity: 0.7,
            },
          ]
        : []),
      ...changeAnnotations(geometry, input.changeLines),
    ],
    ...sumAxes(input),
    ...sensorAxes(input),
    // The third plot's own legend (Plotly's typings know only one).
    legend3: plotLegend(geometry.sum[1]),
    hovermode: 'x unified',
    // The third plot shows one bar trace at a time (sum or average).
    barmode: 'overlay',
  };
};
