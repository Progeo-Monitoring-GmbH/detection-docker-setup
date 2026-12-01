import { useMemo } from 'react';
import Plot from 'react-plotly.js';
import { useTranslation } from 'react-i18next';
import PanelCard from '../../components/ui/kit/PanelCard';
import PillButton from '../../components/ui/kit/PillButton';
import useIsMobile from '../../components/ui/useIsMobile';
import { PlotlyTouchScroll } from '../../components/ui/wheelZoom';
import { baseLayout, INK, plotConfig, SEMANTIC } from '../../styles/chartTheme';
import {
  markerAnnotations,
  markerShapes,
  plotRange,
  plotTime,
  escapeHtml,
  roleMark,
  sensorTitle,
  showsPoints,
  type MarkRange,
  type MeasureEventDetail,
  type MeasureEventSensorSeries,
} from './measureEvents';

const MINI_HEIGHT = 150;
/** Points on the lines (short visible ranges): this small. */
const POINT_SIZE = 3;
const TABLET_QUERY = '(max-width: 1024px)';

type Props = {
  series: MeasureEventDetail['series'];
  /** The minis: the event's sensors in the heat strip's order, up to the cap unless expanded. */
  sensors: MeasureEventSensorSeries[];
  /** Sensors beyond the cap (0: none) - "+ N more" shows them, and hides them again. */
  moreCount: number;
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
  onsetAt: string;
  peakAt: string;
  endAt: string | null;
  /** The sensors being rated (outlined, their name in blue) and the ones I rated (a check mark). */
  selected: number[];
  rated: number[];
  /** A click on a mini: that sensor alone - `toggle` (Ctrl/⌘): added to or taken from the selection. */
  onSelect: (sensor: number, toggle: boolean) => void;
  /** The span every mini shows (the combined chart's view) - null: the whole window. */
  visibleRange: MarkRange | null;
};

type PlotEvent = Readonly<{
  points: readonly { curveNumber: number }[];
  event?: Readonly<{ ctrlKey?: boolean; metaKey?: boolean }>;
}>;

/** "x" / "x2" ... of a trace, "xaxis" / "xaxis2" ... of the layout. */
const axisSuffix = (index: number) => (index === 0 ? '' : String(index + 1));

/**
 * One small EP/WP chart per sensor of the heat strip (in its order, as many
 * as it shows) with the event's span and markers - one Plotly figure with a
 * subplot each (renders faster than a figure per sensor). Fixed axes on the
 * combined chart's view (zoomed to the event or the whole window), points on
 * the lines up to 2 visible days, no wheel zoom: the page scrolls over it.
 * A click selects the sensor for the rating (Ctrl/⌘ + click several) - it
 * shows in the combined chart's EP/WP pane; the selected ones are outlined.
 */
