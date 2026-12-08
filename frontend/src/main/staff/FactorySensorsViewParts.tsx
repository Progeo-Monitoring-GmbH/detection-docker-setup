import { useMemo, useState } from 'react';
import type { TFunction } from 'i18next';
import { Spinner } from 'react-bootstrap';
import { CloudArrowDown, PlusLg } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import { useAirtableEnabled } from '../../../hooks/usePermissions';
import KpiStrip from '../../components/ui/kit/KpiStrip';
import PanelCard from '../../components/ui/kit/PanelCard';
import PillButton from '../../components/ui/kit/PillButton';
import PillSelect from '../../components/ui/kit/PillSelect';
import SearchableDataTable from '../../components/ui/kit/SearchableDataTable';
import SegmentedControl from '../../components/ui/kit/SegmentedControl';
import {
  SENSOR_STATUSES,
  sensorStatus,
  type FactorySensorRow,
  type SensorsOverview,
  type SensorStatus,
  type UnmatchedMeasurement,
} from './factorySensors';
import {
  sensorColumns,
  unmatchedColumns,
  type Prefill,
} from './factorySensorColumns';

export const ALL = 'all';

const KPI_COLORS: Partial<
  Record<SensorStatus | 'ohne_werkswert' | 'ohne_r_werk', string>
> = {
  ok: 'var(--fs-ok)',
  pruefen: 'var(--fs-check)',
  defekt: 'var(--fs-defect)',
  unbekannt: 'var(--fs-unclear)',
  ohne_r_werk: 'var(--fs-check)',
};

/** The search labels shared by the page's tables. */
const tableLabels = (t: TFunction) => ({
  placeholder: t('fs_search'),
  count: (shown: number, total: number) =>
    t('fs_search_count', { shown, total }),
  noMatches: t('fs_no_matches'),
});

type HeaderProps = {
  data: SensorsOverview | null;
  project: string;
  setProject: (project: string) => void;
  onImport: () => void;
  onCreate: () => void;
};

/** The page's header: the project filter, the Airtable import and "create". */
export const FactorySensorsHeader = ({
  data,
  project,
  setProject,
  onImport,
  onCreate,
}: HeaderProps) => {
  const { t } = useTranslation();
  // The import reads Airtable - hidden without it configured.
  const airtable = useAirtableEnabled();
  return (
    <PanelCard
      title={t('fs_title')}
      testId="factory-sensors-header"
      actions={
        <div className="fs-header-actions">
          <PillSelect
            label={t('fs_col_projekt')}
            options={[
              { value: ALL, label: t('fs_all_projects') },
              ...(data?.projekte ?? []).map((value) => ({
                value,
                label: value,
              })),
            ]}
            value={project}
            onChange={setProject}
            testId="factory-sensors-project"
          />
          {airtable && (
            <PillButton
              label={t('fs_import_title')}
              icon={<CloudArrowDown size={12} />}
              variant="ghost"
              onClick={onImport}
              testId="factory-sensors-import"
            />
          )}
          <PillButton
            label={t('fs_create_title')}
            icon={<PlusLg size={12} />}
            variant="accent"
            onClick={onCreate}
            testId="factory-sensors-add"
          />
        </div>
      }
    >
      <div className="staff-insights-subtitle">
        {t('fs_subtitle', { tolerance: data?.toleranz_prozent ?? 5 })}
      </div>
    </PanelCard>
  );
};

/** The figures: the sensors per status and those without factory values. */
export const FactorySensorKpis = ({
  counts,
}: {
  counts: SensorsOverview['kennzahlen'] | undefined;
}) => {
  const { t } = useTranslation();
  const kpis = (
    ['sensoren', ...SENSOR_STATUSES, 'ohne_werkswert', 'ohne_r_werk'] as const
  ).map((key) => ({
    label: t(`fs_kpi_${key}`),
    value: counts ? String(counts[key]) : '–',
    valueColor: counts && counts[key] > 0 ? KPI_COLORS[key] : undefined,
    testId: `factory-sensors-kpi-${key}`,
  }));
  return (
    <PanelCard
      bodyClassName="staff-insights-strip"
      testId="factory-sensors-kpis"
    >
      <KpiStrip tiles={kpis} />
    </PanelCard>
  );
};

/** The status filter above the sensors table. */
const StatusFilter = ({
  status,
  setStatus,
}: {
  status: SensorStatus | typeof ALL;
  setStatus: (status: SensorStatus | typeof ALL) => void;
}) => {
  const { t } = useTranslation();
  return (
    <SegmentedControl
      options={[ALL, ...SENSOR_STATUSES].map((value) => ({
        value,
        label: value === ALL ? t('fs_status_all') : t(`fs_status_${value}`),
      }))}
      value={status}
      onChange={(value) => setStatus(value as SensorStatus | typeof ALL)}
      testId="factory-sensors-status"
    />
  );
};

/** The sensors with their newest measurement, filtered by status. */
export const SensorsPanel = ({
  data,
  onHistory,
}: {
  data: SensorsOverview | null;
  onHistory: (row: FactorySensorRow) => void;
}) => {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const [status, setStatus] = useState<SensorStatus | typeof ALL>(ALL);
  const rows = useMemo(
    () =>
      (data?.sensoren ?? []).filter(
        (row) => status === ALL || sensorStatus(row) === status,
      ),
    [data, status],
  );
  const columns = useMemo(
    () => sensorColumns(t, locale, onHistory),
    [locale, t, onHistory],
  );
  return (
    <PanelCard title={t('fs_sensors')} testId="factory-sensors-panel">
      {data === null ? (
        <Spinner size="sm" />
      ) : (
        <SearchableDataTable
          columns={columns}
          data={rows}
          testId="factory-sensors-table"
          labels={tableLabels(t)}
          toolbar={<StatusFilter status={status} setStatus={setStatus} />}
          onRowClicked={(row) => onHistory(row)}
          pointerOnHover
          defaultSortFieldId="projekt"
          pagination
          paginationPerPage={50}
          mobileColumns={['sensor', 'status', 'actions']}
          columnWidthsKey="factory_sensors"
          noDataComponent={
            <div className="progeo-table-empty">{t('fs_empty')}</div>
          }
        />
      )}
    </PanelCard>
  );
};

/** The site measurements that found no factory values. */
export const UnmatchedPanel = ({
  rows,
  onCreate,
}: {
  rows: UnmatchedMeasurement[];
  onCreate: (prefill: Prefill) => void;
}) => {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const columns = useMemo(
    () => unmatchedColumns(t, locale, onCreate),
    [locale, t, onCreate],
  );
  return (
    <PanelCard
      title={t('fs_unmatched_title')}
      testId="factory-sensors-unmatched-panel"
    >
      <div className="staff-insights-subtitle mb-2">
        {t('fs_unmatched_hint')}
      </div>
      <SearchableDataTable
        columns={columns}
        data={rows}
        testId="factory-sensors-unmatched"
        labels={tableLabels(t)}
        pagination
        paginationPerPage={25}
        mobileColumns={['sensor', 'zeit', 'action']}
      />
    </PanelCard>
  );
};
