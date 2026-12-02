import type { TFunction } from 'i18next';
import { type CompareTooltipData, TOOLTIP_WIDTH } from '../components/device/MeasurementCompareTooltip';
import type { KeyHint } from '../components/ui/KeyHints';
import { paintMask } from './noiseProfiles';
import { SEMANTIC } from '../styles/chartTheme';

export type Masks = { mask_e: number[]; mask_w: number[] };
export type Reference = { ep: number[]; wp: number[] };
type Series = 'ep' | 'wp' | 'both';
export type Drag = { series: Series; index: number; value: number };
export type Focus = { series: Series; index: number };
/** A line of the plot: the masks, or the raw measurement (both its lines). */
export type Line = 'ep' | 'wp' | 'ref';

export const EP_COLOR = SEMANTIC.ep;
export const WP_COLOR = SEMANTIC.wp;

export const PLOT_TOP = 10;
export const PLOT_H = 220;
const AXIS_H = 22;
export const SVG_H = PLOT_TOP + PLOT_H + AXIS_H;
export const GUTTER = 48;
/** Columns never get narrower (then the plot scrolls). */
export const MIN_COLUMN = 4;
/** Points are drawn from this column width on. */
export const POINT_COLUMN = 8;
/** How close (px) the cursor must be to a line to highlight it - as in the measurement plot. */
const HIGHLIGHT_DISTANCE_PX = 12;
/** The tooltip's distance (px) from the plot's corner, and how near the cursor may come before it flips. */
const TOOLTIP_INSET_PX = 8;
const TOOLTIP_FLIP_DISTANCE_PX = 24;

/** The line widths: masks, the raw measurement - a highlighted line is wider by this. */
export const MASK_WIDTH = 2;
export const REFERENCE_WIDTH = 2.5;
const HIGHLIGHT_EXTRA = 2;
const FADED = 0.3;

const KEY: Record<Exclude<Series, 'both'>, keyof Masks> = {
  ep: 'mask_e',
  wp: 'mask_w',
};

const seriesKeys = (series: Series) => (series === 'both' ? (['ep', 'wp'] as const) : [series]);

/** The value axis' top: the largest mask or reference value plus headroom. */
export const scaleOf = (mask_e: number[], mask_w: number[], reference: Reference | null) => {
  const values = [...mask_e, ...mask_w, ...(reference?.ep ?? []), ...(reference?.wp ?? [])];
  return Math.max(10, ...values.filter((value) => Number.isFinite(value))) * 1.2;
};

/** The value axis for `scale`: value -> y and y -> (rounded, non-negative) value. */
export const valueAxis = (scale: number) => ({
  toY: (value: number) => PLOT_TOP + PLOT_H - (Math.min(Math.max(value, 0), scale) / scale) * PLOT_H,
  valueAt: (y: number) => Math.max(0, Math.round(((PLOT_TOP + PLOT_H - y) / PLOT_H) * scale)),
});

/** The line nearest to `y` at sensor `index` - within HIGHLIGHT_DISTANCE_PX. */
export const nearestLine = (
  masks: Masks,
  reference: Reference | null,
  index: number,
  y: number,
  toY: (value: number) => number,
): Line | null => {
  const candidates: [Line, number | undefined][] = [
    ['ep', masks.mask_e[index]],
    ['wp', masks.mask_w[index]],
    ['ref', reference?.ep[index]],
    ['ref', reference?.wp[index]],
  ];
  let best: Line | null = null;
  let distance = HIGHLIGHT_DISTANCE_PX;
  candidates.forEach(([line, value]) => {
    if (value != null && Number.isFinite(value) && Math.abs(toY(value) - y) <= distance) {
      best = line;
      distance = Math.abs(toY(value) - y);
    }
  });
  return best;
};

/** The series a press at `y` grabs: the line nearer to it - Shift: both. */
export const seriesAt = (
  masks: Masks,
  index: number,
  y: number,
  toY: (value: number) => number,
  shift: boolean,
): Series => {
  const ep = masks.mask_e[index] ?? 0;
  const wp = masks.mask_w[index] ?? 0;
  if (shift) {
    return 'both';
  }
  return Math.abs(toY(ep) - y) <= Math.abs(toY(wp) - y) ? 'ep' : 'wp';
};

/** The sensor under the pointer (clamped to the plot) and the pointer's y in the plot. */
export const pointerIn = (rect: DOMRect, clientX: number, clientY: number, sensors: number, column: number) => ({
  index: Math.min(sensors - 1, Math.max(0, Math.floor((clientX - rect.left) / column))),
  y: clientY - rect.top,
});