const MeasureEventSensorGrid = ({
  series,
  sensors,
  moreCount,
  expanded,
  onExpandedChange,
  onsetAt,
  peakAt,
  endAt,
  selected,
  rated,
  onSelect,
  visibleRange,
}: Props) => {
  const { t, i18n } = useTranslation();
  const phone = useIsMobile();
  const tablet = useIsMobile(TABLET_QUERY);
  const columns = Math.max(
    1,
    Math.min(phone ? 1 : tablet ? 2 : 4, sensors.length),
  );
  const rows = Math.ceil(sensors.length / columns);
  const height = rows * MINI_HEIGHT + 24;

  const x = useMemo(() => series.times.map(plotTime), [series.times]);
  const visibleMs = visibleRange ? visibleRange.to - visibleRange.from : null;
  const mode =
    visibleMs != null && showsPoints(visibleMs) ? 'lines+markers' : 'lines';

  const data = useMemo(() => {
    const number = new Intl.NumberFormat(i18n.language, {
      maximumFractionDigits: 1,
    });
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
  }, [sensors, x, t, i18n.language, mode]);

  const layout = useMemo(() => {
    const axes: Record<string, unknown> = {};
    sensors.forEach((_, index) => {
      const suffix = axisSuffix(index);
      axes[`xaxis${suffix}`] = {
        type: 'date',
        fixedrange: true,
        nticks: 4,
        tickformat:
          visibleMs != null && showsPoints(visibleMs)
            ? '%d.%m. %H:%M'
            : '%d.%m.',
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
    });
    return {
      ...baseLayout(height, {
        margin: { l: 8, r: 8, t: 20, b: 8 },
        // The nearest point only: a unified box would lie over the event.
        hovermode: 'closest',
        dragmode: false,
        grid: { rows, columns, pattern: 'independent', xgap: 0.12, ygap: 0.4 },
        ...axes,
      }),
      autosize: true,
      shapes: sensors.flatMap((sensor, index) => {
        const suffix = axisSuffix(index);
        return [
          ...markerShapes(
            series.times,
            onsetAt,
            endAt,
            `x${suffix}`,
            `y${suffix} domain`,
            visibleMs,
          ),
          // A selected sensor: its mini outlined.
          ...(selected.includes(sensor.sensor_order)
            ? [
                {
                  type: 'rect',
                  xref: `x${suffix} domain`,
                  yref: `y${suffix} domain`,
                  x0: 0,
                  x1: 1,
                  y0: 0,
                  y1: 1,
                  fillcolor: SEMANTIC.noFill,
                  line: { color: SEMANTIC.selection, width: 2 },
                },
              ]
            : []),
        ];
      }),
      // The sensor's name above its mini, bold, with its role (● founder, ○ recruit) and a
      // check mark once rated - the selected ones in the marker blue.
      annotations: sensors.flatMap((sensor, index) => {
        const suffix = axisSuffix(index);
        const name = sensorTitle(
          t('me_chart_sensor_short', { order: sensor.sensor_order }),
          sensor.name,
        );
        const done = rated.includes(sensor.sensor_order) ? ' ✓' : '';
        return [
          ...markerAnnotations(peakAt, `x${suffix}`, `y${suffix} domain`),
          {
            xref: `x${suffix} domain`,
            yref: `y${suffix} domain`,
            x: 0,
            y: 1,
            xanchor: 'left',
            yanchor: 'bottom',
            showarrow: false,
            text: `<b>${escapeHtml(name)}${roleMark(sensor.role)}${done}</b>`,
            ...(sensor.role
              ? { hovertext: t(`me_role_${sensor.role}`) }
              : {}),
            font: {
              size: 11,
              color: selected.includes(sensor.sensor_order)
                ? SEMANTIC.frame
                : INK,
            },
          },
        ];
      }),
    };
  }, [
    sensors,
    rows,
    columns,
    height,
    series.times,
    onsetAt,
    peakAt,
    endAt,
    selected,
    rated,
    t,
    visibleRange,
    visibleMs,
  ]);

  const onClick = (event: PlotEvent) => {
    const point = event.points[0];
    const sensor = point
      ? sensors[Math.floor(point.curveNumber / 2)]
      : undefined;
    if (sensor) {
      onSelect(
        sensor.sensor_order,
        Boolean(event.event?.ctrlKey || event.event?.metaKey),
      );
    }
  };

  return (
    <PanelCard
      title={t('me_sensor_grid_title')}
      foldable
      flat
      testId="measure-events-sensor-grid"
    >
      <PlotlyTouchScroll>
        <Plot
          data={data as never}
          layout={layout as never}
          config={plotConfig}
          onClick={onClick as never}
          useResizeHandler
          className="me-minis-plot"
          style={{ width: '100%', height: `${height}px` }}
        />
      </PlotlyTouchScroll>
      {moreCount > 0 && (
        <PillButton
          label={
            expanded
              ? t('me_sensors_less')
              : t('me_sensors_more', { count: moreCount })
          }
          variant="ghost"
          onClick={() => onExpandedChange(!expanded)}
          testId="measure-events-sensor-grid-all"
        />
      )}
    </PanelCard>
  );
};

export default MeasureEventSensorGrid;
