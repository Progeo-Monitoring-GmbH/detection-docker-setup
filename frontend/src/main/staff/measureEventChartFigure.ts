import type { TFunction } from 'i18next';
import {
  ACCENT,
  baseLayout,
  SEMANTIC,
  SEQUENTIAL,
  SERIES,
} from '../../styles/chartTheme';
import {
  baselineDelta,
  draftShape,
  hasValues,
  markerAnnotations,
  markerShapes,
  measuredShapes,
  onsetCell,
  plotMs,
  plotRange,
  showsPoints,
  type ChartView,
  type MarkRange,
  type MeasureEventDetail,
  type MeasureEventSensorSeries,
} from './measureEvents';
import { formatDuration } from '../dateFormat';

type Series = MeasureEventDetail['series'];

/** The event's onset, peak and end - the markers on every pane. */
export type EventMarks = {
  onsetAt: string;
  peakAt: string;
  endAt: string | null;
};

/** Curve numbers of the figure's traces. */
const HEAT_CURVE = 1;
const ROW_HEIGHT = 18;
/** The thin climate pane (dew point, temperature) below EP/WP - only with climate data. */
const CLIMATE_HEIGHT = 90;
/** Points on the lines (short visible ranges): this small. */
const POINT_SIZE = 3;

type PlotPoint = { curveNumber: number; pointNumber?: number | number[] };
export type PlotEvent = Readonly<{
  points: readonly PlotPoint[];
  /** The mouse event of a click (Ctrl/⌘ toggles the selection). */
  event?: Readonly<{ ctrlKey?: boolean; metaKey?: boolean }>;
}>;
export type SelectEvent = Readonly<{
  range?: Readonly<Record<string, readonly (string | number)[]>>;
}> | null;
export type RelayoutEvent = Readonly<Record<string, unknown>>;

/** The sensor of a heat strip point - its row. */
const heatRowOf = (event: PlotEvent) => {
  const point = event.points.find((entry) => entry.curveNumber === HEAT_CURVE);
  return Array.isArray(point?.pointNumber) ? point.pointNumber[0] : null;
};

/** Ctrl/⌘ on a click: the sensor added to or taken from the selection. */
export const togglesSelection = (event: PlotEvent) =>
  Boolean(event.event?.ctrlKey || event.event?.metaKey);

/** The sensor in the EP/WP pane: a picked one stays while the pointer crosses other rows. */
export const paneSensor = (
  sensors: MeasureEventSensorSeries[],
  focus: number | null,
  hovered: number | null,
  pinned: boolean,
) => {
  const order = pinned ? focus : (hovered ?? focus);
  return sensors.find((sensor) => sensor.sensor_order === order) ?? null;
};

/** The sensor of the heat row under a point - null: not on the heat strip. */
export const heatSensorOf = (
  event: PlotEvent,
  sensors: MeasureEventSensorSeries[],
) => {
  const row = heatRowOf(event);
  return row == null ? null : (sensors[row]?.sensor_order ?? null);
};

/** The x span (epoch ms) of a Plotly relayout - undefined: not about x, null: back to the whole window. */
export const relayoutSpan = (
  event: RelayoutEvent,
): MarkRange | null | undefined => {
  if (event['xaxis.autorange']) {
    return null;
  }
  const pair = Array.isArray(event['xaxis.range'])
    ? (event['xaxis.range'] as (string | number)[])
    : [event['xaxis.range[0]'], event['xaxis.range[1]']];
  const [from, to] = pair.map((value) =>
    typeof value === 'string' || typeof value === 'number'
      ? plotMs(value)
      : Number.NaN,
  );
  return Number.isFinite(from) && Number.isFinite(to) && to > from
    ? { from, to }
    : undefined;
};

/** The span a box selection covers (epoch ms) - null for none. */
export const selectedSpan = (event: SelectEvent): MarkRange | null => {
  const range = event?.range?.x;
  if (!range || range.length < 2) {
    return null;
  }
  const [a, b] = [plotMs(range[0]), plotMs(range[1])];
  if (!Number.isFinite(a) || !Number.isFinite(b) || a === b) {
    return null;
  }
  return { from: Math.min(a, b), to: Math.max(a, b) };
};

