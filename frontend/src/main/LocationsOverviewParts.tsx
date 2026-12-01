import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import DataTable from 'react-data-table-component';
import type { TableColumn } from 'react-data-table-component';
import { Alert, Form, Spinner } from 'react-bootstrap';
import { Bell, Search, XLg } from 'react-bootstrap-icons';
import { useNavigate } from 'react-router';

import PanelCard from '../components/ui/kit/PanelCard';
import PillButton from '../components/ui/kit/PillButton';
import { progeoTableStyles } from '../components/ui/kit/SearchableDataTable';
import FloatingActionBar from '../components/ui/kit/FloatingActionBar';
import AirtableSyncButton from '../components/device/AirtableSyncButton';
import {
  LocationFlagIcons,
  locationFlagRowStyles,
} from '../components/location/locationFlags';
import {
  LOCATION_LIST_CLASS,
  TwoLineCell,
} from '../components/location/LocationListCells';
import { repeatedTestId } from '../testIds';
import AssignLocationsModal from './AssignLocationsModal';
import MergeProjectsModal from './MergeProjectsModal';
import { formatDate } from './dateFormat';
import { mergeBlocker, type SelectedLocation } from './locationSelection';
import type { ActiveAlarm, FlagsOf } from './locationsOverviewModel';
import { locationPagePath } from './portalNav';
import { untaggedRowClick } from './wholeRowClick';

/** Alarm status labels of the backend (ProgeoAlarm.Status) - translated. */
const ALARM_STATUS_KEYS: Record<string, string> = {
  neu: 'ui_neu',
  quittiert: 'ui_quittiert',
  geloest: 'ui_geloest',
};

/** Columns of the active alarms list (a row opens its location's alarms). */
const activeAlarmColumnsFor = (
  flagsOf: FlagsOf,
  t: TFunction,
): TableColumn<ActiveAlarm>[] => [
  {
    name: t('locations_col_triggered'),
    selector: (row) => row.triggered_at ?? '',
    format: (row) => formatDate(row.triggered_at, 'dateTime'),
    sortable: true,
    width: '160px',
  },
  {
    name: t('locations_col_project'),
    selector: (row) => row.location.project_id ?? '-',
    sortable: true,
    width: '110px',
  },
  {
    name: t('locations_col_location'),
    selector: (row) => row.location.name || '-',
    cell: (row) => (
      <span
        className="location-list-name-wrap"
        {...repeatedTestId('locations-active-alarm', row.id)}
      >
        <TwoLineCell
          primary={
            <>
              <LocationFlagIcons
                flags={flagsOf(row.location.id)}
                testKey={`active-alarm-${row.id}`}
              />
              {row.location.name || '–'}
            </>
          }
          secondary={row.location.city || undefined}
        />
      </span>
    ),
    sortable: true,
    grow: 1.6,
  },
  {
    name: t('locations_col_device'),
    selector: (row) => row.device.display_name,
    sortable: true,
    grow: 1.2,
  },
  {
    name: t('locations_col_sensor'),
    selector: (row) => row.sensor_id ?? 0,
    format: (row) => (row.sensor_id != null ? `S${row.sensor_id}` : '-'),
    sortable: true,
    width: '90px',
  },
  {
    name: t('locations_col_value'),
    selector: (row) => row.max_value ?? 0,
    format: (row) =>
      row.max_value != null
        ? `${row.max_value}${row.threshold != null ? ` / ${row.threshold}` : ''}`
        : '-',
    sortable: true,
    width: '120px',
  },
  {
    name: t('locations_col_status'),
    selector: (row) => row.status ?? '-',
    format: (row) =>
      row.status && ALARM_STATUS_KEYS[row.status]
        ? t(ALARM_STATUS_KEYS[row.status])
        : (row.status ?? '-'),
    sortable: true,
    width: '110px',
  },
];

/** The paging texts of both tables of the overview. */
export const usePaginationOptions = () => {
  const { t } = useTranslation();
  return {
    rowsPerPageText: t('locations_rows_per_page'),
    rangeSeparatorText: t('locations_range_separator'),
  };
};

/** "Active alarms": every open alarm of all locations (a row opens its location's alarms). */
export const ActiveAlarmsPanel = ({
  alarms,
  truncated,
  flagsOf,
  onClose,
}: {
  alarms: ActiveAlarm[];
  truncated: boolean;
  flagsOf: FlagsOf;
  onClose: () => void;
}) => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const paginationOptions = usePaginationOptions();
  const openAlarmRow = (row: ActiveAlarm) =>
    navigate(locationPagePath(row.location, 'alarms'));
  return (
    <PanelCard
      testId="locations-active-alarms"
      title={
        <span data-testid="locations-active-alarms-count">
          {t('locations_active_alarms_count', {
            count: alarms.length,
            more: truncated ? '+' : '',
          })}
        </span>
      }
      actions={
        <PillButton
          label={t('locations_close')}
          variant="ghost"
          onClick={onClose}
          testId="locations-active-alarms-close"
        />
      }
    >
      {truncated && (
        <Alert
          variant="secondary"
          className="small py-2"
          data-testid="locations-active-alarms-truncated"
        >
          {t('locations_active_alarms_truncated', {
            count: alarms.length,
          })}
        </Alert>
      )}
      {alarms.length === 0 ? (
        <div
          className="locations-empty"
          data-testid="locations-active-alarms-empty"
        >
          {t('locations_no_active_alarms')}
        </div>
      ) : (
        // Rows keep DataTable's own keyboard handling (Enter on a focused row).
        <div
          className={LOCATION_LIST_CLASS}
          onClick={untaggedRowClick(alarms, openAlarmRow)}
        >
          <DataTable
            columns={activeAlarmColumnsFor(flagsOf, t)}
            data={alarms}
            customStyles={progeoTableStyles}
            conditionalRowStyles={locationFlagRowStyles(
              (row: ActiveAlarm) => flagsOf(row.location.id),
            )}
            pagination
            paginationComponentOptions={paginationOptions}
            highlightOnHover
            pointerOnHover
            onRowClicked={openAlarmRow}
            defaultSortFieldId={1}
            defaultSortAsc={false}
            dense
          />
        </div>
      )}
    </PanelCard>
  );
};

