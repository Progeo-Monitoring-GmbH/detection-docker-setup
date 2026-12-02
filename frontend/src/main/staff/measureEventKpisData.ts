/**
 * The pure parts of the measure event's KPI cards (MeasureEventKpis): the
 * thresholds of the reading aids, the number formats and which i18n key each
 * card shows - kept apart from the markup, so they can be tested alone.
 */
import { parseTimestamp } from '../alarmUtils';
import {
  clamp01,
  CORRUPT_KINDS,
  numberFeature,
  type MeasureEventFeatures,
} from './measureEvents';

type Tone = 'leak' | 'dist' | 'neutral';
/** A reading aid ("leak-typical" ...) as its tone and i18n key - null: none. */
export type Hint = { tone: Tone; key: string } | null;

export const RETAIN_DAYS = [1, 3, 5] as const;
/** The tallest retain bar (px) - at 100 % of the rise left. */
export const BAR_HEIGHT = 26;
/** From this share of explained variance the measurement "follows the daily cycle". */
const DIURNAL_FOLLOWS = 0.4;
/** From this share of the rise flagged (corrupt_rise, score 0.5) the data quality card reads "corrupt data". */
const CORRUPT_TYPICAL = 0.5;
/** funnel.py: a funnel from this score; a point below this share at the neighbours; an area from this far-field share. */
const FUNNEL_FROM = 0.5;
const POINT_BELOW = 0.1;
const AREA_FROM = 0.3;
const HOUR_MS = 3_600_000;

const LEAK_TYPICAL: Hint = { tone: 'leak', key: 'me_kpi_leak_typical' };
const DIST_TYPICAL: Hint = { tone: 'dist', key: 'me_kpi_dist_typical' };

/** The event's shape on the plan (funnel.py): funnel, point, area, unclear - null: not judgeable. */
export const funnelShape = (features: MeasureEventFeatures) => {
  const score = numberFeature(features, 'funnel_score');
  if (score == null) {
    return null;
  }
  if (score >= FUNNEL_FROM) {
    return 'funnel';
  }
  if ((numberFeature(features, 'funnel_outer') ?? 0) >= AREA_FROM) {
    return 'area';
  }
  if ((numberFeature(features, 'funnel_ring1') ?? 1) < POINT_BELOW) {
    return 'point';
  }
  return 'unclear';
};

/** Hours between two timestamps - null when one is missing. */
const hoursBetween = (
  from: string | null | undefined,
  to: string | null | undefined,
) => {
  const start = from ? parseTimestamp(from) : null;
  const end = to ? parseTimestamp(to) : null;
  return start == null || end == null
    ? null
    : Math.max(0, (end - start) / HOUR_MS);
};

/** The number formats of the cards in the UI language. */
export const kpiFormats = (language: string) => {
  const days = new Intl.NumberFormat(language, {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  });
  return {
    // The rise with its sign: "+42,4", "-3" (never "+-3"), "0".
    signed: new Intl.NumberFormat(language, {
      maximumFractionDigits: 1,
      signDisplay: 'exceptZero',
    }),
    days,
    corr: new Intl.NumberFormat(language, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }),
    pct: (value: number | null) =>
      value == null ? '–' : `${Math.round(clamp01(value) * 100)} %`,
    hours: (value: number | null) => {
      if (value == null) {
        return '–';
      }
      return value >= 48
        ? `${days.format(value / 24)} d`
        : `${Math.round(value)} h`;
    },
  };
};
export type KpiFormats = ReturnType<typeof kpiFormats>;

/** When the event happened, as stored. */
export type EventTimes = {
  onsetAt?: string | null;
  peakAt?: string | null;
  endAt?: string | null;
};

/** The duration: onset to end as stored; still running (no end): at least the feature's span. */
export const eventDuration = (
  features: MeasureEventFeatures,
  { onsetAt, peakAt, endAt }: EventTimes,
) => {
  const measured = endAt ? hoursBetween(onsetAt, endAt) : null;
  return {
    duration: measured ?? numberFeature(features, 'duration_h'),
    running: !endAt,
    toPeak: hoursBetween(onsetAt, peakAt),
  };
};

/** Several sensors rising within 4 hours: "simultaneous". */
export const sensorsHint = (
  sensorCount: number,
  spread: number | null,
): Hint =>
  sensorCount >= 3 && spread != null && spread <= 4
    ? { tone: 'neutral', key: 'me_kpi_simultaneous' }
    : null;

