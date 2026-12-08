import { useMemo, useState } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { Media } from 'react-data-table-component';
import type { TableColumn } from 'react-data-table-component';
import { Spinner } from 'react-bootstrap';
import { useNavigate } from 'react-router';

import { useAuth } from '../../hooks/CoreAuthProvider';
import usePermissions from '../../hooks/usePermissions';
import PanelCard from '../components/ui/kit/PanelCard';
import { locationAddressLine, matchesLocationSearch } from '../components/location/locationSearch';
import SearchableDataTable, {
  selectedRowStyle,
  selectionColumn,
} from '../components/ui/kit/SearchableDataTable';
import { CUSTOMER_ADMIN, staffFlags, useAccess } from './access';
import { formatDate, formatRelativeTime } from './dateFormat';
import { getProjectTypeLabel } from './projectType';
import { repeatedTestId } from '../testIds';
import {
  locationFlagRowStyles,
  useLocationFlags,
} from '../components/location/locationFlags';
import {
  LOCATION_LIST_CLASS,
  LocationNameCell,
  isRecentMeasurement,
} from '../components/location/LocationListCells';

import {
  locationAccountColumn,
  useLocationAccounts,
} from '../components/location/LocationAccount';
import { untaggedRowClick } from './wholeRowClick';
import { sortLoadedFirst } from './overviewPreload';
import useIsMobile from '../components/ui/useIsMobile';
import { useMobileColumns } from '../components/ui/kit/mobileTable';
import './LocationsOverview.css';
import { locationPagePath } from './portalNav';
import {
  connectedRowFilter,
  listedLocationRows,
  selectedLocationsOf,
  type FlagsOf,
  type LocationAlarmSummary,
  type LocationRow,
} from './locationsOverviewModel';
import {
  useActiveAlarms,
  useLocationsOverviewData,
  useVisibleRowsFirst,
} from './useLocationsOverviewData';
import {
  ActiveAlarmsPanel,
  LocationsFilters,
  LocationsListCount,
  LocationsSelectionActions,
  usePaginationOptions,
} from './LocationsOverviewParts';

// The list helpers live in locationsOverviewModel.ts (shared with the data hook).
export { connectedRowFilter, mergeAlarmSummary, refreshRows } from './locationsOverviewModel';

type TFn = TFunction;

/**
 * Row colouring (classes in LocationsOverview.css): ProGeo orange = open
 * alarms, green = online, grey = offline or never measured.
 */
const ROW_CLASSES = {
  alarm: 'locations-row--alarm',
  online: 'locations-row--online',
  offline: 'locations-row--offline',
  none: 'locations-row--none',
};

type LocationState = keyof typeof ROW_CLASSES;

/** 25 rows by default - the rows are roomier than they were. */
export const OVERVIEW_ROWS_PER_PAGE = 25;
const OVERVIEW_ROWS_PER_PAGE_OPTIONS = [10, 25, 50, 100];

/** Online = a measurement within RECENT_MEASUREMENT_HOURS (as on /status and the device list). */
type Connectivity = 'online' | 'offline' | 'none';

export const locationConnectivity = (
  row: Pick<LocationRow, 'last_measurement_at'>,
  now: number = Date.now(),
): Connectivity => {
  if (!row.last_measurement_at) {
    return 'none';
  }
  return isRecentMeasurement(row.last_measurement_at, now)
    ? 'online'
    : 'offline';
};

/** The row colour - open alarms first, then online/offline. */
export const locationState = (
  row: Pick<LocationRow, 'last_measurement_at'>,
  summary: LocationAlarmSummary | undefined,
  now: number = Date.now(),
): LocationState =>
  summary && summary.count > 0 ? 'alarm' : locationConnectivity(row, now);

const CONNECTIVITY_KEYS: Record<Connectivity, string> = {
  online: 'locations_state_online',
  offline: 'locations_state_offline',
  none: 'locations_state_no_data',
};

