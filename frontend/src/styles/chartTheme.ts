/**
 * The one chart theme of the portal: colours, the calm Plotly frame and the
 * fixed colours of things that mean something (threshold, alarm, EP/WP ...).
 * Plotly charts start from baseLayout(); hand-drawn SVG/canvas plots use the
 * same tokens, so every plot reads the same.
 *
 * Colours checked with the dataviz palette validator (light surface):
 * SERIES + ACCENT pass every categorical check - SERIES is a lighter step of
 * the brand blue (#094b81 is darker than the series lightness band). STATUS
 * is the fixed status palette (good / warning / serious / critical): never a
 * series colour, always shown with its label and icon. SEQUENTIAL is one
 * hue, light -> dark.
 */
import type { Config } from 'plotly.js';

export const SERIES = '#1f62a3';
export const ACCENT = '#eb633b';
/**
 * Categories (pie slices) in their fixed order - never cycled: what comes
 * after the last one is folded into "Other" (OTHER). Validated as a set; three
 * are below 3:1 on the panel, so every slice carries its label.
 */
export const CATEGORICAL = [SERIES, ACCENT, '#1baf7a', '#eda100', '#e87ba4'] as const;
export const OTHER = '#a8a7a1';
/**
 * Corrupt data (measure events, class "corrupt"): a violet, the slot after
 * CATEGORICAL. Validated with the palette validator as CATEGORICAL + this one
 * (light surface): lightness band, chroma, adjacent CVD (worst ΔE 8.5) and
 * normal-vision checks pass; across all pairs it adds no pair worse than the
 * five have among themselves (contrast below 3:1 like three of them - every
 * slice carries its label).
 */
export const DATA_FAULT = '#8a5cc7';

/** Text: titles and values (INK), ticks, axis titles and hints (MUTED). */
export const INK = '#3f3f3c';
export const MUTED = '#6b6a64';
/** Hairline grid (horizontal only) and the axis line. */
export const GRID = '#e1e0d9';
export const AXIS = '#c3c2b7';
/** Lines in the background while another one is highlighted. */
export const FADED = '#cfccc6';
export const SURFACE = '#ffffff';

/**
 * What a colour means is fixed across all plots. Orange is only ever the
 * threshold, red only ever an alarm; a user's selection is brand blue.
 * Lines carry their dash so they stay apart without colour as well.
 */
export const SEMANTIC = {
  /** Alarm threshold: dotted orange line / area. */
  threshold: '#eb633b',
  thresholdFill: 'rgba(235, 99, 59, 0.10)',
  /** An alarm (its time span, an over-threshold reading). */
  alarm: '#dc2626',
  alarmFill: 'rgba(220, 38, 38, 0.18)',
  alarmEdge: 'rgba(220, 38, 38, 0.6)',
  /** Below the threshold (ok). */
  ok: '#2ca02c',
  okFill: 'rgba(44, 160, 44, 0.13)',
  /** The reference time a click sets: dashed neutral line. */
  reference: INK,
  /** The frame slider's time (the shown frame): solid brand blue. */
  frame: '#094b81',
  /** A range the user selects (drag with "s"). */
  selection: '#094b81',
  selectionFill: 'rgba(9, 75, 129, 0.10)',
  /** An event's span (measure events): lighter still - the data below stays readable. */
  eventSpanFill: 'rgba(9, 75, 129, 0.05)',
  /** No fill: a shape drawn as an outline only. */
  noFill: 'rgba(0, 0, 0, 0)',
  /** EP and WP: the same two colours in every plot. */
  ep: SERIES,
  wp: '#1baf7a',
  /** Rain events: light blue band over the plot's height. */
  rain: '#42a5f5',
  rainFill: 'rgba(66, 165, 245, 0.16)',
  /** A device sent nothing (offline) / a background period. */
  offlineFill: 'rgba(108, 117, 125, 0.22)',
  periodFill: 'rgba(0, 0, 0, 0.06)',
  /** Change against the reference: increase / decrease. */
  gain: '#3f7a1c',
  loss: '#c44d26',
  /** Mean or other summary lines over all series. */
  summary: '#9e9696',
  /** A setting the plots read against changed (the location's threshold,
   * a device's pull resistance): dash-dotted violet line at its time. */
  settingChange: '#7b3fa0',
} as const;

