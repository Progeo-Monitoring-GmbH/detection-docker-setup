import type { TFunction } from 'i18next';
import { BoxArrowUpRight, ClockHistory, PlusLg } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import PillButton from '../../components/ui/kit/PillButton';
import {
  ROW_CLICK,
  type SearchableColumn,
} from '../../components/ui/kit/SearchableDataTable';
import { byNumberNullsLast } from '../../components/ui/kit/sortNullsLast';
import { formatDate } from '../dateFormat';
import { repeatedTestId } from '../../testIds';
import {
  adminUrl,
  formatDelta,
  formatOhm,
  nrHint,
  sensorStatus,
  type FactorySensorRow,
  type UnmatchedMeasurement,
} from './factorySensors';
import { StatusBadge } from './FactorySensorStatus';

/** Project and sensor to start the create dialog with. */
export type Prefill = { projekt?: string; sensor?: string };

/** The project number column - the same in both tables. */
const projectColumn = <Row extends { projekt: string }>(
  t: TFunction,
): SearchableColumn<Row> => ({
  id: 'projekt',
  name: t('fs_col_projekt'),
  selector: (row) => Number(row.projekt),
  format: (row) => row.projekt,
  sortable: true,
  width: '96px',
});

/** The sensor: project, number (with Airtable's), band and tag. */
const sensorIdentityColumns = (
  t: TFunction,
): SearchableColumn<FactorySensorRow>[] => [
  projectColumn(t),
  {
    id: 'sensor',
    name: t('fs_col_sensor'),
    selector: (row) => row.sensor,
    cell: (row) => (
      <span {...ROW_CLICK}>
        <span className="fw-bold">{row.sensor}</span>
        {nrHint(row) && (
          <span className="fs-nr-hint" title={t('fs_col_airtable_nr')}>
            {nrHint(row)}
          </span>
        )}
      </span>
    ),
    searchText: (row) => `${row.sensor} ${row.airtable_nr ?? ''}`,
    sortable: true,
    width: '120px',
  },
  {
    id: 'band',
    name: t('fs_col_band'),
    selector: (row) => row.band ?? '',
    format: (row) => row.band ?? '–',
    sortable: true,
  },
  {
    id: 'tag_uid',
    name: t('fs_col_tag_uid'),
    selector: (row) => row.tag_uid ?? '',
    format: (row) => row.tag_uid ?? '–',
    sortable: true,
    grow: 1.5,
  },
];

/** The factory value R_Werk - marked while it is missing. */
const rWerkColumn = (
  t: TFunction,
  locale: string,
): SearchableColumn<FactorySensorRow> => ({
  id: 'r_werk_ohm',
  name: t('fs_col_r_werk_ohm'),
  selector: (row) => row.r_werk_ohm ?? 0,
  cell: (row) =>
    row.r_werk_ohm == null ? (
      <span
        className="fs-missing"
        title={t('fs_r_werk_missing_hint')}
        {...repeatedTestId('factory-sensors-r-werk-missing', row.id)}
      >
        {t('fs_r_werk_missing')}
      </span>
    ) : (
      formatOhm(row.r_werk_ohm, locale)
    ),
  searchText: (row) =>
    row.r_werk_ohm == null
      ? t('fs_r_werk_missing')
      : formatOhm(row.r_werk_ohm, locale),
  sortFunction: byNumberNullsLast((row: FactorySensorRow) => row.r_werk_ohm),
  sortable: true,
  right: true,
});

/** The newest site measurement: when, its deviation and the status. */
const lastMeasurementColumns = (
  t: TFunction,
  locale: string,
): SearchableColumn<FactorySensorRow>[] => [
  {
    id: 'zeit',
    name: t('fs_col_last'),
    selector: (row) => row.letzte_messung?.zeit ?? '',
    format: (row) =>
      row.letzte_messung ? formatDate(row.letzte_messung.zeit) : '–',
    sortable: true,
    grow: 1.4,
  },
  {
    id: 'delta',
    name: t('fs_col_delta'),
    selector: (row) => row.letzte_messung?.delta_prozent ?? 0,
    cell: (row) => (
      <span className="fw-bold" {...ROW_CLICK}>
        {formatDelta(row.letzte_messung?.delta_prozent, locale)}
      </span>
    ),
    searchText: (row) => formatDelta(row.letzte_messung?.delta_prozent, locale),
    sortable: true,
    sortFunction: byNumberNullsLast(
      (row: FactorySensorRow) => row.letzte_messung?.delta_prozent ?? null,
    ),
    right: true,
  },
  {
    id: 'status',
    name: t('fs_col_status'),
    selector: (row) => sensorStatus(row),
    cell: (row) => (
      <StatusBadge
        status={sensorStatus(row)}
        testId="factory-sensors-status-badge"
        testKey={row.id}
      />
    ),
    searchText: (row) => t(`fs_status_${sensorStatus(row)}`),
    sortable: true,
  },
];

