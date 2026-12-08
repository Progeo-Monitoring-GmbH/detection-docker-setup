import { Badge, Button } from 'react-bootstrap';
import {
  ArrowCounterclockwise,
  PencilSquare,
  Trash3,
} from 'react-bootstrap-icons';
import type { TableColumn } from 'react-data-table-component';
import type { TFunction } from 'i18next';
import { Link } from 'react-router';
import { formatDate, formatRelativeTime } from './dateFormat';
import {
  LocationFlagIcons,
  type LocationFlags,
} from '../components/location/locationFlags';
import { locationAccountColumn } from '../components/location/LocationAccount';
import { repeatedTestId } from '../testIds';
import { locationPagePath } from './portalNav';
import type { StatisticsDevice, StatisticsLocation } from './deviceStatisticsData';

/* The columns of the device and location tables (DeviceStatisticsLists.tsx). */

/** Django admin change form for a row (superusers only in the UI). */
const adminEditUrl = (
  model: 'progeodevice' | 'progeolocation',
  row: { id: number; database: string },
) =>
  `/aadmin/progeo/${model}/${row.id}/change/?db=${encodeURIComponent(row.database)}`;

/** "vor 5min, 10sec" with the exact time as tooltip - devices and locations alike. */
const lastMeasurementColumn = <T extends { last_measurement_at: string | null }>(
  t: TFunction,
  now: number,
): TableColumn<T> => ({
  name: t('device_stats_col_last_measurement'),
  selector: (row) => row.last_measurement_at ?? '',
  sortable: true,
  cell: (row) => (
    <span className="small" title={formatDate(row.last_measurement_at, 'dateTime')}>
      {formatRelativeTime(row.last_measurement_at, now)}
    </span>
  ),
  width: '190px',
});

/** The pencil to the row's Django admin change form (superusers only). */
const adminEditColumn = <T extends { id: number; database: string }>(
  t: TFunction,
  model: 'progeodevice' | 'progeolocation',
  testId: string,
): TableColumn<T> => ({
  name: '',
  sortable: false,
  button: true,
  cell: (row) => (
    <a
      href={adminEditUrl(model, row)}
      target="_blank"
      rel="noreferrer"
      title={t('device_stats_admin_edit')}
      aria-label={t('device_stats_admin_edit')}
      {...repeatedTestId(testId, `${row.database}-${row.id}`)}
    >
      <PencilSquare size={14} />
    </a>
  ),
  width: '40px',
});

// The device's location in the device overview (the old /device/:id/detail
// view is retired).
const deviceDetailUrl = (row: StatisticsDevice) =>
  `/device/overview${row.location_id != null ? `?location=${row.location_id}` : ''}`;

const locationDetailUrl = (row: Pick<StatisticsLocation, 'id' | 'project_id'>) => locationPagePath(row);

// ---------------------------------------------------------------------------- devices

type DeviceColumn = TableColumn<StatisticsDevice>;

const deviceNameColumn = (t: TFunction): DeviceColumn => ({
  name: t('device_stats_col_device'),
  selector: (row) => row.display_name || row.raw_hash,
  sortable: true,
  cell: (row) => (
    <div className="small">
      <Link
        to={deviceDetailUrl(row)}
        title={t('device_stats_open_device')}
        {...repeatedTestId(
          'device-stats-device-link',
          `${row.database}-${row.id}`,
        )}
      >
        {row.display_name || row.raw_hash}
      </Link>
      <code className="text-muted d-block">{row.raw_hash}</code>
    </div>
  ),
  minWidth: '150px',
  wrap: true,
});

const deviceTypeColumn = (t: TFunction): DeviceColumn => ({
  name: t('device_stats_col_type'),
  selector: (row) => row.type ?? '',
  sortable: true,
  cell: (row) => (
    <span className="small" title={row.hardware ?? undefined}>
      {row.type || t('devices_type_unset')}
      {row.hardware ? (
        <span className="text-muted"> · {row.hardware}</span>
      ) : null}
    </span>
  ),
  width: '130px',
  wrap: true,
});