/** Placeholder of a cell whose data is still loading - a soft bar, not a spinner. */
const CellLoading = ({
  testId,
  rowId,
  t,
}: {
  testId: string;
  rowId: number;
  t: TFn;
}) => (
  <span
    className="locations-cell-loading"
    role="status"
    aria-label={t('ui_loading')}
    {...repeatedTestId(testId, rowId)}
  />
);

/** A cell whose data could not be loaded: a dash, the reason as tooltip. */
const CellFailed = ({
  testId,
  rowId,
  t,
}: {
  testId: string;
  rowId: number;
  t: TFn;
}) => (
  <span
    className="location-list-muted"
    title={t('locations_row_failed')}
    {...repeatedTestId(testId, rowId)}
  >
    –
  </span>
);

/** A state cell while the row's details are loading - or failed to load. */
const StatePending = ({ row, failed, t }: { row: LocationRow; failed: boolean; t: TFn }) =>
  failed ? (
    <CellFailed testId="locations-state-failed" rowId={row.id} t={t} />
  ) : (
    <CellLoading testId="locations-state-loading" rowId={row.id} t={t} />
  );

/** The State column: a dot and Online / Offline / No data. */
const LocationStateCell = ({
  row,
  failed,
  t,
}: {
  row: LocationRow;
  failed: boolean;
  t: TFn;
}) => {
  if (row.measurement_count === undefined) {
    return <StatePending row={row} failed={failed} t={t} />;
  }
  const connectivity = locationConnectivity(row);
  return (
    <div
      className="locations-state"
      {...repeatedTestId('locations-state', row.id)}
    >
      <span
        className={`locations-state-dot locations-state-dot--${connectivity}`}
      />
      <span>{t(CONNECTIVITY_KEYS[connectivity])}</span>
    </div>
  );
};

/** The Alarm column: "2/3 active" with an orange dot, "–" without alarms. */
const LocationAlarmCell = ({
  row,
  summary,
  failed,
  t,
}: {
  row: LocationRow;
  summary: LocationAlarmSummary | undefined;
  failed: boolean;
  t: TFn;
}) => {
  if (!summary) {
    return failed ? (
      <CellFailed testId="locations-alarm-failed" rowId={row.id} t={t} />
    ) : (
      <CellLoading testId="locations-alarm-loading" rowId={row.id} t={t} />
    );
  }
  if (summary.count === 0) {
    return (
      <span
        className="location-list-muted"
        {...repeatedTestId('locations-alarm', row.id)}
      >
        –
      </span>
    );
  }
  return (
    <div
      className="locations-state locations-state--alarm"
      {...repeatedTestId('locations-alarm', row.id)}
    >
      <span className="locations-state-dot locations-state-dot--alarm" />
      <span>
        {t('locations_state_active', {
          active: summary.active,
          count: summary.count,
        })}
      </span>
    </div>
  );
};

/** The Last measurement column: how long ago (green while recent), the date as tooltip. */
const LastMeasurementCell = ({
  row,
  failed,
  t,
}: {
  row: LocationRow;
  failed: boolean;
  t: TFn;
}) => {
  if (row.measurement_count === undefined) {
    return failed ? (
      <CellFailed
        testId="locations-last-measurement-failed"
        rowId={row.id}
        t={t}
      />
    ) : (
      <CellLoading
        testId="locations-last-measurement-loading"
        rowId={row.id}
        t={t}
      />
    );
  }
  if (!row.last_measurement_at) {
    return (
      <span className="location-list-muted">
        {t('locations_never_measured')}
      </span>
    );
  }
  return (
    <span
      className={`location-list-muted${isRecentMeasurement(row.last_measurement_at) ? ' location-list-recent' : ''}`}
      title={formatDate(row.last_measurement_at, 'dateTime')}
      {...repeatedTestId('locations-last-measurement', row.id)}
    >
      {formatRelativeTime(row.last_measurement_at)}
    </span>
  );
};

