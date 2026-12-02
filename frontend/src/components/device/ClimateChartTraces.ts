import type { TFunction } from 'i18next';
import { baseLayout, LINE_WIDTH, MUTED, SEMANTIC, SEMANTIC_LINE, SURFACE, xSpikes } from '../../styles/chartTheme';
import { formatNumber } from '../../main/numberFormat';
import { formatDate } from '../../main/dateFormat';
import { formatDuration, type RainEvent, rainSpans } from '../../main/alarmUtils';

/** One device of GET /v1/location/<pk>/climate/ - aligned series, oldest first. */
export type ClimateDeviceSeries = {
  id: number;
  label: string;
  type: string | null;
  /** Epoch seconds. */
  timestamps: number[];
  humidity: Array<number | null>;
  temperature: Array<number | null>;
  /** Battery level in percent. */
  battery: Array<number | null>;
  /** Battery voltage in V (IMEI devices). */
  battery_v: Array<number | null>;
};

export type ClimateMetric = 'humidity' | 'temperature' | 'battery' | 'battery_v';

// Temperature reads warm, humidity cool, battery green. The shades vary in
// hue as well as lightness so neighbouring devices stay apart. A device
// keeps its index in every chart, so it is the n-th red, blue and green.
// Lines are always solid; beyond the fixed shades more are generated (see
// deviceColor).
const BATTERY_COLORS = [
  '#2E7D32', '#9E9D24', '#00695C', '#66BB6A', '#33691E', '#AFB42B',
  '#558B2F', '#004D40', '#7CB342', '#827717', '#43A047', '#1B5E20',
];
const METRIC_COLORS: Record<ClimateMetric, string[]> = {
  temperature: [
    '#C62828', '#EF6C00', '#AD1457', '#D9605A', '#7B1F12', '#E8913A',
    '#F9A825', '#8E24AA', '#BF360C', '#FF7043', '#6D4C41', '#E91E63',
  ],
  humidity: [
    '#1565C0', '#00838F', '#5E35B1', '#4A9BE0', '#0D2F6B', '#2BA3B5',
    '#2E7D32', '#3949AB', '#0277BD', '#26A69A', '#6A1B9A', '#00ACC1',
  ],
  battery: BATTERY_COLORS,
  battery_v: BATTERY_COLORS,
};
// Hue ranges of the generated shades: warm (reds/oranges), cool
// (blues/cyans) and greens.
const GENERATED_HUES: Record<ClimateMetric, [number, number]> = {
  temperature: [-20, 50],
  humidity: [160, 270],
  battery: [60, 150],
  battery_v: [60, 150],
};
// Battery levels are whole percents, voltages mV-exact; the climate values
// keep two decimals.
const VALUE_FORMAT: Record<ClimateMetric, string> = {
  temperature: '.2f',
  humidity: '.2f',
  battery: '.0f',
  battery_v: '.3f',
};

const deviceColor = (metric: ClimateMetric, index: number): string => {
  const colors = METRIC_COLORS[metric];
  if (index < colors.length) {
    return colors[index];
  }
  const extra = index - colors.length;
  const [from, to] = GENERATED_HUES[metric];
  // Golden-angle steps spread hue and lightness so consecutive shades differ.
  const hue = (from + ((extra * 137.5) % (to - from)) + 360) % 360;
  const lightness = 32 + ((extra * 17) % 30);
  return `hsl(${hue.toFixed(0)}, 65%, ${lightness}%)`;
};

const MUTED_TEXT = MUTED;
// The mean over all devices.
const OVERALL_MEAN_COLOR = SEMANTIC.summary;
// Rain events: a transparent light blue band over the plot's full height.
const RAIN_FILL = SEMANTIC.rainFill;
const RAIN_BORDER = SEMANTIC.rain;

const DAY_MS = 24 * 60 * 60 * 1000;

// Device names are user-editable (mac) and end up in Plotly's pseudo-HTML.
const escapeHtml = (value: string) =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** The frame slider's line - the same as on MeasurementSamplesCompareChart. */
const FRAME_LINE = SEMANTIC_LINE.frame;

const GAIN_COLOR = SEMANTIC.gain;
const LOSS_COLOR = SEMANTIC.loss;
// A device's reference value is its reading nearest the reference time -
// none if that is further away than this (raw data) or one bucket (averaged).
const REFERENCE_TOLERANCE_MS = 3 * 60 * 60 * 1000;