/** Lines with their points up to 2 visible days (single-cell spikes), else lines only. */
export const plotMode = (visibleMs: number | null) =>
  visibleMs != null && showsPoints(visibleMs) ? 'lines+markers' : 'lines';

type PlotMode = ReturnType<typeof plotMode>;

/** Outdoor (Open-Meteo, the main source) and the device's own dew point: the pane only when one holds values. */
export const climateOf = (series: Series) => {
  const hasOutdoor = hasValues(series.dew_point);
  const hasDeviceDew = hasValues(series.device_dew_point);
  return { hasOutdoor, hasDeviceDew, hasClimate: hasOutdoor || hasDeviceDew };
};

export const chartHeight = (rows: number, hasClimate: boolean) =>
  160 + ROW_HEIGHT * rows + 200 + (hasClimate ? CLIMATE_HEIGHT : 0);

export const meanTrace = (
  x: string[],
  mean: Series['mean'],
  mode: PlotMode,
  t: TFunction,
) => ({
  type: 'scatter',
  mode,
  x,
  y: mean,
  xaxis: 'x',
  yaxis: 'y',
  name: t('me_chart_mean'),
  line: { width: 2, color: SERIES },
  marker: { size: POINT_SIZE, color: SERIES },
  connectgaps: false,
  hovertemplate: `${t('me_chart_mean')}: <b>%{y:.1f}</b><extra></extra>`,
});

type NumberText = (value: number | null | undefined) => string;

/** Why the sensor is in the event: its role, rise, noise and the threshold of the role. */
const sensorEvidence = (
  sensor: MeasureEventSensorSeries,
  text: NumberText,
  t: TFunction,
) => {
  const role = sensor.role ? `${t(`me_role_${sensor.role}`)} · ` : '';
  const values = {
    rise: text(sensor.rise),
    noise: text(sensor.noise),
    threshold: text(sensor.threshold),
  };
  return `${role}${
    sensor.threshold == null
      ? t('me_sensor_evidence_no_threshold', values)
      : t('me_sensor_evidence', values)
  }`;
};

/** The pane layout: the climate pane takes room at the bottom (heat colour bar, axis domains, x anchor). */
const PANES = {
  climate: {
    colorbar: { len: 0.34, y: 0.62 },
    anchor: 'y4',
    mean: [0.83, 1],
    heat: [0.45, 0.79],
    pair: [0.17, 0.41],
  },
  plain: {
    colorbar: { len: 0.4, y: 0.56 },
    anchor: 'y3',
    mean: [0.8, 1],
    heat: [0.36, 0.76],
    pair: [0, 0.3],
  },
};

const panes = (hasClimate: boolean) =>
  hasClimate ? PANES.climate : PANES.plain;

type HeatArgs = {
  /** The heat strip's rows. */
  sensors: MeasureEventSensorSeries[];
  times: string[];
  onsetAt: string;
  x: string[];
  label: (order: number) => string;
  t: TFunction;
  language: string;
  hasClimate: boolean;
};

