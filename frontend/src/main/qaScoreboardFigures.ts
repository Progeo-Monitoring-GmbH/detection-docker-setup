import { plotTheme } from '../styles/plotTheme';
import {
  MEAN_COLOR,
  meanRange,
  OTHER_COLOR,
  cumulativeLine,
  fixStripLayout,
  fixStripRow,
  formatPoints,
  scoreboardStart,
  smoothCurve,
  smoothTotalLine,
  spreadLabels,
  type QaAward,
  type QaUser,
  type Scoreboard,
} from './qaScoreboardData';
import { AXIS as AXIS_LINE, GRID, hoverLabel, INK, MUTED, SURFACE } from '../styles/chartTheme';

/** Up to this many staff lines are named at their end (the legend names all). */
const DIRECT_LABELS = 6;
/** Height of the line plots without the fix strip (QaScoreboard.css
 * .qa-scoreboard-plot) and their margins - the strip comes on top (fixStripLayout). */
export const LINE_HEIGHT = 240;
export const LINE_MARGIN = { t: 10, b: 28 };
const LABEL_GAP = 14;

const AXIS = {
  gridcolor: GRID,
  linecolor: AXIS_LINE,
  zeroline: false,
  tickfont: { color: MUTED, size: 11 },
};
// The crosshair: a hairline at the hovered time.
const SPIKE = {
  showspikes: true,
  spikemode: 'across' as const,
  spikesnap: 'cursor' as const,
  spikethickness: 1,
  spikedash: 'solid',
  spikecolor: AXIS_LINE,
};
const BASE_LAYOUT = {
  autosize: true,
  font: { color: INK, size: 11 },
  plot_bgcolor: SURFACE,
  paper_bgcolor: 'rgba(0,0,0,0)',
  hoverlabel: hoverLabel,
  showlegend: false,
  hoverdistance: 30,
};

const isoTimes = (times: number[]) => times.map((time) => new Date(time).toISOString());

// ---------------------------------------------------------------------------- mean score

/** The mean score of all locations: a smooth line and the days as hover targets (trace 1). */
export const meanFigure = (board: Scoreboard) => {
  const times = board.mean.map((day) =>
    new Date(`${day.day}T12:00:00`).getTime(),
  );
  const scores = board.mean.map((day) => day.score);
  const curve = smoothCurve(times, scores);
  return {
    data: [
      {
        type: 'scatter' as const,
        mode: 'lines' as const,
        x: isoTimes(curve.x),
        y: curve.y,
        line: { color: MEAN_COLOR, width: 2 },
        hoverinfo: 'skip' as const,
      },
      // The days themselves: markers (few days) and the hover targets.
      {
        type: 'scatter' as const,
        mode: 'markers' as const,
        x: isoTimes(times),
        y: scores,
        marker: {
          color: MEAN_COLOR,
          size: board.mean.length > 40 ? 0 : 7,
          line: { color: plotTheme.white, width: 2 },
        },
        hoverinfo: 'none' as const,
      },
    ],
    layout: {
      ...BASE_LAYOUT,
      margin: { l: 8, r: 12, ...LINE_MARGIN },
      hovermode: 'x' as const,
      xaxis: { ...AXIS, ...SPIKE, showgrid: false, type: 'date' as const, automargin: true },
      yaxis: { ...AXIS, range: meanRange(scores), automargin: true },
    },
  };
};

// ---------------------------------------------------------------------------- staff points

type FixStrip = ReturnType<typeof fixStripLayout>;

/** One staff member's two traces: the smooth line and the fixes as ticks in their strip row. */
const userTraces = (
  board: Scoreboard,
  start: string,
  user: QaUser,
  row: number,
  rows: number,
  color: string,
) => {
  const curve = smoothTotalLine(user.awards, start, board.now);
  const fixes = cumulativeLine(user.awards, start, board.now);
  const inner = fixes.awards
    .map((award, index) => ({ award, index }))
    .filter(({ award }) => award);
  const traces = [
    {
      type: 'scatter' as const,
      mode: 'lines' as const,
      x: isoTimes(curve.x),
      y: curve.y,
      line: { color, width: 2 },
      hoverinfo: 'none' as const,
    },
    {
      type: 'scatter' as const,
      mode: 'markers' as const,
      x: inner.map(({ index: fix }) => fixes.x[fix]),
      y: inner.map(() => fixStripRow(row, rows)),
      yaxis: 'y2' as const,
      marker: {
        symbol: 'line-ns' as const,
        color,
        size: 11,
        line: { color, width: 2 },
      },
      hoverinfo: 'none' as const,
    },
  ];
  return { traces, awards: inner.map(({ award }) => award as QaAward) };
};

/**
 * Names at the line ends, moved apart where they would overlap
 * (a thin leader line points to the end they belong to).
 */
