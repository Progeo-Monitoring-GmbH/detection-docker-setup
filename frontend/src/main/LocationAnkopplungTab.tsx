import { useMemo, useState } from 'react';
import { useOutletContext } from 'react-router';
import { useTranslation } from 'react-i18next';
import { Spinner } from 'react-bootstrap';
import { useAuth } from '../../hooks/CoreAuthProvider.tsx';
import { useRequest } from '../hooks/useRequest';
import PanelCard from '../components/ui/kit/PanelCard';
import SearchableDataTable, {
  ROW_CLICK,
  selectedRowStyle,
  type SearchableColumn,
} from '../components/ui/kit/SearchableDataTable';
import { byNumberNullsLast as byNumber } from '../components/ui/kit/sortNullsLast';
import { repeatedTestId } from '../testIds';
import type { PortalOutletContext } from './LocationPortalLayout';
import { formatDate } from './dateFormat';
import {
  couplingRows,
  electrodesOf,
  formatMillivolt,
  type CouplingAnswer,
  type CouplingElectrode,
  type CouplingRow,
} from './couplingRuns';
import './LocationAnkopplungTab.css';

type Translate = ReturnType<typeof useTranslation>['t'];

const tableLabels = (t: Translate) => ({
  placeholder: t('ankopplung_search'),
  clear: t('ankopplung_search_clear'),
  count: (shown: number, total: number) => t('ankopplung_count', { shown, total }),
  noMatches: t('ankopplung_no_match'),
});

const runColumns = (t: Translate): SearchableColumn<CouplingRow>[] => [
  {
    id: 'measured',
    name: t('ankopplung_col_time'),
    selector: (row) => row.measured,
    sortable: true,
    cell: (row) => (
      <strong {...ROW_CLICK} {...repeatedTestId('ankopplung-run', row.id)}>
        {formatDate(row.measured, 'dateTime')}
      </strong>
    ),
    searchText: (row) => formatDate(row.measured, 'dateTime'),
    width: '160px',
  },
  {
    id: 'section',
    name: t('ankopplung_col_section'),
    selector: (row) => row.section,
    sortable: true,
    cell: (row) => <strong {...ROW_CLICK}>{row.section}</strong>,
  },
  {
    id: 'electrodes',
    name: t('ankopplung_col_electrodes'),
    selector: (row) => row.electrodes,
    sortable: true,
    cell: (row) => (
      <span {...ROW_CLICK} className={row.electrodes < row.total ? 'ankopplung-incomplete' : undefined}>
        {row.electrodes} / {row.total}
      </span>
    ),
  },
  {
    id: 'ohne',
    name: t('ankopplung_col_mean_ohne'),
    selector: (row) => row.meanOhne ?? 0,
    sortable: true,
    sortFunction: byNumber((row) => row.meanOhne),
    format: (row) => formatMillivolt(row.meanOhne),
    right: true,
  },
  {
    id: 'mit',
    name: t('ankopplung_col_mean_mit'),
    selector: (row) => row.meanMit ?? 0,
    sortable: true,
    sortFunction: byNumber((row) => row.meanMit),
    format: (row) => formatMillivolt(row.meanMit),
    right: true,
  },
  {
    id: 'max_diff',
    name: t('ankopplung_col_max_diff'),
    selector: (row) => row.maxDiff ?? 0,
    sortable: true,
    sortFunction: byNumber((row) => row.maxDiff),
    format: (row) => formatMillivolt(row.maxDiff),
    right: true,
  },
  {
    id: 'signal',
    name: t('ankopplung_col_signal'),
    selector: (row) => row.stempel.signalu ?? 0,
    sortable: true,
    sortFunction: byNumber((row) => row.stempel.signalu ?? null),
    format: (row) => (row.stempel.signalu == null ? '–' : row.stempel.signalu.toFixed(2)),
    right: true,
  },
];

