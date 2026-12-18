import { formatDate } from '../../main/dateFormat';
import { LABEL_CHAR_WIDTH } from './timeTicks';
import { trendTimeAxis } from './trendTimeAxis';

type ThresholdTrendPoint = {
  id: number | string;
  triggered_at: string | null;
  value: number | null;
};

export type ThresholdTrendSeries = {
  id: string;
  label: string;
  /** The value this series' own readings are relative to (e.g. a measure
   * point's threshold override, or the object's default). Readings are
   * plotted as a multiple of this, not as absolute values, so several
   * sensors with different thresholds stay comparable on one shared scale. */
  threshold: number | null;
  points: ThresholdTrendPoint[];
  /** Line colour - default: TREND_COLORS in series order. */
  color?: string;
  /** Drawn (highlighted) but not listed in the legend - e.g. a sensor
   * hovered in a table that isn't plotted yet. */
  preview?: boolean;
};

/** A vertical line at `time` (epoch ms) - e.g. a changed threshold or pull
 * resistance (main/settingChanges.ts); `label` shows on hover. */
export type TrendMarker = { key: string; time: number; label: string };

// Series hues deliberately avoid red/orange/green: those already mean
// "over / under threshold" in the background bands and the orange threshold
// line. The first five validated for colour-vision deficiency (dataviz
// palette check: worst adjacent CVD dE 20.4, normal-vision >= 15); beyond
// the pool the hues repeat - always solid lines, never dashed.
export const TREND_COLORS = [
  '#2a78d6',
  '#eda100',
  '#1a9bb5',
  '#4a3aa7',
  '#e87ba4',
  '#8d6e63',
  '#0b3659',
  '#b07cc6',
  '#6d8a96',
  '#c9a227',
];

// Compact plot area - a short, wide strip instead of a mostly-empty square.
// Below it two rows of time labels: times of day, then the days.
export const VB_W = 1000;
export const VB_H = 186;
export const X0 = 40;
export const X1 = 990;
export const Y0 = 10;
export const Y1 = 148;

// How many resolvable x-axis slots the plot area is treated as having -
// points falling into the same slot are merged (mean time + mean ratio)
// instead of drawn as separate, overlapping dots. Ties the merge threshold
// to the chart's own width rather than a fixed time window, so it adapts to
// whatever range (hours or months) is currently plotted.
const TARGET_SLOTS = 90;

// The axis labels are 9 viewBox units high; timeTicks measures 11 px ones.
export const AXIS_FONT = 11;
const AXIS_CHAR_WIDTH = (LABEL_CHAR_WIDTH * AXIS_FONT) / 11;

type RawPoint = { id: number | string; time: number; ratio: number };
type DisplayPoint = { key: string; time: number; ratio: number; count: number };

export type HoverInfo = {
  x: number;
  y: number;
  id: string;
  label: string;
  color: string;
  time: number;
  ratio: number;
  count: number;
};

// The year only once the plotted span crosses a year (long ranges).
export const formatTime = (time: number, withYear = false) =>
  formatDate(time, withYear ? 'dateTime' : 'dayMonthTime');

/** "1.00x" - "1,00x" in German: the locale's decimal separator; >= 10 without decimals. */
export const formatRatio = (ratio: number, locale?: string) => {
  const digits = ratio < 10 ? 2 : 0;
  try {
    return `${ratio.toLocaleString(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits, useGrouping: false })}x`;
  } catch {
    return `${ratio.toFixed(digits)}x`;
  }
};

/** Every reading its own point - the chart without smoothing. */
const unmergedPoints = (points: RawPoint[]): DisplayPoint[] =>
  [...points]
    .sort((a, b) => a.time - b.time)
    .map((point) => ({ key: `p${point.id}`, time: point.time, ratio: point.ratio, count: 1 }));

/** Sorted points closer together than `minGapTime` get merged into one mean
 * point, so a burst of near-simultaneous readings shows as a single dot
 * instead of a dense, unreadable cluster. */
const clusterPoints = (points: RawPoint[], minGapTime: number): DisplayPoint[] => {
  const sorted = [...points].sort((a, b) => a.time - b.time);
  const result: DisplayPoint[] = [];
  let bucket: RawPoint[] = [];

  const flushBucket = () => {
    if (bucket.length === 0) {
      return;
    }
    const meanTime = bucket.reduce((sum, point) => sum + point.time, 0) / bucket.length;
    const meanRatio = bucket.reduce((sum, point) => sum + point.ratio, 0) / bucket.length;
    result.push({ key: `c${bucket[0].id}`, time: meanTime, ratio: meanRatio, count: bucket.length });
    bucket = [];
  };

  sorted.forEach((point) => {
    if (bucket.length > 0 && point.time - bucket[0].time > minGapTime) {
      flushBucket();
    }
    bucket.push(point);
  });
  flushBucket();

  return result;
};