/** The search box of the overview (Escape and the cross clear it). */
const LocationsSearch = ({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) => {
  const { t } = useTranslation();
  return (
    <div className="progeo-table-search locations-search">
      <Search aria-hidden size={13} className="progeo-table-search-icon" />
      <input
        type="search"
        value={value}
        placeholder={t('locations_search_placeholder')}
        aria-label={t('locations_search_placeholder')}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            onChange('');
          }
        }}
        className="progeo-table-search-input"
        data-testid="locations-search"
      />
      {value && (
        <button
          type="button"
          onClick={() => onChange('')}
          aria-label={t('locations_search_clear')}
          title={t('locations_search_clear')}
          className="progeo-table-search-clear"
        >
          <XLg size={10} />
        </button>
      )}
    </div>
  );
};

/** The filters in the list's panel head: search, "only connected", active alarms, Airtable. */
export const LocationsFilters = ({
  searchText,
  onSearch,
  canFilterConnected,
  onlyConnected,
  onOnlyConnected,
  canListAlarms,
  loadingActive,
  onActiveAlarms,
  onLocationsChanged,
}: {
  searchText: string;
  onSearch: (value: string) => void;
  canFilterConnected: boolean;
  onlyConnected: boolean;
  onOnlyConnected: (value: boolean) => void;
  canListAlarms: boolean;
  loadingActive: boolean;
  onActiveAlarms: () => void;
  onLocationsChanged: () => void;
}) => {
  const { t } = useTranslation();
  return (
    <div className="locations-filters" data-testid="locations-filters">
      <LocationsSearch value={searchText} onChange={onSearch} />
      {canFilterConnected && (
        <Form.Check
          id="locations-only-connected"
          data-testid="locations-only-connected"
          type="switch"
          className="locations-only-connected"
          label={t('locations_only_connected')}
          checked={onlyConnected}
          onChange={(event) => onOnlyConnected(event.target.checked)}
        />
      )}
      {canListAlarms && (
        <PillButton
          label={t('locations_active_alarms')}
          icon={
            loadingActive ? (
              <Spinner size="sm" animation="border" />
            ) : (
              <Bell aria-hidden />
            )
          }
          onClick={onActiveAlarms}
          disabled={loadingActive}
          testId="locations-active-alarms-button"
        />
      )}
      {/* Staff: new and renamed projects from Airtable (renders nothing otherwise). */}
      <AirtableSyncButton onLocationsChanged={onLocationsChanged} />
    </div>
  );
};

/** The count in the list's panel head - with the background refresh's progress. */
export const LocationsListCount = ({
  refreshing,
  preloaded,
  total,
  shown,
  listed,
}: {
  /** The background refresh is still running. */
  refreshing: boolean;
  preloaded: number;
  total: number;
  shown: number;
  listed: number;
}) => {
  const { t } = useTranslation();
  return (
    <span className="locations-list-count" data-testid="locations-count">
      {refreshing && (
        <span className="locations-preload" data-testid="locations-preload">
          <Spinner size="sm" animation="border" />
          {t('locations_preload_progress', { done: preloaded, total })}
        </span>
      )}
      {t('locations_count', { count: shown, total: listed })}
    </span>
  );
};

/**
 * The selection's bar ("Assign to user", "Merge projects" - each with its own
 * permission, the backend checks the same) and the dialogs it opens.
 */
export const LocationsSelectionActions = ({
  canSelect,
  locations,
  dialog,
  onDialog,
  canMerge,
  canAssign,
  onClear,
}: {
  /** The rows have checkboxes - the bar only then. */
  canSelect: boolean;
  locations: SelectedLocation[];
  dialog: 'assign' | 'merge' | null;
  onDialog: (dialog: 'assign' | 'merge' | null) => void;
  canMerge: boolean;
  canAssign: boolean;
  onClear: () => void;
}) => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const blocker = mergeBlocker(locations);
  const done = () => {
    onDialog(null);
    onClear();
  };
  return (
    <>
      {canSelect && locations.length > 0 && !dialog && (
        <FloatingActionBar
          testId="locations-selection-bar"
          message={t('selection_count', { count: locations.length })}
          detail={
            canMerge && blocker && locations.length > 1 ? t(blocker) : undefined
          }
          actions={[
            {
              label: t('selection_clear'),
              variant: 'secondary',
              onClick: onClear,
              testId: 'locations-selection-clear',
            },
            ...(canMerge
              ? [
                  {
                    label: t('selection_merge'),
                    variant: 'secondary' as const,
                    disabled: blocker !== null,
                    onClick: () => onDialog('merge'),
                    testId: 'locations-selection-merge',
                  },
                ]
              : []),
            ...(canAssign
              ? [
                  {
                    label: t('selection_assign'),
                    onClick: () => onDialog('assign'),
                    testId: 'locations-selection-assign',
                  },
                ]
              : []),
          ]}
        />
      )}
      {dialog === 'assign' && (
        <AssignLocationsModal
          locations={locations}
          onHide={() => onDialog(null)}
          onDone={done}
        />
      )}
      {dialog === 'merge' && (
        <MergeProjectsModal
          locations={locations}
          onHide={() => onDialog(null)}
          onDone={(parentId) => {
            done();
            navigate(`/location/${parentId}/status`);
          }}
        />
      )}
    </>
  );
};
