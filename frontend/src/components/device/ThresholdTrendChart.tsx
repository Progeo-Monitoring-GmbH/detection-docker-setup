import { useState, type MouseEvent } from 'react';
import { childTestId } from '../../testIds';
import './ThresholdTrendChart.css';
import {
  type DisplaySeries,
  type HoverInfo,
  nearestPoint,
  type ThresholdTrendSeries,
  toRatioSeries,
  type TrendMarker,
  type TrendScale,
  trendView,
  VB_H,
  VB_W,
  X0,
  X1,
} from './ThresholdTrendModel';
import {
  markersInView,
  TrendChangeLines,
  TrendHoverMarker,
  TrendLegend,
  TrendRatioGrid,
  TrendSeriesLine,
  TrendThresholdLine,
  TrendTimeAxis,
  TrendTooltip,
} from './ThresholdTrendParts';

export { TREND_COLORS, type ThresholdTrendSeries } from './ThresholdTrendModel';

type ThresholdTrendChartProps = {
  series: ThresholdTrendSeries[];
  hiddenSeries: Set<string>;
  onToggleSeries: (id: string) => void;
  emptyLabel: string;
  meanOfLabel: (count: number) => string;
  /** Legend text for the 1x threshold line (dotted, like its swatch). */
  thresholdLabel: string;
  /** The series to highlight (the others fade) - e.g. hovered in a table. */
  highlightedId?: string | null;
  /** A line or legend entry is hovered (null when left). */
  onHighlight?: (id: string | null) => void;
  /**
   * Merge readings closer together than a slot of the plot into their mean
   * (default) - off: every reading is drawn, abrupt changes (switched off,
   * calibration) stay visible.
   */
  smooth?: boolean;
  /** The series of the selected sensor: drawn bolder, its legend entry
   * marked with `primaryLabel`. */
  primaryId?: string | null;
  primaryLabel?: string;
  /** Locale of the time axis labels and the ratios - "1,00x" in German (default: the browser's). */
  locale?: string;
  /** Vertical lines - when the location's threshold or a device's pull
   * resistance changed (main/settingChanges.ts); only those in the plotted
   * span are drawn, they don't widen it. */
  markers?: readonly TrendMarker[];
  /** Legend text of the markers - listed while some are in view. */
  markerLabel?: string;
  /** data-testid of the chart; its parts are "<testId>-plot", "-series" / "-legend-entry" (key: the series id), ... */
  testId?: string;
};

/** The tooltip snaps to the point nearest the cursor, whose line is highlighted (the others fade). */
const useTrendHover = (
  displaySeries: DisplaySeries[],
  scale: TrendScale,
  onHighlight: ((id: string | null) => void) | undefined,
) => {
  const [hover, setHover] = useState<HoverInfo | null>(null);
  const clear = () => {
    setHover(null);
    onHighlight?.(null);
  };
  const onMouseMove = (event: MouseEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (!rect.width) {
      return;
    }
    const vbx = ((event.clientX - rect.left) / rect.width) * VB_W;
    const vby = ((event.clientY - rect.top) / rect.height) * VB_H;
    if (vbx < X0 || vbx > X1) {
      clear();
      return;
    }
    const best = nearestPoint(displaySeries, vbx, vby, scale);
    setHover(best);
    // The line under the cursor is highlighted (the others fade).
    onHighlight?.(best?.id ?? null);
  };
  return { hover, onMouseMove, onMouseLeave: clear };
};

/**
 * A compact multi-series time-series chart plotting each series' readings
 * as a multiple of its own threshold (1x = right at the threshold) instead
 * of an absolute value, with a shared green/red background band below/above
 * that line - so sensors with different thresholds stay visually
 * comparable. Merges near-simultaneous points per series to keep the x-axis
 * readable, and shows a hover tooltip snapped to the nearest point - whose
 * line is highlighted, like a hovered legend entry (`onHighlight`). No
 * charting library - a small self-contained SVG (see LageplanZoneOverlay
 * for the same convention).
 */