/**
 * Phones: one narrow column instead of Zustand + Alarm - the online dot, and
 * the open alarm cases next to it ("2/3") when there are any.
 */
const LocationMobileStateCell = ({
  row,
  summary,
  failed,
  t,
}: {
  row: LocationRow;
  summary: LocationAlarmSummary | undefined;
  failed: boolean;
  t: TFn;
}) => {
  if (row.measurement_count === undefined) {
    return <StatePending row={row} failed={failed} t={t} />;
  }
  const connectivity = locationConnectivity(row);
  return (
    <span
      className="locations-mobile-state"
      title={t(CONNECTIVITY_KEYS[connectivity])}
      {...repeatedTestId('locations-state', row.id)}
    >
      <span
        className={`locations-state-dot locations-state-dot--${connectivity}`}
      />
      {summary && summary.count > 0 && (
        <span
          className="locations-mobile-alarm"
          {...repeatedTestId('locations-alarm', row.id)}
        >
          {summary.active}/{summary.count}
        </span>
      )}
    </span>
  );
};

/**
 * What each sortable column sorts by - null while the row's data is still
 * loading (sortLoadedFirst puts those last). The table sorts through this
 * (sortServer), so the rows on screen are known and loaded first.
 */
type SortValue = string | number | null;

/** Online first, then offline, never measured last (descending). */
const CONNECTIVITY_RANK: Record<Connectivity, number> = {
  online: 2,
  offline: 1,
  none: 0,
};

const detailsLoaded = (row: LocationRow) => row.measurement_count !== undefined;

const alarmSortValue = (_row: LocationRow, summary?: LocationAlarmSummary) =>
  summary ? summary.active * 10_000 + summary.count : null;

const SORT_VALUES = new Map<
  string,
  (row: LocationRow, summary: LocationAlarmSummary | undefined, t: TFn) => SortValue
>([
  ['project', (row) => row.project_id ?? null],
  ['customer-project', (row) => (row.customer_project_nr || '').toLowerCase()],
  ['name', (row) => (row.name || '').toLowerCase()],
  [
    'product',
    (row, _summary, t) =>
      row.project_type ? getProjectTypeLabel(t, row.project_type) : '',
  ],
  [
    'state',
    (row) => (detailsLoaded(row) ? CONNECTIVITY_RANK[locationConnectivity(row)] : null),
  ],
  ['alarm', alarmSortValue],
  ['mobile-state', alarmSortValue],
  [
    'last-measurement',
    (row) => (detailsLoaded(row) ? (row.last_measurement_at ?? '') : null),
  ],
]);

const sortValueOf = (
  columnId: string,
  row: LocationRow,
  summary: LocationAlarmSummary | undefined,
  t: TFn,
): SortValue => {
  const valueOf = SORT_VALUES.get(columnId);
  return valueOf ? valueOf(row, summary, t) : null;
};

