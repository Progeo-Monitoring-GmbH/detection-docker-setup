import { useMemo, useState } from 'react';
import Plot from 'react-plotly.js';
import { useTranslation } from 'react-i18next';
import PanelCard from '../../components/ui/kit/PanelCard';
import PillButton from '../../components/ui/kit/PillButton';
import useIsMobile from '../../components/ui/useIsMobile';
import { PlotlyTouchScroll } from '../../components/ui/wheelZoom';
import { baseLayout, INK, plotConfig, SEMANTIC } from '../../styles/chartTheme';
import {
  markerShapes,
  plotTime,
  type MeasureEventDetail,
} from './measureEvents';

/** Minis shown before "show all". */
const SENSOR_GRID_FIRST = 12;
const MINI_HEIGHT = 150;
const TABLET_QUERY = '(max-width: 1024px)';

type Props = {
  series: MeasureEventDetail['series'];
  onsetAt: string;
  peakAt: string;
  endAt: string | null;
  pinned: number | null;
  onPin: (sensor: number | null) => void;
};

type PlotEvent = Readonly<{ points: readonly { curveNumber: number }[] }>;

/** "x" / "x2" ... of a trace, "xaxis" / "xaxis2" ... of the layout. */
const axisSuffix = (index: number) => (index === 0 ? '' : String(index + 1));

/**
 * One small EP/WP chart per sensor of the heat strip (the event's first,
 * then the added ones) with the event's span and markers - one Plotly figure
 * with a subplot each (renders faster than a figure per sensor). Fixed axes,
 * no wheel zoom: the page scrolls over it. A click pins the sensor in the
 * combined chart's EP/WP pane.
 */
const MeasureEventSensorGrid = ({
  series,
  onsetAt,
  peakAt,
  endAt,
  pinned,
  onPin,
}: Props) => {
  const { t, i18n } = useTranslation();
  const phone = useIsMobile();
  const tablet = useIsMobile(TABLET_QUERY);
  const [showAll, setShowAll] = useState(false);

  const all = series.sensors;
  const sensors = useMemo(
    () => (showAll ? all : all.slice(0, SENSOR_GRID_FIRST)),
    [all, showAll],
  );
  const columns = Math.max(
    1,
    Math.min(phone ? 1 : tablet ? 2 : 4, sensors.length),
  );
  const rows = Math.ceil(sensors.length / columns);
  const height = rows * MINI_HEIGHT + 24;

  const x = useMemo(() => series.times.map(plotTime), [series.times]);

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
          mode: 'lines',
          x,
          y: sensor.ep,
          ...axes,
          name: 'EP',
          line: { width: 1.2, color: SEMANTIC.ep },
          connectgaps: false,
          hovertemplate: 'EP: <b>%{y:.1f}</b><extra></extra>',
        },
        {
          type: 'scatter',
          mode: 'lines',
          x,
          y: sensor.wp,
          ...axes,
          name: 'WP',
          line: { width: 1.2, color: SEMANTIC.wp },
          connectgaps: false,
          customdata: sensor.d.map((d) => (d == null ? '–' : number.format(d))),
          hovertemplate: `WP: <b>%{y:.1f}</b><br>${t('me_mode_d')}: <b>%{customdata}</b><extra></extra>`,
        },
      ];
    });
  }, [sensors, x, t, i18n.language]);

  const layout = useMemo(() => {
    const axes: Record<string, unknown> = {};
    sensors.forEach((_, index) => {
      const suffix = axisSuffix(index);
      axes[`xaxis${suffix}`] = {
        type: 'date',
        fixedrange: true,
        nticks: 4,
        tickformat: '%d.%m.',
        tickfont: { size: 9 },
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
        hovermode: 'x unified',
        dragmode: false,
        grid: { rows, columns, pattern: 'independent', xgap: 0.12, ygap: 0.4 },
        ...axes,
      }),
      autosize: true,
      shapes: sensors.flatMap((_, index) => {
        const suffix = axisSuffix(index);
        return markerShapes(
          series.times,
          onsetAt,
          peakAt,
          endAt,
          `x${suffix}`,
          `y${suffix} domain`,
        );
      }),
      // The sensor's name above its mini, bold - the pinned one in the marker blue.
      annotations: sensors.map((sensor, index) => {
        const suffix = axisSuffix(index);
        const name = t('me_chart_sensor_short', { order: sensor.sensor_order });
        return {
          xref: `x${suffix} domain`,
          yref: `y${suffix} domain`,
          x: 0,
          y: 1,
          xanchor: 'left',
          yanchor: 'bottom',
          showarrow: false,
          text: sensor.in_event
            ? `<b>${name}</b>`
            : `<b>${name}</b> ${t('me_sensor_grid_extra')}`,
          font: {
            size: 11,
            color: sensor.sensor_order === pinned ? SEMANTIC.frame : INK,
          },
        };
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
    pinned,
    t,
  ]);

  const onClick = (event: PlotEvent) => {
    const point = event.points[0];
    const sensor = point
      ? sensors[Math.floor(point.curveNumber / 2)]
      : undefined;
    if (sensor) {
      onPin(sensor.sensor_order === pinned ? null : sensor.sensor_order);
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
      {!showAll && all.length > SENSOR_GRID_FIRST && (
        <PillButton
          label={t('me_sensor_grid_show_all', { count: all.length })}
          variant="ghost"
          onClick={() => setShowAll(true)}
          testId="measure-events-sensor-grid-all"
        />
      )}
    </PanelCard>
  );
};

export default MeasureEventSensorGrid;
