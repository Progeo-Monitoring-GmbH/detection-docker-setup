/* Reading Plotly's hover / click events and axes for
   MeasurementSamplesCompareChart - pure, no React. */
import { SEMANTIC } from '../../styles/chartTheme';
import { formatNumber } from '../../main/numberFormat';
import { frameAt } from './FrameSlider';
import type { CompareTooltipData } from './MeasurementCompareTooltip';
import type { Frame, TimeSeries } from './measurementSamplesCompareData';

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

/** The full axis Plotly passes with hover points (the typings lack l2p). */
type PixelAxis = { l2p?: (value: number) => number };

/** How close (px) the cursor must be to a line to highlight it. */
const HIGHLIGHT_DISTANCE_PX = 12;

const formatValue = (value: number) => formatNumber(value, 2);
const formatSigned = (value: number) =>
  `${value > 0 ? '+' : ''}${formatNumber(value, 2)}`;

/** Plotly's full (internal) axis `name` of the plot in `graphDiv`. */
export const fullAxisOf = (
  graphDiv: HTMLElement | null,
  name: 'xaxis2' | 'xaxis3',
) =>
  (
    graphDiv as {
      _fullLayout?: Record<string, PlotlyFullAxis | undefined>;
    } | null
  )?._fullLayout?.[name];

/** The zoom (ms) Plotly's time `axis` shows - null while it shows all,
 * undefined while it has no range yet. */
export const zoomOfAxis = (axis: PlotlyFullAxis | undefined) => {
  if (!axis?.r2l || !axis.range) {
    return undefined;
  }
  return axis.autorange
    ? null
    : { from: axis.r2l(axis.range[0]), to: axis.r2l(axis.range[1]) };
};

/** The time (ms) at `px` from the time axis' start. */
export const timeAtPx = (
  graphDiv: HTMLElement | null,
  axisName: 'xaxis2' | 'xaxis3',
  px: number,
) => {
  const axis = fullAxisOf(graphDiv, axisName);
  if (!axis?.range || !axis.r2l || !axis._length) {
    return null;
  }
  const from = axis.r2l(axis.range[0]);
  const to = axis.r2l(axis.range[1]);
  return (
    from +
    (Math.min(Math.max(px, 0), axis._length) / axis._length) * (to - from)
  );
};

/** In 'x unified' hover every line reports its point at the cursor's x: the
 * nearest one within HIGHLIGHT_DISTANCE_PX is the hovered line. Compared
 * in pixels - the lower plot's lines have an axis each. */
export const nearestLine = (event: Readonly<Plotly.PlotHoverEvent>) => {
  // Plotly passes the hovered subplot's axes too, the typings lack them.
  const { yaxes } = event as { yaxes?: PixelAxis[] };
  const cursor = event.yvals?.[0];
  const cursorPixel =
    typeof cursor === 'number' ? yaxes?.[0]?.l2p?.(cursor) : undefined;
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

export type TooltipInput = {
  selectedSensors: number[];
  sensorSeries: TimeSeries;
  pairSumSeries: TimeSeries;
  sensorTitle: (sensor: number) => string;
};

/** The sensor line whose EP and WP are added: the hovered one, else the
 * only one there is. */
const detailedLine = (hovered: string | null, selectedSensors: number[]) =>
  hovered?.startsWith('sensor-')
    ? hovered
    : selectedSensors.length === 1
      ? `sensor-${selectedSensors[0]}`
      : null;

/** The EP and WP rows of sensor line `uid` at measurement `index`. */
const potentialRows = (
  { sensorSeries, sensorTitle }: TooltipInput,
  uid: string,
  index: number,
) => {
  const sensor = Number(uid.slice('sensor-'.length));
  const { ep, wp } = sensorSeries.potentials[index] ?? { ep: [], wp: [] };
  if (ep[sensor] == null || wp[sensor] == null) {
    return [];
  }
  const of = `(${sensorTitle(sensor)})`;
  return [
    {
      key: `${uid}-ep`,
      name: `EP ${of}`,
      color: SEMANTIC.ep,
      value: formatValue(ep[sensor]),
    },
    {
      key: `${uid}-wp`,
      name: `WP ${of}`,
      color: SEMANTIC.wp,
      value: formatValue(wp[sensor]),
    },
  ];
};

/** A tooltip row's trace: its uid (the row's key), name and colour. */
const rowOf = (trace: HoverTrace) => ({
  key: trace.uid ?? '',
  name: String(trace.name ?? ''),
  color: String(trace.line?.color ?? trace.marker?.color ?? ''),
});

/** The values at the cursor's x, shown in a corner of the plot. */
export const compareTooltipOf = (
  input: TooltipInput,
  event: Readonly<Plotly.PlotHoverEvent>,
  hovered: string | null,
): CompareTooltipData | null => {
  const points = [...event.points].sort(
    (a, b) => a.curveNumber - b.curveNumber,
  );
  if (!points.length) {
    return null;
  }
  const detailed = detailedLine(hovered, input.selectedSensors);
  const rows = points.flatMap((point) => {
    const row = rowOf(point.data as HoverTrace);
    const uid = row.key;
    if (typeof point.y !== 'number') {
      return [];
    }
    if (uid === detailed) {
      return [
        { ...row, value: formatValue(point.y) },
        ...potentialRows(input, uid, point.pointIndex),
      ];
    }
    return [
      {
        ...row,
        value:
          uid === 'pair-sum-diff'
            ? formatSigned(point.y)
            : formatValue(point.y),
      },
    ];
  });
  const first = points[0];
  const timeSeries =
    (first.data as HoverTrace).xaxis === 'x3'
      ? input.sensorSeries
      : input.pairSumSeries;
  return {
    title: timeSeries.measurementDateTime[first.pointIndex] ?? '',
    rows,
  };
};

/** The slider's frame (index) a click on a time plot moves to - null for a
 * click elsewhere, -1 for a history point outside the slider's period. */
export const clickedFrameIndex = (
  event: Readonly<Plotly.PlotMouseEvent>,
  series: { sensors: TimeSeries; sum: TimeSeries },
  frames: Frame[],
  sliderTimestamps: number[],
) => {
  const point = event.points[0];
  const xaxis = point ? (point.data as HoverTrace).xaxis : null;
  if (!point || (xaxis !== 'x2' && xaxis !== 'x3')) {
    return null;
  }
  const timeSeries = xaxis === 'x3' ? series.sensors : series.sum;
  const id = timeSeries.ids[point.pointIndex];
  const ms = timeSeries.x[point.pointIndex];
  const index = frames.findIndex((frame) => frame.id === id);
  // A history point: the slider's measurement at its time - none
  // outside the slider's period.
  const inPeriod =
    frames.length > 0 &&
    ms >= frames[0].ms &&
    ms <= frames[frames.length - 1].ms;
  return index >= 0 ? index : inPeriod ? frameAt(sliderTimestamps, ms) : -1;
};
