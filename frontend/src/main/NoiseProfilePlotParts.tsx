import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { KeyHint } from '../components/ui/KeyHints';
import UsageHelp from '../components/ui/UsageHelp';
import PlotHelp from '../components/ui/PlotHelp';
import { childTestId } from '../testIds';
import { GRID, MUTED, SEMANTIC } from '../styles/chartTheme';
import {
  EP_COLOR,
  fadedUnless,
  type Focus,
  GUTTER,
  type Line,
  linePath,
  lineStyleOf,
  MASK_WIDTH,
  type Masks,
  PLOT_H,
  PLOT_TOP,
  plotKeyHints,
  plotTips,
  POINT_COLUMN,
  type Reference,
  REFERENCE_WIDTH,
  SVG_H,
  WP_COLOR,
} from './noiseProfilePlotModel';
import { labelEveryOf } from './thresholdMixer';
import type { NoiseProfilePlotHandle } from './useNoiseProfilePlot';

type AreaProps = {
  plot: NoiseProfilePlotHandle;
  reference: Reference | null;
  gridValues: number[];
  testId: string;
};

/** The drawing area: press and drag on it to paint the masks. */
export const NoiseProfilePlotArea = ({ plot, reference, gridValues, testId }: AreaProps) => {
  const { state, geometry: g, lit } = plot;
  return (
    <svg
      width={g.plotWidth}
      height={SVG_H}
      className={`noise-plot-area${state.drag ? ' noise-plot-area--dragging' : ''}`}
      onPointerDown={plot.onPointerDown}
      onPointerMove={plot.onPointerMove}
      onPointerUp={plot.endDrag}
      onPointerCancel={plot.endDrag}
      onPointerLeave={plot.onPointerLeave}
      data-testid={childTestId(testId, 'area')}
    >
      <NoiseProfilePlotBackdrop
        gridValues={gridValues}
        plotWidth={g.plotWidth}
        shown={plot.shown}
        column={g.column}
        toY={g.toY}
      />
      <NoiseProfilePlotLines
        masks={g.masks}
        reference={reference}
        lit={lit}
        column={g.column}
        xOf={g.xOf}
        toY={g.toY}
      />
      <NoiseProfilePlotAxis sensors={g.sensors} every={labelEveryOf(g.column)} xOf={g.xOf} />
    </svg>
  );
};

type LegendProps = {
  lit: Line | null;
  hasReference: boolean;
  onLegendHover: (line: Line | null) => void;
  focused: boolean;
  focus: Focus | null;
  extraKeyHints: KeyHint[];
  testId: string;
};

/** The legend (hovering an entry highlights its line), the usage help and the plot help. */
export const NoiseProfilePlotLegend = ({
  lit,
  hasReference,
  onLegendHover,
  focused,
  focus,
  extraKeyHints,
  testId,
}: LegendProps) => {
  const { t } = useTranslation();
  const legendEntry = (line: Line, swatch: ReactNode, label: string) => (
    <span
      className={`d-inline-flex align-items-center gap-1 noise-plot-legend-entry ${lit === line ? 'fw-semibold text-body' : ''}`}
      data-testid={`noise-profile-legend-${line}`}
      onMouseEnter={() => onLegendHover(line)}
      onMouseLeave={() => onLegendHover(null)}
    >
      {swatch} {label}
    </span>
  );
  return (
    <div className="d-flex flex-wrap align-items-center gap-3 mb-2 small text-muted">
      {legendEntry(
        'ep',
        <span className="noise-plot-swatch" style={{ background: EP_COLOR }} />,
        t('noise_profile_mask_ep'),
      )}
      {legendEntry(
        'wp',
        <span className="noise-plot-swatch" style={{ background: WP_COLOR }} />,
        t('noise_profile_mask_wp'),
      )}
      {hasReference &&
        legendEntry(
          'ref',
          <span className="noise-plot-swatch noise-plot-swatch--dashed" style={{ borderTop: `3px dashed ${MUTED}` }} />,
          t('noise_profile_plot_reference'),
        )}
      <span className="ms-auto d-inline-flex align-items-center gap-2">
        <UsageHelp
          id="noise-profile-plot-usage"
          hints={plotKeyHints(t, extraKeyHints)}
          tips={plotTips(t, focused, focus)}
          active={focused}
          inactiveNote={t('key_hints_plot_inactive')}
        />
        <PlotHelp topic="noise_profile" testId={childTestId(testId, 'help')} />
      </span>
    </div>
  );
};

