/* The time plots of MeasurementSamplesCompareChart (the selected sensors
   over time, the sensor sum) with their controls, tooltip and overlays. */
import React from 'react';
import Plot from 'react-plotly.js';
import { useTranslation } from 'react-i18next';
import { childTestId } from '../../testIds';
import {
  usePlotlyTouchScroll,
  usePlotlyWheelZoom,
  useWheelHint,
  WheelZoomHint,
} from '../ui/wheelZoom';
import PlotHelp from '../ui/PlotHelp';
import { PLOT_CONFIG_NO_MODEBAR } from '../ui/PlotResetButton';
import MeasurementCompareTooltip from './MeasurementCompareTooltip';
import { RangeOverlay, SensorToolbar } from './MeasurementSamplesCompareParts';
import {
  type TimeSeries,
  toDiffSeries,
  toTimeSeries,
} from './measurementSamplesCompareData';
import {
  clickedFrameIndex,
  fullAxisOf,
} from './measurementSamplesCompareHover';
import {
  type ChangeLine,
  compareLayout,
  compareShapes,
  highlightedTraces,
  sensorTracesOf,
  sensorUid,
  sumTracesOf,
} from './measurementSamplesComparePlotly';
import { thresholdAreaOf } from './sensorThresholdArea';
import type {
  CompareModel,
  MeasurementSamplesCompareChartProps,
} from './useMeasurementSamplesCompare';
import {
  type FigureGeometry,
  TOOLTIP_INSET_PX,
  useCompareHover,
  useFigureGeometry,
  useRangeSelection,
  useTooltipPlacement,
  useTraceToggles,
} from './useMeasurementSamplesCompareFigure';

/** No mode bar - only PlotResetButton; Ctrl + wheel zooms (wheelZoom). */
const PLOT_CONFIG = { ...PLOT_CONFIG_NO_MODEBAR, scrollZoom: true };

/** The help buttons' distance (px) above a plot's top edge. */
const HELP_ABOVE_PX = 28;

const NO_SPANS: readonly { from: number; to: number }[] = [];
const NO_LINES: readonly ChangeLine[] = [];

/** The setting change lines within the period's frames - one outside would
 * stretch the time axis. */
const useChangeLinesInView = ({ chart, model }: Omit<SectionProps, 'testId'>) => {
  const lines = chart.changeLines ?? NO_LINES;
  const { frames } = model.slider;
  return React.useMemo(() => {
    if (!lines.length || !frames.length) {
      return NO_LINES;
    }
    const from = frames[0].ms;
    const to = frames[frames.length - 1].ms;
    return lines.filter(({ time }) => time >= from && time <= to);
  }, [lines, frames]);
};

type SectionProps = {
  chart: MeasurementSamplesCompareChartProps;
  model: CompareModel;
  testId: string;
};

type Toggles = ReturnType<typeof useTraceToggles>;

/** The traces of both time plots, the hovered (`highlighted`) line - or the
 * lines pointed out from outside - stressed. */
const useFigureTraces = (
  model: CompareModel,
  toggles: Toggles,
  sensorSeries: TimeSeries,
  highlighted: string | readonly string[] | null,
) => {
  const { t } = useTranslation();
  const { selection, pairSumSeries, sensorTitle } = model;
  const { selectedSensors, styleOf } = selection;
  const { barWidth } = model.zoom;
  const sensorTraces = React.useMemo(
    () => sensorTracesOf(selectedSensors, sensorSeries, styleOf, sensorTitle),
    [selectedSensors, sensorSeries, styleOf, sensorTitle],
  );
  const { shownOptional, sumMode } = toggles;
  const sumTraces = React.useMemo(
    () => sumTracesOf(pairSumSeries, barWidth, shownOptional, sumMode, t),
    [pairSumSeries, barWidth, shownOptional, sumMode, t],
  );
  return React.useMemo(
    () => highlightedTraces([...sumTraces, ...sensorTraces], highlighted),
    [sumTraces, sensorTraces, highlighted],
  );
};

/** The time plots' shapes: the threshold area, the history's period, the
 * offline spans, the picked range and the slider's time. */
