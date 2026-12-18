import { childTestId } from '../../testIds';
import { AXIS, FADED, MUTED, SEMANTIC } from '../../styles/chartTheme';
import type { trendTimeAxis } from './trendTimeAxis';
import {
  AXIS_FONT,
  type DisplaySeries,
  formatRatio,
  formatTime,
  type HoverInfo,
  type TrendMarker,
  type TrendScale,
  VB_H,
  VB_W,
  X0,
  X1,
  Y0,
  Y1,
} from './ThresholdTrendModel';

/** The not highlighted lines while one is. */
const FADED_OPACITY = 0.18;

const THRESHOLD_COLOR = SEMANTIC.threshold;
/** The threshold line is dotted - set apart from the solid series lines. */
const THRESHOLD_DASH = '2 3';

const CHANGE_COLOR = SEMANTIC.settingChange;
/** A setting change's line: dash-dotted - apart from the dotted threshold. */
const CHANGE_DASH = '6 3 1.5 3';

const MINOR_LABEL_Y = Y1 + 13;
const SPAN_LABEL_Y = Y1 + 31;

/** Legend sample of a series/threshold line. */
const LegendSwatch = ({ color, width = 2.5, dash }: { color: string; width?: number; dash?: string }) => (
  <svg width={22} height={6} className="threshold-trend-swatch" aria-hidden="true">
    <line
      x1={1}
      x2={21}
      y1={3}
      y2={3}
      stroke={color}
      strokeWidth={width}
      strokeLinecap="round"
      strokeDasharray={dash}
    />
  </svg>
);

/** The green/red background bands and the ratio grid lines. */
export const TrendRatioGrid = ({ scale, locale }: { scale: TrendScale; locale?: string }) => {
  const thresholdY = scale.toY(1);
  const yTicks = Array.from(new Set([0, 1, scale.maxRatio])).map((ratio) => ({ ratio, y: scale.toY(ratio) }));
  return (
    <>
      {/* Below the threshold (0x-1x) vs. above it (1x-max), so every
          series - regardless of its own absolute threshold - reads
          against the same shared "safe / over" background. */}
      <rect x={X0} y={thresholdY} width={X1 - X0} height={Math.max(0, Y1 - thresholdY)} fill={SEMANTIC.ok} opacity={0.08} />
      <rect x={X0} y={Y0} width={X1 - X0} height={Math.max(0, thresholdY - Y0)} fill={SEMANTIC.alarm} opacity={0.06} />

      {yTicks.map((tick) => (
        <g key={tick.ratio}>
          <line x1={X0} x2={X1} y1={tick.y} y2={tick.y} stroke="var(--progeo-track-soft)" strokeWidth={1} />
          <text x={X0 - 6} y={tick.y + 3} textAnchor="end" fontSize={11} fill={MUTED}>
            {formatRatio(tick.ratio, locale)}
          </text>
        </g>
      ))}
    </>
  );
};

/** The markers within the plotted time span. */
export const markersInView = (markers: readonly TrendMarker[], { minTime, maxTime }: TrendScale) =>
  markers.filter((marker) => marker.time >= minTime && marker.time <= maxTime);

/**
 * A vertical dash-dotted line per marker (a changed threshold or pull
 * resistance) with a small triangle on top - hovering either shows its
 * label. Under the series, like the threshold line.
 */
export const TrendChangeLines = ({
  markers,
  scale,
  testId,
}: {
  markers: readonly TrendMarker[];
  scale: TrendScale;
  testId: string;
}) => (
  <g data-testid={childTestId(testId, 'changes')}>
    {markersInView(markers, scale).map((marker) => {
      const x = scale.toX(marker.time);
      return (
        <g
          key={marker.key}
          className="threshold-trend-change"
          data-testid={childTestId(testId, 'change')}
          data-test-key={marker.key}
        >
          <title>{marker.label}</title>
          <line x1={x} x2={x} y1={Y0} y2={Y1} stroke={CHANGE_COLOR} strokeWidth={1.5} strokeDasharray={CHANGE_DASH} />
          {/* Wider and invisible: the thin line is easy to hover. */}
          <line x1={x} x2={x} y1={Y0} y2={Y1} stroke="transparent" strokeWidth={8} />
          <path d={`M${x - 4},${Y0 - 8} L${x + 4},${Y0 - 8} L${x},${Y0} Z`} fill={CHANGE_COLOR} />
        </g>
      );
    })}
  </g>
);