/** Index of the timestamp (s) nearest `time` (ms) with a value, within `tolerance` ms. */
const nearestIndex = (
  timestamps: number[],
  values: Array<number | null>,
  time: number,
  tolerance: number,
): number | null => {
  let best: number | null = null;
  let bestDistance = Infinity;
  timestamps.forEach((ts, index) => {
    const distance = Math.abs(ts * 1000 - time);
    if (values[index] != null && distance < bestDistance) {
      best = index;
      bestDistance = distance;
    }
  });
  return best != null && bestDistance <= tolerance ? best : null;
};

export const mean = (values: Array<number | null>): number | null => {
  const present = values.filter((value): value is number => value != null && Number.isFinite(value));
  return present.length ? present.reduce((sum, value) => sum + value, 0) / present.length : null;
};

/** How a metric's values are formatted and compared, given the bucket size of averaged data. */
export const climateView = (metric: ClimateMetric, bucketSeconds: number | null) => {
  // Averaged data: smaller markers (many evenly spaced points), the value
  // marked as a mean, and no time of day once a bucket spans a whole day.
  const averaged = bucketSeconds != null && bucketSeconds > 0;
  const dailyBuckets = averaged && bucketSeconds * 1000 >= DAY_MS;
  const format = VALUE_FORMAT[metric];
  return {
    averaged,
    dailyBuckets,
    hoverTime: dailyBuckets ? '%d.%m.%Y' : '%d.%m.%Y, %H:%M',
    tolerance: averaged ? bucketSeconds * 1000 : REFERENCE_TOLERANCE_MS,
    format,
    decimals: Number(format.replace(/\D/g, '')) || 0,
  };
};

type TraceOptions = {
  metric: ClimateMetric;
  referenceTime: number | null;
  tolerance: number;
  averaged: boolean;
  format: string;
  decimals: number;
  hoverTime: string;
  unit: string;
  t: TFunction;
};

/** The tooltip line of one point: its change against the device's reference value. */
const comparisonText = (
  value: number | null,
  isReference: boolean,
  reference: number | null,
  { decimals, unit, t }: TraceOptions,
): string => {
  if (isReference) {
    return `<br><span style="color:${MUTED_TEXT}">${t('climate_reference_point')}</span>`;
  }
  if (value == null || reference == null || reference === 0) {
    return `<br><span style="color:${MUTED_TEXT}">${t('climate_reference_none')}</span>`;
  }
  const change = ((value - reference) / Math.abs(reference)) * 100;
  const sign = change > 0 ? '+' : change < 0 ? '−' : '±';
  const changeColor = change > 0 ? GAIN_COLOR : change < 0 ? LOSS_COLOR : MUTED_TEXT;
  return (
    `<br><span style="color:${changeColor}"><b>${sign}${formatNumber(Math.abs(change), 1)} %</b></span>` +
    ` <span style="color:${MUTED_TEXT}">${t('climate_reference_vs', {
      value: formatNumber(reference, decimals),
      unit,
    })}</span>`
  );
};

// The reference point stands out: bigger, with a white ring.
// The other points stay small (averaged: none) - the line carries them.
const deviceMarker = (pointCount: number, referenceIndex: number | null, averaged: boolean, color: string) => {
  const indices = Array.from({ length: pointCount }, (_, pointIndex) => pointIndex);
  return {
    size: indices.map((pointIndex) => (pointIndex === referenceIndex ? 11 : averaged ? 0 : 4)),
    color,
    line: {
      color: SURFACE,
      width: indices.map((pointIndex) => (pointIndex === referenceIndex ? 2 : 0)),
    },
  };
};

const deviceHoverTemplate = (label: string, color: string, { averaged, format, unit, hoverTime }: TraceOptions) =>
  `<span style="color:${color}">●</span> <b>${escapeHtml(label)}</b><br>` +
  `<span style="font-size:16px"><b>${averaged ? 'Ø ' : ''}%{y:${format}}</b></span> ${unit}` +
  `%{customdata}<br>` +
  `<span style="color:${MUTED_TEXT}">%{x|${hoverTime}}</span><extra></extra>`;

const deviceTrace = (device: ClimateDeviceSeries, index: number, options: TraceOptions) => {
  const { metric, referenceTime, tolerance, averaged } = options;
  const color = deviceColor(metric, index);
  const values = device[metric];
  const referenceIndex =
    referenceTime != null ? nearestIndex(device.timestamps, values, referenceTime, tolerance) : null;
  const reference = referenceIndex != null ? values[referenceIndex] : null;
  // Per point: the change against the device's reference value.
  const comparison = values.map((value, pointIndex) =>
    referenceTime == null ? '' : comparisonText(value, pointIndex === referenceIndex, reference, options),
  );
  return {
    deviceId: device.id,
    label: device.label,
    mean: mean(values),
    referenceIndex,
    type: 'scatter' as const,
    mode: 'lines+markers' as const,
    name: escapeHtml(device.label),
    x: device.timestamps.map((ts) => new Date(ts * 1000)),
    y: values,
    customdata: comparison,
    connectgaps: true,
    line: {
      color,
      width: LINE_WIDTH,
    },
    marker: deviceMarker(values.length, referenceIndex, averaged, color),
    hoverlabel: { bordercolor: color },
    hovertemplate: deviceHoverTemplate(device.label, color, options),
  };
};

