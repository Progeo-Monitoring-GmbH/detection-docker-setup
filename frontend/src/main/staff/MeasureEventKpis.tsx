import type { ReactNode } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { formatDate } from '../dateFormat';
import { repeatedTestId } from '../../testIds';
import {
  clamp01,
  numberFeature,
  type MeasureEventFeatures,
} from './measureEvents';
import {
  BAR_HEIGHT,
  climateOf,
  corruptKindKeys,
  diurnalKey,
  edgeKey,
  eventDuration,
  fadeHint,
  funnelHint,
  funnelShape,
  halfLife,
  jumpKey,
  kpiFormats,
  qualityHint,
  rainKey,
  RETAIN_DAYS,
  riseHint,
  sensorsHint,
  type EventTimes,
  type Hint,
  type KpiFormats,
} from './measureEventKpisData';

// The shape's thresholds live with the other pure helpers; its spec imports it from here.
export { funnelShape } from './measureEventKpisData';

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
const KpiCard = ({
  id,
  label,
  value,
  sub,
  hint,
  hero,
  children,
}: KpiCardProps) => {
  const { t } = useTranslation();
  return (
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
          {t(hint.key)}
        </span>
      )}
    </div>
  );
};

/** What every card reads: the event's features and the number formats. */
type CardProps = { features: MeasureEventFeatures; fmt: KpiFormats };

/** How long the event lasted, onset to end (still running: at least) - the hero card. */
const DurationCard = ({
  features,
  fmt,
  times,
  complete,
}: CardProps & { times: EventTimes; complete: boolean }) => {
  const { t } = useTranslation();
  const { duration, running, toPeak } = eventDuration(features, times);
  return (
    <KpiCard
      id="duration"
      hero
      label={t('me_kpi_duration')}
      value={
        <>
          {running && duration != null ? '≥ ' : ''}
          {fmt.hours(duration)}
          {toPeak != null && (
            <small className="me-kpi-unit">
              {' '}
              {t('me_kpi_duration_peak', { time: fmt.hours(toPeak) })}
            </small>
          )}
        </>
      }
      sub={
        <>
          <b>{formatDate(times.onsetAt)}</b>
          {' → '}
          {running ? (
            t('me_kpi_duration_running')
          ) : (
            <b>{formatDate(times.endAt)}</b>
          )}
        </>
      }
      hint={complete ? null : { tone: 'neutral', key: 'me_kpi_incomplete' }}
    />
  );
};