/** The heat strip: a row per sensor, |WP-EP| minus its baseline; the tooltip with D, EP, WP and why. */
export const heatTrace = ({
  sensors,
  times,
  onsetAt,
  x,
  label,
  t,
  language,
  hasClimate,
}: HeatArgs) => {
  const onset = onsetCell(times, onsetAt);
  const number = new Intl.NumberFormat(language, {
    maximumFractionDigits: 1,
  });
  const text: NumberText = (value) =>
    value == null ? '–' : number.format(value);
  const z = sensors.map((sensor) => baselineDelta(sensor.d, onset));
  const top = Math.max(
    1,
    ...z.flatMap((row) =>
      row.filter((value): value is number => value != null),
    ),
  );
  return {
    type: 'heatmap',
    x,
    y: sensors.map((sensor) => label(sensor.sensor_order)),
    z,
    customdata: sensors.map((sensor) => {
      const why = sensorEvidence(sensor, text, t);
      return sensor.d.map((d, cell) => [
        text(d),
        text(sensor.ep[cell]),
        text(sensor.wp[cell]),
        why,
      ]);
    }),
    xaxis: 'x',
    yaxis: 'y2',
    colorscale: SEQUENTIAL,
    zmin: 0,
    zmax: top,
    showscale: true,
    showlegend: false,
    colorbar: {
      title: { text: t('me_chart_delta_short'), side: 'right' },
      thickness: 10,
      ...panes(hasClimate).colorbar,
    },
    hovertemplate:
      `<b>%{y}</b> · %{x|%d.%m. %H:%M}<br>` +
      `${t('me_chart_delta')}: <b>%{z:.1f}</b><br>` +
      `${t('me_mode_d')}: <b>%{customdata[0]}</b><br>` +
      `EP: <b>%{customdata[1]}</b><br>WP: <b>%{customdata[2]}</b><br>` +
      `%{customdata[3]}<extra></extra>`,
  };
};

/** EP and WP of the sensor in the pane - none without one. */
export const pairTraces = (
  shown: MeasureEventSensorSeries | null,
  name: string,
  x: string[],
  mode: PlotMode,
) =>
  shown
    ? (['ep', 'wp'] as const).map((key) => ({
        type: 'scatter',
        mode,
        x,
        y: shown[key],
        xaxis: 'x',
        yaxis: 'y3',
        name: `${key.toUpperCase()} · ${name}`,
        line: { width: 1.6, color: SEMANTIC[key] },
        marker: { size: POINT_SIZE, color: SEMANTIC[key] },
        connectgaps: false,
        hovertemplate: `${key.toUpperCase()}: <b>%{y:.1f}</b><extra></extra>`,
      }))
    : [];

/**
 * The climate pane: the outdoor dew point (solid), the device's own one
 * (dashed) and the outdoor temperature (hidden in the legend until toggled).
 */
export const climateTraces = (
  series: Series,
  x: string[],
  mode: PlotMode,
  t: TFunction,
) => {
  const { hasOutdoor, hasDeviceDew } = climateOf(series);
  const trace = (
    y: (number | null)[],
    name: string,
    color: string,
    visibleTrace: boolean,
    dash = 'solid',
  ) => ({
    type: 'scatter',
    mode,
    x,
    y,
    xaxis: 'x',
    yaxis: 'y4',
    name,
    // Hidden ones wait in the legend for a click.
    visible: visibleTrace ? true : 'legendonly',
    line: { width: 1.4, color, dash },
    marker: { size: POINT_SIZE, color },
    connectgaps: false,
    hovertemplate: `${name}: <b>%{y:.1f} °C</b><extra></extra>`,
  });
  const traces: ReturnType<typeof trace>[] = [];
  if (hasOutdoor) {
    traces.push(
      trace(series.dew_point, t('me_chart_dew_point'), SEMANTIC.rain, true),
    );
  }
  if (hasDeviceDew && series.device_dew_point) {
    traces.push(
      trace(
        series.device_dew_point,
        t('me_chart_device_dew_point'),
        SEMANTIC.rain,
        true,
        'dash',
      ),
    );
  }
  if (hasOutdoor) {
    traces.push(
      trace(series.temperature, t('me_chart_temperature'), ACCENT, false),
    );
  }
  return traces;
};

/** The EP/WP pane's title: its sensor, " · pinned" while the reviewer's pick stays there. */
export const paneTitleText = (
  shown: MeasureEventSensorSeries | null,
  { focus, pinned }: { focus: number | null; pinned: boolean },
  label: (order: number) => string,
  t: TFunction,
) => {
  if (!shown) {
    return '';
  }
  const pinnedHere = pinned && focus === shown.sensor_order;
  return `${t('me_chart_pane', { sensor: label(shown.sensor_order) })}${
    pinnedHere ? ` · ${t('me_chart_pinned')}` : ''
  }`;
};

