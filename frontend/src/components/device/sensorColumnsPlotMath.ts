/**
 * The arithmetic of the measurements' first plot (SensorColumnsPlot): its
 * y range and ticks, the values of a column, the dividers between devices
 * and the tooltip of a hovered column.
 */
import type { TFunction } from 'i18next';
import { formatNumber } from '../../main/numberFormat';
import { plotTheme } from '../../styles/plotTheme';
import { AXIS, GRID, INK, MUTED, SEMANTIC } from '../../styles/chartTheme';
import type { CompareTooltipData } from './MeasurementCompareTooltip';
import type { CurrentSeries, SensorSpread } from './sensorColumns';
import type { SensorNaming } from './sensorNaming';
import { THRESHOLD_AREA_FILL } from './sensorThresholdArea';

export const PLOT_TOP = 10;
export const PLOT_H = 260;
const AXIS_H = 24;
export const SVG_H = PLOT_TOP + PLOT_H + AXIS_H;
export const GUTTER = 58;

/** The chart theme's colours: EP/WP fixed, the spread neutral (red means
 * alarm, orange threshold). */
export const COLORS = {
  ep: SEMANTIC.ep,
  wp: SEMANTIC.wp,
  sum: plotTheme.contrastViolet,
  whisker: 'rgba(63, 63, 60, 0.55)',
  sigma: 'rgba(63, 63, 60, 0.22)',
  mean: INK,
  threshold: THRESHOLD_AREA_FILL,
  filter: SEMANTIC.periodFill,
  filterLine: MUTED,
  grid: GRID,
  baseline: AXIS,
  muted: MUTED,
  hover: SEMANTIC.selectionFill,
  /** Pointed out from outside (a hovered measure event's sensors) - as on the heatmap. */
  pointedOut: plotTheme.brandOrange,
};

/** What a legend entry switches. */
export type Part = 'minmax' | 'sigma' | 'mean' | CurrentSeries | 'masks';

/** The slider's measurement per sensor. */
export type Current = { ep: number[]; wp: number[] };

export const format = (value: number | null | undefined) => formatNumber(value, 2);

/** The parts with `part` switched. */
export const toggledPart = (parts: ReadonlySet<Part>, part: Part): ReadonlySet<Part> => {
  const next = new Set(parts);
  if (!next.delete(part)) {
    next.add(part);
  }
  return next;
};

/** The y range: the locked one (over all measurements of the period - with
 * WP + EP shown the one including it), else from the shown values with some
 * room, from 0 unless something is negative. */
export const yDomain = ({
  withSum,
  yRange,
  yRangeWithSum,
  spread,
  current,
}: {
  withSum: boolean;
  yRange: [number, number] | null;
  yRangeWithSum: [number, number] | null;
  spread: SensorSpread;
  current: Current | null;
}): [number, number] => {
  const locked = withSum ? (yRangeWithSum ?? yRange) : yRange;
  if (locked) {
    return locked;
  }
  const values = [0, ...spread.min, ...spread.max, ...(current ? [...current.ep, ...current.wp] : [])];
  const lo = Math.min(...values);
  const hi = Math.max(...values, 1);
  const pad = (hi - lo) * 0.05;
  return [lo < 0 ? lo - pad : 0, hi + pad];
};

/** The decimals of the tick labels: as many as the tick step needs (ratios are small numbers). */
export const tickDigitsOf = (ticks: number[]) => {
  const tickStep = ticks.length > 1 ? ticks[1] - ticks[0] : 1;
  return [0, 1, 2, 3].find((digits) => Math.abs(tickStep * 10 ** digits - Math.round(tickStep * 10 ** digits)) < 1e-6) ?? 3;
};

/** The decimals of the grip's level, by the snap step. */
export const levelDigitsOf = (step: number) => {
  if (step < 0.1) {
    return 2;
  }
  return step < 1 ? 1 : 0;
};

/** A sensor's EP, WP or WP + EP of the slider's measurement - null without one. */
export const currentValue = (current: Current | null, key: CurrentSeries, sensor: number) => {
  const ep = current?.ep[sensor];
  const wp = current?.wp[sensor];
  if (ep == null || wp == null) {
    return null;
  }
  const values: Record<CurrentSeries, number> = { ep, wp, sum: ep + wp };
  return values[key];
};

/** Several devices: a divider where each one's shown columns start. */
export const dividersOf = (naming: SensorNaming | null, shown: number[], column: number) =>
  (naming?.groups ?? []).flatMap((group) => {
    const index = shown.findIndex((sensor) => sensor >= group.start);
    return index < 0 ? [] : [{ ...group, x: index * column }];
  });

/** The tooltip rows of the spread: mean (and sigma), the middle 50 % and min - max. */
const spreadRows = (spread: SensorSpread, sensor: number, t: TFunction) => [
  {
    key: 'mean',
    name: t('measurement_compare_mean_label'),
    color: COLORS.mean,
    value: `${format(spread.mean[sensor])} (${t('measurement_compare_sigma_label')} ${format(spread.sigma[sensor])})`,
  },
  {
    key: 'sigma',
    name: t('measurement_compare_deviation_label'),
    color: COLORS.sigma,
    band: true,
    value: `${format(spread.lower[sensor])} – ${format(spread.upper[sensor])}`,
  },
  {
    key: 'minmax',
    name: t('measurement_compare_min_max_label'),
    color: COLORS.whisker,
    band: true,
    value: `${format(spread.min[sensor])} – ${format(spread.max[sensor])}`,
  },
];

/** The tooltip of a hovered column: the bars shown, the spread, the masks
 * and the sensor's threshold. */
export const columnTooltip = ({
  sensor,
  bars,
  withSpread,
  spread,
  current,
  masks,
  threshold,
  label,
  naming,
  t,
}: {
  sensor: number;
  bars: readonly CurrentSeries[];
  withSpread: boolean;
  spread: SensorSpread;
  current: Current | null;
  /** The masks shown - null when not. */
  masks: Current | null;
  threshold: number | null;
  label: string | null;
  naming: SensorNaming | null;
  t: TFunction;
}): CompareTooltipData => {
  const rows = [
    ...bars.map((key) => ({
      key,
      name: key === 'sum' ? 'WP + EP' : key.toUpperCase(),
      color: COLORS[key],
      value: format(currentValue(current, key, sensor)),
    })),
    ...(withSpread ? spreadRows(spread, sensor, t) : []),
    ...(masks
      ? [
          { key: 'mask-ep', name: t('noise_profile_mask_ep'), color: COLORS.ep, value: format(masks.ep[sensor]) },
          { key: 'mask-wp', name: t('noise_profile_mask_wp'), color: COLORS.wp, value: format(masks.wp[sensor]) },
        ]
      : []),
    ...(threshold != null
      ? [{ key: 'threshold', name: t('measurement_compare_threshold_label'), color: COLORS.threshold, band: true, value: `±${format(threshold)}` }]
      : []),
  ];
  return {
    title: naming ? naming.name(sensor) : `${t('measurement_compare_pair_label')} ${sensor + 1}`,
    subtitle: label,
    rows,
  };
};
