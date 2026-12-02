import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Plot from 'react-plotly.js';
import Plotly from 'plotly.js/dist/plotly';
import { PLOT_CONFIG_NO_MODEBAR } from '../components/ui/PlotResetButton';
import { usePlotlyTouchScroll } from '../components/ui/wheelZoom';
import { fixStripLayout, pointsOnDay, type QaUser, type Scoreboard } from './qaScoreboardData';
import {
  LINE_HEIGHT,
  LINE_MARGIN,
  meanFigure,
  pieFigure,
  pointsFigure,
} from './qaScoreboardFigures';
import {
  MeanReadout,
  PointsReadout,
  ScoreboardLegend,
  type PointsHover,
} from './QaScoreboardChartParts';

type HoverEvent = Readonly<{
  points: readonly { curveNumber: number; pointNumber?: number; x?: unknown }[];
}>;

/** A react-plotly plot whose div the highlight restyles (never through the data props). */
const usePlotDiv = () => {
  const [div, setDiv] = useState<HTMLElement | null>(null);
  // One finger scrolls the page over the chart.
  usePlotlyTouchScroll(div);
  return [div, setDiv] as const;
};

/** Plot props that keep usePlotDiv's div current (also on a re-render: onUpdate). */
const trackPlotDiv = (setDiv: (div: HTMLElement | null) => void) => ({
  onInitialized: (_figure: unknown, graph: HTMLElement) => setDiv(graph),
  onUpdate: (_figure: unknown, graph: HTMLElement) => setDiv(graph),
  onPurge: () => setDiv(null),
});

const restyle = (
  div: HTMLElement | null,
  update: Record<string, unknown[]>,
) => {
  // A purged div has no _fullLayout - Plotly.restyle on it throws.
  if (!div || !(div as unknown as { _fullLayout?: unknown })._fullLayout) {
    return;
  }
  void Plotly.restyle(div as never, update as never);
};

// ---------------------------------------------------------------------------- mean score

const MeanPlot = ({ board, height }: { board: Scoreboard; height: number }) => {
  const { t } = useTranslation();
  const [, setDiv] = usePlotDiv();
  const [hovered, setHovered] = useState<number | null>(null);
  const figure = useMemo(() => meanFigure(board), [board]);

  return (
    <div className="qa-scoreboard-plot-cell">
      <div className="qa-scoreboard-plot-title">{t('qa_mean_line')}</div>
      <div className="qa-scoreboard-plot-wrap">
        <Plot
          className="qa-scoreboard-plot"
          // As high as the points plot beside it (with its fix strip).
          style={{ height }}
          data={figure.data}
          layout={figure.layout}
          config={PLOT_CONFIG_NO_MODEBAR}
          useResizeHandler
          onInitialized={(_figure, graph) => setDiv(graph)}
          onPurge={() => setDiv(null)}
          onHover={(event: HoverEvent) => {
            const point = event.points.find((entry) => entry.curveNumber === 1);
            setHovered(point?.pointNumber ?? null);
          }}
          onUnhover={() => setHovered(null)}
        />
        <MeanReadout day={hovered != null ? board.mean[hovered] : null} />
      </div>
    </div>
  );
};

// ---------------------------------------------------------------------------- staff points

type PointsFigure = ReturnType<typeof pointsFigure>;

/** The hovered line or fix marker - it also highlights its staff member (onActive). */
const usePointsHover = (
  figure: PointsFigure,
  onActive: (userId: number | null) => void,
) => {
  const [hovered, setHovered] = useState<PointsHover | null>(null);

  const onHover = useCallback(
    (event: HoverEvent) => {
      const point = event.points[0];
      const userId = point ? figure.owners[point.curveNumber] : undefined;
      if (userId == null || point.x == null) {
        return;
      }
      // On a fix marker: that fix.
      const award =
        point.pointNumber != null
          ? (figure.traceAwards[point.curveNumber]?.[point.pointNumber] ?? null)
          : null;
      setHovered({ userId, time: new Date(String(point.x)).getTime(), award });
      onActive(userId);
    },
    [figure, onActive],
  );

  const onUnhover = () => {
    setHovered(null);
    onActive(null);
  };

  return { hovered, onHover, onUnhover };
};

const PointsPlot = ({
  board,
  scorers,
  strip,
  colors,
  active,
  onActive,
}: {
  board: Scoreboard;
  scorers: QaUser[];
  strip: ReturnType<typeof fixStripLayout>;
  colors: Map<number, string>;
  active: number | null;
  onActive: (userId: number | null) => void;
}) => {
  const { t } = useTranslation();
  const [div, setDiv] = usePlotDiv();
  const figure = useMemo(
    () => pointsFigure(board, scorers, colors, strip, t('qa_column_fixes')),
    [board, colors, scorers, strip, t],
  );
  const { hovered, onHover, onUnhover } = usePointsHover(figure, onActive);

  // The hovered staff member stands out, the others step back.
  useEffect(() => {
    restyle(div, {
      opacity: figure.owners.map((owner) =>
        active == null || owner === active ? 1 : 0.18,
      ),
      'line.width': figure.owners.map((owner) => (owner === active ? 3 : 2)),
    });
  }, [active, div, figure]);

  return (
    <div className="qa-scoreboard-plot-cell">
      <div className="qa-scoreboard-plot-title">{t('qa_points_title')}</div>
      <div className="qa-scoreboard-plot-wrap">
        <Plot
          className="qa-scoreboard-plot"
          style={{ height: strip.height }}
          data={figure.data}
          layout={figure.layout}
          config={PLOT_CONFIG_NO_MODEBAR}
          useResizeHandler
          // Must not restyle in onUpdate: react-plotly fires it on every restyle.
          {...trackPlotDiv(setDiv)}
          onHover={onHover}
          onUnhover={onUnhover}
        />
        <PointsReadout hovered={hovered} scorers={scorers} colors={colors} />
      </div>
    </div>
  );
};