const electrodeColumns = (t: Translate): SearchableColumn<CouplingElectrode>[] => [
  {
    id: 'name',
    name: t('ankopplung_col_electrode'),
    selector: (row) => row.name,
    sortable: true,
    sortFunction: (a, b) => a.order - b.order,
    cell: (row) => <strong>{row.name}</strong>,
  },
  {
    id: 'ohne',
    name: t('ankopplung_col_ohne'),
    selector: (row) => row.ohne,
    sortable: true,
    format: (row) => formatMillivolt(row.ohne),
    right: true,
  },
  {
    id: 'mit',
    name: t('ankopplung_col_mit'),
    selector: (row) => row.mit,
    sortable: true,
    format: (row) => formatMillivolt(row.mit),
    right: true,
  },
  {
    id: 'differenz',
    name: t('ankopplung_col_diff'),
    selector: (row) => row.differenz,
    sortable: true,
    format: (row) => formatMillivolt(row.differenz),
    right: true,
  },
];

/** The electrodes of the selected run. */
const RunElectrodes = ({ answer, run }: { answer: CouplingAnswer; run: CouplingRow }) => {
  const { t } = useTranslation();
  const device = answer.devices.find((candidate) => candidate.id === run.device);
  const electrodes = useMemo(() => electrodesOf(run, device), [run, device]);
  const columns = useMemo(() => electrodeColumns(t), [t]);
  const missing = run.missing.map((order) => device?.points[order - 1] ?? String(order));
  return (
    <PanelCard
      title={t('ankopplung_run_title', { section: run.section, time: formatDate(run.measured, 'dateTime') })}
      testId="ankopplung-electrodes"
    >
      {missing.length > 0 && (
        <p className="ankopplung-missing" data-testid="ankopplung-missing">
          {t('ankopplung_missing', { count: missing.length, names: missing.join(', ') })}
        </p>
      )}
      <SearchableDataTable
        columns={columns}
        data={electrodes}
        keyField="order"
        defaultSortFieldId="name"
        testId="ankopplung-electrode-table"
        labels={tableLabels(t)}
        mobileColumns={['name', 'differenz']}
        dense
      />
    </PanelCard>
  );
};

/**
 * "Ankopplung" route (geologger locations): the logger's coupling checks of
 * its electrodes - one run per measuring cycle and section, shown here
 * instead of among the measurements. A run's row opens its electrodes.
 */
const LocationAnkopplungTab = () => {
  const { t } = useTranslation();
  const auth = useAuth();
  const { locationId } = useOutletContext<PortalOutletContext>();
  const { data: answer, loading, error } = useRequest<CouplingAnswer>(
    Number.isFinite(locationId) ? `/v1/location/${locationId}/coupling-runs/` : null,
    { auth },
  );
  const rows = useMemo(() => couplingRows(answer), [answer]);
  const columns = useMemo(() => runColumns(t), [t]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const selected = rows.find((row) => row.id === selectedId) ?? null;
  const selectedKeys = useMemo(() => new Set(selectedId == null ? [] : [selectedId]), [selectedId]);

  return (
    <div className="d-flex flex-column gap-4" data-testid="page-location-ankopplung">
      <PanelCard title={t('ankopplung_title')} testId="ankopplung-runs">
        <p className="ankopplung-intro">{t('ankopplung_intro')}</p>
        {loading && !answer ? (
          <Spinner animation="border" size="sm" data-testid="ankopplung-loading" />
        ) : error ? (
          <p className="text-danger" data-testid="ankopplung-error">{t('ankopplung_error')}</p>
        ) : rows.length === 0 ? (
          <p className="ankopplung-empty" data-testid="ankopplung-empty">{t('ankopplung_empty')}</p>
        ) : (
          <SearchableDataTable
            columns={columns}
            data={rows}
            keyField="id"
            defaultSortFieldId="measured"
            defaultSortAsc={false}
            testId="ankopplung-table"
            labels={tableLabels(t)}
            mobileColumns={['measured', 'section']}
            onRowClicked={(row) => setSelectedId(row.id === selectedId ? null : row.id)}
            conditionalRowStyles={[selectedRowStyle({ rowKey: (row: CouplingRow) => row.id, selected: selectedKeys })]}
            pointerOnHover
            highlightOnHover
            pagination
            paginationPerPage={25}
            dense
          />
        )}
        {answer && rows.length >= answer.limit && (
          <p className="ankopplung-limit">{t('ankopplung_limit', { limit: answer.limit })}</p>
        )}
      </PanelCard>
      {answer && selected && <RunElectrodes answer={answer} run={selected} />}
    </div>
  );
};

export default LocationAnkopplungTab;
