import { useCallback, useMemo, useState } from 'react';
import { Spinner } from 'react-bootstrap';
import { ListCheck } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import KpiStrip from '../../components/ui/kit/KpiStrip';
import PanelCard from '../../components/ui/kit/PanelCard';
import PillButton from '../../components/ui/kit/PillButton';
import SearchableDataTable, { progeoTableStyles } from '../../components/ui/kit/SearchableDataTable';
import SegmentedControl from '../../components/ui/kit/SegmentedControl';
import {
  deadTotals,
  filterRows,
  largestRows,
  STATUS_ORDER,
  totalsByStatus,
  usageKpis,
  type DatabaseRow,
  type Filter,
  type Status,
} from './databaseUsage';
import {
  LargestCard,
  SelectedIdsModal,
  StatusCard,
  UsageAlerts,
  UsageHead,
  UsageProgress,
  usageColumns,
} from './DatabaseUsageParts';
import { useDatabaseUsage } from './useDatabaseUsage';
import './StaffInsights.css';

/**
 * Staff (sidebar: Database usage): how the project databases are used - by
 * status (pie: count or storage), the largest ones and every database in a
 * table. Dead databases have no devices or never received a measurement.
 * Data: GET /v1/database-usage/ - the cached result, else built chunk by
 * chunk (a few databases per request, as /device/statistics/): the tiles,
 * charts and table fill up with every chunk, a bar shows the progress.
 * Refresh builds it anew.
 */
const DatabaseUsageView = () => {
  const { t } = useTranslation();
  const { usage, rows, progress, error, loading, refresh } = useDatabaseUsage();
  const [filter, setFilter] = useState<Filter>('all');
  // Selected databases (by name) - also those the filter hides; "Show
  // selected IDs" lists them for the wipe script.
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [idsShown, setIdsShown] = useState<DatabaseRow[] | null>(null);

  const statusLabel = useCallback((status: Status) => t(`dbu_status_${status}`), [t]);
  // While a build runs, no rows yet means: still scanning.
  const emptyText = progress || loading ? t('dbu_waiting') : t('dbu_empty');
  // Counted from the rows - while a build runs, those of the chunks so far.
  const totals = useMemo(() => totalsByStatus(rows), [rows]);
  const dead = deadTotals(totals).databases;
  const shownRows = useMemo(() => filterRows(rows, filter), [rows, filter]);
  const selectedRows = useMemo(() => rows.filter((row) => selected.has(row.database)), [rows, selected]);
  const largest = useMemo(() => largestRows(rows), [rows]);

  const filterOptions: Array<{ value: Filter; label: string }> = [
    { value: 'all', label: t('dbu_filter_all', { count: rows.length }) },
    { value: 'dead', label: t('dbu_filter_dead', { count: dead }) },
    ...STATUS_ORDER.filter((status) => totals[status].databases > 0).map((status) => ({
      value: status,
      label: `${statusLabel(status)} (${totals[status].databases})`,
    })),
  ];

  return (
    <div className="staff-insights" data-testid="page-database-usage">
      <UsageHead usage={usage} loading={loading} onRefresh={refresh} />

      {progress && <UsageProgress progress={progress} />}
      <UsageAlerts error={error} usage={usage} />

      <KpiStrip tiles={usageKpis(t, usage, rows, totals, progress)} testId="database-usage-kpis" />

      <div className="staff-insights-grid">
        <StatusCard
          usage={usage}
          totals={totals}
          emptyText={emptyText}
          statusLabel={statusLabel}
          onSelect={setFilter}
        />

        <LargestCard usage={usage} largest={largest} emptyText={emptyText} statusLabel={statusLabel} />
      </div>

      <PanelCard title={t('dbu_table_title')} testId="database-usage-table">
        <SearchableDataTable
          columns={usageColumns(t, statusLabel)}
          data={shownRows}
          keyField="database"
          defaultSortFieldId="size"
          defaultSortAsc={false}
          pagination
          paginationPerPage={50}
          paginationRowsPerPageOptions={[25, 50, 100, 500]}
          customStyles={progeoTableStyles}
          progressPending={loading && !usage}
          progressComponent={<div className="py-4"><Spinner animation="border" size="sm" /></div>}
          noDataComponent={<div className="small text-muted py-3">{emptyText}</div>}
          selection={{ rowKey: (row) => row.database, selected, onChange: setSelected }}
          toolbar={
            <div className="d-flex flex-wrap align-items-center gap-2">
              <SegmentedControl
                options={filterOptions}
                value={filter}
                onChange={(value) => setFilter(value as Filter)}
                testId="database-usage-filter"
              />
              <PillButton
                label={t('dbu_show_ids', { count: selectedRows.length })}
                icon={<ListCheck />}
                onClick={() => setIdsShown(selectedRows)}
                disabled={selectedRows.length === 0}
                variant="ghost"
                testId="database-usage-show-ids"
              />
              {selectedRows.length > 0 && (
                <PillButton
                  label={t('dbu_clear_selection')}
                  onClick={() => setSelected(new Set())}
                  variant="ghost"
                  testId="database-usage-clear-selection"
                />
              )}
            </div>
          }
          testId="database-usage-rows"
        />
      </PanelCard>

      <SelectedIdsModal rows={idsShown} onHide={() => setIdsShown(null)} />
    </div>
  );
};

export default DatabaseUsageView;