/** Whether the tooltip flips to the left: the cursor is near its (top right) corner of the visible plot. */
export const tooltipFlips = (box: DOMRect, clientX: number, clientY: number) => {
  const x = clientX - box.left;
  const y = clientY - box.top;
  const right = box.width - TOOLTIP_INSET_PX;
  return x >= right - TOOLTIP_WIDTH - TOOLTIP_FLIP_DISTANCE_PX && y <= PLOT_TOP + 120 + TOOLTIP_FLIP_DISTANCE_PX;
};

/** The tooltip's place: the plot's top right corner, or its top left while flipped. */
export const tooltipCorner = (left: boolean) =>
  left
    ? { top: PLOT_TOP + TOOLTIP_INSET_PX, left: GUTTER + TOOLTIP_INSET_PX }
    : { top: PLOT_TOP + TOOLTIP_INSET_PX, right: TOOLTIP_INSET_PX };

/** The masks with `series` painted from `from` to `to`. */
export const painted = (base: Masks, series: Series, from: number, to: number, fromValue: number, toValue: number) => {
  const next = { ...base };
  seriesKeys(series).forEach((one) => {
    next[KEY[one]] = paintMask(base[KEY[one]], from, to, fromValue, toValue);
  });
  return next;
};

/** The masks with the focused value(s) moved by `by`. */
export const nudged = (masks: Masks, focus: Focus, by: number) => {
  const next = { ...masks };
  seriesKeys(focus.series).forEach((one) => {
    const value = (masks[KEY[one]][focus.index] ?? 0) + by;
    next[KEY[one]] = paintMask(masks[KEY[one]], focus.index, focus.index, value, value);
  });
  return next;
};

/** An SVG path through one value per column. */
export const linePath = (values: number[], xOf: (index: number) => number, toY: (value: number) => number) =>
  values.map((value, index) => `${index ? 'L' : 'M'}${xOf(index).toFixed(1)},${toY(value).toFixed(1)}`).join(' ');

/** The opacity of `line`: faded while another line is lit. */
export const fadedUnless = (lit: Line | null, line: Line) => (lit && lit !== line ? FADED : 1);

/** Stroke width and opacity of `line` - wider when lit, faded while another is. */
export const lineStyleOf = (lit: Line | null, line: Line, width: number) => ({
  strokeWidth: lit === line ? width + HIGHLIGHT_EXTRA : width,
  opacity: fadedUnless(lit, line),
});

/**
 * The tooltip: the sensor's masks and the raw measurement, as in the
 * first measurement plot (fixed corner, the highlighted row bold).
 */
export const plotTooltip = (
  t: TFunction,
  masks: Masks,
  reference: Reference | null,
  hovered: number,
): CompareTooltipData => ({
  title: t('noise_profile_plot_tooltip_title', { sensor: hovered + 1 }),
  subtitle: reference ? t('noise_profile_plot_tooltip_subtitle') : null,
  rows: [
    {
      key: 'ep',
      name: t('noise_profile_mask_ep'),
      value: String(masks.mask_e[hovered] ?? 0),
      color: EP_COLOR,
    },
    {
      key: 'wp',
      name: t('noise_profile_mask_wp'),
      value: String(masks.mask_w[hovered] ?? 0),
      color: WP_COLOR,
    },
    ...(reference
      ? [
          {
            key: 'ref',
            name: `${t('noise_profile_plot_reference')} EP`,
            value: String(reference.ep[hovered] ?? '–'),
            color: EP_COLOR,
          },
          {
            key: 'ref-wp',
            name: `${t('noise_profile_plot_reference')} WP`,
            value: String(reference.wp[hovered] ?? '–'),
            color: WP_COLOR,
          },
        ]
      : []),
  ],
});

export const plotKeyHints = (t: TFunction, extraKeyHints: KeyHint[]): KeyHint[] => [
  { keys: [t('key_drag')], label: t('key_hint_plot_drag') },
  { keys: ['Shift', t('key_drag')], label: t('key_hint_plot_both') },
  { id: 'plot-sensor', keys: ['← / →'], label: t('key_hint_plot_sensor') },
  { id: 'plot-value', keys: ['↑ / ↓'], label: t('key_hint_plot_value') },
  ...extraKeyHints,
];

/** What is useful right now - the usage help's first lines. */
export const plotTips = (t: TFunction, focused: boolean, focus: Focus | null) => {
  if (!focused) {
    return [t('usage_tip_plot_click')];
  }
  if (!focus) {
    return [t('usage_tip_plot_pick')];
  }
  return [
    t('usage_tip_plot_point', {
      sensor: focus.index + 1,
      series: focus.series === 'both' ? 'EP + WP' : focus.series.toUpperCase(),
    }),
  ];
};