/** Line widths and dashes of the semantic lines (Plotly dash names). */
export const SEMANTIC_LINE = {
  threshold: { color: SEMANTIC.threshold, width: 1.5, dash: 'dot' as const },
  reference: { color: SEMANTIC.reference, width: 1.5, dash: 'dash' as const },
  frame: { color: SEMANTIC.frame, width: 1.5, dash: 'solid' as const },
  selection: { color: SEMANTIC.selection, width: 1.5, dash: 'dash' as const },
  settingChange: { color: SEMANTIC.settingChange, width: 1.5, dash: 'dashdot' as const },
};

/** Series lines are 2 px. */
export const LINE_WIDTH = 2;

export const STATUS_COLORS = {
  active: '#0ca30c',
  stale: '#fab219',
  no_measurements: '#ec835a',
  no_devices: '#d03b3b',
  error: '#8a8984',
} as const;

export const SEQUENTIAL: Array<[number, string]> = [
  [0, '#f3f6fa'],
  [0.25, '#cfdff0'],
  [0.5, '#8fb5dc'],
  [0.75, '#4a84c0'],
  [1, '#0b3659'],
];

/**
 * The heat scale (heatmap, its colour bar, alarm markers) by a reading's
 * ratio to the alarm threshold: green while calm, yellow from 0.8x, red at
 * the threshold (1x), violet from 2x - in between the colours blend.
 *
 * The heatmap gauges it on the real readings: its top is the period's
 * highest one, at least the threshold (heatTopRatio) - a range that doesn't
 * occur (no 2x: no violet) isn't shown, neither on the plan nor on the bar.
 * The "Potenzierungsfaktor" (heatColorTable's exponent) pushes everything
 * but the peaks back to green.
 */
export const HEAT_YELLOW_RATIO = 0.8;
export const HEAT_VIOLET_RATIO = 2;
const HEAT_RATIO_STOPS: Array<[number, string]> = [
  [0, '#78be4b'], // calm: green
  [HEAT_YELLOW_RATIO, '#fbbc15'], // close to the threshold: yellow
  [1, '#d93025'], // the alarm threshold: red
  [HEAT_VIOLET_RATIO, '#8e3fb5'], // twice the threshold: violet
];

/** The heat's opacity over the plan - the same for every heat (the
 * monitored area is green, not transparent): the plan still shows through. */
export const HEAT_MAX_OPACITY = 0.6;

const clamp01 = (value: number) => Math.min(Math.max(Number.isFinite(value) ? value : 0, 0), 1);
const smoothstep = (from: number, to: number, value: number) => {
  const t = clamp01((value - from) / (to - from));
  return t * t * (3 - 2 * t);
};

/** Field mode (readings that don't add up, e.g. humidity): low readings fade
 * out - from 5 % to 30 % of the scale - a low reading is no field. */
export const heatOpacity = (heat: number) => HEAT_MAX_OPACITY * smoothstep(0.05, 0.3, heat);

/** The "Potenzierungsfaktor": the colour of a position (0..1) of the scale
 * is taken at position^exponent - 1 changes nothing, a larger one keeps only
 * the peaks out of the green. */
export const HEAT_EXPONENT_MIN = 1;
export const HEAT_EXPONENT_MAX = 10;
export const heatExponentPosition = (position: number, exponent = 1) =>
  clamp01(position) ** Math.max(exponent, HEAT_EXPONENT_MIN);