/** The value axis' labels, outside the scrolling plot. */
export const NoiseProfilePlotGutter = ({
  gridValues,
  toY,
}: {
  gridValues: number[];
  toY: (value: number) => number;
}) => (
  <svg width={GUTTER} height={SVG_H} className="noise-plot-gutter" aria-hidden="true">
    {gridValues.map((tick) => (
      <text key={tick} x={GUTTER - 6} y={toY(tick) + 3} textAnchor="end" fontSize={11} fill={MUTED}>
        {tick}
      </text>
    ))}
  </svg>
);

type LinesProps = {
  masks: Masks;
  reference: Reference | null;
  lit: Line | null;
  column: number;
  xOf: (index: number) => number;
  toY: (value: number) => number;
};

/** The mask lines, the raw measurement dashed behind them, and the points once the columns are wide enough. */
const NoiseProfilePlotLines = ({ masks, reference, lit, column, xOf, toY }: LinesProps) => (
  <>
    {reference && (
      <g data-testid="noise-profile-reference" {...lineStyleOf(lit, 'ref', REFERENCE_WIDTH)}>
        <path
          d={linePath(reference.ep, xOf, toY)}
          fill="none"
          stroke={EP_COLOR}
          strokeOpacity={0.6}
          strokeDasharray="6 4"
        />
        <path
          d={linePath(reference.wp, xOf, toY)}
          fill="none"
          stroke={WP_COLOR}
          strokeOpacity={0.6}
          strokeDasharray="6 4"
        />
      </g>
    )}
    <path
      d={linePath(masks.mask_e, xOf, toY)}
      fill="none"
      stroke={EP_COLOR}
      data-testid="noise-profile-line-ep"
      {...lineStyleOf(lit, 'ep', MASK_WIDTH)}
    />
    <path
      d={linePath(masks.mask_w, xOf, toY)}
      fill="none"
      stroke={WP_COLOR}
      data-testid="noise-profile-line-wp"
      {...lineStyleOf(lit, 'wp', MASK_WIDTH)}
    />
    {column >= POINT_COLUMN &&
      (['mask_e', 'mask_w'] as const).map((key) =>
        masks[key].map((value, index) => (
          <circle
            key={`${key}-${index}`}
            cx={xOf(index)}
            cy={toY(value)}
            r={Math.min(4, column / 4)}
            fill={key === 'mask_e' ? EP_COLOR : WP_COLOR}
            opacity={fadedUnless(lit, key === 'mask_e' ? 'ep' : 'wp')}
          />
        )),
      )}
  </>
);

type BackdropProps = {
  gridValues: number[];
  plotWidth: number;
  shown: number | null;
  column: number;
  toY: (value: number) => number;
};

/** Grid lines, the base line and the shown sensor's column. */
const NoiseProfilePlotBackdrop = ({ gridValues, plotWidth, shown, column, toY }: BackdropProps) => (
  <>
    {gridValues.map((value) => (
      <line key={value} x1={0} x2={plotWidth} y1={toY(value)} y2={toY(value)} stroke={GRID} />
    ))}
    <line x1={0} x2={plotWidth} y1={PLOT_TOP + PLOT_H} y2={PLOT_TOP + PLOT_H} stroke="var(--progeo-track)" />
    {shown != null && (
      <rect x={shown * column} y={PLOT_TOP} width={column} height={PLOT_H} fill={SEMANTIC.selectionFill} />
    )}
  </>
);

/** The sensor numbers under the plot - every `every`th one (and the first). */
const NoiseProfilePlotAxis = ({
  sensors,
  every,
  xOf,
}: {
  sensors: number;
  every: number;
  xOf: (index: number) => number;
}) => (
  <>
    {Array.from({ length: sensors }, (_, index) =>
      index === 0 || (index + 1) % every === 0 ? (
        <text key={index} x={xOf(index)} y={SVG_H - 6} textAnchor="middle" fontSize={11} fill={MUTED}>
          {index + 1}
        </text>
      ) : null,
    )}
  </>
);
