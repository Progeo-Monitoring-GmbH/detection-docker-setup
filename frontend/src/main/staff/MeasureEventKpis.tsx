import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { parseTimestamp } from '../alarmUtils';
import { formatDate } from '../dateFormat';
import { repeatedTestId } from '../../testIds';
import {
  clamp01,
  CORRUPT_KINDS,
  numberFeature,
  type MeasureEventFeatures,
} from './measureEvents';

type Tone = 'leak' | 'dist' | 'neutral';
type Hint = { tone: Tone; text: string } | null;

type KpiCardProps = {
  id: string;
  label: string;
  value: ReactNode;
  sub?: ReactNode;
  hint?: Hint;
  hero?: boolean;
  children?: ReactNode;
};

/** One card: label, the value bold, a muted line, an optional reading aid ("leak-typical" ...). */
const KpiCard = ({ id, label, value, sub, hint, hero, children }: KpiCardProps) => (
  <div
    className={`me-kpi${hero ? ' me-kpi--hero' : ''}`}
    {...repeatedTestId('measure-events-kpi', id)}
  >
    <span className="me-kpi-label">{label}</span>
    <b className="me-kpi-value">{value}</b>
    {children}
    {sub && <span className="me-kpi-sub">{sub}</span>}
    {hint && (
      <span className={`me-kpi-hint me-kpi-hint--${hint.tone}`}>
        {hint.text}
      </span>
    )}
  </div>
);

const RETAIN_DAYS = [1, 3, 5] as const;
/** The tallest retain bar (px) - at 100 % of the rise left. */
const BAR_HEIGHT = 26;
/** From this share of explained variance the measurement "follows the daily cycle". */
const DIURNAL_FOLLOWS = 0.4;
/** From this share of the rise flagged (corrupt_rise, score 0.5) the data quality card reads "corrupt data". */
const CORRUPT_TYPICAL = 0.5;
/** funnel.py: a funnel from this score; a point below this share at the neighbours; an area from this far-field share. */
const FUNNEL_FROM = 0.5;
const POINT_BELOW = 0.1;
const AREA_FROM = 0.3;
const HOUR_MS = 3_600_000;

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
const hoursBetween = (from: string | null | undefined, to: string | null | undefined) => {
  const start = from ? parseTimestamp(from) : null;
  const end = to ? parseTimestamp(to) : null;
  return start == null || end == null ? null : Math.max(0, (end - start) / HOUR_MS);
};

type Props = {
  features: MeasureEventFeatures;
  sensorCount: number;
  complete: boolean;
  /** The detector that computed the features: "rules-1" had no climate features yet. */
  detectorVersion?: string;
  onsetAt?: string | null;
  peakAt?: string | null;
  endAt?: string | null;
  /** The measuring lines (MPLE) the event's sensors lie on. */
  lines?: number[];
};

/**
 * The event's features as cards above the chart. First and largest how long
 * the event lasted (onset to end, still running without an end) - the most
 * telling of them. Then its sensors (how many, on which measuring lines), the
 * rise, how it fades (rest after 1/3/5 days, half-life, the return edge), its
 * shape on the plan (the potential funnel, rules-7 on), the context (rain,
 * the device's limit), the day/night cycle and the data quality (rules-6 on).
 * The reading aids are thresholds on the features only - the reviewer
 * decides. Ratio features are clamped to 0..1. The day/night card reads the
 * outdoor dew point (Open-Meteo, detector rules-3 on), else the device's own
 * one, and names its source.
 */
