import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Plot from 'react-plotly.js';
import Plotly from 'plotly.js/dist/plotly';
import type { RainEvent } from '../../main/alarmUtils';
import { PLOT_CONFIG_NO_MODEBAR } from '../ui/PlotResetButton';
import { usePlotlyTouchScroll } from '../ui/wheelZoom';
import { childTestId, testId as buildTestId } from '../../testIds';
import ClimateChartLegend from './ClimateChartLegend';
import {
  buildBaseTraces,
  buildPlotTraces,
  clickedReference,
  climateLayout,
  climateView,
  type ClimateDeviceSeries,
  type ClimateMetric,
  type ClimatePlotTrace,
  highlightStyle,
  mean,
} from './ClimateChartTraces';
import './ClimateChart.css';

export type { ClimateMetric } from './ClimateChartTraces';

export type ClimateResponse = {
  days: number;
  /** Long ranges (days > 31) are averaged into buckets of this many seconds -
   * one value per bucket, timestamps = bucket start. null/absent: raw data. */
  bucket_seconds?: number | null;
  devices: ClimateDeviceSeries[];
  /** The location's rain events (ProgeoRainEvent) of the range. */
  rain_events?: RainEvent[];
};

// One revision number per computed trace set (see Plot's revision prop).
const revisions = new WeakMap<object, number>();
let revisionCounter = 0;
const revisionOf = (traces: object): number => {
  let revision = revisions.get(traces);
  if (revision === undefined) {
    revision = ++revisionCounter;
    revisions.set(traces, revision);
  }
  return revision;
};

type ClimateChartProps = {
  devices: ClimateDeviceSeries[];
  metric: ClimateMetric;
  axisTitle: string;
  unit: string;
  emptyLabel: string;
  height?: number;
  /** Device whose line is highlighted (shared between the charts). */
  hoveredDeviceId?: number | null;
  onHoverDevice?: (deviceId: number | null) => void;
  /** Bucket size of averaged data (ClimateResponse.bucket_seconds). */
  bucketSeconds?: number | null;
  /** Reference time (ms) the tooltips compare against - set by clicking a
   * point. Pass it with onReferenceChange to share it between charts;
   * without, the chart keeps its own. */
  referenceTime?: number | null;
  onReferenceChange?: (time: number | null) => void;
  /** The page's frame slider (epoch ms): a vertical line - as on the other
   * projects' time plots. null: none. */
  frameTime?: number | null;
  /** Rain at the location (ClimateResponse.rain_events): shaded, with a
   * tooltip per event. */
  rainEvents?: RainEvent[] | null;
  /** Prefix of the chart's test ids (default "climate-chart-<metric>"): "<testId>-legend",
   * "-device" (key: the device id), "-reference-clear", "-reset-scale", "-empty", ... */
  testId?: string;
};

/** The reference time: controlled by the parent when it passes onReferenceChange, else the chart's own. */
const useReferenceTime = (
  controlledReference: number | null | undefined,
  onReferenceChange: ((time: number | null) => void) | undefined,
) => {
  const [ownReference, setOwnReference] = useState<number | null>(null);
  const controlled = onReferenceChange != null;
  const referenceTime = controlled ? (controlledReference ?? null) : ownReference;
  const setReference = controlled ? onReferenceChange : setOwnReference;
  return { referenceTime, setReference };
};

/**
 * The hover highlight is applied straight to the plot (Plotly.restyle) and
 * never goes through the data props: re-feeding data on every hover made
 * Plotly redraw, flicker and re-fit the axes.
 */
const useClimateHighlight = (plotTraces: ClimatePlotTrace[], hoveredDeviceId: number | null) => {
  const graphRef = useRef<HTMLElement | null>(null);
  // The same div for the reset button, which must re-render once it exists.
  const [graphDiv, setGraphDiv] = useState<HTMLElement | null>(null);
  // One finger scrolls the page over the chart (Plotly would swallow it).
  usePlotlyTouchScroll(graphDiv);
  const highlightRef = useRef<number | null>(hoveredDeviceId);

  const applyHighlight = useCallback(() => {
    const gd = graphRef.current;
    if (!gd) {
      return;
    }
    void Plotly.restyle(gd as never, highlightStyle(plotTraces, highlightRef.current) as never);
  }, [plotTraces]);

  useEffect(() => {
    highlightRef.current = hoveredDeviceId;
    applyHighlight();
  }, [applyHighlight, hoveredDeviceId]);

  const onInitialized = (_figure: unknown, div: HTMLElement) => {
    graphRef.current = div;
    setGraphDiv(div);
    applyHighlight();
  };
  // Must not restyle here: react-plotly fires onUpdate on every
  // plotly_restyle, so applying the highlight would loop forever.
  const onUpdate = (_figure: unknown, div: HTMLElement) => {
    graphRef.current = div;
  };
  // A purged div has no _fullLayout - Plotly.restyle on it throws. Happens
  // when a range has no values of the metric (e.g. no battery reading in
  // the last 24 h): the empty label replaces the plot, but the highlight
  // effect still runs for the new (empty) traces.
  const onPurge = () => {
    graphRef.current = null;
    setGraphDiv(null);
  };
  return { graphDiv, onInitialized, onUpdate, onPurge };
};

