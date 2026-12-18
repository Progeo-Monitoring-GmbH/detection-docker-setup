import { useMemo, useState } from 'react';
import { Spinner } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../hooks/CoreAuthProvider.tsx';
import ThresholdTrendChart from '../components/device/ThresholdTrendChart';
import type { TrendMarker } from '../components/device/ThresholdTrendModel';
import PanelCard from '../components/ui/kit/PanelCard';
import PlotHelp from '../components/ui/PlotHelp';
import { staffFlags } from './access';
import { dateLocale, PRETTY_LOCALE } from './dateFormat';
import './ZeitreihePanel.css';
import {
  ACTIVE_RANGE,
  byPeak,
  byRange,
  SILENT_RANGE,
  type ZeitreiheSensor,
} from './zeitreiheSensors';
import useReadingUnit from '../components/device/useReadingUnit';
import useZeitreiheShown from './useZeitreiheShown';
import {
  ZeitreiheActions,
  zeitreiheColumns,
  zeitreiheSeries,
  ZeitreiheTable,
} from './ZeitreiheParts';

const NO_HIDDEN = new Set<string>();
const NO_CHANGES: readonly TrendMarker[] = [];

type TableKind = 'triggered' | 'active' | 'silent';

/** Which sensors each table lists - and in which order. */
const TABLES: {
  kind: TableKind;
  rows: (sensors: ZeitreiheSensor[]) => ZeitreiheSensor[];
}[] = [
  {
    kind: 'triggered',
    rows: (sensors) =>
      sensors.filter((sensor) => sensor.triggered).sort(byPeak),
  },
  {
    kind: 'active',
    rows: (sensors) => sensors.filter((sensor) => sensor.active).sort(byRange),
  },
  {
    kind: 'silent',
    rows: (sensors) =>
      sensors.filter((sensor) => sensor.silent).sort((a, b) => byRange(b, a)),
  },
];

/**
 * "Messwerte im Zeitverlauf": a few sensors at a time instead of all of them
 * - by default the triggered ones, then the most active
 * (defaultZeitreiheIds). Three linked tables list the sensors that are
 * triggered (a value above the threshold), active (large span) or silent
 * (hardly any change) - a sensor can be in several. A row click adds the
 * sensor to the plot (or removes it), hovering a row, a line or a legend
 * entry highlights it. "Nur ausgelöste Sensoren" plots exactly the
 * triggered ones; "Zurücksetzen" goes back to the default.
 *
 * The first entry is the selected sensor (picked on the plan, else the top
 * one) - bolder, marked "selected" in the legend, its table rows tinted. "Glättung" (on by default) merges
 * readings close together into their mean; off, every reading shows.
 */
const ZeitreihePanel = ({
  loading,
  sensors,
  selectedSensorId = null,
  requestedIds = null,
  onShownChange,
  changeLines = NO_CHANGES,
}: {
  loading: boolean;
  sensors: ZeitreiheSensor[];
  /** The sensor picked on the plan: added to the plot as its first entry. */
  selectedSensorId?: number | null;
  /** The entries to show (an escalation's quick link) - taken over whenever
   * they change, as if picked; unknown ones are left out. */
  requestedIds?: string[] | null;
  /** The entries shown, whenever they change - the page keeps them for an
   * escalation (statusViewState.ts). */
  onShownChange?: (ids: string[]) => void;
  /** When the threshold or a pull resistance changed: a vertical line each
   * (useSettingChanges / settingChanges.ts). */
  changeLines?: readonly TrendMarker[];
}) => {
  const { t, i18n } = useTranslation();
  const { unit: readingUnit } = useReadingUnit();
  const auth = useAuth();
  // "Aktive" and "Ruhige Sensoren" are an analysis aid for ProGeo staff;
  // customers get the triggered sensors only.
  const tables = staffFlags(auth?.user).isStaffOrSuperuser
    ? TABLES
    : TABLES.filter(({ kind }) => kind === 'triggered');
  const [smooth, setSmooth] = useState(true);
  const shown = useZeitreiheShown({
    sensors,
    selectedSensorId,
    requestedIds,
    onShownChange,
  });
  const { shownIds, primaryId, highlighted, setHighlighted, toggleSensor } = shown;

  const series = zeitreiheSeries(shownIds, shown.byId, shown.colorOf, highlighted);

  const columns = useMemo(
    () =>
      zeitreiheColumns({ t, readingUnit, colorOf: shown.colorOf }),
    // colorOf follows shownIds.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [t, shown.shownKey, readingUnit],
  );

  const tableHint: Record<TableKind, string> = {
    triggered: t('status_zeitreihe_triggered_hint'),
    active: t('status_zeitreihe_active_hint', { percent: ACTIVE_RANGE * 100 }),
    silent: t('status_zeitreihe_silent_hint', { percent: SILENT_RANGE * 100 }),
  };
  const hasSensors = sensors.length > 0;

  return (
    <PanelCard
      testId="zeitreihe"
      title={t('status_zeitreihe_title')}
      actions={
        <div className="d-flex align-items-center gap-2 flex-wrap">
          {!loading && hasSensors && (
            <ZeitreiheActions
              shown={shownIds.length}
              total={sensors.length}
              triggered={shown.triggeredIds.length}
              onlyTriggered={shown.onlyTriggered}
              onToggleOnlyTriggered={shown.toggleOnlyTriggered}
              customized={shown.customized}
              onReset={shown.reset}
              smooth={smooth}
              onToggleSmooth={() => setSmooth((on) => !on)}
            />
          )}
          <PlotHelp topic="status_zeitreihe" testId="zeitreihe-help" />
        </div>
      }
    >
      {loading ? (
        <div
          className="d-flex justify-content-center py-5 text-muted"
          data-testid="zeitreihe-loading"
        >
          <Spinner animation="border" className="me-2" /> {t('ui_loading')}
        </div>
      ) : (
        <div
          className="d-flex flex-column gap-3"
          data-testid="zeitreihe-content"
        >
          <ThresholdTrendChart
            series={series}
            hiddenSeries={NO_HIDDEN}
            onToggleSeries={toggleSensor}
            emptyLabel={
              hasSensors
                ? t('status_zeitreihe_nothing_shown')
                : t('status_zeitreihe_empty')
            }
            meanOfLabel={(count) => t('status_zeitreihe_mean_of', { count })}
            thresholdLabel={t('status_zeitreihe_threshold_legend')}
            markers={changeLines}
            markerLabel={t('setting_change_legend')}
            highlightedId={highlighted}
            onHighlight={setHighlighted}
            smooth={smooth}
            primaryId={primaryId}
            primaryLabel={t('status_zeitreihe_selected')}
            locale={dateLocale(i18n.language) ?? PRETTY_LOCALE}
          />

          {hasSensors && (
            <div
              className="zeitreihe-tables"
              data-testid="zeitreihe-tables"
              onMouseLeave={() => setHighlighted(null)}
            >
              {tables.map(({ kind, rows }) => (
                <ZeitreiheTable
                  key={kind}
                  kind={kind}
                  hint={tableHint[kind]}
                  data={rows(sensors)}
                  columns={columns}
                  primaryId={primaryId}
                  highlighted={highlighted}
                  onToggle={toggleSensor}
                  onHighlight={setHighlighted}
                />
              ))}
            </div>
          )}
          {hasSensors && (
            <div className="zeitreihe-hint">
              {t('status_zeitreihe_table_click')}
            </div>
          )}
        </div>
      )}
    </PanelCard>
  );
};

export default ZeitreihePanel;