const chipIdColumn = (t: TFunction): DeviceColumn => ({
  name: t('device_stats_col_chip_id'),
  selector: (row) => row.chip_id ?? '',
  sortable: true,
  cell: (row) =>
    row.chip_id ? (
      <code className="small">{row.chip_id}</code>
    ) : (
      <span className="device-stats-muted">–</span>
    ),
  width: '110px',
});

const deviceLocationColumn = (
  t: TFunction,
  flagsOf: (locationId: number | null) => LocationFlags | null,
): DeviceColumn => ({
  name: t('device_stats_col_location'),
  selector: (row) => row.location_name ?? '',
  sortable: true,
  cell: (row) => (
    <div className="small">
      <LocationFlagIcons
        flags={flagsOf(row.location_id)}
        testKey={`device-${row.database}-${row.id}`}
      />
      {row.location_id != null ? (
        <Link
          to={locationDetailUrl({ id: row.location_id, project_id: null })}
          title={t('device_stats_open_location')}
          {...repeatedTestId(
            'device-stats-device-location-link',
            `${row.database}-${row.id}`,
          )}
        >
          {row.location_name || '–'}
        </Link>
      ) : (
        <span>{row.location_name || '–'}</span>
      )}
      {row.project_id != null && (
        <span className="text-muted"> #{row.project_id}</span>
      )}
    </div>
  ),
  minWidth: '130px',
  wrap: true,
});

/** The device table's columns (device, type, chip id, location, last measurement[, admin edit]). */
export const deviceColumns = (
  t: TFunction,
  now: number,
  flagsOf: (locationId: number | null) => LocationFlags | null,
  showAdminEdit: boolean,
): DeviceColumn[] => [
  deviceNameColumn(t),
  deviceTypeColumn(t),
  chipIdColumn(t),
  deviceLocationColumn(t, flagsOf),
  lastMeasurementColumn(t, now),
  ...(showAdminEdit ? [adminEditColumn<StatisticsDevice>(t, 'progeodevice', 'device-stats-device-admin-edit')] : []),
];

// ---------------------------------------------------------------------------- locations

type LocationColumn = TableColumn<StatisticsLocation>;

const locationNameColumn = (
  t: TFunction,
  flagsFor: (row: StatisticsLocation) => LocationFlags,
): LocationColumn => ({
  name: t('device_stats_col_location'),
  selector: (row) => row.name ?? '',
  sortable: true,
  cell: (row) => (
    <div className="small">
      <LocationFlagIcons
        flags={flagsFor(row)}
        testKey={`${row.database}-${row.id}`}
      />
      <Link
        to={locationDetailUrl(row)}
        title={t('device_stats_open_location')}
        {...repeatedTestId(
          'device-stats-location-link',
          `${row.database}-${row.id}`,
        )}
      >
        {row.name || '–'}
      </Link>
      {row.project_id != null && (
        <span className="text-muted"> #{row.project_id}</span>
      )}
    </div>
  ),
  minWidth: '150px',
  wrap: true,
});

const pointsColumn = (t: TFunction): LocationColumn => ({
  name: t('device_stats_col_points'),
  selector: (row) => row.point_count,
  sortable: true,
  cell: (row) =>
    row.has_points ? (
      <span className="small">{row.point_count}</span>
    ) : (
      <Badge bg="warning" text="dark">
        {t('device_stats_no')}
      </Badge>
    ),
  width: '110px',
});

const lageplanColumn = (t: TFunction): LocationColumn => ({
  name: t('device_stats_col_lageplan'),
  selector: (row) => (row.has_lageplan ? 1 : 0),
  sortable: true,
  cell: (row) => (
    <Badge bg={row.has_lageplan ? 'success' : 'secondary'}>
      {row.has_lageplan ? t('device_stats_yes') : t('device_stats_no')}
    </Badge>
  ),
  width: '90px',
});

