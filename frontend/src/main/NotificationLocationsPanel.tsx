import { useCallback, useState } from 'react';
import { Form, Spinner } from 'react-bootstrap';
import { ArrowRepeat } from 'react-bootstrap-icons';
import { type TableColumn } from 'react-data-table-component';
import SearchableDataTable from '../components/ui/kit/SearchableDataTable';
import { useTranslation } from 'react-i18next';
import PanelCard from '../components/ui/kit/PanelCard';
import PillButton from '../components/ui/kit/PillButton';
import SegmentedControl from '../components/ui/kit/SegmentedControl';
import {
  isLocationOff,
  locationOffRowStyle,
  useLocationFlags,
  type LocationFlags,
} from '../components/location/locationFlags';
import './NotificationLocationsPanel.css';
import {
  matches,
  useNotificationLocations,
  type Counts,
  type Filter,
  type NotificationLocation,
} from './NotificationLocationsPanelData';
import useNotificationLocationColumns from './NotificationLocationsPanelColumns';

export type { NotificationLocation } from './NotificationLocationsPanelData';

/**
 * Device statistics -> "Benachrichtigungen pro Objekt": the locations whose
 * notifications are switched off (ProgeoLocation.notifications_disabled, the
 * default) with a switch per row - staff switch them on one after another.
 * Disabled locations still get their cases and logged messages; only
 * nothing is sent (helper/outbound.py). A switched row stays in the list
 * until the next reload, so a slip of the finger is undone in place.
 */
const NotificationLocationsPanel = () => {
  const { t } = useTranslation();
  const [filter, setFilter] = useState<Filter>('disabled');
  const [search, setSearch] = useState('');
  const { rows, counts, loading, setLoading, load, busy, toggle } =
    useNotificationLocations(filter);
  const flagsFor = useRowFlags(rows);
  const columns = useNotificationLocationColumns(busy, flagsFor, toggle);

  const needle = search.trim().toLowerCase();
  const visible = needle ? rows.filter((row) => matches(row, needle)) : rows;

  return (
    <PanelCard
      testId="notification-locations"
      title={t('notification_locations_title')}
      actions={
        <NotificationLocationsActions
          filter={filter}
          counts={counts}
          loading={loading}
          onFilter={(value) => {
            if (value !== filter) {
              setLoading(true);
              setFilter(value);
            }
          }}
          onRefresh={() => {
            setLoading(true);
            load();
          }}
        />
      }
    >
      <div className="small notification-locations-muted mb-2">
        {t('notification_locations_hint')}
      </div>
      <Form.Control
        size="sm"
        type="search"
        className="notification-locations-search mb-2"
        placeholder={t('notification_locations_search')}
        value={search}
        onChange={(event) => setSearch(event.target.value)}
        data-testid="notification-locations-search"
      />
      <NotificationLocationsTable
        columns={columns}
        rows={visible}
        loading={loading}
        flagsFor={flagsFor}
      />
    </PanelCard>
  );
};

/**
 * The striped "switched off" rows like every location table: the store
 * (purge mark included), until it answers the row's own switch.
 */
const useRowFlags = (rows: NotificationLocation[]) => {
  const { flagsOf } = useLocationFlags(rows.map((row) => row.id));
  return useCallback(
    (row: NotificationLocation): LocationFlags => ({
      purgeable: null,
      ...flagsOf(row.id),
      notifications_disabled: row.notifications_disabled,
    }),
    [flagsOf],
  );
};

const NotificationLocationsTable = ({
  columns,
  rows,
  loading,
  flagsFor,
}: {
  columns: TableColumn<NotificationLocation>[];
  rows: NotificationLocation[];
  loading: boolean;
  flagsFor: (row: NotificationLocation) => LocationFlags;
}) => {
  const { t } = useTranslation();
  return (
    <SearchableDataTable
      columns={columns}
      data={rows}
      hideSearch
      dense
      conditionalRowStyles={[
        locationOffRowStyle((row: NotificationLocation) =>
          isLocationOff(flagsFor(row)),
        ),
      ]}
      pagination
      paginationPerPage={15}
      paginationRowsPerPageOptions={[15, 30, 50, 100]}
      progressPending={loading}
      progressComponent={<TableLoading />}
      noDataComponent={
        <div
          className="small text-muted py-2"
          data-testid="notification-locations-empty"
        >
          {t('notification_locations_empty')}
        </div>
      }
    />
  );
};

const TableLoading = () => {
  const { t } = useTranslation();
  return (
    <div className="d-flex align-items-center gap-2 text-muted py-3">
      <Spinner animation="border" size="sm" />
      {t('ui_loading')}
    </div>
  );
};

/** The card's header: the filter (with its counts) and refresh. */
const NotificationLocationsActions = ({
  filter,
  counts,
  loading,
  onFilter,
  onRefresh,
}: {
  filter: Filter;
  counts: Counts | null;
  loading: boolean;
  onFilter: (filter: Filter) => void;
  onRefresh: () => void;
}) => {
  const { t } = useTranslation();
  const filterOptions = [
    {
      value: 'disabled',
      label: t('notification_locations_filter_disabled', {
        count: counts?.disabled ?? 0,
      }),
    },
    {
      value: 'enabled',
      label: t('notification_locations_filter_enabled', {
        count: counts?.enabled ?? 0,
      }),
    },
    { value: 'all', label: t('notification_locations_filter_all') },
  ];
  return (
    <div className="d-flex align-items-center gap-2 flex-wrap">
      <SegmentedControl
        options={filterOptions}
        value={filter}
        onChange={(value) => onFilter(value as Filter)}
        disabled={loading}
        testId="notification-locations-filter"
      />
      <PillButton
        variant="ghost"
        icon={
          loading ? (
            <Spinner animation="border" size="sm" />
          ) : (
            <ArrowRepeat size={14} />
          )
        }
        label={t('device_stats_refresh')}
        onClick={onRefresh}
        disabled={loading}
        testId="notification-locations-refresh"
      />
    </div>
  );
};

export default NotificationLocationsPanel;