/** The dotted 1x line - drawn over the time axis, under the series. */
export const TrendThresholdLine = ({ scale, testId }: { scale: TrendScale; testId: string }) => (
  <line
    x1={X0}
    x2={X1}
    y1={scale.toY(1)}
    y2={scale.toY(1)}
    stroke={THRESHOLD_COLOR}
    strokeWidth={1.5}
    strokeDasharray={THRESHOLD_DASH}
    data-testid={childTestId(testId, 'threshold')}
  />
);

/**
 * The time axis: a faint line at every tick of the fine row (times of day), a
 * stronger one at each boundary of the coarse row (midnight), whose labels (the
 * days) sit below.
 */
export const TrendTimeAxis = ({ axis, testId }: { axis: ReturnType<typeof trendTimeAxis>; testId: string }) => (
  <g data-testid={childTestId(testId, 'axis')}>
    {axis.minor.map((tick) => (
      <g key={`m${tick.ms}`}>
        <line
          x1={tick.x}
          x2={tick.x}
          y1={Y0}
          y2={Y1 + 3}
          stroke="var(--progeo-track-soft)"
          strokeWidth={0.8}
          data-testid={childTestId(testId, 'axis-grid')}
        />
        {tick.label && (
          <text
            x={tick.x}
            y={MINOR_LABEL_Y}
            textAnchor="middle"
            fontSize={AXIS_FONT}
            fill={MUTED}
            data-testid={childTestId(testId, 'axis-label')}
          >
            {tick.label}
          </text>
        )}
      </g>
    ))}
    {axis.boundaries.map((tick) => (
      <line
        key={`b${tick.ms}`}
        x1={tick.x}
        x2={tick.x}
        y1={Y0}
        y2={VB_H - 2}
        stroke={AXIS}
        strokeWidth={1}
        opacity={0.7}
        data-testid={childTestId(testId, 'axis-boundary')}
      />
    ))}
    {axis.spans.map((span) => (
      <text
        key={`s${span.x}`}
        x={span.x}
        y={SPAN_LABEL_Y}
        textAnchor="middle"
        fontSize={AXIS_FONT}
        fontWeight={600}
        fill={MUTED}
        data-testid={childTestId(testId, 'axis-day-label')}
      >
        {span.label}
      </text>
    ))}
  </g>
);

type SeriesLineProps = {
  entry: DisplaySeries;
  highlight: string | null;
  primaryId: string | null;
  scale: TrendScale;
  testId: string;
};

/** One series' line; the highlighted one bold, the others faded while one is highlighted. */
export const TrendSeriesLine = ({ entry, highlight, primaryId, scale: { toX, toY }, testId }: SeriesLineProps) => {
  const emphasized = entry.id === highlight;
  const primary = entry.id === primaryId;
  const opacity = highlight == null || emphasized ? 1 : FADED_OPACITY;
  return (
    <g data-series={entry.id} data-testid={childTestId(testId, 'series')} data-test-key={entry.id}>
      <polyline
        points={entry.display.map((point) => `${toX(point.time)},${toY(point.ratio)}`).join(' ')}
        fill="none"
        stroke={entry.color}
        strokeWidth={emphasized ? 3.2 : primary ? 2.6 : 1.8}
        strokeOpacity={opacity}
        strokeLinejoin="round"
      />
      {/* Lines only - a single point (no line) as a dot. */}
      {entry.display.length === 1 && (
        <circle
          cx={toX(entry.display[0].time)}
          cy={toY(entry.display[0].ratio)}
          r={emphasized ? 3.6 : 2.6}
          fill={entry.color}
          fillOpacity={opacity}
        />
      )}
    </g>
  );
};