/** How many sensors, how far apart their onsets, on which measuring lines. */
const SensorsCard = ({
  features,
  fmt,
  sensorCount,
  lines,
}: CardProps & { sensorCount: number; lines: number[] }) => {
  const { t } = useTranslation();
  const spread = numberFeature(features, 'onset_spread_h');
  return (
    <KpiCard
      id="sensors"
      label={t('me_kpi_sensors')}
      value={sensorCount}
      sub={
        <>
          {t('me_kpi_sensors_sub', {
            share: fmt.pct(numberFeature(features, 'sensor_fraction')),
            spread: fmt.hours(spread),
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
      hint={sensorsHint(sensorCount, spread)}
    />
  );
};

/** The rise: its height, how fast, on which electrode. */
const RiseCard = ({ features, fmt }: CardProps) => {
  const { t } = useTranslation();
  const riseHeight = numberFeature(features, 'rise_height');
  const riseTime = numberFeature(features, 'rise_time_h');
  const jump = jumpKey(numberFeature(features, 'ep_share'));
  return (
    <KpiCard
      id="rise"
      label={t('me_kpi_rise')}
      value={riseHeight == null ? '–' : fmt.signed.format(riseHeight)}
      sub={[
        t('me_kpi_rise_sub', { time: fmt.hours(riseTime) }),
        ...(jump ? [t(jump)] : []),
      ].join(' · ')}
      hint={riseHint(riseTime)}
    />
  );
};

/** How it fades: the rest after 1/3/5 days as bars, the half-life, the return edge. */
const RetainCard = ({ features, fmt }: CardProps) => {
  const { t } = useTranslation();
  const f = (key: string) => numberFeature(features, key);
  const retain = RETAIN_DAYS.map((day) => f(`retain_${day}d`));
  const retain5 = retain[2] == null ? null : clamp01(retain[2]);
  const sharpness = f('fall_sharpness');
  const edge = edgeKey(sharpness);
  return (
    <KpiCard
      id="retain"
      label={t('me_kpi_retain')}
      value={
        <>
          {fmt.pct(retain5)}{' '}
          <small className="me-kpi-unit">{t('me_kpi_retain_after')}</small>
        </>
      }
      sub={[
        t('me_kpi_half_life', { half: fmt.hours(halfLife(f('decay_tau_h'))) }),
        ...(edge ? [t('me_kpi_edge_named', { edge: t(edge) })] : []),
        features.returned === true
          ? t('me_kpi_returned')
          : t('me_kpi_not_returned'),
      ].join(' · ')}
      hint={fadeHint(retain5, sharpness, f('decay_r2'))}
    >
      <div className="me-kpi-bars">
        {retain.map((value, index) => (
          <div key={RETAIN_DAYS[index]} title={fmt.pct(value)}>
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
  );
};

/** The event's shape on the plan (rules-7 on): funnel, point, area, unclear. */
const FunnelCard = ({ features, fmt }: CardProps) => {
  const { t } = useTranslation();
  const shape = funnelShape(features);
  return (
    <KpiCard
      id="funnel"
      label={t('me_kpi_funnel')}
      value={shape ? t(`me_kpi_funnel_${shape}`) : '–'}
      sub={
        shape
          ? t('me_kpi_funnel_sub', {
              near: fmt.pct(numberFeature(features, 'funnel_ring1')),
              far: fmt.pct(numberFeature(features, 'funnel_outer')),
            })
          : t('me_kpi_funnel_unknown')
      }
      hint={funnelHint(shape)}
    />
  );
};

/** The context: rain within 48 h, the device's limit. */
const ContextCard = ({ features }: Pick<CardProps, 'features'>) => {
  const { t } = useTranslation();
  const saturated = features.saturated === true;
  return (
    <KpiCard
      id="context"
      label={t('me_kpi_context')}
      value={t(rainKey(features.rain_48h))}
      sub={
        saturated
          ? `${t('me_kpi_context_sub')} · ${t('me_kpi_near_limit')}`
          : t('me_kpi_context_sub')
      }
      hint={saturated ? { tone: 'dist', key: 'me_kpi_saturation' } : null}
    />
  );
};

/** The data quality (rules-6 on; null before - not checked). */
const QualityCard = ({ features, fmt }: CardProps) => {
  const { t } = useTranslation();
  const corruptShare = numberFeature(features, 'corrupt_share');
  const value = () => {
    if (corruptShare == null) {
      return '–';
    }
    return corruptShare > 0
      ? t('me_kpi_quality_faulty', { share: fmt.pct(corruptShare) })
      : t('me_kpi_quality_clean');
  };
  return (
    <KpiCard
      id="quality"
      label={t('me_kpi_quality')}
      value={value()}
      sub={
        corruptShare == null
          ? t('me_kpi_quality_unknown')
          : [
              ...corruptKindKeys(features).map((key) => t(key)),
              t('me_kpi_quality_gaps', {
                share: fmt.pct(numberFeature(features, 'gap_share')),
              }),
            ].join(' · ')
      }
      hint={qualityHint(numberFeature(features, 'corrupt_rise'))}
    />
  );
};

type Climate = ReturnType<typeof climateOf>;

/** The share the daily cycle explains, with its verdict. */
const diurnalValue = (diurnal: number | null, fmt: KpiFormats, t: TFunction) =>
  diurnal == null ? (
    // Too short a window for the share: neutral, no verdict.
    '–'
  ) : (
    <>
      {fmt.pct(diurnal)}{' '}
      <small className="me-kpi-unit">{t(diurnalKey(diurnal))}</small>
    </>
  );

/** The dew point's daily range and correlation, and its source - or no climate data. */
const climateSub = (climate: Climate, fmt: KpiFormats, t: TFunction) => {
  if (!climate.hasDew) {
    return `${t('me_kpi_no_climate')} · ${t('me_kpi_no_climate_sub')}`;
  }
  const { dewRange, dewCorr, fromDevice } = climate;
  return `${t('me_kpi_diurnal_sub', {
    range: dewRange == null ? '–' : `${fmt.days.format(dewRange)} °C`,
    corr: dewCorr == null ? '–' : fmt.corr.format(dewCorr),
  })} · ${fromDevice ? t('me_kpi_source_device') : t('me_kpi_source_outdoor')}`;
};

/** The day/night cycle - rules-1 events have to be scanned again for it. */
const DiurnalCard = ({
  features,
  fmt,
  detectorVersion,
}: CardProps & { detectorVersion?: string }) => {
  const { t } = useTranslation();
  const climate = climateOf(features, detectorVersion);
  return (
    <KpiCard
      id="diurnal"
      label={t('me_kpi_diurnal')}
      value={
        climate.legacy
          ? t('me_kpi_rescan')
          : diurnalValue(climate.diurnal, fmt, t)
      }
      sub={
        climate.legacy ? t('me_kpi_rescan_sub') : climateSub(climate, fmt, t)
      }
    />
  );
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
  const { i18n } = useTranslation();
  const card = { features, fmt: kpiFormats(i18n.language) };
  return (
    <div className="me-kpis" data-testid="measure-events-kpis">
      <DurationCard
        {...card}
        times={{ onsetAt, peakAt, endAt }}
        complete={complete}
      />
      <SensorsCard {...card} sensorCount={sensorCount} lines={lines} />
      <RiseCard {...card} />
      <RetainCard {...card} />
      <FunnelCard {...card} />
      <ContextCard features={features} />
      <QualityCard {...card} />
      <DiurnalCard {...card} detectorVersion={detectorVersion} />
    </div>
  );
};

export default MeasureEventKpis;