/** Everything the chart draws: the traces with their means, the reference and the hover highlight. */
const useClimateChart = (props: ClimateChartProps) => {
  const { devices, metric, unit, bucketSeconds = null, rainEvents = null, hoveredDeviceId = null } = props;
  const { t } = useTranslation();
  const { referenceTime, setReference } = useReferenceTime(props.referenceTime, props.onReferenceChange);
  const view = climateView(metric, bucketSeconds);
  const { averaged, hoverTime, tolerance, format, decimals } = view;

  const baseTraces = useMemo(
    () =>
      buildBaseTraces(devices, { metric, referenceTime, tolerance, averaged, format, decimals, hoverTime, unit, t }),
    [averaged, decimals, devices, format, hoverTime, metric, referenceTime, t, tolerance, unit],
  );
  // Mean over the readings of all devices.
  const overallMean = useMemo(() => mean(baseTraces.flatMap((trace) => trace.y)), [baseTraces]);
  const plotTraces = useMemo(
    () => buildPlotTraces(baseTraces, overallMean, devices, rainEvents, t),
    [baseTraces, devices, overallMean, rainEvents, t],
  );
  const highlight = useClimateHighlight(plotTraces, hoveredDeviceId);
  return { referenceTime, setReference, view, baseTraces, overallMean, plotTraces, highlight };
};

type ClimateChartModel = ReturnType<typeof useClimateChart>;

type ClimatePlotProps = Pick<ClimateChartProps, 'devices' | 'axisTitle' | 'onHoverDevice'> & {
  chart: ClimateChartModel;
  height: number;
  frameTime: number | null;
};

const ClimatePlot = ({ chart, devices, axisTitle, height, frameTime, onHoverDevice }: ClimatePlotProps) => {
  const { plotTraces, baseTraces, highlight, setReference } = chart;
  return (
    <Plot
      key={`${axisTitle}|${height}`}
      data={plotTraces.map(({ deviceId: _id, kind: _kind, ...trace }) => trace)}
      // Plot only re-renders when the revision changes, i.e. for new data or a
      // new reference - not when the parent re-renders for the hovered device.
      revision={revisionOf(plotTraces)}
      onInitialized={highlight.onInitialized}
      onUpdate={highlight.onUpdate}
      onPurge={highlight.onPurge}
      onHover={(event) => {
        const curve = event.points?.[0]?.curveNumber;
        if (curve != null && plotTraces[curve]) {
          onHoverDevice?.(plotTraces[curve].deviceId);
        }
      }}
      onUnhover={() => onHoverDevice?.(null)}
      // A click on a point makes its time the reference; a click on the
      // reference point itself clears it again.
      onClick={(event) => {
        const reference = clickedReference(event.points?.[0], baseTraces, devices);
        if (reference !== undefined) {
          setReference(reference);
        }
      }}
      useResizeHandler
      style={{ width: '100%', height: `${height}px` }}
      config={PLOT_CONFIG_NO_MODEBAR}
      layout={climateLayout(axisTitle, chart.view.format, chart.referenceTime, frameTime)}
    />
  );
};

/**
 * Time series of one climate metric (humidity, temperature, battery or battery voltage), one line per
 * device of the location - a smartex io object has several sensors. The mean over all devices is drawn as
 * a gray dashed line, a device's own mean only while it is hovered; clicking a point makes its time the
 * reference the tooltips compare against.
 */
const ClimateChart = (props: ClimateChartProps) => {
  const { devices, metric, axisTitle, unit, emptyLabel, height = 340, hoveredDeviceId = null, onHoverDevice } = props;
  const testId = props.testId ?? buildTestId('climate-chart', metric);
  const chart = useClimateChart(props);
  const { baseTraces, plotTraces, referenceTime, setReference } = chart;

  if (baseTraces.length === 0) {
    return (
      <div className="climate-chart-empty" data-testid={childTestId(testId, 'empty')}>
        {emptyLabel}
      </div>
    );
  }

  return (
    <>
    <ClimateChartLegend
      baseTraces={baseTraces}
      overallMean={chart.overallMean}
      rainCount={plotTraces.filter((trace) => trace.kind === 'rain').length}
      decimals={chart.view.decimals}
      unit={unit}
      hoveredDeviceId={hoveredDeviceId}
      onHoverDevice={onHoverDevice}
      referenceTime={referenceTime}
      dailyBuckets={chart.view.dailyBuckets}
      onClearReference={() => setReference(null)}
      graphDiv={chart.highlight.graphDiv}
      testId={testId}
    />
    <ClimatePlot
      chart={chart}
      devices={devices}
      axisTitle={axisTitle}
      height={height}
      frameTime={props.frameTime ?? null}
      onHoverDevice={onHoverDevice}
    />
    </>
  );
};

export default ClimateChart;