/** Columns of the locations table: compact rows, details as a muted second line. */
const locationColumns = ({
  accounts,
  alarmSummary,
  failedDetails,
  failedAlarms,
  flagsOf,
  mobile,
  showCustomerProjectNr,
  t,
}: {
  /** Superusers: the account column, changeable (LocationAccount.tsx). */
  accounts: { names: ReadonlyMap<number, string>; canChange: boolean };
  /** Phone width: name and the compact state column only (LocationMobileStateCell). */
  mobile: boolean;
  /** Customer admins: the column of their own project numbers. */
  showCustomerProjectNr: boolean;
  alarmSummary: Record<string, LocationAlarmSummary>;
  /** Rows whose details / alarm summary could not be loaded. */
  failedDetails: Set<number>;
  failedAlarms: Set<number>;
  /** Staff: the switched-off flags (locationFlags.tsx) - null for everyone else. */
  flagsOf: FlagsOf;
  t: TFn;
}): TableColumn<LocationRow>[] => [
  {
    id: 'project',
    name: t('locations_col_project'),
    selector: (row) => row.project_id ?? 0,
    cell: (row) => (
      <span className="location-list-num">{row.project_id ?? '–'}</span>
    ),
    sortable: true,
    width: '90px',
  },
  {
    id: 'customer-project',
    name: t('locations_col_customer_project'),
    selector: (row) => row.customer_project_nr || '',
    cell: (row) =>
      row.customer_project_nr ? (
        <span className="location-list-num">{row.customer_project_nr}</span>
      ) : (
        <span className="location-list-muted">–</span>
      ),
    sortable: true,
    width: '150px',
    omit: !showCustomerProjectNr,
  },
  {
    id: 'name',
    name: t('locations_col_name'),
    selector: (row) => row.name || '',
    // The star pins the location as favorite; the address is the second line.
    cell: (row) => (
      <span
        className="location-list-name-wrap"
        {...repeatedTestId('locations-row', row.id)}
      >
        <LocationNameCell
          locationId={row.id}
          name={
            row.part_count ? (
              <>
                {row.name || '–'}
                {/* A merged project: one row for all its parts. */}
                <span
                  className="locations-group-badge"
                  {...repeatedTestId('locations-group-badge', row.id)}
                >
                  {t('locations_group_badge', { count: row.part_count })}
                </span>
              </>
            ) : row.merged_count ? (
              <>
                {row.name || '–'}
                {/* Staff: projects merged into this one (hidden from customers). */}
                <span
                  className="locations-group-badge"
                  {...repeatedTestId('locations-merged-badge', row.id)}
                >
                  {t('locations_merged_badge', { count: row.merged_count })}
                </span>
              </>
            ) : (
              row.name || '–'
            )
          }
          subline={locationAddressLine(row)}
          flags={flagsOf(row.id)}
          testKey={`location-${row.id}`}
        />
      </span>
    ),
    sortable: true,
    grow: 2.4,
    // Phones: the name takes what the expander and the state leave.
    minWidth: mobile ? '0' : '220px',
  },
  {
    id: 'product',
    name: t('locations_col_product'),
    selector: (row) =>
      row.project_type ? getProjectTypeLabel(t, row.project_type) : '',
    cell: (row) =>
      row.project_type ? (
        <span className="location-list-product">
          {getProjectTypeLabel(t, row.project_type)}
        </span>
      ) : (
        <span className="location-list-muted">–</span>
      ),
    sortable: true,
    width: '130px',
    hide: Media.MD,
  },
  locationAccountColumn<LocationRow>({
    t,
    ...accounts,
    refOf: (row) => ({ id: row.id, name: row.name, accountId: flagsOf(row.id)?.account_id }),
    testKey: (row) => `location-${row.id}`,
    // The table sorts through SORT_VALUES (sortServer) - the names aren't there.
    sortable: false,
    width: '170px',
    hide: Media.MD,
    omit: !accounts.canChange,
  }),
  {
    id: 'state',
    name: t('locations_col_state'),
    // Online first, then offline, never measured last.
    selector: (row) => CONNECTIVITY_RANK[locationConnectivity(row)],
    cell: (row) => (
      <LocationStateCell row={row} failed={failedDetails.has(row.id)} t={t} />
    ),
    sortable: true,
    width: '130px',
    omit: mobile,
  },
  {
    id: 'alarm',
    name: t('locations_col_alarm'),
    selector: (row) => alarmSummary[String(row.id)]?.active ?? -1,
    cell: (row) => (
      <LocationAlarmCell
        row={row}
        summary={alarmSummary[String(row.id)]}
        failed={failedAlarms.has(row.id)}
        t={t}
      />
    ),
    sortable: true,
    width: '130px',
    omit: mobile,
  },
  {
    id: 'mobile-state',
    name: t('locations_col_state'),
    cell: (row) => (
      <LocationMobileStateCell
        row={row}
        summary={alarmSummary[String(row.id)]}
        failed={failedDetails.has(row.id)}
        t={t}
      />
    ),
    sortable: true,
    right: true,
    // "ZUSTAND" and the sort arrow fit (84px cut the heading off).
    width: '104px',
    omit: !mobile,
  },
  {
    id: 'last-measurement',
    name: t('locations_col_last_measurement'),
    selector: (row) => row.last_measurement_at ?? '',
    cell: (row) => (
      <LastMeasurementCell row={row} failed={failedDetails.has(row.id)} t={t} />
    ),
    sortable: true,
    // "vor 11 Monaten und 30 Tagen" on one line.
    width: '200px',
    hide: Media.SM,
  },
];

