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
 * The heat scale (heatmap, its colour bar, alarm markers): one hue, light
 * orange to an orange red - its lightness only ever falls, so a stronger
 * reading always looks stronger, and it never turns brown or black (validated
 * as an ordinal ramp: OKLCH L 0.77 down to 0.46).
 *
 * The stops sit at multiples of the alarm threshold: up to it the scale is
 * linear (and fades out, heatRatioOpacity), above it logarithmic up to
 * HEAT_RATIO_MAX - 2x, 4x and 10x each get a clearly darker step, so strong
 * exceedances stand apart instead of all saturating. The last stop, a touch
 * redder, is reserved for them.
 */
export const HEAT_RATIO_MAX = 10;
const HEAT_RATIO_STOPS: Array<[number, string]> = [
  [0, '#f29a74'],
  [1, '#eb633b'], // the alarm threshold: the brand orange
  [2, '#d04f27'],
  [4, '#b03d18'],
  [HEAT_RATIO_MAX, '#9c2416'],
];
/** Where the threshold sits on the scale (0..1): the rest is the logarithmic range above it. */
const THRESHOLD_POSITION = 0.2;

/** The heat's highest opacity over the plan - the only one applied (the
 * heatmap draws its field as the colour table says): even the strongest
 * reading lets the plan show through. */
export const HEAT_MAX_OPACITY = 0.6;

const clamp01 = (value: number) => Math.min(Math.max(Number.isFinite(value) ? value : 0, 0), 1);
const smoothstep = (from: number, to: number, value: number) => {
  const t = clamp01((value - from) / (to - from));
  return t * t * (3 - 2 * t);
};

/** Position (0..1) of a reading on the scale by its ratio to the alarm
 * threshold: linear up to 1x, logarithmic from there to HEAT_RATIO_MAX. */
export const heatRatioPosition = (ratio: number) => {
  const value = Number.isFinite(ratio) ? ratio : 0;
  if (value <= 1) {
    return THRESHOLD_POSITION * Math.max(0, value);
  }
  return THRESHOLD_POSITION + (1 - THRESHOLD_POSITION) * clamp01(Math.log(value) / Math.log(HEAT_RATIO_MAX));
};

/** The ratio to the threshold at a position (0..1) of the scale - heatRatioPosition reversed. */
export const heatPositionRatio = (position: number) => {
  const value = clamp01(position);
  if (value <= THRESHOLD_POSITION) {
    return value / THRESHOLD_POSITION;
  }
  return HEAT_RATIO_MAX ** ((value - THRESHOLD_POSITION) / (1 - THRESHOLD_POSITION));
};

/** The scale's stops by position (0..1). */
export const HEAT_STOPS: Array<[number, string]> = HEAT_RATIO_STOPS.map(([ratio, hex]) => [
  heatRatioPosition(ratio),
  hex,
]);

/**
 * Emphasis ("Zuspitzung"): low heat is damped so the hot spots stand out -
 * below it the plan shows through. On the threshold's scale the opacity rises
 * from 0 at 15 % of the threshold to its full HEAT_MAX_OPACITY at 90 %; on a
 * relative scale (no threshold) from 5 % to 30 % of the top.
 */
/**
 * The heat field where there is no heat: a soft transparent blue (the brand
 * blue ramp's light step) - the monitored area stays visible and calm. It
 * fades out as the heat fades in, so a reading keeps its own orange.
 */
export const HEAT_EMPTY_COLOR = '#8fb5dc';
export const HEAT_EMPTY_OPACITY = 0.22;

export const heatRatioOpacity = (ratio: number) => HEAT_MAX_OPACITY * smoothstep(0.15, 0.9, ratio);
export const heatOpacity = (heat: number) => HEAT_MAX_OPACITY * smoothstep(0.05, 0.3, heat);

const hexRgb = (hex: string): [number, number, number] => {
  const value = Number.parseInt(hex.replace('#', ''), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
};
const HEAT_RGB = HEAT_STOPS.map(([at, hex]) => [at, ...hexRgb(hex)] as const);

/** RGB (0..255, rounded) at a position (0..1, clamped) of the scale - a
 * relative scale (normalized, field) runs along it linearly. */
export const heatRgb = (position: number): [number, number, number] => {
  const at = clamp01(position);
  const upper = Math.max(1, HEAT_RGB.findIndex(([stop]) => stop >= at));
  const [fromAt, fr, fg, fb] = HEAT_RGB[upper - 1];
  const [toAt, tr, tg, tb] = HEAT_RGB[upper];
  const t = toAt === fromAt ? 0 : (at - fromAt) / (toAt - fromAt);
  return [Math.round(fr + (tr - fr) * t), Math.round(fg + (tg - fg) * t), Math.round(fb + (tb - fb) * t)];
};

/** RGB of a reading by its ratio to the alarm threshold (heatRatioPosition). */
export const heatRatioRgb = (ratio: number) => heatRgb(heatRatioPosition(ratio));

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