/** Each series' readings as a multiple of its own threshold; series without readings are dropped. */
export const toRatioSeries = (series: ThresholdTrendSeries[]) =>
  series
    .map((entry, index) => {
      const threshold = entry.threshold && entry.threshold > 0 ? entry.threshold : 1;
      return {
        id: entry.id,
        label: entry.label,
        preview: Boolean(entry.preview),
        color: entry.color ?? TREND_COLORS[index % TREND_COLORS.length],
        points: entry.points
          .filter((point) => point.triggered_at && point.value != null)
          .map((point) => ({
            id: point.id,
            time: new Date(point.triggered_at as string).getTime(),
            ratio: Number(point.value) / threshold,
          })),
      };
    })
    .filter((entry) => entry.points.length > 0);

type RatioSeries = ReturnType<typeof toRatioSeries>[number];

/** The time and ratio range of all series and their mapping to viewBox coordinates. */
const trendScale = (ratioSeries: RatioSeries[]) => {
  const allTimes = ratioSeries.flatMap((entry) => entry.points.map((point) => point.time));
  const allRatios = ratioSeries.flatMap((entry) => entry.points.map((point) => point.ratio));
  const minTime = Math.min(...allTimes);
  const maxTime = Math.max(...allTimes);
  const maxRatio = Math.max(...allRatios, 1) * 1.15;
  return {
    minTime,
    maxTime,
    maxRatio,
    withYear: new Date(minTime).getFullYear() !== new Date(maxTime).getFullYear(),
    toX: (time: number) =>
      maxTime === minTime ? (X0 + X1) / 2 : X0 + ((time - minTime) / (maxTime - minTime)) * (X1 - X0),
    toY: (ratio: number) => Y1 - (ratio / maxRatio) * (Y1 - Y0),
  };
};

export type TrendScale = ReturnType<typeof trendScale>;

/** The plotted series: the highlighted one last (drawn on top), with their merged or raw points. */
const toDisplaySeries = (
  ratioSeries: RatioSeries[],
  hiddenSeries: Set<string>,
  highlight: string | null,
  smooth: boolean,
  { minTime, maxTime }: TrendScale,
) => {
  const minGapTime = (maxTime - minTime) / TARGET_SLOTS;
  return ratioSeries
    .filter((entry) => !hiddenSeries.has(entry.id))
    .sort((a, b) => Number(a.id === highlight) - Number(b.id === highlight))
    .map((entry) => ({
      ...entry,
      display: smooth ? clusterPoints(entry.points, minGapTime) : unmergedPoints(entry.points),
    }));
};

export type DisplaySeries = ReturnType<typeof toDisplaySeries>[number];

/** What the plot draws: the highlighted series, the scale, the plotted series and the time axis. */
export const trendView = (
  ratioSeries: RatioSeries[],
  { hiddenSeries, highlightedId, smooth, locale }: {
    hiddenSeries: Set<string>;
    highlightedId: string | null;
    smooth: boolean;
    locale?: string;
  },
) => {
  // A highlighted series fades the others - only while it is plotted.
  const highlight =
    highlightedId != null && ratioSeries.some((entry) => entry.id === highlightedId && !hiddenSeries.has(entry.id))
      ? highlightedId
      : null;
  const scale = trendScale(ratioSeries);
  return {
    highlight,
    scale,
    // The highlighted line last, so it is drawn on top.
    displaySeries: toDisplaySeries(ratioSeries, hiddenSeries, highlight, smooth, scale),
    axis: trendTimeAxis(scale.minTime, scale.maxTime, { x0: X0, x1: X1, locale, charWidth: AXIS_CHAR_WIDTH }),
  };
};

/** The point nearest the viewBox position on screen - series measured at the same times differ only in height. */
export const nearestPoint = (
  displaySeries: DisplaySeries[],
  vbx: number,
  vby: number,
  { toX, toY }: TrendScale,
): HoverInfo | null => {
  let best: HoverInfo | null = null;
  let bestDistance = Infinity;
  displaySeries.forEach((entry) => {
    entry.display.forEach((point) => {
      const distance = Math.hypot(toX(point.time) - vbx, toY(point.ratio) - vby);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = {
          x: toX(point.time),
          y: toY(point.ratio),
          id: entry.id,
          label: entry.label,
          color: entry.color,
          time: point.time,
          ratio: point.ratio,
          count: point.count,
        };
      }
    });
  });
  return best;
};