/** A sensor's buttons: its history and its Django admin page. */
const SensorRowActions = ({
  row,
  onHistory,
}: {
  row: FactorySensorRow;
  onHistory: (row: FactorySensorRow) => void;
}) => {
  const { t } = useTranslation();
  return (
    <span className="fs-row-actions">
      <button
        type="button"
        className="progeo-icon-button"
        title={t('fs_history')}
        aria-label={t('fs_history')}
        onClick={() => onHistory(row)}
        {...repeatedTestId('factory-sensors-history', row.id)}
      >
        <ClockHistory size={14} />
      </button>
      <a
        className="progeo-icon-button"
        href={adminUrl(row.id)}
        target="_blank"
        rel="noreferrer"
        title={t('fs_admin_edit')}
        aria-label={t('fs_admin_edit')}
      >
        <BoxArrowUpRight size={13} />
      </a>
    </span>
  );
};

/** The columns of the factory sensors table. */
export const sensorColumns = (
  t: TFunction,
  locale: string,
  onHistory: (row: FactorySensorRow) => void,
): SearchableColumn<FactorySensorRow>[] => [
  ...sensorIdentityColumns(t),
  rWerkColumn(t, locale),
  ...lastMeasurementColumns(t, locale),
  {
    id: 'messungen',
    name: t('fs_col_count'),
    selector: (row) => row.messungen,
    sortable: true,
    right: true,
    width: '96px',
  },
  {
    id: 'actions',
    name: '',
    width: '96px',
    ignoreRowClick: true,
    cell: (row) => <SensorRowActions row={row} onHistory={onHistory} />,
  },
];

/** What was measured on site, when and by whom. */
const unmatchedMeasurementColumns = (
  t: TFunction,
  locale: string,
): SearchableColumn<UnmatchedMeasurement>[] => [
  projectColumn(t),
  {
    id: 'sensor',
    name: t('fs_col_sensor'),
    selector: (row) => row.sensor,
    cell: (row) => <span className="fw-bold">{row.sensor}</span>,
    searchText: (row) => row.sensor,
    sortable: true,
    width: '96px',
  },
  {
    id: 'zeit',
    name: t('fs_col_zeit'),
    selector: (row) => row.zeit,
    format: (row) => formatDate(row.zeit),
    sortable: true,
    grow: 1.4,
  },
  {
    id: 'r_ohm',
    name: t('fs_col_r_ohm'),
    selector: (row) => row.r_ohm ?? 0,
    format: (row) => formatOhm(row.r_ohm, locale),
    sortable: true,
    right: true,
  },
  {
    id: 'r_status',
    name: t('fs_col_r_status'),
    selector: (row) => t(`fs_r_status_${row.r_status}`),
    sortable: true,
  },
  {
    id: 'geraet',
    name: t('fs_col_geraet'),
    selector: (row) => row.geraet,
    sortable: true,
  },
  {
    id: 'benutzer',
    name: t('fs_col_benutzer'),
    selector: (row) => row.benutzer ?? '',
    format: (row) => row.benutzer ?? '–',
    sortable: true,
  },
];

/** The columns of the measurements without factory values. */
export const unmatchedColumns = (
  t: TFunction,
  locale: string,
  onCreate: (prefill: Prefill) => void,
): SearchableColumn<UnmatchedMeasurement>[] => [
  ...unmatchedMeasurementColumns(t, locale),
  {
    id: 'action',
    name: '',
    grow: 1.4,
    ignoreRowClick: true,
    cell: (row) =>
      row.werkswert_vorhanden ? (
        <span className="fs-later" title={t('fs_unmatched_later_hint')}>
          {t('fs_unmatched_later')}
        </span>
      ) : (
        <PillButton
          label={t('fs_unmatched_create')}
          icon={<PlusLg size={12} />}
          variant="ghost"
          onClick={() => onCreate({ projekt: row.projekt, sensor: row.sensor })}
          testId="factory-sensors-unmatched-create"
          testKey={String(row.id)}
        />
      ),
  },
];
