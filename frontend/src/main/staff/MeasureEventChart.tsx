import { useMemo } from 'react';
import Plot from 'react-plotly.js';
import { useTranslation } from 'react-i18next';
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
import type { SensorRows } from './MeasureEventMoreSensors';
import {
  chartHeight,
  chartLayout,
  climateOf,
  heatSensorOf,
  paneTitleText,
  togglesSelection,
  type EventMarks,
  type PlotEvent,
} from './measureEventChartFigure';
import {
  useChartData,
  useChartGestures,
  useChartView,
  usePaneSensor,
  useSensorLabel,
  type ChartSelection,
  type RegionMarking,
} from './measureEventChartHooks';
import type { ChartView, MeasureEventDetail } from './measureEvents';

type Props = {
  series: MeasureEventDetail['series'];
  /** The rows of the heat strip and "+ N more". */
  rows: SensorRows;
  marks: EventMarks;
  selection: ChartSelection;
  /** The sensors I rated (a check mark). */
  rated: number[];
  /** Zoomed to the event or the whole window - the sensor grid follows it. */
  view: ChartView;
  onViewChange: (view: ChartView) => void;
  /** "Mark a region": a drag selects a time span instead of zooming. */
  region: RegionMarking;
};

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
const MeasureEventChart = ({
  series,
  rows,
  marks,
  selection,
  rated,
  view,
  onViewChange,
  region,
}: Props) => {
  const { t } = useTranslation();
  const fullscreen = useFullscreen();
  const gestures = useChartGestures(region.marking);
  const pane = usePaneSensor(series.sensors, selection);
  const zoom = useChartView({
    view,
    onViewChange,
    times: series.times,
    marks,
    region,
  });
  const label = useSensorLabel(series.sensors, rated);
  const { sensors } = rows;
  const { onsetAt, peakAt, endAt } = marks;
  const { hasOutdoor, hasClimate } = climateOf(series);

  const { shown } = pane;
  const paneTitle = paneTitleText(shown, selection, label, t);

  const data = useChartData({
    series,
    sensors,
    onsetAt,
    shown,
    label,
    visibleMs: zoom.visibleMs,
    hasClimate,
  });
  const height = chartHeight(sensors.length, hasClimate);
  const layout = useMemo(
    () =>
      chartLayout({
        height: fullscreen.active ? undefined : height,
        hasClimate,
        marking: region.marking,
        view,
        viewEpoch: zoom.viewEpoch,
        selectionEpoch: zoom.selectionEpoch,
        viewed: zoom.viewed,
        visibleMs: zoom.visibleMs,
        paneTitle,
        times: series.times,
        marks: { onsetAt, peakAt, endAt },
        sensors,
        selected: selection.sensors,
        draft: region.draft,
        t,
      }),
    [
      fullscreen.active,
      height,
      hasClimate,
      region.marking,
      view,
      zoom.viewEpoch,
      zoom.selectionEpoch,
      zoom.viewed,
      zoom.visibleMs,
      paneTitle,
      t,
      series.times,
      onsetAt,
      peakAt,
      endAt,
      sensors,
      selection.sensors,
      region.draft,
    ],
  );

  const onHover = (event: PlotEvent) =>
    pane.hover(heatSensorOf(event, sensors));

  const onClick = (event: PlotEvent) => {
    const order = heatSensorOf(event, sensors);
    if (order != null) {
      selection.onSelect(order, togglesSelection(event));
    }
  };

  return (
    <FullscreenFrame state={fullscreen}>
      <div className="me-chart" data-testid="measure-events-chart">
        <ChartHead
          view={view}
          onViewChange={zoom.changeView}
          marking={region.marking}
          onMarkingChange={region.onMarkingChange}
          fullscreen={fullscreen}
        />
        <ChartHints region={region} selection={selection} label={label} />
        <div
          className={`me-chart-body${region.marking ? ' me-chart-body--marking' : ''}`}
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
              height: fullscreen.active ? '85vh' : `${height}px`,
            }}
          />
        </div>
        <ChartFoot
          rows={rows}
          hasRoles={series.sensors.some((sensor) => sensor.role != null)}
        />
        {hasOutdoor && <WeatherAttribution />}
      </div>
    </FullscreenFrame>
  );
};

export default MeasureEventChart;