/** The hovered point's guide line and ring. */
export const TrendHoverMarker = ({ hover }: { hover: HoverInfo }) => (
  <g>
    <line x1={hover.x} x2={hover.x} y1={Y0} y2={Y1} stroke="var(--progeo-blue)" strokeWidth={1} opacity={0.35} />
    <circle cx={hover.x} cy={hover.y} r={5} fill="none" stroke={hover.color} strokeWidth={2.2} />
  </g>
);

type TooltipProps = {
  hover: HoverInfo;
  withYear: boolean;
  meanOfLabel: (count: number) => string;
  locale?: string;
  testId: string;
};

export const TrendTooltip = ({ hover, withYear, meanOfLabel, locale, testId }: TooltipProps) => (
  <div
    className="threshold-trend-tooltip"
    data-testid={childTestId(testId, 'tooltip')}
    style={{
      left: `${Math.min(82, Math.max(0, (hover.x / VB_W) * 100))}%`,
      top: `${Math.max(0, (hover.y / VB_H) * 100 - 6)}%`,
    }}
  >
    <div className="threshold-trend-tooltip-title">
      <span className="threshold-trend-tooltip-dot" style={{ background: hover.color }} />
      {hover.label}
    </div>
    <div>
      {formatTime(hover.time, withYear)}
      {hover.count > 1 && <span className="threshold-trend-tooltip-muted"> ({meanOfLabel(hover.count)})</span>}
    </div>
    <div>{formatRatio(hover.ratio, locale)}</div>
  </div>
);

type LegendProps = {
  legendSeries: Array<{ id: string; label: string; color: string }>;
  hiddenSeries: Set<string>;
  onToggleSeries: (id: string) => void;
  onHighlight?: (id: string | null) => void;
  highlight: string | null;
  primaryId: string | null;
  primaryLabel?: string;
  thresholdLabel: string;
  /** Legend text of the setting change lines - shown when some are in view. */
  changeLabel?: string | null;
  testId: string;
};

/** Toggle buttons per series (hover highlights) and the threshold line's entry. */
export const TrendLegend = (props: LegendProps) => {
  const { legendSeries, hiddenSeries, onToggleSeries, onHighlight, highlight, primaryId, primaryLabel, testId } = props;
  return (
    <div className="threshold-trend-legend" data-testid={childTestId(testId, 'legend')}>
      {legendSeries.map((entry) => (
        <button
          key={entry.id}
          type="button"
          onClick={() => onToggleSeries(entry.id)}
          data-testid={childTestId(testId, 'legend-entry')}
          data-test-key={entry.id}
          onMouseEnter={() => onHighlight?.(entry.id)}
          onMouseLeave={() => onHighlight?.(null)}
          onFocus={() => onHighlight?.(entry.id)}
          onBlur={() => onHighlight?.(null)}
          className={[
            'threshold-trend-legend-entry',
            entry.id === primaryId ? 'threshold-trend-legend-entry--primary' : '',
            entry.id === highlight ? 'threshold-trend-legend-entry--highlight' : '',
            hiddenSeries.has(entry.id) ? 'threshold-trend-legend-entry--hidden' : '',
          ].filter(Boolean).join(' ')}
        >
          <LegendSwatch color={hiddenSeries.has(entry.id) ? FADED : entry.color} />
          {entry.label}
          {entry.id === primaryId && primaryLabel && (
            <span className="threshold-trend-primary-badge" data-testid={childTestId(testId, 'primary-badge')}>
              {primaryLabel}
            </span>
          )}
        </button>
      ))}
      <span className="threshold-trend-legend-threshold">
        <LegendSwatch color={THRESHOLD_COLOR} width={1.6} dash={THRESHOLD_DASH} />
        {props.thresholdLabel}
      </span>
      {props.changeLabel && (
        <span className="threshold-trend-legend-change" data-testid={childTestId(testId, 'legend-change')}>
          <LegendSwatch color={CHANGE_COLOR} width={1.6} dash={CHANGE_DASH} />
          {props.changeLabel}
        </span>
      )}
    </div>
  );
};
