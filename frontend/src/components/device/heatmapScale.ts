import { seriesRange } from './heatmapGrid';
import { heatColorAt, type HeatColorScale } from './heatmapCanvas';
import { HEAT_VIOLET_RATIO, HEAT_YELLOW_RATIO } from '../../styles/chartTheme';
import {
  absoluteTick,
  type ChartLayout,
  type FieldRange,
  type PlotSensor,
} from './heatmapChart';
import { formatNumber } from '../../main/numberFormat';
import { formatRatio } from './readingUnit';
import type { HeatProfile } from './sensorHeatmapTypes';

/**
 * The colour scale of SensorHeatmap2D and how values on it read: heat
 * (0..1 of the period's highest reading, at least the alarm threshold - as
 * multiples of it, or in mV on staff's absolute scale) or - field mode -
 * readings with their unit on a min-max scale over all frames.
 */

type Translate = (key: string) => string;

/** Field mode: the colour scale (over all frames) and how readings show. */
export type FieldScale = { range: FieldRange; unit: string; decimals: number };

/** Field mode: the reading a grid value (0..1 of the scale) stands for. */
export const fieldReading = ({ range }: FieldScale, heat: number) =>
  range.min + heat * (range.max - range.min);

/** Field mode: a reading with its unit, e.g. "54.3 %". */
export const formatFieldReading = ({ decimals, unit }: FieldScale, value: number) =>
  `${formatNumber(value, decimals)} ${unit}`.trim();

/** Field mode (a unit): one colour scale over the readings of every frame, so
 * the frames compare - padded to at least one step of the last decimal. */
export const fieldScaleOf = (
  sensors: PlotSensor[],
  unit: string | null,
  decimals: number,
): FieldScale | null =>
  unit != null
    ? {
        unit,
        decimals,
        range: seriesRange(
          sensors.map((sensor) => sensor.series),
          10 ** (1 - decimals),
        ) ?? { min: 0, max: 1 },
      }
    : null;

/**
 * Whether the heat is normalized: WP, EP and WP + EP have no threshold to
 * scale against (`forced`, like `forceNormalize`); staff may pick it for
 * |WP - EP|. Never in field mode, which has its own scale.
 */
export const heatNormalization = ({
  fieldMode,
  normalize,
  profile,
  forceNormalize,
}: {
  fieldMode: boolean;
  normalize: boolean;
  profile: HeatProfile;
  forceNormalize: boolean;
}) => {
  const forced = profile !== 'diff' || forceNormalize;
  return { forced, normalized: !fieldMode && (normalize || forced) };
};

/**
 * Marks on an absolute scale (0..1 of it): the alarm threshold - only for
 * |WP - EP|, the value it applies to. None on a relative scale.
 */
export const thresholdMarks = ({
  absoluteScale,
  threshold,
  profile,
  forceNormalize,
}: {
  absoluteScale: number | null;
  threshold: number | null;
  profile: HeatProfile;
  forceNormalize: boolean;
}) =>
  absoluteScale != null &&
  threshold != null &&
  profile === 'diff' &&
  !forceNormalize
    ? [threshold / absoluteScale]
    : [];

/** Title of the colour scale: the field's unit, the caller's title, the
 * profile's name, else the absolute scale's unit or "heat". */
export const scaleTitle = ({
  fieldScale,
  heatTitle,
  profile,
  absoluteScale,
  t,
}: {
  fieldScale: FieldScale | null;
  heatTitle: string | undefined;
  profile: HeatProfile;
  absoluteScale: number | null;
  t: Translate;
}) => {
  if (fieldScale) {
    return fieldScale.unit;
  }
  if (heatTitle != null) {
    return heatTitle;
  }
  if (profile !== 'diff') {
    return t(`heatmap_profile_${profile}`);
  }
  // Staff's absolute scale reads mV; the default scale the ratio to the threshold.
  return absoluteScale != null ? t('heatmap_scale_unit') : t('heatmap_ratio_title');
};

/**
 * The colour bar: which heat (0..1 of the scale) each point of it (0 bottom
 * .. 1 top) shows, and its ticks there - linear, unless a
 * "Potenzierungsfaktor" bends it (colorBarOf).
 */
export type ColorBar = {
  heatAt: (bar: number) => number;
  ticks: Array<{ at: number; label: string }>;
};

/** Multiples of the threshold marked on its colour bar - where the colours
 * turn (yellow, red, violet); only those the scale reaches. */
const RATIO_TICKS = [0, HEAT_YELLOW_RATIO, 1, HEAT_VIOLET_RATIO];
/** Ticks closer than this (0..1 of the bar) would overlap - the lower goes. */
const MIN_TICK_GAP = 0.07;
/** With a "Potenzierungsfaktor": evenly spaced ticks, each with the value
 * there - the bar's lower part spans most of the values then. */