// ---------------------------------------------------------------------------- pies

/** The staff members with points in `values` (same order as scorers) as donut slices. */
const usePieFigure = (
  scorers: QaUser[],
  values: number[],
  colors: Map<number, string>,
) => {
  const { t } = useTranslation();
  const slices = useMemo(
    () =>
      scorers
        .map((user, index) => ({ user, value: values[index] }))
        .filter((slice) => slice.value > 0),
    [scorers, values],
  );
  const total = slices.reduce((sum, slice) => sum + slice.value, 0);

  const figure = useMemo(
    () => pieFigure(slices, colors, total, t('qa_axis_points')),
    [colors, slices, t, total],
  );
  return { slices, figure };
};

const PointsPie = ({
  title,
  scorers,
  values,
  colors,
  active,
  onActive,
  empty,
  testId,
}: {
  title: string;
  scorers: QaUser[];
  values: number[];
  colors: Map<number, string>;
  active: number | null;
  onActive: (userId: number | null) => void;
  empty: string;
  testId: string;
}) => {
  const [div, setDiv] = usePlotDiv();
  const { slices, figure } = usePieFigure(scorers, values, colors);

  useEffect(() => {
    restyle(div, {
      pull: [slices.map((slice) => (slice.user.id === active ? 0.06 : 0))],
    });
  }, [active, div, slices]);

  return (
    <div className="qa-scoreboard-pie-cell" data-testid={testId}>
      <div className="qa-scoreboard-plot-title">{title}</div>
      {slices.length === 0 ? (
        <div className="qa-scoreboard-pie-empty">{empty}</div>
      ) : (
        <Plot
          className="qa-scoreboard-pie"
          data={figure.data}
          layout={figure.layout}
          config={PLOT_CONFIG_NO_MODEBAR}
          useResizeHandler
          {...trackPlotDiv(setDiv)}
          onHover={(event: HoverEvent) => {
            const index = event.points[0]?.pointNumber;
            onActive(index != null ? (slices[index]?.user.id ?? null) : null);
          }}
          onUnhover={() => onActive(null)}
        />
      )}
    </div>
  );
};

// ---------------------------------------------------------------------------- the chart

/** The staff members with points, their points of today and of all time, and the fix strip. */
const useScorers = (board: Scoreboard) => {
  const scorers = useMemo(
    () => board.users.filter((user) => user.count > 0),
    [board],
  );
  const today = useMemo(
    () => scorers.map((user) => pointsOnDay(user, board.now)),
    [board, scorers],
  );
  const overall = useMemo(() => scorers.map((user) => user.total), [scorers]);
  // The points plot's fix strip - the mean plot beside it as high.
  const strip = useMemo(
    () => fixStripLayout(scorers.length, LINE_HEIGHT, LINE_MARGIN),
    [scorers.length],
  );
  return { scorers, today, overall, strip };
};

/**
 * The scoreboard's charts (QaScoreboard - loaded with it on demand, Plotly
 * is big): the mean score of all locations and each staff member's running
 * points side by side, the shared legend, and the points of today and of
 * all time as donuts. Hovering a line, a legend entry or a slice
 * highlights that staff member everywhere.
 */
const QaScoreboardChart = ({
  board,
  colors,
}: {
  board: Scoreboard;
  colors: Map<number, string>;
}) => {
  const { t } = useTranslation();
  // The highlighted staff member (React skips the render when it stays the same).
  const [active, onActive] = useState<number | null>(null);
  const { scorers, today, overall, strip } = useScorers(board);
  const highlight = { colors, active, onActive };

  return (
    <div className="qa-scoreboard-charts" data-testid="qa-scoreboard-charts">
      <div className="qa-scoreboard-row">
        <MeanPlot board={board} height={strip.height} />
        <PointsPlot board={board} scorers={scorers} strip={strip} {...highlight} />
      </div>
      {scorers.length > 0 && (
        <>
          <ScoreboardLegend scorers={scorers} {...highlight} />
          <div className="qa-scoreboard-row qa-scoreboard-row--pies">
            <PointsPie
              title={t('qa_pie_today')}
              scorers={scorers}
              values={today}
              {...highlight}
              empty={t('qa_pie_today_empty')}
              testId="qa-pie-today"
            />
            <PointsPie
              title={t('qa_pie_overall')}
              scorers={scorers}
              values={overall}
              {...highlight}
              empty={t('qa_scoreboard_empty')}
              testId="qa-pie-overall"
            />
          </div>
        </>
      )}
    </div>
  );
};

export default QaScoreboardChart;
