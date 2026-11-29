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
} as const;

/** Line widths and dashes of the semantic lines (Plotly dash names). */
export const SEMANTIC_LINE = {
  threshold: { color: SEMANTIC.threshold, width: 1.5, dash: 'dot' as const },
  reference: { color: SEMANTIC.reference, width: 1.5, dash: 'dash' as const },
  frame: { color: SEMANTIC.frame, width: 1.5, dash: 'solid' as const },
  selection: { color: SEMANTIC.selection, width: 1.5, dash: 'dash' as const },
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
 * The heat scale (heatmap, its colour bar, alarm markers): one hue, light to
 * dark brand orange - its lightness only ever falls, so a stronger reading
 * always looks stronger (validated as an ordinal ramp). 1 = the alarm
 * threshold (or the top of the shown range).
 */
export const HEAT_STOPS: Array<[number, string]> = [
  [0, '#f29a74'],
  [0.25, '#eb633b'],
  [0.5, '#c2461f'],
  [0.75, '#8a2c10'],
  [1, '#55190a'],
];

/**
 * Emphasis ("Zuspitzung"): low heat is damped so the hot spots stand out.
 * The opacity rises from 0 at HEAT_FADE_FROM to full at HEAT_FADE_TO - below
 * that the plan shows through. On the default scale 1 = 3x the threshold,
 * so the threshold sits at 1/3: readings from about 90 % of it are fully
 * opaque, half of it is half transparent. The colour moves along the scale
 * with heat^HEAT_GAMMA - the threshold lands on the brand orange.
 */
const HEAT_GAMMA = 1.2;
const HEAT_FADE_FROM = 0.05;
const HEAT_FADE_TO = 0.3;

const clamp01 = (value: number) => Math.min(Math.max(Number.isFinite(value) ? value : 0, 0), 1);

/** Opacity (0..1) of a heat (0..1): smooth fade-in between HEAT_FADE_FROM and HEAT_FADE_TO. */
export const heatOpacity = (heat: number) => {
  const t = clamp01((heat - HEAT_FADE_FROM) / (HEAT_FADE_TO - HEAT_FADE_FROM));
  return t * t * (3 - 2 * t);
};

const hexRgb = (hex: string): [number, number, number] => {
  const value = Number.parseInt(hex.replace('#', ''), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
};
const HEAT_RGB = HEAT_STOPS.map(([at, hex]) => [at, ...hexRgb(hex)] as const);

/** RGB (0..255, rounded) of a heat (0..1, clamped) - emphasis included. */
export const heatRgb = (heat: number): [number, number, number] => {
  const position = clamp01(heat) ** HEAT_GAMMA;
  const upper = Math.max(1, HEAT_RGB.findIndex(([at]) => at >= position));
  const [fromAt, fr, fg, fb] = HEAT_RGB[upper - 1];
  const [toAt, tr, tg, tb] = HEAT_RGB[upper];
  const t = toAt === fromAt ? 0 : (position - fromAt) / (toAt - fromAt);
  return [Math.round(fr + (tr - fr) * t), Math.round(fg + (tg - fg) * t), Math.round(fb + (tb - fb) * t)];
};

export const plotConfig: Partial<Config> = { responsive: true, displaylogo: false, displayModeBar: false };

/** Every axis: muted ticks, hairline axis line, no zero line. */
export const axisStyle = {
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