const useFigureShapes = (
  { chart, model }: Omit<SectionProps, 'testId'>,
  geometry: FigureGeometry['geometry'],
  historySeries: TimeSeries | null,
  changeLines: readonly ChangeLine[],
) => {
  const { selectedSensors, styleOf } = model.selection;
  const { threshold, sensorThresholds } = model.scaled;
  const { frames, currentFrame } = model.slider;
  const offlineSpans = chart.offlineSpans ?? NO_SPANS;
  const selectedRange = chart.selectedRange ?? null;
  // The second plot's alarm threshold area (|WP − EP| below it: no alarm),
  // like the first plot's - for the selected sensors' thresholds.
  const thresholdArea = React.useMemo(
    () => thresholdAreaOf(selectedSensors, threshold, sensorThresholds),
    [selectedSensors, threshold, sensorThresholds],
  );
  const thresholdLineColors = thresholdArea.lines
    .map(({ sensor }) => styleOf(sensor).color)
    .join('|');
  return React.useMemo(
    () =>
      compareShapes({
        thresholdArea,
        thresholdLineColors,
        period:
          historySeries && frames.length
            ? { from: frames[0].ms, to: frames[frames.length - 1].ms }
            : null,
        geometry,
        offlineSpans,
        changeLines,
        selectedRange,
        currentFrame,
      }),
    [
      changeLines,
      currentFrame,
      historySeries,
      frames,
      geometry,
      offlineSpans,
      selectedRange,
      thresholdArea,
      thresholdLineColors,
    ],
  );
};

type PlotProps = SectionProps &
  Pick<
    FigureState,
    'figure' | 'toggles' | 'hover' | 'historySeries' | 'sensorSeries'
  >;

/** The time plots' layout for the figure's state. */
const useFigureLayout = ({
  chart,
  model,
  figure,
  toggles,
  historySeries,
}: Omit<PlotProps, 'hover' | 'sensorSeries' | 'testId'>) => {
  const { t } = useTranslation();
  const changeLines = useChangeLinesInView({ chart, model });
  const shapes = useFigureShapes(
    { chart, model },
    figure.geometry,
    historySeries,
    changeLines,
  );
  return compareLayout({
    margin: figure.margin,
    uiRevision: model.uiRevision,
    shapes,
    geometry: figure.geometry,
    noSensors: model.selection.selectedSensors.length === 0,
    changeLines,
    sumMode: toggles.sumMode,
    showSumDiff: toggles.showSumDiff,
    history: historySeries != null,
    t,
    axisTitle: (text) =>
      model.scaled.ratioScale
        ? `${text} (${t('measurement_axis_ratio')})`
        : text,
  });
};

/** Plotly's own events: the figure's div (its axes), a click on a time plot
 * moves the slider to that measurement (a click on a sensor of the first plot
 * follows it: SensorColumnsPlot), a zoom changes the visible range. */
const usePlotEvents = (model: CompareModel, sensorSeries: TimeSeries) => {
  const { slider, graphDiv, setGraphDiv, zoom } = model;
  const onInitialized = (_: unknown, div: unknown) => {
    setGraphDiv(div as HTMLElement);
    const length = fullAxisOf(div as HTMLElement, 'xaxis2')?._length;
    if (length) {
      zoom.setTimeAxisPx(length);
    }
  };
  const onClick = (event: Readonly<Plotly.PlotMouseEvent>) => {
    const series = { sensors: sensorSeries, sum: model.pairSumSeries };
    const index = clickedFrameIndex(
      event,
      series,
      slider.frames,
      slider.sliderTimestamps,
    );
    if (index != null) {
      slider.selectFrame(index);
    }
  };
  return { onInitialized, onClick, onRelayout: () => zoom.relayout(graphDiv) };
};

/** The Plotly figure of both time plots. */
const ComparePlot = (props: PlotProps) => {
  const { chart, model, figure, toggles, hover, sensorSeries } = props;
  // The hovered line first; else the sensors pointed out from outside.
  const pointedOut = React.useMemo(
    () => (chart.highlightedSensors ?? []).map(sensorUid),
    [chart.highlightedSensors],
  );
  const data = useFigureTraces(model, toggles, sensorSeries, hover.highlighted ?? pointedOut);
  const layout = useFigureLayout(props);
  const events = usePlotEvents(model, sensorSeries);
  return (
    <Plot
      data={data}
      onInitialized={events.onInitialized}
      onHover={hover.onHover}
      onUnhover={hover.onUnhover}
      onClick={events.onClick}
      onRelayout={events.onRelayout}
      onLegendClick={toggles.onLegendClick}
      useResizeHandler
      style={{ width: '100%', height: `${figure.geometry.height}px` }}
      config={PLOT_CONFIG}
      layout={layout}
    />
  );
};

/** The second plot's measurements: the loaded history, else the chart's. */
const useHistorySeries = (rows: CompareModel['scaled']['sensorHistoryRows']) =>
  React.useMemo(
    () => (rows ? toTimeSeries(rows.map(toDiffSeries)) : null),
    [rows],
  );