export type ClimateBaseTrace = ReturnType<typeof deviceTrace>;

/** One line per device with readings of the metric. */
export const buildBaseTraces = (devices: ClimateDeviceSeries[], options: TraceOptions): ClimateBaseTrace[] =>
  devices
    // Index before filtering: a device's style follows the device, not
    // which other devices happen to have readings.
    .map((device, index) => ({ device, index }))
    .filter(({ device }) => device[options.metric].some((value) => value != null))
    .map(({ device, index }) => deviceTrace(device, index, options));

/** The data's time span (epoch s) over all devices; null without any timestamp. */
const dataSpan = (devices: ClimateDeviceSeries[]): { first: number; last: number } | null => {
  const first = Math.min(...devices.map((device) => device.timestamps[0] ?? Infinity));
  const last = Math.max(...devices.map((device) => device.timestamps[device.timestamps.length - 1] ?? -Infinity));
  return Number.isFinite(first) && Number.isFinite(last) ? { first, last } : null;
};

const meanLine = (
  span: { first: number; last: number },
  deviceId: number | null,
  name: string,
  value: number,
  color: string,
  kind: 'mean' | 'overall',
) => ({
  deviceId,
  kind,
  type: 'scatter' as const,
  mode: 'lines' as const,
  name,
  x: [new Date(span.first * 1000), new Date(span.last * 1000)],
  y: [value, value],
  line: { color, width: 1.5, dash: 'dash' as const },
  opacity: kind === 'overall' ? 1 : 0,
  hoverinfo: 'skip' as const,
});

const rainTooltip = (event: { start: number; end: number; amount?: number | null }, t: TFunction) => {
  const hours = (event.end - event.start) / 3_600_000;
  const amount =
    event.amount != null
      ? `<br>${t('climate_rain_amount')}: <b>${formatNumber(event.amount, 1)} mm</b>` +
        ` <span style="color:${MUTED_TEXT}">(${formatNumber(event.amount / hours, 1)} mm/h)</span>`
      : '';
  return (
    `<span style="color:${RAIN_BORDER}">●</span> <b>${t('climate_rain_legend')}</b><br>` +
    `${t('climate_rain_start')}: ${formatDate(event.start, 'dateTime')}<br>` +
    `${t('climate_rain_end')}: ${formatDate(event.end, 'dateTime')}<br>` +
    `${t('climate_rain_duration')}: ${formatDuration((event.end - event.start) / 1000)}` +
    amount
  );
};

// A rain event: a filled rectangle over the full height (the hidden axis
// y2 runs 0..1), cut to the data's time span so it never stretches the
// x axis; hovering the fill shows the event.
const rainTraces = (rainEvents: RainEvent[] | null, span: { first: number; last: number }, t: TFunction) =>
  rainSpans(rainEvents)
    .map((event) => ({
      ...event,
      from: Math.max(event.start, span.first * 1000),
      to: Math.min(event.end, span.last * 1000),
    }))
    .filter((event) => event.to > event.from)
    .map((event) => ({
      deviceId: null,
      kind: 'rain' as const,
      type: 'scatter' as const,
      mode: 'lines' as const,
      name: t('climate_rain_legend'),
      yaxis: 'y2',
      x: [event.from, event.from, event.to, event.to, event.from].map((time) => new Date(time)),
      y: [0, 1, 1, 0, 0],
      fill: 'toself' as const,
      fillcolor: RAIN_FILL,
      line: { color: RAIN_FILL, width: 0 },
      hoveron: 'fills' as const,
      hoverinfo: 'text' as const,
      text: rainTooltip(event, t),
      hoverlabel: { bordercolor: RAIN_BORDER },
    }));

/**
 * Every plotted trace: the devices' lines, then their means (dashed, no
 * hover, hidden until the device is hovered), then the overall mean, then
 * the rain events. Highlight and hover map plot traces to devices by this
 * list - the devices come first, so a curve number is their baseTraces index.
 */