/** Row colors by state (see locationState). */
const rowStylesFor = (alarmSummary: Record<string, LocationAlarmSummary>) =>
  (Object.keys(ROW_CLASSES) as LocationState[]).map((state) => ({
    when: (row: LocationRow) =>
      locationState(row, alarmSummary[String(row.id)]) === state,
    classNames: [ROW_CLASSES[state]],
  }));


/** The table sort (sortServer): column id and direction. */
type SortState = { id: string; ascending: boolean } | null;

/** What the user may do in the overview (the backend checks the same). */
const useOverviewPermissions = () => {
  const auth = useAuth();
  const { hasPermission } = usePermissions();
  return {
    // Customer admins get a column with the customer's own project numbers.
    showCustomerProjectNr: useAccess().can(CUSTOMER_ADMIN),
    // Backend: /v1/alarm/active/ requires module_measurements_enabled.
    canListAlarms: hasPermission('module_measurements_enabled'),
    // Checkboxes in the rows: "Assign to user" and "Merge projects" for the selection.
    canSelect: hasPermission('module_locations_selectable'),
    // The selection's buttons, each with its own permission.
    canMerge: hasPermission('module_locations_mergable'),
    canAssign: hasPermission('module_user_invitable'),
    // "Only objects with connected devices": a device feature - staff, or
    // module_devices_enabled (like the device overview). Without it the
    // switch is hidden and every object is listed.
    canFilterConnected:
      staffFlags(auth?.user).isStaffOrSuperuser ||
      hasPermission('module_devices_enabled'),
  };
};

/** Search, "only connected", sort and page of the locations table. */
const useOverviewQuery = () => {
  const [searchText, setSearchText] = useState('');
  const [onlyConnected, setOnlyConnected] = useState(true);
  // The table sorts through us (sortServer): the rows on screen are known.
  const [sort, setSort] = useState<SortState>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [rowsPerPage, setRowsPerPage] = useState(OVERVIEW_ROWS_PER_PAGE);
  // Toggled to send the table back to page 1 (a new sort or search).
  const [resetPage, setResetPage] = useState(false);
  const toFirstPage = () => {
    setCurrentPage(1);
    setResetPage((current) => !current);
  };
  return {
    searchText,
    onlyConnected,
    sort,
    currentPage,
    rowsPerPage,
    resetPage,
    setOnlyConnected,
    setCurrentPage,
    search: (value: string) => {
      setSearchText(value);
      toFirstPage();
    },
    sortBy: (columnId: string | number | undefined, direction: string) => {
      setSort({ id: String(columnId), ascending: direction === 'asc' });
      toFirstPage();
    },
    changeRowsPerPage: (newPerPage: number, page: number) => {
      setRowsPerPage(newPerPage);
      setCurrentPage(page);
    },
  };
};

type OverviewQuery = ReturnType<typeof useOverviewQuery>;

/**
 * Search and "only connected" filter the loaded rows (no request), then the
 * sort - and the ids of the rows on screen.
 */