const statusColumn = (t: TFunction): LocationColumn => ({
  name: t('device_stats_col_status'),
  selector: (row) =>
    `${row.unused ? 'unused' : ''} ${row.dead ? 'dead' : ''}`,
  sortable: true,
  cell: (row) => (
    <div className="d-flex flex-wrap gap-1">
      {row.unused ? (
        <Badge bg="warning" text="dark">
          {t('device_stats_unused')}
        </Badge>
      ) : null}
      {row.dead ? (
        <Badge bg="danger">{t('device_stats_dead')}</Badge>
      ) : null}
      {!row.unused && !row.dead ? (
        <span className="device-stats-muted">–</span>
      ) : null}
    </div>
  ),
  width: '130px',
});

type PurgeToggle = {
  onToggle: (row: StatisticsLocation) => void;
  /** Location ids whose flag is being saved. */
  busy: Record<number, boolean>;
  purgeableOf: (row: StatisticsLocation) => boolean;
};

/** Mark / unmark a location as purgeable. */
const PurgeToggleButton = ({
  t,
  row,
  toggle,
}: {
  t: TFunction;
  row: StatisticsLocation;
  toggle: PurgeToggle;
}) => {
  const purgeable = toggle.purgeableOf(row);
  return (
    <Button
      size="sm"
      variant={purgeable ? 'outline-secondary' : 'outline-danger'}
      className="device-stats-purge-button"
      disabled={Boolean(toggle.busy[row.id])}
      title={
        purgeable
          ? t('device_stats_purgeable_unmark_title')
          : t('device_stats_purgeable_mark_title')
      }
      onClick={() => toggle.onToggle({ ...row, purgeable })}
      {...repeatedTestId(
        'device-stats-purge-toggle',
        `${row.database}-${row.id}`,
      )}
    >
      {purgeable ? (
        <ArrowCounterclockwise size={12} className="me-1" />
      ) : (
        <Trash3 size={12} className="me-1" />
      )}
      {purgeable
        ? t('device_stats_purgeable_unmark')
        : t('device_stats_purgeable_mark')}
    </Button>
  );
};

const purgeableColumn = (t: TFunction, toggle: PurgeToggle): LocationColumn => ({
  name: t('device_stats_col_purgeable'),
  selector: (row) => (toggle.purgeableOf(row) ? 1 : 0),
  sortable: true,
  cell: (row) => <PurgeToggleButton t={t} row={row} toggle={toggle} />,
  width: '150px',
});

/** Superusers: the account names (LocationAccount.tsx) - the column only shows for them. */
type AccountColumnOptions = { names: ReadonlyMap<number, string>; canChange: boolean };

/** The location table's columns (location, devices, last measurement, points, Lageplan, status[, account, purgeable, admin edit]). */
export const locationColumns = (
  t: TFunction,
  now: number,
  flagsFor: (row: StatisticsLocation) => LocationFlags,
  purgeToggle: PurgeToggle | null,
  showAdminEdit: boolean,
  accounts?: AccountColumnOptions,
): LocationColumn[] => [
  locationNameColumn(t, flagsFor),
  {
    name: t('device_stats_col_devices'),
    selector: (row) => row.device_count,
    sortable: true,
    cell: (row) => <span className="small">{row.device_count}</span>,
    width: '90px',
  },
  lastMeasurementColumn(t, now),
  pointsColumn(t),
  lageplanColumn(t),
  statusColumn(t),
  ...(accounts?.canChange
    ? [
        locationAccountColumn<StatisticsLocation>({
          t,
          ...accounts,
          refOf: (row) => ({ id: row.id, name: row.name, accountId: flagsFor(row).account_id }),
          testKey: (row) => `device-stats-${row.database}-${row.id}`,
          minWidth: '160px',
        }),
      ]
    : []),
  ...(purgeToggle ? [purgeableColumn(t, purgeToggle)] : []),
  ...(showAdminEdit ? [adminEditColumn<StatisticsLocation>(t, 'progeolocation', 'device-stats-location-admin-edit')] : []),
];
