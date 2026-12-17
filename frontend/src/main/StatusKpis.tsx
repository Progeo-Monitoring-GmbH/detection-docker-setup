import { useEffect, useMemo, useState } from 'react';
import { Spinner } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';
import KpiStrip from '../components/ui/kit/KpiStrip';
import type { SensorHeatmapResponse } from '../components/device/sensorHeatmapTypes';
import { formatRelativeTime, formatTimeUntil } from './dateFormat';
import {
  type AnlageStatus,
  severityColor,
  type VerdachtsstelleCluster,
} from './locationStatusData';
import {
  anlageColor,
  highestReadingOf,
  kpiSummaryOf,
  objektstatusOf,
  rangeWindow,
} from './locationStatusViewData';
import { formatRatio, formatReading, formatThreshold } from '../components/device/readingUnit';
import useReadingUnit from '../components/device/useReadingUnit';

type Anlage = AnlageStatus;

/** Reporting: the next measurement is expected (and counted down). */
const REPORTING = new Set<Anlage['state']>(['online', 'mostly', 'partial']);

const Loading = () => {
  const { t } = useTranslation();
  return (
    <div
      className="d-flex justify-content-center py-5 text-muted"
      data-testid="status-loading"
    >
      <Spinner animation="border" className="me-2" /> {t('ui_loading')}
    </div>
  );
};

/** Now, every 30 s while `ticking` - at least `now`. */
const useTileClock = (ticking: boolean, now: number) => {
  const [clock, setClock] = useState(() => Date.now());
  useEffect(() => {
    if (!ticking) {
      return undefined;
    }
    const timer = window.setInterval(() => setClock(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, [ticking]);
  return Math.max(now, clock);
};

/** The Anlage tile's note: its newest measurement and (online) when the
 * next one is expected - or how long it is overdue. */
const useAnlageNote = (anlage: Anlage, tileNow: number) => {
  const { t } = useTranslation();
  const next = REPORTING.has(anlage.state) ? anlage.next : null;
  const last =
    anlage.last != null
      ? t('status_kpi_anlage_last', {
          time: formatRelativeTime(anlage.last, tileNow),
        })
      : t('status_kpi_anlage_last_unknown');
  // "nächste in 4 Minuten" - overdue: "nächste überfällig (erwartet vor 3 Minuten)".
  const upcoming =
    next != null &&
    (next > tileNow
      ? t('status_kpi_anlage_next', { time: formatTimeUntil(next, tileNow) })
      : t('status_kpi_anlage_next_overdue', {
          time: formatRelativeTime(next, tileNow),
        }));
  return [last, upcoming].filter(Boolean).join(' · ');
};

/** Object status, open Verdachtsstellen, highest reading and whether the
 * installation reports (a measurement in the last 24 h) - with the time
 * since its newest measurement. */
const StatusKpis = ({
  clusters,
  openSuspicions,
  threshold,
  history,
  isLatest,
  rangeDays,
  anlage,
  now,
}: {
  clusters: VerdachtsstelleCluster[];
  /** The open Verdachtsstellen as the panel shows them (the computed
   * points); null: one per sensor. */
  openSuspicions: number | null;
  threshold: number | null;
  /** The history shown - the highest reading is the picked range's. */
  history: SensorHeatmapResponse | null;
  /** "Letzte Messung": the newest value per sensor instead of a range. */
  isLatest: boolean;
  rangeDays: number;
  anlage: Anlage;
  /** When the history arrived - the end of the range. */
  now: number;
}) => {
  const { t } = useTranslation();
  // The Anlage tile counts down to the next measurement: its own clock,
  // so the rest of the page doesn't re-render every 30 s.
  const tileNow = useTileClock(
    REPORTING.has(anlage.state) && anlage.next != null,
    now,
  );
  const anlageNote = useAnlageNote(anlage, tileNow);
  const { unit } = useReadingUnit();
  const { worstSeverity, openCount } = kpiSummaryOf(clusters, openSuspicions);
  const { highestReading, highestRatio, highestPulldown, highestThreshold } = useMemo(
    () =>
      highestReadingOf(history, isLatest ? null : rangeWindow(now, rangeDays, 0), threshold),
    [history, isLatest, now, rangeDays, threshold],
  );
  const anlageLoading = anlage.state === 'loading';
  const objektstatus = objektstatusOf(worstSeverity, openCount, anlage.state);

  return (
    <KpiStrip
      testId="status-kpis"
      tiles={[
        {
          testId: 'status-kpi-objektstatus',
          label: t('status_kpi_objektstatus'),
          value: objektstatus.valueKey ? t(objektstatus.valueKey) : '–',
          note: objektstatus.noteKey
            ? t(objektstatus.noteKey, objektstatus.noteOptions ?? {})
            : undefined,
          valueColor: objektstatus.color ?? severityColor(worstSeverity),
        },
        {
          testId: 'status-kpi-verdachtsstellen',
          label: t('status_kpi_verdachtsstellen'),
          value: String(openCount),
          unit: t('status_kpi_active_unit'),
        },
        {
          testId: 'status-kpi-max-value',
          label: t('status_kpi_max_value'),
          // Customers: the ratio to the threshold ("1,24x"); staff may pick mV / Ω.
          value:
            unit === 'ratio'
              ? formatRatio(highestRatio)
              : formatReading(highestReading, { unit, pulldown: highestPulldown }),
          note:
            unit !== 'ratio' && highestThreshold != null
              ? t('status_kpi_max_value_threshold', {
                  threshold: formatThreshold(highestThreshold, { unit, pulldown: highestPulldown }),
                })
              : t('status_kpi_max_value_ratio_note'),
        },
        {
          testId: 'status-kpi-anlage',
          label: t('status_kpi_anlage'),
          value: anlageLoading
            ? '–'
            : t(`status_kpi_anlage_${anlage.state}` as const),
          // Several devices: how many of them report ("4/5").
          unit:
            !anlageLoading && anlage.total != null && anlage.total > 1
              ? t('status_kpi_anlage_devices', { online: anlage.online, total: anlage.total })
              : undefined,
          note: anlageLoading ? undefined : anlageNote,
          valueColor: anlageColor(anlage.state),
        },
      ]}
    />
  );
};

/** The KPI strip - a spinner while the Verdachtsstellen or the history
 * load, nothing without permission to see them. */
export const StatusKpiSection = ({
  loading,
  denied,
  ...kpis
}: Parameters<typeof StatusKpis>[0] & {
  loading: boolean;
  denied: boolean;
}) => {
  if (loading) {
    return <Loading />;
  }
  return denied ? null : <StatusKpis {...kpis} />;
};