const useShownRows = ({
  rows,
  alarmSummary,
  connectedOnly,
  query: { searchText, sort, currentPage, rowsPerPage },
}: {
  rows: LocationRow[];
  alarmSummary: Record<string, LocationAlarmSummary>;
  connectedOnly: boolean;
  query: OverviewQuery;
}) => {
  const { t } = useTranslation();
  const listedRows = useMemo(() => listedLocationRows(rows), [rows]);
  const filteredRows = useMemo(() => {
    const connected = connectedOnly ? connectedRowFilter(rows) : () => true;
    return listedRows.filter(
      (row) => connected(row) && matchesLocationSearch(row, searchText),
    );
  }, [rows, listedRows, connectedOnly, searchText]);
  const sortedRows = useMemo(
    () =>
      sort
        ? sortLoadedFirst(
            filteredRows,
            (row) => sortValueOf(sort.id, row, alarmSummary[String(row.id)], t),
            sort.ascending,
          )
        : filteredRows,
    [filteredRows, sort, alarmSummary, t],
  );
  // The rows on screen go to the front of the loading queue - after a new
  // page, sort or search they don't wait for the rest of the list.
  const visibleIds = useMemo(() => {
    const start = (currentPage - 1) * rowsPerPage;
    return sortedRows.slice(start, start + rowsPerPage).map((row) => row.id);
  }, [sortedRows, currentPage, rowsPerPage]);
  return { listedRows, filteredRows, sortedRows, visibleIds };
};

/** The checked rows and the dialog their bar opened. */
const useLocationSelection = (rows: LocationRow[]) => {
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [dialog, setDialog] = useState<'assign' | 'merge' | null>(null);
  const selectedLocations = useMemo(
    () => selectedLocationsOf(rows, selected),
    [rows, selected],
  );
  return {
    selected,
    setSelected,
    dialog,
    setDialog,
    selectedLocations,
    clear: () => setSelected(new Set()),
  };
};

/** Columns, phone expander, row styles, paging texts and row click of the locations table. */
const useLocationsTable = ({
  canSelect,
  selected,
  onSelect,
  filteredRows,
  ...cells
}: {
  canSelect: boolean;
  selected: Set<number>;
  onSelect: (selected: Set<number>) => void;
  filteredRows: LocationRow[];
  alarmSummary: Record<string, LocationAlarmSummary>;
  failedDetails: Set<number>;
  failedAlarms: Set<number>;
  flagsOf: FlagsOf;
  showCustomerProjectNr: boolean;
}) => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const paginationOptions = usePaginationOptions();
  const mobile = useIsMobile();
  const { names, canChange } = useLocationAccounts();
  // Phones: name and the compact state in the row, the rest in its expander.
  const selection = useMemo(
    () => ({
      rowKey: (row: LocationRow) => row.id,
      selected,
      onChange: onSelect,
    }),
    [selected, onSelect],
  );
  const { columns, expandable } = useMobileColumns(
    [
      ...(canSelect ? [selectionColumn(selection, filteredRows)] : []),
      ...locationColumns({ ...cells, accounts: { names, canChange }, mobile, t }),
    ],
    canSelect
      ? ['__selected', 'name', 'mobile-state']
      : ['name', 'mobile-state'],
  );
  // The stripes first (purgeable red, switched off grey): the table keeps the
  // style of the last matching rule, so the state colour stays.
  const conditionalRowStyles = [
    ...locationFlagRowStyles((row: LocationRow) => cells.flagsOf(row.id)),
    ...rowStylesFor(cells.alarmSummary),
    ...(canSelect ? [selectedRowStyle(selection)] : []),
  ];
  return {
    columns,
    expandable,
    conditionalRowStyles,
    paginationOptions,
    openRow: (row: LocationRow) => navigate(locationPagePath(row)),
  };
};