const ThresholdTrendChart = (props: ThresholdTrendChartProps) => {
  const ratioSeries = toRatioSeries(props.series);
  if (ratioSeries.length === 0) {
    return (
      <div className="threshold-trend-empty" data-testid={childTestId(props.testId ?? 'threshold-trend', 'empty')}>
        {props.emptyLabel}
      </div>
    );
  }
  return <TrendPlot {...props} ratioSeries={ratioSeries} />;
};

type TrendView = ReturnType<typeof trendView>;

type PlotAreaProps = Pick<ThresholdTrendChartProps, 'meanOfLabel' | 'onHighlight' | 'locale'> & {
  view: TrendView;
  markers: readonly TrendMarker[];
  primaryId: string | null;
  testId: string;
};

/** The SVG with grid, time axis, threshold and series lines, and the tooltip of the hovered point. */
const TrendPlotArea = ({ view, markers, primaryId, meanOfLabel, onHighlight, locale, testId }: PlotAreaProps) => {
  const { highlight, scale, displaySeries, axis } = view;
  const { hover, onMouseMove, onMouseLeave } = useTrendHover(displaySeries, scale, onHighlight);
  return (
    <div className="threshold-trend-plot" data-testid={childTestId(testId, 'plot')}>
      <svg
        viewBox={`0 0 ${VB_W} ${VB_H}`}
        className="threshold-trend-svg"
        onMouseMove={onMouseMove}
        onMouseLeave={onMouseLeave}
      >
        <TrendRatioGrid scale={scale} locale={locale} />
        <TrendTimeAxis axis={axis} testId={testId} />
        <TrendThresholdLine scale={scale} testId={testId} />
        <TrendChangeLines markers={markers} scale={scale} testId={testId} />
        {displaySeries.map((entry) => (
          <TrendSeriesLine
            key={entry.id}
            entry={entry}
            highlight={highlight}
            primaryId={primaryId}
            scale={scale}
            testId={testId}
          />
        ))}
        {hover && <TrendHoverMarker hover={hover} />}
      </svg>
      {hover && (
        <TrendTooltip
          hover={hover}
          withYear={scale.withYear}
          meanOfLabel={meanOfLabel}
          locale={locale}
          testId={testId}
        />
      )}
    </div>
  );
};

const NO_MARKERS: readonly TrendMarker[] = [];

type TrendPlotProps = ThresholdTrendChartProps & { ratioSeries: ReturnType<typeof toRatioSeries> };

const TrendPlot = ({
  ratioSeries,
  hiddenSeries,
  onToggleSeries,
  meanOfLabel,
  thresholdLabel,
  highlightedId = null,
  onHighlight,
  smooth = true,
  primaryId = null,
  primaryLabel,
  locale,
  markers = NO_MARKERS,
  markerLabel,
  testId = 'threshold-trend',
}: TrendPlotProps) => {
  const view = trendView(ratioSeries, { hiddenSeries, highlightedId, smooth, locale });
  const markersShown = markersInView(markers, view.scale).length > 0;
  return (
    <div className="threshold-trend" data-testid={testId}>
      <TrendPlotArea
        view={view}
        markers={markers}
        primaryId={primaryId}
        meanOfLabel={meanOfLabel}
        onHighlight={onHighlight}
        locale={locale}
        testId={testId}
      />
      <TrendLegend
        legendSeries={ratioSeries.filter((entry) => !entry.preview)}
        hiddenSeries={hiddenSeries}
        onToggleSeries={onToggleSeries}
        onHighlight={onHighlight}
        highlight={view.highlight}
        primaryId={primaryId}
        primaryLabel={primaryLabel}
        thresholdLabel={thresholdLabel}
        changeLabel={markersShown ? markerLabel : null}
        testId={testId}
      />
    </div>
  );
};

export default ThresholdTrendChart;
