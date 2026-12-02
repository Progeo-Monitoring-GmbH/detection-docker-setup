import { useMemo } from 'react';
import Plot from 'react-plotly.js';
import { useTranslation } from 'react-i18next';
import PanelCard from '../../components/ui/kit/PanelCard';
import useIsMobile from '../../components/ui/useIsMobile';
import { PlotlyTouchScroll } from '../../components/ui/wheelZoom';
import { plotConfig } from '../../styles/chartTheme';
import { MoreSensorsButton, type SensorRows } from './MeasureEventMoreSensors';
import { togglesSelection, type EventMarks } from './measureEventChartFigure';
import {
  gridShape,
  miniLayout,
  miniTraces,
} from './measureEventSensorGridFigure';
import {
  plotTime,
  showsPoints,
  type MarkRange,
  type MeasureEventDetail,
} from './measureEvents';

const TABLET_QUERY = '(max-width: 1024px)';

type Props = {
  series: MeasureEventDetail['series'];
  /** The minis: the event's sensors in the heat strip's order, and "+ N more". */
  rows: SensorRows;
  marks: EventMarks;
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

type MiniFigureArgs = Pick<Props, 'selected' | 'rated' | 'visibleRange'> & {
  series: MeasureEventDetail['series'];
  sensors: SensorRows['sensors'];
  grid: ReturnType<typeof gridShape>;
  marks: EventMarks;
};

/** The minis' traces and layout - points on the lines up to 2 visible days. */
const useMiniFigure = ({
  series,
  sensors,
  grid: { rows, columns, height },
  marks: { onsetAt, peakAt, endAt },
  selected,
  rated,
  visibleRange,
}: MiniFigureArgs) => {
  const { t, i18n } = useTranslation();
  const x = useMemo(() => series.times.map(plotTime), [series.times]);
  const points =
    visibleRange != null && showsPoints(visibleRange.to - visibleRange.from);

  const data = useMemo(
    () => miniTraces(sensors, x, points, t, i18n.language),
    [sensors, x, t, i18n.language, points],
  );

  const layout = useMemo(
    () =>
      miniLayout({
        sensors,
        grid: { rows, columns, height },
        times: series.times,
        marks: { onsetAt, peakAt, endAt },
        selected,
        rated,
        visibleRange,
        t,
      }),
    [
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
    ],
  );
  return { data, layout };
};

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
  rows,
  marks,
  selected,
  rated,
  onSelect,
  visibleRange,
}: Props) => {
  const { t } = useTranslation();
  const phone = useIsMobile();
  const tablet = useIsMobile(TABLET_QUERY);
  const { sensors } = rows;
  const grid = gridShape(phone, tablet, sensors.length);
  const { data, layout } = useMiniFigure({
    series,
    sensors,
    grid,
    marks,
    selected,
    rated,
    visibleRange,
  });

  const onClick = (event: PlotEvent) => {
    const point = event.points[0];
    const sensor = point
      ? sensors[Math.floor(point.curveNumber / 2)]
      : undefined;
    if (sensor) {
      onSelect(sensor.sensor_order, togglesSelection(event));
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
          style={{ width: '100%', height: `${grid.height}px` }}
        />
      </PlotlyTouchScroll>
      <MoreSensorsButton rows={rows} testId="measure-events-sensor-grid-all" />
    </PanelCard>
  );
};

export default MeasureEventSensorGrid;
