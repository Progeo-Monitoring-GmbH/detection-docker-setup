import type { TFunction } from 'i18next';
import { parseTimestamp } from '../../main/alarmUtils';
import { AXIS, GRID, hoverLabel, INK, SEMANTIC, SURFACE, xAxisStyle, yAxisStyle } from '../../styles/chartTheme';
import { frameAt } from './FrameSlider';
import { potentialsOf, type wpChangeBands } from './measurementBands';
import type { MeasurementCompareRow } from './MeasurementSamplesCompareChart';

/** The spread of the change: a neutral envelope (red means alarm, orange threshold). */
const MIN_MAX_COLOR = 'rgba(63, 63, 60, 0.10)';
const DEVIATION_COLOR = 'rgba(63, 63, 60, 0.20)';
const EDGE_COLOR = 'rgba(0, 0, 0, 0)';
/** EP and WP in their fixed colours: then dotted, the change since then solid. */
export const WP_CHANGE_COLOR = SEMANTIC.wp;
export const EP_CHANGE_COLOR = SEMANTIC.ep;

type ChangeBands = ReturnType<typeof wpChangeBands>;

/** The slider's measurement - picked like the measurements chart does; null: no timed row. */
export const currentRow = (rows: MeasurementCompareRow[], time: number | null): MeasurementCompareRow | null => {
  const timed = rows
    .flatMap((row) => {
      const ms = parseTimestamp(row.last_fetched);
      return ms == null ? [] : [{ row, ms }];
    })
    .sort((a, b) => a.ms - b.ms);
  if (!timed.length) {
    return null;
  }
  const index =
    time == null
      ? timed.length - 1
      : frameAt(
          timed.map((entry) => entry.ms / 1000),
          time,
        );
  return timed[index].row;
};

const line = (
  name: string,
  x: number[],
  y: Array<number | null>,
  color: string,
  width: number,
  dash?: string,
) => ({
  type: 'scatter' as const,
  mode: 'lines' as const,
  name,
  x,
  y,
  line: { color, width, ...(dash ? { dash } : {}) },
});

// A band: the transparent upper edge, then the lower edge filling up to it.
const band = (name: string, x: number[], upper: number[], lower: number[], color: string) => [
  {
    ...line(name, x, upper, EDGE_COLOR, 1),
    showlegend: false,
    hoverinfo: 'skip' as const,
  },
  {
    ...line(name, x, lower, EDGE_COLOR, 1),
    fill: 'tonexty' as const,
    fillcolor: color,
  },
];

/** Per sensor: now minus then (null where now has no value). */
const change = (nowValues: number[], thenValues: number[]) =>
  thenValues.map((value, index) => (nowValues[index] == null ? null : nowValues[index] - value));

/**
 * The plot's traces: range, Abweichung and mean of the WP change over the
 * period, EP and WP of the earlier measurement (dotted) and their change
 * since then (solid) - none without an earlier measurement.
 */
export const compareTraces = (
  past: MeasurementCompareRow | null,
  current: MeasurementCompareRow | null,
  bands: ChangeBands,
  t: TFunction,
) => {
  if (!past) {
    return [];
  }
  const then = potentialsOf(past.samples);
  const now = potentialsOf(current?.samples);
  const sensors = then.ep.map((_, index) => index + 1);
  return [
    ...band(t('analyse_compare_change_range'), bands.x, bands.max, bands.min, MIN_MAX_COLOR),
    ...band(t('analyse_compare_change_deviation'), bands.x, bands.upper, bands.lower, DEVIATION_COLOR),
    line(t('analyse_compare_change_mean'), bands.x, bands.mean, INK, 2.5),
    line(t('analyse_compare_ep_then'), sensors, then.ep, SEMANTIC.ep, 2, 'dot'),
    line(t('analyse_compare_wp_then'), sensors, then.wp, SEMANTIC.wp, 2, 'dot'),
    ...(now.ep.length
      ? [
          line(t('analyse_compare_wp_change'), sensors, change(now.wp, then.wp), WP_CHANGE_COLOR, 3),
          line(t('analyse_compare_ep_change'), sensors, change(now.ep, then.ep), EP_CHANGE_COLOR, 3),
        ]
      : []),
  ];
};

/** The sensor hovered in the list of changes: a band behind its column. */
const hoveredSensorShape = (sensor: number) => ({
  type: 'rect' as const,
  layer: 'below' as const,
  xref: 'x' as const,
  yref: 'paper' as const,
  x0: sensor + 0.5,
  x1: sensor + 1.5,
  y0: 0,
  y1: 1,
  fillcolor: SEMANTIC.selectionFill,
  opacity: 1,
  line: { width: 0 },
});

/** The plot's layout; `uirevision` keeps zoom/pan until the offset or the earlier data change. */
export const compareLayout = (uirevision: string, hoveredSensor: number | null, yTitle: string) => ({
  autosize: true,
  margin: { l: 64, r: 16, t: 56, b: 52 },
  font: { color: INK, size: 12 },
  plot_bgcolor: SURFACE,
  paper_bgcolor: SURFACE,
  hoverlabel: hoverLabel,
  uirevision,
  hovermode: 'x unified' as const,
  shapes: hoveredSensor != null ? [hoveredSensorShape(hoveredSensor)] : [],
  // Sensors are categories: no vertical grid lines.
  xaxis: { ...xAxisStyle, automargin: false },
  yaxis: {
    ...yAxisStyle,
    automargin: false,
    title: { ...yAxisStyle.title, text: yTitle },
    zeroline: true,
    zerolinecolor: AXIS,
    zerolinewidth: 1.5,
  },
  legend: {
    orientation: 'h' as const,
    x: 0,
    y: 1.02,
    yanchor: 'bottom' as const,
    bgcolor: SURFACE,
    bordercolor: GRID,
    borderwidth: 1,
  },
});
