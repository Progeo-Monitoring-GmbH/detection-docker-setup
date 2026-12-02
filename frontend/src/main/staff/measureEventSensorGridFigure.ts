import type { TFunction } from 'i18next';
import { baseLayout, INK, SEMANTIC } from '../../styles/chartTheme';
import {
  escapeHtml,
  markerAnnotations,
  markerShapes,
  plotRange,
  roleMark,
  sensorTitle,
  showsPoints,
  type MarkRange,
  type MeasureEventSensorSeries,
} from './measureEvents';
import type { EventMarks } from './measureEventChartFigure';

const MINI_HEIGHT = 150;
/** Points on the lines (short visible ranges): this small. */
const POINT_SIZE = 3;

/** "x" / "x2" ... of a trace, "xaxis" / "xaxis2" ... of the layout. */
const axisSuffix = (index: number) => (index === 0 ? '' : String(index + 1));

/** The grid: 1 column on a phone, 2 on a tablet, else 4 - never more than minis. */
export const gridShape = (phone: boolean, tablet: boolean, count: number) => {
  const widest = phone ? 1 : tablet ? 2 : 4;
  const columns = Math.max(1, Math.min(widest, count));
  const rows = Math.ceil(count / columns);
  return { columns, rows, height: rows * MINI_HEIGHT + 24 };
};

/** EP and WP of each sensor on its own subplot - the WP tooltip tells D too. */
export const miniTraces = (
  sensors: MeasureEventSensorSeries[],
  x: string[],
  points: boolean,
  t: TFunction,
  language: string,
) => {
  const number = new Intl.NumberFormat(language, {
    maximumFractionDigits: 1,
  });
  const mode = points ? 'lines+markers' : 'lines';
  return sensors.flatMap((sensor, index) => {
    const axes = {
      xaxis: `x${axisSuffix(index)}`,
      yaxis: `y${axisSuffix(index)}`,
    };
    return [
      {
        type: 'scatter',
        mode,
        x,
        y: sensor.ep,
        ...axes,
        name: 'EP',
        line: { width: 1.2, color: SEMANTIC.ep },
        marker: { size: POINT_SIZE, color: SEMANTIC.ep },
        connectgaps: false,
        hovertemplate: 'EP: <b>%{y:.1f}</b><extra></extra>',
      },
      {
        type: 'scatter',
        mode,
        x,
        y: sensor.wp,
        ...axes,
        name: 'WP',
        line: { width: 1.2, color: SEMANTIC.wp },
        marker: { size: POINT_SIZE, color: SEMANTIC.wp },
        connectgaps: false,
        customdata: sensor.d.map((d) => (d == null ? '–' : number.format(d))),
        hovertemplate: `WP: <b>%{y:.1f}</b><br>${t('me_mode_d')}: <b>%{customdata}</b><extra></extra>`,
      },
    ];
  });
};

/** Fixed axes per mini, on the combined chart's view (null: Plotly's own range). */
const miniAxes = (
  count: number,
  visibleRange: MarkRange | null,
  points: boolean,
) => {
  const axes: Record<string, unknown> = {};
  for (let index = 0; index < count; index += 1) {
    const suffix = axisSuffix(index);
    axes[`xaxis${suffix}`] = {
      type: 'date',
      fixedrange: true,
      nticks: 4,
      tickformat: points ? '%d.%m. %H:%M' : '%d.%m.',
      tickfont: { size: 9 },
      ...(visibleRange
        ? { range: plotRange(visibleRange), autorange: false }
        : {}),
    };
    axes[`yaxis${suffix}`] = {
      fixedrange: true,
      nticks: 4,
      tickfont: { size: 9 },
    };
  }
  return axes;
};

/** A selected sensor: its mini outlined. */
const miniOutline = (suffix: string) => ({
  type: 'rect',
  xref: `x${suffix} domain`,
  yref: `y${suffix} domain`,
  x0: 0,
  x1: 1,
  y0: 0,
  y1: 1,
  fillcolor: SEMANTIC.noFill,
  line: { color: SEMANTIC.selection, width: 2 },
});

/**
 * The sensor's name above its mini, bold, with its role (● founder, ○ recruit)
 * and a check mark once rated - the selected ones in the marker blue.
 */
const miniTitle = (
  sensor: MeasureEventSensorSeries,
  suffix: string,
  picked: boolean,
  rated: boolean,
  t: TFunction,
) => {
  const name = sensorTitle(
    t('me_chart_sensor_short', { order: sensor.sensor_order }),
    sensor.name,
  );
  const done = rated ? ' ✓' : '';
  return {
    xref: `x${suffix} domain`,
    yref: `y${suffix} domain`,
    x: 0,
    y: 1,
    xanchor: 'left',
    yanchor: 'bottom',
    showarrow: false,
    text: `<b>${escapeHtml(name)}${roleMark(sensor.role)}${done}</b>`,
    ...(sensor.role ? { hovertext: t(`me_role_${sensor.role}`) } : {}),
    font: { size: 11, color: picked ? SEMANTIC.frame : INK },
  };
};

type MiniLayoutArgs = {
  sensors: MeasureEventSensorSeries[];
  grid: ReturnType<typeof gridShape>;
  times: string[];
  marks: EventMarks;
  selected: number[];
  rated: number[];
  visibleRange: MarkRange | null;
  t: TFunction;
};

/** A subplot per mini with the event's span and markers, the selected ones outlined. */
export const miniLayout = ({
  sensors,
  grid: { rows, columns, height },
  times,
  marks,
  selected,
  rated,
  visibleRange,
  t,
}: MiniLayoutArgs) => {
  const visibleMs = visibleRange ? visibleRange.to - visibleRange.from : null;
  const points = visibleMs != null && showsPoints(visibleMs);
  return {
    ...baseLayout(height, {
      margin: { l: 8, r: 8, t: 20, b: 8 },
      // The nearest point only: a unified box would lie over the event.
      hovermode: 'closest',
      dragmode: false,
      grid: { rows, columns, pattern: 'independent', xgap: 0.12, ygap: 0.4 },
      ...miniAxes(sensors.length, visibleRange, points),
    }),
    autosize: true,
    shapes: sensors.flatMap((sensor, index) => {
      const suffix = axisSuffix(index);
      return [
        ...markerShapes(
          times,
          marks.onsetAt,
          marks.endAt,
          `x${suffix}`,
          `y${suffix} domain`,
          visibleMs,
        ),
        ...(selected.includes(sensor.sensor_order)
          ? [miniOutline(suffix)]
          : []),
      ];
    }),
    annotations: sensors.flatMap((sensor, index) => {
      const suffix = axisSuffix(index);
      return [
        ...markerAnnotations(marks.peakAt, `x${suffix}`, `y${suffix} domain`),
        miniTitle(
          sensor,
          suffix,
          selected.includes(sensor.sensor_order),
          rated.includes(sensor.sensor_order),
          t,
        ),
      ];
    }),
  };
};
