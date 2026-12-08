import { useCallback, useDeferredValue, useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { Spinner } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';
import ConfirmDialog from '../components/ui/kit/ConfirmDialog';
import PanelCard from '../components/ui/kit/PanelCard';
import KpiStrip from '../components/ui/kit/KpiStrip';
import { matchesLocationSearch } from '../components/location/locationSearch';
import SearchableDataTable from '../components/ui/kit/SearchableDataTable';
import {
  locationFlagRowStyles,
  useLocationFlags,
} from '../components/location/locationFlags';
import { LOCATION_LIST_CLASS } from '../components/location/LocationListCells';
import { useLocationAccounts } from '../components/location/LocationAccount';
import { untaggedRowClick } from './wholeRowClick';
import './LocationVerwaltungView.css';
import { locationPagePath } from './portalNav';
import {
  verwaltungKpis,
  verwaltungRowKey,
  type VerwaltungRow,
} from './locationVerwaltungModel';
import {
  useLocationPermissions,
  useVerwaltungPurge,
  useVerwaltungRows,
} from './useVerwaltungData';
import {
  revokeMessageValues,
  verwaltungColumns,
  VerwaltungFilters,
  VerwaltungObjectsTitle,
  VerwaltungPermissionsDialog,
} from './LocationVerwaltungParts';

// The pure helpers live in locationVerwaltungModel.ts (shared with the hooks).
export {
  accessUserLabel,
  pickableUsers,
  verwaltungKpis,
  verwaltungRowKey,
} from './locationVerwaltungModel';

/**
 * Search and status filter of the rows. The list has every location of
 * every account (~1000 rows): typing updates the field at once, the rows
 * follow when React has time.
 */
const useFilteredRows = (rows: VerwaltungRow[]) => {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('Alle');
  const deferredSearch = useDeferredValue(search);
  const filtered = useMemo(() => {
    return rows.filter((row) => {
      if (statusFilter !== 'Alle' && row.status !== statusFilter) {
        return false;
      }
      return matchesLocationSearch(
        {
          name: row.name,
          project_id: row.nr,
          customer_project_nr: row.customer_project_nr,
          city: row.city,
          plz: row.plz,
          address: row.address,
          owner: row.owner,
        },
        deferredSearch,
      );
    });
  }, [rows, deferredSearch, statusFilter]);
  return { search, setSearch, statusFilter, setStatusFilter, filtered };
};

/** The KPI tiles: all objects, then the critical, alarm and watch ones. */
const kpiTilesOf = (
  t: ReturnType<typeof useTranslation>['t'],
  kpis: ReturnType<typeof verwaltungKpis>,
  total: number,
) => [
  { label: t('verwaltung_kpi_total'), value: String(total) },
  {
    label: t('ui_severity_kritisch'),
    value: String(kpis.kritisch),
    valueColor: '#C44D26',
  },
  {
    label: t('ui_severity_alarm'),
    value: String(kpis.alarm),
    valueColor: '#EB633B',
  },
  {
    label: t('ui_severity_beobachten'),
    value: String(kpis.beobachten),
    valueColor: '#9A7208',
  },
];

/**
 * Verwaltung (Objektverwaltung): a cross-tenant admin dashboard - every
 * ProgeoLocation across every Account, not just the staff user's own bound
 * one. Backed by the new staff-only LocationViewSet.admin_overview action.
 */
const LocationVerwaltungView = () => {
  const { t } = useTranslation();
  const { rows, setRows, loading, total, loadingMore, denied, reload } =
    useVerwaltungRows();
  const { search, setSearch, statusFilter, setStatusFilter, filtered } =
    useFilteredRows(rows);
  const rowIds = useMemo(() => rows.map((row) => row.id), [rows]);
  // Switched-off locations striped grey, purgeable ones red.
  const { flagsOf } = useLocationFlags(rowIds);
  const navigate = useNavigate();
  const kpis = useMemo(() => verwaltungKpis(rows), [rows]);

  const openRow = useCallback(
    (row: VerwaltungRow) => navigate(locationPagePath({ id: row.id, project_id: row.nr })),
    [navigate],
  );
  const { purgeBusy, togglePurgeable } = useVerwaltungPurge(flagsOf, setRows);
  const perms = useLocationPermissions();
  const { loadPerms } = perms;
  const { names: accountNames, canChange: canChangeAccount } = useLocationAccounts();

  const allColumns = useMemo(
    () =>
      verwaltungColumns({
        t,
        flagsOf,
        purgeBusy,
        onTogglePurgeable: togglePurgeable,
        onPermissions: loadPerms,
        accounts: { names: accountNames, canChange: canChangeAccount },
      }),
    [accountNames, canChangeAccount, flagsOf, loadPerms, purgeBusy, t, togglePurgeable],
  );
  // Phones: object and status in the row, the rest (purge, permissions too) in its expander.
  const rowStyles = useMemo(
    () => locationFlagRowStyles((row: VerwaltungRow) => flagsOf(row.id)),
    [flagsOf],
  );
  const paginationOptions = {
    rowsPerPageText: t('locations_rows_per_page'),
    rangeSeparatorText: t('locations_range_separator'),
  };

  if (denied) {
    return (
      <PanelCard title={t('verwaltung_title')} testId="page-verwaltung">
        <div
          className="location-verwaltung-muted"
          data-testid="verwaltung-denied"
        >
          {t('verwaltung_denied')}
        </div>
      </PanelCard>
    );
  }

  return (
    <div className="location-verwaltung" data-testid="page-verwaltung">
      {loading ? (
        <div
          className="d-flex justify-content-center py-5 text-muted"
          data-testid="verwaltung-loading"
        >
          <Spinner animation="border" />
        </div>
      ) : (
        <>
          <KpiStrip
            tiles={kpiTilesOf(t, kpis, total ?? rows.length)}
            testId="verwaltung-kpis"
          />

          <PanelCard
            testId="verwaltung-objects"
            title={
              <VerwaltungObjectsTitle
                shown={filtered.length}
                loaded={rows.length}
                total={total}
                loadingMore={loadingMore}
              />
            }
            actions={
              <VerwaltungFilters
                search={search}
                onSearch={setSearch}
                statusFilter={statusFilter}
                onStatusFilter={setStatusFilter}
                onLocationsChanged={reload}
              />
            }
          >
            {filtered.length === 0 ? (
              <div
                className="location-verwaltung-muted location-verwaltung-empty"
                data-testid="verwaltung-empty"
              >
                {t('verwaltung_no_objects')}
              </div>
            ) : (
              // Rows keep DataTable's own keyboard handling (Enter on a focused row);
              // clicks on untagged cell content open the object too.
              <div
                className={LOCATION_LIST_CLASS}
                onClick={untaggedRowClick(filtered, openRow, verwaltungRowKey)}
                data-testid="verwaltung-table"
              >
                <SearchableDataTable
                  columns={allColumns}
                  data={filtered}
                  hideSearch
                  keyField="key"
                  mobileColumns={['object', 'status']}
                  conditionalRowStyles={rowStyles}
                  pagination
                  paginationPerPage={50}
                  paginationRowsPerPageOptions={[25, 50, 100, 250]}
                  paginationComponentOptions={paginationOptions}
                  defaultSortFieldId="nr"
                  highlightOnHover
                  pointerOnHover
                  onRowClicked={openRow}
                  dense
                />
              </div>
            )}
          </PanelCard>
        </>
      )}

      {perms.permsFor && (
        <VerwaltungPermissionsDialog row={perms.permsFor} perms={perms} />
      )}
      {/* After the permissions dialog: it stacks above it (z-index 80 over 75). */}
      <ConfirmDialog
        testId="verwaltung-permissions-revoke-dialog"
        show={perms.revokeTarget !== null}
        title={t('rechte_revoke_title')}
        message={t('rechte_revoke_object_message', revokeMessageValues(perms))}
        confirmLabel={t('rechte_revoke')}
        cancelLabel={t('rechte_cancel')}
        confirming={perms.revoking}
        onCancel={() => perms.setRevokeTarget(null)}
        onConfirm={perms.removeRule}
      />
    </div>
  );
};

export default LocationVerwaltungView;