const LocationsOverview = () => {
  const { t } = useTranslation();
  const {
    showCustomerProjectNr,
    canListAlarms,
    canSelect,
    canMerge,
    canAssign,
    canFilterConnected,
  } = useOverviewPermissions();
  const query = useOverviewQuery();
  const active = useActiveAlarms();
  const {
    rows,
    loading,
    alarmSummary,
    failedDetails,
    failedAlarms,
    listLoaded,
    preloaded,
    preload,
    fetchLocations,
  } = useLocationsOverviewData();
  const selection = useLocationSelection(rows);

  const { listedRows, filteredRows, sortedRows, visibleIds } = useShownRows({
    rows,
    alarmSummary,
    connectedOnly: canFilterConnected && query.onlyConnected,
    query,
  });
  useVisibleRowsFirst(visibleIds, listLoaded, preload.enqueue);

  // Staff: switched-off locations striped (grey), purgeable ones red.
  const { flagsOf } = useLocationFlags([
    ...rows.map((row) => row.id),
    ...(active.activeAlarms ?? []).map((row) => row.location.id),
  ]);

  const table = useLocationsTable({
    canSelect,
    selected: selection.selected,
    onSelect: selection.setSelected,
    filteredRows,
    alarmSummary,
    failedDetails,
    failedAlarms,
    flagsOf,
    showCustomerProjectNr,
  });

  const filters = (
    <LocationsFilters
      searchText={query.searchText}
      onSearch={query.search}
      canFilterConnected={canFilterConnected}
      onlyConnected={query.onlyConnected}
      onOnlyConnected={query.setOnlyConnected}
      canListAlarms={canListAlarms}
      loadingActive={active.loadingActive}
      onActiveAlarms={active.fetchActiveAlarms}
      onLocationsChanged={fetchLocations}
    />
  );

  return (
    <div className="locations-overview" data-testid="page-location-overview">
      <h2 className="locations-overview-heading">{t('locations_title')}</h2>

      {active.activeAlarms && (
        <ActiveAlarmsPanel
          alarms={active.activeAlarms}
          truncated={active.activeTruncated}
          flagsOf={flagsOf}
          onClose={active.closeActiveAlarms}
        />
      )}

      {/* The filters left-aligned in the panel head, right above the table -
          no extra title row; the count on the right. */}
      <PanelCard
        testId="locations-list"
        title={filters}
        actions={
          !loading && (
            <LocationsListCount
              refreshing={listLoaded && preloaded < rows.length}
              preloaded={preloaded}
              total={rows.length}
              shown={filteredRows.length}
              listed={listedRows.length}
            />
          )
        }
      >
        {/* Rows keep DataTable's own keyboard handling (Enter on a focused row). */}
        <div
          className={LOCATION_LIST_CLASS}
          onClick={untaggedRowClick(sortedRows, table.openRow)}
          data-testid="locations-table"
        >
          <SearchableDataTable
            columns={table.columns}
            data={sortedRows}
            hideSearch
            {...table.expandable}
            sortServer
            onSort={(column, direction) => query.sortBy(column.id, direction)}
            pagination
            paginationResetDefaultPage={query.resetPage}
            paginationPerPage={query.rowsPerPage}
            paginationRowsPerPageOptions={OVERVIEW_ROWS_PER_PAGE_OPTIONS}
            paginationComponentOptions={table.paginationOptions}
            onChangePage={(page) => query.setCurrentPage(page)}
            onChangeRowsPerPage={query.changeRowsPerPage}
            progressPending={loading}
            progressComponent={
              <div className="locations-empty">
                <Spinner size="sm" animation="border" />
              </div>
            }
            noDataComponent={
              <div className="locations-empty">{t('locations_empty')}</div>
            }
            highlightOnHover
            pointerOnHover
            conditionalRowStyles={table.conditionalRowStyles}
            onRowClicked={table.openRow}
          />
        </div>
      </PanelCard>

      <LocationsSelectionActions
        canSelect={canSelect}
        locations={selection.selectedLocations}
        dialog={selection.dialog}
        onDialog={selection.setDialog}
        canMerge={canMerge}
        canAssign={canAssign}
        onClear={selection.clear}
      />
    </div>
  );
};

export default LocationsOverview;