/** The figure's own state: its places, legend toggles, hover, tooltip and
 * range selection, and the wheel zoom over its plots. */
const useFigureState = ({ chart, model }: Omit<SectionProps, 'testId'>) => {
  const { selection, graphDiv, pairSumSeries, sensorTitle } = model;
  const historySeries = useHistorySeries(model.scaled.sensorHistoryRows);
  const sensorSeries = historySeries ?? pairSumSeries;
  const toggles = useTraceToggles();
  const figure = useFigureGeometry(toggles.showSumDiff);
  const { selectedSensors } = selection;
  const hover = useCompareHover(
    { selectedSensors, sensorSeries, pairSumSeries, sensorTitle },
    graphDiv,
  );
  const tooltipTop = figure.timePlotsTop + TOOLTIP_INSET_PX;
  const placement = useTooltipPlacement(figure.margin.r, tooltipTop);
  const range = useRangeSelection(
    chart.onRangeSelect ?? null,
    graphDiv,
    figure,
  );
  const [wheelHint, showWheelHint] = useWheelHint();
  // Over every subplot only Ctrl (or ⌘) + wheel zooms (wheelZoom).
  usePlotlyWheelZoom(graphDiv, showWheelHint);
  usePlotlyTouchScroll(graphDiv);
  return {
    historySeries,
    sensorSeries,
    toggles,
    figure,
    hover,
    tooltipTop,
    placement,
    range,
    wheelHint,
  };
};

type FigureState = ReturnType<typeof useFigureState>;

/** Over the plots: the wheel hint, the third plot's help, the tooltip and
 * the range selection overlay. */
const FigureOverlays = ({
  state,
  testId,
}: {
  state: FigureState;
  testId: string;
}) => {
  const { figure, hover, placement, range, tooltipTop } = state;
  const { margin, geometry } = figure;
  return (
    <>
      <WheelZoomHint
        visible={state.wheelHint}
        radius={0}
        testId={childTestId(testId, 'wheel-hint')}
      />
      {/* Help of the third plot, right above it (the second's sits in its
          controls, the first's in SensorColumnsPlot). */}
      <PlotHelp
        topic="sensor_sum"
        className="measurement-samples-help"
        testId={childTestId(testId, 'help-sensor-sum')}
        style={{
          right: margin.r,
          top: figure.paperTop(geometry.sum[1]) - HELP_ABOVE_PX,
        }}
      />
      {hover.tooltip && (
        // Top right of the second plot - top left while the cursor is near.
        <MeasurementCompareTooltip
          ref={placement.tooltipRef}
          tooltip={hover.tooltip}
          activeKey={hover.highlighted}
          testId={childTestId(testId, 'tooltip')}
          style={
            placement.tooltipLeft
              ? { top: tooltipTop, left: margin.l + TOOLTIP_INSET_PX }
              : { top: tooltipTop, right: margin.r + TOOLTIP_INSET_PX }
          }
        />
      )}
      {range.shown && (
        <RangeOverlay
          range={range}
          testId={testId}
          style={{
            left: margin.l,
            right: margin.r,
            top: figure.timePlotsTop,
            height: figure.timePlotsBottom - figure.timePlotsTop,
          }}
        />
      )}
    </>
  );
};

/** The time plots with the second plot's controls above it, the third
 * plot's help, the tooltip and the range selection overlay. */
const MeasurementSamplesCompareFigure = ({
  chart,
  model,
  testId,
}: SectionProps) => {
  const state = useFigureState({ chart, model });
  const { figure, placement, historySeries } = state;
  const { margin } = figure;
  const history = {
    shown: historySeries != null,
    onToggle: chart.onToggleSensorHistory ?? null,
    isLoading: chart.isLoadingSensorHistory ?? false,
  };
  return (
    <div
      ref={placement.wrapRef}
      className="measurement-samples-figure"
      onMouseMove={placement.onMouseMove}
      data-testid={childTestId(testId, 'figure')}
    >
      <SensorToolbar
        ref={figure.toolbarRef}
        style={{
          top: figure.geometry.toolbarTop,
          left: margin.l,
          right: margin.r,
        }}
        history={history}
        selection={model.selection}
        sensorTitle={model.sensorTitle}
        setHighlighted={state.hover.setHighlighted}
        testId={testId}
      />
      <FigureOverlays state={state} testId={testId} />
      <ComparePlot chart={chart} model={model} testId={testId} {...state} />
    </div>
  );
};

export default MeasurementSamplesCompareFigure;
