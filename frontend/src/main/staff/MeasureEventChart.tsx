import Plot from 'react-plotly.js';
import {
  FullscreenFrame,
  useFullscreen,
} from '../../components/ui/kit/Fullscreen';
import { WheelZoomHint } from '../../components/ui/wheelZoom';
import { plotConfig } from '../../styles/chartTheme';
import {
  ChartFoot,
  ChartHead,
  ChartHints,
  WeatherAttribution,
} from './MeasureEventChartParts';
import {
  climateOf,
  heatSensorOf,
  togglesSelection,
  type PlotEvent,
} from './measureEventChartFigure';
import {
  useChartGestures,
  type ChartSelection,
} from './measureEventChartHooks';
import type { MeasureEventSensorSeries } from './measureEvents';
import {
  useEventChart,
  type EventChart,
  type EventChartArgs,
} from './useMeasureEventChart';

type Props = EventChartArgs;

// Ctrl + wheel zooms (usePlotlyWheelZoom stops the plain wheel), so Plotly's scrollZoom is on.
const CONFIG = { ...plotConfig, scrollZoom: true };

/**
 * The event on one time axis (the export's window: 3 days before the onset
 * to 7 after, opened zoomed to the event - "Whole window" shows it all):
 * the device mean of |WP-EP| on top, a heat strip with a row per sensor
 * (|WP-EP| minus its baseline; founders ● first, then recruits ○, each by
 * their rise, up to SENSOR_DISPLAY_CAP rows before "+ N more"; the tooltip
 * tells the rise, noise and threshold) in the middle, EP and WP of one
 * sensor below - the selected one (a click selects a row for the rating,
 * Ctrl/⌘ + click several; outlined), or a hovered row until the reviewer
 * picked one. With
 * climate data a thin pane at the bottom shows the dew point - outdoors
 * (Open-Meteo, solid; its temperature hidden in the legend until toggled)
 * and the device's own one (dashed) - the day/night cycle; the Open-Meteo
 * attribution below then. The span and markers run over all panes, thin;
 * up to 2 visible days the lines show their points (single-cell spikes).
 * Ctrl + wheel zooms. "Mark a region": a drag selects a time span.
 */
const MeasureEventChart = (props: Props) => {
  const { series, rows, selection, view, region } = props;
  const fullscreen = useFullscreen();
  const chart = useEventChart(props, fullscreen.active);
  const { hasOutdoor } = climateOf(series);

  return (
    <FullscreenFrame state={fullscreen}>
      <div className="me-chart" data-testid="measure-events-chart">
        <ChartHead
          view={view}
          onViewChange={chart.zoom.changeView}
          marking={region.marking}
          onMarkingChange={region.onMarkingChange}
          fullscreen={fullscreen}
        />
        <ChartHints region={region} selection={selection} label={chart.label} />
        <ChartPlot
          chart={chart}
          sensors={rows.sensors}
          marking={region.marking}
          onSelect={selection.onSelect}
          fullscreen={fullscreen.active}
        />
        <ChartFoot
          rows={rows}
          hasRoles={series.sensors.some((sensor) => sensor.role != null)}
        />
        {hasOutdoor && <WeatherAttribution />}
      </div>
    </FullscreenFrame>
  );
};

type ChartPlotProps = {
  chart: EventChart;
  /** The heat strip's rows. */
  sensors: MeasureEventSensorSeries[];
  marking: boolean;
  onSelect: ChartSelection['onSelect'];
  /** As high as the fullscreen frame. */
  fullscreen: boolean;
};

/** The Plotly figure: a hovered heat row shows in the EP/WP pane, a click selects it. */
const ChartPlot = ({
  chart: { pane, zoom, data, layout, height },
  sensors,
  marking,
  onSelect,
  fullscreen,
}: ChartPlotProps) => {
  const gestures = useChartGestures(marking);

  const onHover = (event: PlotEvent) =>
    pane.hover(heatSensorOf(event, sensors));

  const onClick = (event: PlotEvent) => {
    const order = heatSensorOf(event, sensors);
    if (order != null) {
      onSelect(order, togglesSelection(event));
    }
  };

  return (
    <div
      className={`me-chart-body${marking ? ' me-chart-body--marking' : ''}`}
      onMouseLeave={pane.leave}
    >
      <WheelZoomHint
        visible={gestures.wheelHint}
        radius={0}
        testId="measure-events-wheel-hint"
      />
      <Plot
        data={data as never}
        layout={layout as never}
        config={CONFIG}
        onInitialized={(_, div) => gestures.setGraphDiv(div as HTMLElement)}
        onHover={onHover as never}
        onClick={onClick as never}
        onRelayout={zoom.onRelayout as never}
        onSelected={zoom.onSelected as never}
        useResizeHandler
        className="me-chart-plot"
        style={{
          width: '100%',
          height: fullscreen ? '85vh' : `${height}px`,
        }}
      />
    </div>
  );
};

export default MeasureEventChart;