const MeasureEventKpis = ({
  features,
  sensorCount,
  complete,
  detectorVersion,
  onsetAt,
  peakAt,
  endAt,
  lines = [],
}: Props) => {
  const { t, i18n } = useTranslation();
  // The rise with its sign: "+42,4", "-3" (never "+-3"), "0".
  const signed = new Intl.NumberFormat(i18n.language, {
    maximumFractionDigits: 1,
    signDisplay: 'exceptZero',
  });
  const days = new Intl.NumberFormat(i18n.language, {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  });
  const f = (key: string) => numberFeature(features, key);
  const pct = (value: number | null) =>
    value == null ? '–' : `${Math.round(clamp01(value) * 100)} %`;
  const hours = (value: number | null) =>
    value == null
      ? '–'
      : value >= 48
        ? `${days.format(value / 24)} d`
        : `${Math.round(value)} h`;

  // The duration: onset to end as stored; still running (no end): at least the feature's span.
  const measured = endAt ? hoursBetween(onsetAt, endAt) : null;
  const duration = measured ?? f('duration_h');
  const running = !endAt;
  const toPeak = hoursBetween(onsetAt, peakAt);

  const spread = f('onset_spread_h');
  const riseHeight = f('rise_height');
  const riseTime = f('rise_time_h');
  const retain = RETAIN_DAYS.map((day) => f(`retain_${day}d`));
  const retain5 = retain[2] == null ? null : clamp01(retain[2]);
  const r2 = f('decay_r2');
  const tau = f('decay_tau_h');
  const sharpness = f('fall_sharpness');
  const epShare = f('ep_share');
  const rain = features.rain_48h;
  const saturated = features.saturated === true;
  // The climate features: rules-1 had none; rules-2 took the dew point of the
  // device; from rules-3 the outdoor one (Open-Meteo), the device's as device_*.
  // diurnal_strength comes from |WP-EP| alone (rules-3: also without climate data).
  const legacy = detectorVersion === 'rules-1';
  const diurnal = f('diurnal_strength');
  const outdoorDew = f('dew_point_mean') != null;
  const deviceDew = f('device_dew_point_mean') != null;
  const fromDevice =
    detectorVersion === 'rules-2' || (!outdoorDew && deviceDew);
  const hasDew = outdoorDew || deviceDew;
  const dewRange = outdoorDew ? f('dew_point_range_24h') : null;
  const dewCorr = outdoorDew ? f('dew_corr') : f('device_dew_corr');
  const corr = new Intl.NumberFormat(i18n.language, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

  const jump =
    epShare == null
      ? null
      : epShare < 0.15
        ? t('me_kpi_jump_wp')
        : epShare > 0.85
          ? t('me_kpi_jump_ep')
          : t('me_kpi_jump_both');
  const leakTypical: Hint = { tone: 'leak', text: t('me_kpi_leak_typical') };
  const distTypical: Hint = { tone: 'dist', text: t('me_kpi_dist_typical') };
  // How it fades: the rest after 5 days first, else the return edge / an even decay.
  const fadeHint: Hint =
    retain5 != null && retain5 < 0.3
      ? { tone: 'leak', text: t('me_kpi_retain_fades') }
      : retain5 != null && retain5 > 0.6
        ? { tone: 'dist', text: t('me_kpi_retain_stays') }
        : sharpness != null && sharpness >= 0.5
          ? distTypical
          : r2 != null && r2 >= 0.7
            ? leakTypical
            : null;
  const edge =
    sharpness == null
      ? null
      : sharpness >= 0.5
        ? t('me_kpi_edge_sharp')
        : t('me_kpi_edge_soft');

  const shape = funnelShape(features);
  const ring1 = f('funnel_ring1');
  const outer = f('funnel_outer');

  // Data quality (rules-6): null before - not checked.
  const corruptShare = f('corrupt_share');
  const corruptRise = f('corrupt_rise');
  const gapShare = f('gap_share');
  const corruptKinds = CORRUPT_KINDS.filter(
    (kind) => (f(`corrupt_${kind}`) ?? 0) > 0,
  ).map((kind) => t(`me_kpi_corrupt_${kind}`));

  return (
    <div className="me-kpis" data-testid="measure-events-kpis">
      <KpiCard
        id="duration"
        hero
        label={t('me_kpi_duration')}
        value={
          <>
            {running && duration != null ? '≥ ' : ''}
            {hours(duration)}
            {toPeak != null && (
              <small className="me-kpi-unit">
                {' '}
                {t('me_kpi_duration_peak', { time: hours(toPeak) })}
              </small>
            )}
          </>
        }
        sub={
          <>
            <b>{formatDate(onsetAt)}</b>
            {' → '}
            {running ? (
              t('me_kpi_duration_running')
            ) : (
              <b>{formatDate(endAt)}</b>
            )}
          </>
        }
        hint={
          complete ? null : { tone: 'neutral', text: t('me_kpi_incomplete') }
        }
      />
      <KpiCard
        id="sensors"
        label={t('me_kpi_sensors')}
        value={sensorCount}
        sub={
          <>
            {t('me_kpi_sensors_sub', {
              share: pct(f('sensor_fraction')),
              spread: hours(spread),
            })}
            {lines.length > 0 && (
              <>
                <br />
                {t('me_kpi_lines', {
                  count: lines.length,
                  lines: lines.join(', '),
                })}
              </>
            )}
          </>
        }
        hint={
          sensorCount >= 3 && spread != null && spread <= 4
            ? { tone: 'neutral', text: t('me_kpi_simultaneous') }
            : null
        }
      />
      <KpiCard
        id="rise"
        label={t('me_kpi_rise')}
        value={riseHeight == null ? '–' : signed.format(riseHeight)}
        sub={[
          t('me_kpi_rise_sub', { time: hours(riseTime) }),
          ...(jump ? [jump] : []),
        ].join(' · ')}
        hint={
          riseTime != null && riseTime <= 0.5
            ? { tone: 'neutral', text: t('me_kpi_abrupt') }
            : null
        }
      />
      <KpiCard
        id="retain"
        label={t('me_kpi_retain')}
        value={
          <>
            {pct(retain5)}{' '}
            <small className="me-kpi-unit">{t('me_kpi_retain_after')}</small>
          </>
        }
        sub={[
          t('me_kpi_half_life', {
            half: tau == null || tau > 500 ? '–' : hours(tau * Math.LN2),
          }),
          ...(edge ? [t('me_kpi_edge_named', { edge })] : []),
          features.returned === true
            ? t('me_kpi_returned')
            : t('me_kpi_not_returned'),
        ].join(' · ')}
        hint={fadeHint}
      >
        <div className="me-kpi-bars">
          {retain.map((value, index) => (
            <div key={RETAIN_DAYS[index]} title={pct(value)}>
              <span
                className="me-kpi-bar"
                style={{
                  height: `${Math.round(clamp01(value ?? 0) * BAR_HEIGHT) + 2}px`,
                }}
              />
              {RETAIN_DAYS[index]} d
            </div>
          ))}
        </div>
      </KpiCard>
      <KpiCard
        id="funnel"
        label={t('me_kpi_funnel')}
        value={shape ? t(`me_kpi_funnel_${shape}`) : '–'}
        sub={
          shape
            ? t('me_kpi_funnel_sub', { near: pct(ring1), far: pct(outer) })
            : t('me_kpi_funnel_unknown')
        }
        hint={
          shape === 'funnel'
            ? leakTypical
            : shape === 'area'
              ? distTypical
              : null
        }
      />
      <KpiCard
        id="context"
        label={t('me_kpi_context')}
        value={
          rain === true
            ? t('me_kpi_rain')
            : rain === false
              ? t('me_kpi_no_rain')
              : t('me_kpi_rain_unknown')
        }
        sub={
          saturated
            ? `${t('me_kpi_context_sub')} · ${t('me_kpi_near_limit')}`
            : t('me_kpi_context_sub')
        }
        hint={saturated ? { tone: 'dist', text: t('me_kpi_saturation') } : null}
      />
      <KpiCard
        id="quality"
        label={t('me_kpi_quality')}
        value={
          corruptShare == null
            ? '–'
            : corruptShare > 0
              ? t('me_kpi_quality_faulty', { share: pct(corruptShare) })
              : t('me_kpi_quality_clean')
        }
        sub={
          corruptShare == null
            ? t('me_kpi_quality_unknown')
            : [
                ...corruptKinds,
                t('me_kpi_quality_gaps', { share: pct(gapShare) }),
              ].join(' · ')
        }
        hint={
          corruptRise != null && corruptRise >= CORRUPT_TYPICAL
            ? { tone: 'dist', text: t('me_kpi_corrupt_typical') }
            : null
        }
      />
      <KpiCard
        id="diurnal"
        label={t('me_kpi_diurnal')}
        value={
          legacy ? (
            t('me_kpi_rescan')
          ) : diurnal == null ? (
            // Too short a window for the share: neutral, no verdict.
            '–'
          ) : (
            <>
              {pct(diurnal)}{' '}
              <small className="me-kpi-unit">
                {diurnal >= DIURNAL_FOLLOWS
                  ? t('me_kpi_diurnal_follows')
                  : t('me_kpi_diurnal_none')}
              </small>
            </>
          )
        }
        sub={
          legacy
            ? t('me_kpi_rescan_sub')
            : hasDew
              ? `${t('me_kpi_diurnal_sub', {
                  range: dewRange == null ? '–' : `${days.format(dewRange)} °C`,
                  corr: dewCorr == null ? '–' : corr.format(dewCorr),
                })} · ${
                  fromDevice
                    ? t('me_kpi_source_device')
                    : t('me_kpi_source_outdoor')
                }`
              : `${t('me_kpi_no_climate')} · ${t('me_kpi_no_climate_sub')}`
        }
      />
    </div>
  );
};

export default MeasureEventKpis;