export const buildPlotTraces = (
  baseTraces: ClimateBaseTrace[],
  overallMean: number | null,
  devices: ClimateDeviceSeries[],
  rainEvents: RainEvent[] | null,
  t: TFunction,
) => {
  const span = dataSpan(devices);
  const means = span
    ? baseTraces
        .filter((trace) => trace.mean != null)
        .map((trace) =>
          meanLine(span, trace.deviceId, `Ø ${trace.name}`, trace.mean as number, trace.line.color, 'mean'),
        )
    : [];
  const overall =
    span && overallMean != null ? [meanLine(span, null, 'Ø', overallMean, OVERALL_MEAN_COLOR, 'overall')] : [];
  const rain = span ? rainTraces(rainEvents, span, t) : [];
  return [
    ...baseTraces.map(({ label: _label, mean: _mean, referenceIndex: _reference, ...trace }) => ({
      ...trace,
      kind: 'device' as const,
    })),
    ...means,
    ...overall,
    ...rain,
  ];
};

export type ClimatePlotTrace = ReturnType<typeof buildPlotTraces>[number];

/** Line widths and opacities that highlight the `active` device (null: none). */
export const highlightStyle = (plotTraces: ClimatePlotTrace[], active: number | null) => ({
  'line.width': plotTraces.map((trace) => {
    if (trace.kind === 'rain') {
      return 0;
    }
    if (trace.kind !== 'device') {
      return 1.5;
    }
    return trace.deviceId === active ? 4 : 2;
  }),
  // A device's mean shows only while the device is hovered.
  opacity: plotTraces.map((trace) => {
    if (trace.kind === 'overall' || trace.kind === 'rain') {
      return 1;
    }
    if (trace.kind === 'mean') {
      return trace.deviceId === active ? 1 : 0;
    }
    return active == null || trace.deviceId === active ? 1 : 0.3;
  }),
});

/**
 * The reference time a click on a point sets: the point's time, or null (clear)
 * for the reference point itself; undefined when the click hit no device point.
 */
export const clickedReference = (
  point: { curveNumber?: number; pointIndex?: number } | undefined,
  baseTraces: ClimateBaseTrace[],
  devices: ClimateDeviceSeries[],
): number | null | undefined => {
  const trace = point?.curveNumber != null ? baseTraces[point.curveNumber] : undefined;
  const device = trace ? devices.find((entry) => entry.id === trace.deviceId) : undefined;
  const ts = device && point?.pointIndex != null ? device.timestamps[point.pointIndex] : undefined;
  if (trace == null || ts == null) {
    return undefined;
  }
  return point?.pointIndex === trace.referenceIndex ? null : ts * 1000;
};

const verticalLine = (time: number, line: object) => ({
  type: 'line' as const,
  xref: 'x' as const,
  yref: 'paper' as const,
  x0: new Date(time),
  x1: new Date(time),
  y0: 0,
  y1: 1,
  line,
});

/** The plot's layout: date axis, value axis, reference/frame lines and the rain bands' hidden axis. */
export const climateLayout = (
  axisTitle: string,
  format: string,
  referenceTime: number | null,
  frameTime: number | null,
) => ({
  autosize: true,
  // Keep zoom/pan when only the highlight changes.
  uirevision: 'keep',
  // Minimal fixed margins - automargin grows them just enough for the
  // tick labels, the axis title and the legend.
  ...baseLayout(undefined, {
    hovermode: 'closest',
    xaxis: {
      type: 'date',
      // Month/year ticks for the long ranges (up to 3 years).
      tickformatstops: [
        { dtickrange: [null, DAY_MS], value: '%H:%M<br>%d.%m.' },
        { dtickrange: [DAY_MS, 14 * DAY_MS], value: '%d.%m.' },
        { dtickrange: ['M1', 'M6'], value: '%m.%Y' },
        { dtickrange: ['M12', null], value: '%Y' },
      ],
      // Vertical guide through the hovered point.
      ...xSpikes,
    },
    yaxis: {
      title: { text: axisTitle, standoff: 12 },
      tickformat: format,
    },
  }),
  // The reference time (dashed) and the frame slider's time (solid):
  // vertical lines across the plot.
  shapes: [
    ...(referenceTime != null ? [verticalLine(referenceTime, SEMANTIC_LINE.reference)] : []),
    ...(frameTime != null ? [verticalLine(frameTime, FRAME_LINE)] : []),
  ],
  // The rain bands' axis: 0..1 = the plot's full height, never shown or zoomed.
  yaxis2: {
    overlaying: 'y',
    range: [0, 1],
    visible: false,
    fixedrange: true,
  },
});