/** The selected rows outlined (a heat row's centre is its index on y2). */
const selectedRows = (
  sensors: MeasureEventSensorSeries[],
  selected: number[],
) =>
  sensors
    .map((sensor, row) => (selected.includes(sensor.sensor_order) ? row : -1))
    .filter((row) => row >= 0);

const rowOutline = (row: number) => ({
  type: 'rect',
  xref: 'paper',
  yref: 'y2',
  x0: 0,
  x1: 1,
  y0: row - 0.5,
  y1: row + 0.5,
  fillcolor: SEMANTIC.noFill,
  // (above the heat strip: the shapes' default layer)
  line: { color: SEMANTIC.selection, width: 2 },
});

type LayoutArgs = {
  /** undefined: as high as the (fullscreen) frame. */
  height: number | undefined;
  hasClimate: boolean;
  marking: boolean;
  view: ChartView;
  viewEpoch: number;
  selectionEpoch: number;
  /** The view's span - null: Plotly's own range. */
  viewed: MarkRange | null;
  visibleMs: number | null;
  paneTitle: string;
  times: string[];
  marks: EventMarks;
  /** The heat strip's rows, and the selected sensors among them (outlined). */
  sensors: MeasureEventSensorSeries[];
  selected: number[];
  draft: MarkRange | null;
  /** The span measured by the last drag (outside marking) - null: none. */
  measured: MarkRange | null;
  t: TFunction;
};

const paneAxes = ({
  hasClimate,
  viewed,
  paneTitle,
  t,
}: Pick<LayoutArgs, 'hasClimate' | 'viewed' | 'paneTitle' | 't'>) => {
  const pane = panes(hasClimate);
  return {
    xaxis: {
      type: 'date',
      anchor: pane.anchor,
      tickformat: '%d.%m.<br>%H:%M',
      ...(viewed ? { range: plotRange(viewed), autorange: false } : {}),
    },
    yaxis: {
      domain: pane.mean,
      title: { text: t('me_chart_mean_axis') },
    },
    yaxis2: {
      domain: pane.heat,
      autorange: 'reversed',
      showgrid: false,
      tickfont: { size: 10 },
    },
    yaxis3: {
      domain: pane.pair,
      title: { text: paneTitle },
    },
    ...(hasClimate && {
      yaxis4: {
        domain: [0, 0.12],
        title: { text: t('me_chart_climate_axis') },
        tickfont: { size: 10 },
      },
    }),
  };
};

/**
 * The figure's layout: four panes on one time axis, the event's markers,
 * selected rows, the draft region and the measured span.
 */
export const chartLayout = (args: LayoutArgs) => {
  const { times, marks, visibleMs, draft, measured } = args;
  const measure =
    measured && !args.marking
      ? measuredShapes(measured, formatDuration(measured.to - measured.from))
    : { shapes: [], annotations: [] };
  return {
    ...baseLayout(args.height, {
      // Room above the top pane for the peak's triangle.
      margin: { l: 8, r: 12, t: 16, b: 8 },
      showlegend: true,
      legend: { orientation: 'h', x: 0, y: -0.08, font: { size: 11 } },
      // The nearest point only: a unified box would lie over the event.
      hovermode: 'closest',
      // A drag selects a span: the region while marking, else it measures
      // its duration - zoom is Ctrl + wheel, a double click resets it.
      dragmode: 'select',
      selectdirection: 'h',
      // The view's zoom survives the swap of the EP/WP sensor; a click on the
      // view toggle sets its range anew.
      uirevision: `measure-event-${args.view}-${args.viewEpoch}`,
      selectionrevision: `measure-event-selection-${args.selectionEpoch}`,
      selections: [],
      ...paneAxes(args),
    }),
    autosize: true,
    shapes: [
      ...markerShapes(
        times,
        marks.onsetAt,
        marks.endAt,
        'x',
        'paper',
        visibleMs,
      ),
      ...selectedRows(args.sensors, args.selected).map(rowOutline),
      ...(draft ? [draftShape(draft)] : []),
      ...measure.shapes,
    ],
    annotations: [...markerAnnotations(marks.peakAt), ...measure.annotations],
  };
};