const hexRgb = (hex: string): [number, number, number] => {
  const value = Number.parseInt(hex.replace('#', ''), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
};
const HEAT_RGB = HEAT_RATIO_STOPS.map(([ratio, hex]) => [ratio, ...hexRgb(hex)] as const);

/** RGB (0..255, rounded) of a reading by its ratio to the alarm threshold -
 * blended between the stops, violet above 2x. */
export const heatRatioRgb = (ratio: number): [number, number, number] => {
  const at = Math.min(Math.max(Number.isFinite(ratio) ? ratio : 0, 0), HEAT_VIOLET_RATIO);
  const upper = Math.max(1, HEAT_RGB.findIndex(([stop]) => stop >= at));
  const [fromAt, fr, fg, fb] = HEAT_RGB[upper - 1];
  const [toAt, tr, tg, tb] = HEAT_RGB[upper];
  const t = toAt === fromAt ? 0 : (at - fromAt) / (toAt - fromAt);
  return [Math.round(fr + (tr - fr) * t), Math.round(fg + (tg - fg) * t), Math.round(fb + (tb - fb) * t)];
};

/** RGB at a position (0..1) of a scale without a threshold (relative,
 * field): green at its bottom, yellow at 80 %, red at its top - as if the
 * top were the threshold (no violet). */
export const heatRgb = (position: number): [number, number, number] => heatRatioRgb(clamp01(position));

/** The light (calm) and the strongest end of the scale. */
export const HEAT_STOPS: Array<[number, string]> = HEAT_RATIO_STOPS;

export const plotConfig: Partial<Config> = { responsive: true, displaylogo: false, displayModeBar: false };

/** Every axis: muted ticks, hairline axis line, no zero line. */
const axisStyle = {
  gridcolor: GRID,
  linecolor: AXIS,
  zeroline: false,
  automargin: true,
  tickfont: { color: MUTED, size: 11 },
  title: { font: { color: MUTED, size: 12 } },
};

/** The x axis: no vertical grid lines - the horizontal ones carry the values. */
export const xAxisStyle = { ...axisStyle, showgrid: false, ticks: 'outside' as const, tickcolor: AXIS, ticklen: 4 };

/** The y axis: hairline horizontal grid. */
export const yAxisStyle = { ...axisStyle, showgrid: true };

/** A white tooltip with a hairline border and the chart's text colour. */
export const hoverLabel = { bgcolor: SURFACE, bordercolor: AXIS, font: { color: INK, size: 12 }, align: 'left' as const };

/** The vertical guide through the hovered point (x axis spikes). */
export const xSpikes = {
  showspikes: true,
  spikemode: 'across' as const,
  spikesnap: 'data' as const,
  spikedash: 'dot',
  spikecolor: AXIS,
  spikethickness: 1,
};

/** Merges an axis override into a base axis style, title fonts included. */
const mergedAxis = (base: Record<string, unknown>, override: unknown) => {
  const extra = (override as Record<string, unknown> | undefined) ?? {};
  const title = extra.title;
  return {
    ...base,
    ...extra,
    ...(title && typeof title === 'object'
      ? { title: { ...(base.title as object), ...(title as object) } }
      : typeof title === 'string'
        ? { title: { ...(base.title as object), text: title } }
        : {}),
  };
};

/**
 * The layout every chart starts from: transparent paper, white plot area,
 * horizontal hairline grid, muted ticks, no legend (a single series needs
 * none - pass `showlegend` with more), white tooltips. Further axes
 * (xaxis2, yaxis3 ...) passed in overrides get the axis style as well.
 * Plotly's typings lag behind (barcornerradius), hence the loose record.
 */
export const baseLayout = (height?: number, overrides: Record<string, unknown> = {}): Record<string, unknown> => {
  const axes = Object.fromEntries(
    Object.entries(overrides)
      .filter(([key]) => /^[xy]axis\d*$/.test(key))
      .map(([key, value]) => [key, mergedAxis(key.startsWith('x') ? xAxisStyle : yAxisStyle, value)]),
  );
  return {
    ...(height != null ? { height } : {}),
    margin: { l: 8, r: 12, t: 8, b: 8 },
    paper_bgcolor: 'transparent',
    plot_bgcolor: SURFACE,
    font: { size: 12, color: INK },
    showlegend: false,
    bargap: 0.25,
    barcornerradius: 4,
    hoverlabel: hoverLabel,
    ...overrides,
    xaxis: mergedAxis(xAxisStyle, overrides.xaxis),
    yaxis: mergedAxis(yAxisStyle, overrides.yaxis),
    ...Object.fromEntries(Object.entries(axes).filter(([key]) => key !== 'xaxis' && key !== 'yaxis')),
  };
};