const lineEndLabels = (board: Scoreboard, scorers: QaUser[], yMax: number) => {
  const named = [...scorers]
    .sort((a, b) => b.total - a.total)
    .slice(0, DIRECT_LABELS);
  const plotPx = LINE_HEIGHT - LINE_MARGIN.t - LINE_MARGIN.b;
  const ends = named.map((user) => (user.total / yMax) * plotPx);
  const spread = spreadLabels(ends, LABEL_GAP, 6, plotPx - 6);
  const annotations = named.map((user, index) => ({
    x: board.now,
    y: user.total,
    xref: 'x' as const,
    yref: 'y' as const,
    text: user.username,
    showarrow: true,
    arrowhead: 0,
    arrowwidth: 1,
    arrowcolor: AXIS_LINE,
    standoff: 3,
    ax: 14,
    ay: -(spread[index] - ends[index]),
    xanchor: 'left' as const,
    font: { color: INK, size: 11 },
  }));
  const longest = Math.max(0, ...named.map((user) => user.username.length));
  return { annotations, longest };
};

/** The strip's title ("Fixes") left of its rows. */
const stripTitle = (strip: FixStrip, text: string) => ({
  text,
  xref: 'paper' as const,
  yref: 'paper' as const,
  x: 0,
  y: strip.title,
  xanchor: 'left' as const,
  yanchor: 'middle' as const,
  showarrow: false,
  font: { color: MUTED, size: 11 },
});

/** The lines' baseline - the time axis sits under the strip. */
const stripBaseline = (strip: FixStrip) => ({
  type: 'line' as const,
  xref: 'paper' as const,
  yref: 'paper' as const,
  x0: 0,
  x1: 1,
  y0: strip.lines[0],
  y1: strip.lines[0],
  line: { color: plotTheme.warmGray2, width: 1 },
});

/**
 * Each staff member's running points with their fixes in a strip below
 * (marks on the lines covered them). owners[i] is trace i's user,
 * traceAwards[i] the fixes of trace i in marker order (null: a line).
 */
export const pointsFigure = (
  board: Scoreboard,
  scorers: QaUser[],
  colors: Map<number, string>,
  strip: FixStrip,
  fixesTitle: string,
) => {
  const start = scoreboardStart(board);
  const yMax = Math.max(1, ...scorers.map((user) => user.total)) * 1.1;
  const owners: number[] = [];
  const traceAwards: (QaAward[] | null)[] = [];
  const data = scorers.flatMap((user, index) => {
    const color = colors.get(user.id) ?? OTHER_COLOR;
    const { traces, awards } = userTraces(board, start, user, index, scorers.length, color);
    owners.push(user.id, user.id);
    traceAwards.push(null, awards);
    return traces;
  });
  const { annotations, longest } = lineEndLabels(board, scorers, yMax);

  return {
    owners,
    traceAwards,
    data,
    layout: {
      ...BASE_LAYOUT,
      margin: { l: 8, r: Math.min(150, 24 + longest * 6.5), ...LINE_MARGIN },
      hovermode: 'closest' as const,
      annotations: [...annotations, stripTitle(strip, fixesTitle)],
      shapes: [stripBaseline(strip)],
      xaxis: {
        ...AXIS,
        ...SPIKE,
        showgrid: false,
        type: 'date' as const,
        range: [start, board.now],
        anchor: 'y2' as const,
        automargin: true,
      },
      yaxis: {
        ...AXIS,
        range: [0, yMax],
        domain: strip.lines,
        automargin: true,
      },
      yaxis2: {
        domain: strip.strip,
        range: [-0.7, Math.max(scorers.length, 1) - 0.3],
        showgrid: false,
        zeroline: false,
        showticklabels: false,
        fixedrange: true,
      },
    },
  };
};

// ---------------------------------------------------------------------------- pies

type PieSlice = { user: QaUser; value: number };

/** A donut of the staff members' points with the total in its hole. */
export const pieFigure = (
  slices: PieSlice[],
  colors: Map<number, string>,
  total: number,
  pointsLabel: string,
) => ({
  data: [
    {
      type: 'pie' as const,
      labels: slices.map((slice) => slice.user.username),
      values: slices.map((slice) => slice.value),
      sort: false,
      direction: 'clockwise' as const,
      hole: 0.58,
      marker: {
        colors: slices.map(
          (slice) => colors.get(slice.user.id) ?? OTHER_COLOR,
        ),
        line: { color: plotTheme.white, width: 2 },
      },
      textinfo: 'none' as const,
      hovertemplate: `<b>%{value}</b> ${pointsLabel} · %{percent}<br>%{label}<extra></extra>`,
    },
  ],
  layout: {
    ...BASE_LAYOUT,
    margin: { l: 4, r: 4, t: 4, b: 4 },
    annotations: [
      {
        text: `<b>${formatPoints(total)}</b>`,
        showarrow: false,
        font: { size: 18, color: INK },
      },
    ],
  },
});