const EVEN_TICKS = [0, 0.25, 0.5, 0.75, 1];

/** A multiple of the threshold: "0.8x", "1x", "2.4x". */
const ratioLabel = (ratio: number) => `${formatNumber(ratio, Number.isInteger(ratio) ? 0 : 1)}x`;

/** The colour bar of a scale - with the "Potenzierungsfaktor" `exponent`
 * (heatColorTable): the bar shows the colours evenly, so a point of it
 * stands for the heat whose colour position (^exponent) it is. On the
 * threshold's scale (`topRatio`: its top as a multiple of the threshold)
 * the ticks mark where the colours turn - 0.8x, 1x, 2x, as far as the scale
 * reaches - and its top; in mV on staff's absolute scale. */
export const colorBarOf = (
  colorScale: HeatColorScale,
  fieldScale: FieldScale | null,
  absoluteScale: number | null,
  exponent = 1,
  topRatio = 1,
): ColorBar => {
  const powered = colorScale !== 'field' && exponent > 1;
  // The colour position a point of the bar shows, back to its heat position.
  const unpower = (bar: number) => (powered ? Math.min(Math.max(bar, 0), 1) ** (1 / exponent) : bar);
  if (colorScale === 'ratio') {
    const top = Math.max(topRatio, 1);
    const label = (ratio: number) =>
      absoluteScale != null ? absoluteTick((ratio / top) * absoluteScale) : ratioLabel(ratio);
    const ratios = [...RATIO_TICKS.filter((ratio) => ratio < top - 1e-9), top];
    // From the top down: a tick too close to the one above it is left out.
    const ticks: ColorBar['ticks'] = [];
    [...ratios].reverse().forEach((ratio) => {
      const at = poweredMark(ratio / top, exponent);
      if (ticks.length === 0 || ticks[ticks.length - 1].at - at >= MIN_TICK_GAP) {
        ticks.push({ at, label: label(ratio) });
      }
    });
    return { heatAt: unpower, ticks: ticks.reverse() };
  }
  const label = (value: number) => {
    if (fieldScale) {
      return formatNumber(fieldReading(fieldScale, value), fieldScale.decimals);
    }
    if (absoluteScale != null) {
      return absoluteTick(value * absoluteScale);
    }
    // Relative to the period's top (no threshold to scale against).
    return `${formatNumber(value * 100, 0)} %`;
  };
  if (powered) {
    return {
      heatAt: unpower,
      ticks: EVEN_TICKS.map((at) => ({ at, label: label(unpower(at)) })),
    };
  }
  return {
    heatAt: (bar) => bar,
    ticks: [0, 1, 2, 3, 4, 5].map((tick) => ({ at: tick / 5, label: label(tick / 5) })),
  };
};

/** A mark on the colour bar (e.g. the threshold, 0..1 of a linear scale's
 * heat) where the "Potenzierungsfaktor" puts its colour. */
export const poweredMark = (mark: number, exponent = 1) => (exponent > 1 ? Math.max(mark, 0) ** exponent : mark);

/** The text next to a sensor's marker: in field mode the sensors are devices,
 * named like their lines in the climate charts; otherwise the sensor number -
 * with `names` (staff) its name ("15-2"), the number when it has none. */
export const sensorTexter =
  (layout: ChartLayout, fieldMode: boolean, names = false) => (index: number) => {
    const sensor = layout.sensors[index];
    if (fieldMode) {
      return sensor.label ?? sensor.name ?? String(sensor.pos);
    }
    return names ? (sensor.name ?? String(sensor.pos)) : String(sensor.pos);
  };

/** The readout's text for a heat (0..1) under the cursor. */
export const heatReadout = (
  heat: number,
  {
    fieldScale,
    absoluteScale,
    topRatio = 1,
    t,
  }: {
    fieldScale: FieldScale | null;
    absoluteScale: number | null;
    /** The top of the threshold's scale as a multiple of the threshold. */
    topRatio?: number;
    t: Translate;
  },
) => {
  if (fieldScale) {
    return formatFieldReading(fieldScale, fieldReading(fieldScale, heat));
  }
  if (absoluteScale != null) {
    return `${t('heatmap_heat')} ${absoluteTick(heat * absoluteScale)} ${t('heatmap_scale_unit')}`;
  }
  return `${formatRatio(heat * topRatio)} ${t('heatmap_ratio_readout')}`;
};

/** Field mode: the colour of a reading on the field's scale - none for a
 * flat (or no) range, the tooltip then uses its alarm colour. */
export const readingColor = (
  colorTable: Uint8ClampedArray,
  range: FieldRange | undefined,
  value: number,
) =>
  range && range.max > range.min
    ? heatColorAt(colorTable, (value - range.min) / (range.max - range.min))
    : undefined;
