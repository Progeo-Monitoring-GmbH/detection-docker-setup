/**
 * How a sensor reading is shown. Everyone sees it as its ratio to the alarm
 * threshold ("0,87x" - 1,00x is the threshold); only staff can switch to the
 * raw millivolts or to the sensor's resistance (useReadingUnit).
 *
 * mV -> Ω as on the M5 (m5-stack mPy/device/logic.py, mv_to_kohm): the box
 * reads UREF_MV over the pulldown, so the sensor's resistance is
 * R = R_pulldown * (UREF_MV / mV - 1). The pulldown is the device's
 * pull_resistance code (ProgeoDevice.Resistance; 136 = 100 kΩ by default).
 * A higher reading is a lower resistance - wetter.
 */
import { formatNumber } from '../../main/numberFormat';

export type ReadingUnit = 'ratio' | 'mv' | 'ohm';

export const READING_UNITS: readonly ReadingUnit[] = ['ratio', 'mv', 'ohm'];

/** The signal voltage of the box at the ADC (PL_UREF_MV). */
const UREF_MV = 1000;

/** Pulldown code (ProgeoDevice.pull_resistance) -> resistance in Ω. */
const PULLDOWN_OHM: Readonly<Record<number, number>> = {
  136: 100_000,
  72: 10_000,
  40: 1_000,
  24: 100,
};

/** The model's default pulldown (100 kΩ) - for readings without a device. */
const DEFAULT_PULLDOWN = 136;

const NONE = '–';

/**
 * The sensor's resistance (Ω) of a reading (mV): Infinity for 0 mV (open),
 * 0 at UREF_MV and above, null without a reading or for an unknown or
 * switched-off pulldown.
 */
export const mvToOhm = (mv: number | null | undefined, pulldown: number | null | undefined = DEFAULT_PULLDOWN) => {
  const pulldownOhm = PULLDOWN_OHM[pulldown ?? DEFAULT_PULLDOWN];
  if (mv == null || !Number.isFinite(mv) || !pulldownOhm) {
    return null;
  }
  if (mv <= 0) {
    return Infinity;
  }
  if (mv >= UREF_MV) {
    return 0;
  }
  return pulldownOhm * (UREF_MV / mv - 1);
};

/** A ratio to the threshold: "0,87x" (two decimals below 10, none above). */
export const formatRatio = (ratio: number | null | undefined, language?: string) =>
  ratio == null || !Number.isFinite(ratio) ? NONE : `${formatNumber(ratio, ratio < 10 ? 2 : 0, language)}x`;

/** A resistance: "∞" (open), "850 Ω", "12,3 kΩ", "1,25 MΩ". */
export const formatOhm = (ohm: number | null | undefined, language?: string) => {
  if (ohm == null || Number.isNaN(ohm)) {
    return NONE;
  }
  if (ohm === Infinity) {
    return '∞ Ω';
  }
  if (ohm >= 1_000_000) {
    return `${formatNumber(ohm / 1_000_000, 2, language)} MΩ`;
  }
  if (ohm >= 1_000) {
    return `${formatNumber(ohm / 1_000, ohm >= 100_000 ? 0 : 1, language)} kΩ`;
  }
  return `${formatNumber(ohm, 0, language)} Ω`;
};

export const formatMv = (mv: number | null | undefined, language?: string) =>
  mv == null || !Number.isFinite(mv) ? NONE : `${formatNumber(mv, 0, language)} mV`;

/** What a reading is shown against: the unit, the sensor's threshold (mV) and the device's pulldown. */
export type ReadingContext = {
  unit: ReadingUnit;
  threshold?: number | null;
  pulldown?: number | null;
  language?: string;
};

/** The reading's ratio to the threshold - null without a positive threshold. */
export const readingRatio = (value: number | null | undefined, threshold: number | null | undefined) =>
  value == null || !Number.isFinite(value) || threshold == null || !(threshold > 0) ? null : value / threshold;

/** One reading (mV) in the chosen unit; as a ratio "–" without a threshold. */
export const formatReading = (value: number | null | undefined, { unit, threshold, pulldown, language }: ReadingContext) => {
  if (unit === 'mv') {
    return formatMv(value, language);
  }
  if (unit === 'ohm') {
    return formatOhm(mvToOhm(value, pulldown), language);
  }
  return formatRatio(readingRatio(value, threshold), language);
};

/** A threshold (mV) in the chosen unit - as a ratio it is 1,00x by definition. */
export const formatThreshold = (threshold: number | null | undefined, context: Omit<ReadingContext, 'threshold'>) =>
  context.unit === 'ratio'
    ? threshold != null && threshold > 0
      ? formatRatio(1, context.language)
      : NONE
    : formatReading(threshold, { ...context, threshold });

/**
 * A reading next to its threshold: "0,87x" as a ratio (the threshold is
 * 1,00x), "523 / 600 mV" or "12,3 / 10,1 kΩ" for staff.
 */
export const formatReadingOfThreshold = (value: number | null | undefined, context: ReadingContext) => {
  if (context.unit === 'ratio' || context.threshold == null) {
    return formatReading(value, context);
  }
  if (context.unit === 'mv') {
    return `${value == null ? NONE : formatNumber(value, 0, context.language)} / ${formatMv(context.threshold, context.language)}`;
  }
  return `${formatOhm(mvToOhm(value, context.pulldown), context.language)} / ${formatOhm(mvToOhm(context.threshold, context.pulldown), context.language)}`;
};