/** Where the rise jumped: the wet (WP), the dry (EP) electrode or both - null: unknown. */
export const jumpKey = (epShare: number | null) => {
  if (epShare == null) {
    return null;
  }
  if (epShare < 0.15) {
    return 'me_kpi_jump_wp';
  }
  return epShare > 0.85 ? 'me_kpi_jump_ep' : 'me_kpi_jump_both';
};

/** A rise within half an hour: "abrupt". */
export const riseHint = (riseTime: number | null): Hint =>
  riseTime != null && riseTime <= 0.5
    ? { tone: 'neutral', key: 'me_kpi_abrupt' }
    : null;

/** How it fades: the rest after 5 days first, else the return edge / an even decay. */
export const fadeHint = (
  retain5: number | null,
  sharpness: number | null,
  r2: number | null,
): Hint => {
  if (retain5 != null && retain5 < 0.3) {
    return { tone: 'leak', key: 'me_kpi_retain_fades' };
  }
  if (retain5 != null && retain5 > 0.6) {
    return { tone: 'dist', key: 'me_kpi_retain_stays' };
  }
  if (sharpness != null && sharpness >= 0.5) {
    return DIST_TYPICAL;
  }
  return r2 != null && r2 >= 0.7 ? LEAK_TYPICAL : null;
};

/** The return edge: sharp or soft - null: unknown. */
export const edgeKey = (sharpness: number | null) => {
  if (sharpness == null) {
    return null;
  }
  return sharpness >= 0.5 ? 'me_kpi_edge_sharp' : 'me_kpi_edge_soft';
};

/** The half-life of the decay (hours) - null without a fit or beyond 500 h. */
export const halfLife = (tau: number | null) =>
  tau == null || tau > 500 ? null : tau * Math.LN2;

/** A funnel reads leak-typical, an area disturbance-typical. */
const FUNNEL_HINTS: Partial<Record<string, Hint>> = {
  funnel: LEAK_TYPICAL,
  area: DIST_TYPICAL,
};
export const funnelHint = (shape: string | null): Hint =>
  (shape && FUNNEL_HINTS[shape]) || null;

const RAIN_KEYS = new Map<unknown, string>([
  [true, 'me_kpi_rain'],
  [false, 'me_kpi_no_rain'],
]);
/** Rain within 48 h: yes, no or unknown (only true / false count). */
export const rainKey = (rain: unknown) =>
  RAIN_KEYS.get(rain) ?? 'me_kpi_rain_unknown';

/** The corruption kinds found (rules-6 on), as their i18n keys. */
export const corruptKindKeys = (features: MeasureEventFeatures) =>
  CORRUPT_KINDS.filter(
    (kind) => (numberFeature(features, `corrupt_${kind}`) ?? 0) > 0,
  ).map((kind) => `me_kpi_corrupt_${kind}`);

/** Most of the rise flagged as corrupt: "corrupt data". */
export const qualityHint = (corruptRise: number | null): Hint =>
  corruptRise != null && corruptRise >= CORRUPT_TYPICAL
    ? { tone: 'dist', key: 'me_kpi_corrupt_typical' }
    : null;

/**
 * The climate features: rules-1 had none; rules-2 took the dew point of the
 * device; from rules-3 the outdoor one (Open-Meteo), the device's as device_*.
 * diurnal_strength comes from |WP-EP| alone (rules-3: also without climate data).
 */
export const climateOf = (
  features: MeasureEventFeatures,
  detectorVersion: string | undefined,
) => {
  const f = (key: string) => numberFeature(features, key);
  const outdoorDew = f('dew_point_mean') != null;
  const deviceDew = f('device_dew_point_mean') != null;
  return {
    legacy: detectorVersion === 'rules-1',
    diurnal: f('diurnal_strength'),
    hasDew: outdoorDew || deviceDew,
    fromDevice: detectorVersion === 'rules-2' || (!outdoorDew && deviceDew),
    dewRange: outdoorDew ? f('dew_point_range_24h') : null,
    dewCorr: outdoorDew ? f('dew_corr') : f('device_dew_corr'),
  };
};

/** Whether the measurement follows the daily cycle. */
export const diurnalKey = (diurnal: number) =>
  diurnal >= DIURNAL_FOLLOWS ? 'me_kpi_diurnal_follows' : 'me_kpi_diurnal_none';
