import type { Data } from 'plotly.js';
import type { TFunction } from 'i18next';
import { SEMANTIC, SERIES, baseLayout } from '../styles/chartTheme';
import { plotTime, type Overlaps, type TimelineData, type TimelineDevice, type TimelineMeasurement } from './measureTimelineModel';

/** Height per device row and around the rows (px). */
const ROW_HEIGHT = 38;
const FRAME_HEIGHT = 70;
/**
 * The red bands of the overlaps are SVG shapes - too many make the plot slow;
 * beyond this only the newest get one (every overlapping measurement is red anyway).
 */
const MAX_BANDS = 400;
/** Bar of a measurement (px) and its end mark - visible at any zoom, when the bar is narrower than a pixel. */
const BAR_WIDTH = 12;
const MARK_SIZE = 18;

/** Tick labels by zoom: seconds when close in, dates from a day on. */
const TICK_FORMATS = [
  { dtickrange: [null, 60_000], value: '%H:%M:%S<br>%d.%m.%Y' },
  { dtickrange: [60_000, 86_400_000], value: '%H:%M<br>%d.%m.%Y' },
  { dtickrange: [86_400_000, null], value: '%d.%m.%Y' },
];

/** The axis label of a device on a phone: its hash, the last part of its label ("smartex dm · 4700-01"). */
export const shortLabel = (label: string) => label.split(' · ').pop() ?? label;

export const timelineHeight = (rows: number) => FRAME_HEIGHT + Math.max(rows, 2) * ROW_HEIGHT;

/** The devices that measured in the loaded range - the rows, in the device list's order. */
export const timelineRows = (data: TimelineData): TimelineDevice[] =>
  data.devices.filter((device) => (data.measurements[device.id] ?? []).length > 0);

/**
 * One device's measurements of one kind (ok / overlapping): their bars
 * (start to end, the line between two points) and a mark at each end -
 * with the tooltip (end, sensors, duration).
 */
const deviceTraces = (
  measurements: TimelineMeasurement[],
  row: number,
  label: string,
  color: string,
  t: TFunction,
): Data[] => {
  if (measurements.length === 0) {
    return [];
  }
  const barX: (number | null)[] = [];
  const barY: (number | null)[] = [];
  for (const measurement of measurements) {
    barX.push(plotTime(measurement.start), plotTime(measurement.end), null);
    barY.push(row, row, null);
  }
  // Plotly reads %{...} in the template - a label is text, never a placeholder.
  const safeLabel = label.replace(/[%{}<>]/g, '');
  return [
    {
      type: 'scattergl',
      mode: 'lines',
      x: barX,
      y: barY,
      line: { color, width: BAR_WIDTH },
      hoverinfo: 'skip',
      connectgaps: false,
    },
    {
      type: 'scattergl',
      mode: 'markers',
      x: measurements.map((measurement) => plotTime(measurement.end)),
      y: measurements.map(() => row),
      customdata: measurements.map((measurement) => [
        measurement.sensors,
        ((measurement.end - measurement.start) / 1000).toFixed(1),
      ]) as unknown as number[],
      marker: { symbol: 'line-ns-open', size: MARK_SIZE, color, line: { color, width: 2 } },
      hovertemplate:
        `<b>${safeLabel}</b><br>${t('measure_timeline_hover_end')}: %{x|%d.%m.%Y %H:%M:%S}<br>` +
        `${t('measure_timeline_hover_sensors')}: <b>%{customdata[0]}</b> · ` +
        `${t('measure_timeline_hover_duration')}: <b>%{customdata[1]} s</b><extra></extra>`,
    },
  ];
};

/**
 * The timeline: a row per device that measured, each measurement a bar from
 * its start to its end (receive time) with a mark at the end - blue, red
 * where it overlaps one of another device; the overlapping spans red over
 * all rows. `xRange`: the shown span (epoch ms); `revision`: a new one
 * resets the user's zoom to it. `fullscreen`: as high as its frame;
 * `compact` (phones): the axis names only the devices' hashes.
 */
export const timelineFigure = ({
  data,
  overlaps,
  xRange,
  revision,
  fullscreen,
  compact,
  t,
}: {
  data: TimelineData;
  overlaps: Overlaps;
  xRange: [number, number];
  revision: string;
  fullscreen: boolean;
  compact: boolean;
  t: TFunction;
}) => {
  const rows = timelineRows(data);
  const traces = rows.flatMap((device, row) => {
    const measurements = data.measurements[device.id] ?? [];
    const overlapping = measurements.filter((measurement) => overlaps.measurements.has(measurement));
    const ok = overlapping.length ? measurements.filter((measurement) => !overlaps.measurements.has(measurement)) : measurements;
    return [
      ...deviceTraces(ok, row, device.label, SERIES, t),
      ...deviceTraces(overlapping, row, device.label, SEMANTIC.alarm, t),
    ];
  });
  const bands = overlaps.spans.slice(-MAX_BANDS).map((span) => ({
    type: 'rect',
    xref: 'x',
    yref: 'paper',
    x0: plotTime(span.start),
    x1: plotTime(span.end),
    y0: 0,
    y1: 1,
    fillcolor: SEMANTIC.alarmFill,
    line: { width: 1, color: SEMANTIC.alarmEdge },
    layer: 'below',
  }));
  const layout = baseLayout(fullscreen ? undefined : timelineHeight(rows.length), {
    uirevision: revision,
    hovermode: 'closest',
    dragmode: 'zoom',
    margin: { l: 8, r: 16, t: 8, b: 8 },
    shapes: bands,
    xaxis: {
      type: 'date',
      range: xRange.map(plotTime),
      tickformatstops: TICK_FORMATS,
      showgrid: true,
    },
    yaxis: {
      tickvals: rows.map((_device, row) => row),
      ticktext: rows.map((device) => (compact ? shortLabel(device.label) : device.label)),
      // The first device on top.
      range: [rows.length - 0.5, -0.5],
      fixedrange: true,
      showgrid: true,
    },
  });
  return { traces, layout, rows };
};
