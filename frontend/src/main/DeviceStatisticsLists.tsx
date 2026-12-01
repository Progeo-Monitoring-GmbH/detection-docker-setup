import { useEffect, useState, type ReactNode } from 'react';
import { Badge, Button } from 'react-bootstrap';
import {
  ArrowCounterclockwise,
  PencilSquare,
  Trash3,
} from 'react-bootstrap-icons';
import DataTable, { type TableColumn } from 'react-data-table-component';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { formatDate, formatRelativeTime } from './dateFormat';
import {
  LocationFlagIcons,
  locationOffRowStyle,
  useLocationFlags,
  type LocationFlags,
} from '../components/location/locationFlags';
import { repeatedTestId } from '../testIds';
import { locationPagePath } from './portalNav';
import type { StatisticsDevice, StatisticsLocation } from './deviceStatisticsData';

/* The device and location tables of the device statistics (DeviceStatisticsView.tsx). */

/** Dense rows are the point of this page - don't waste card height. */
const COMPACT_TABLE_STYLES = {
  rows: { style: { minHeight: '30px' } },
  cells: { style: { padding: '3px 8px' } },
  headCells: { style: { padding: '4px 8px', fontSize: '12px' } },
};

/** Small heading above one list inside a tab. */
export const ListSection = ({
  title,
  children,
  testKey,
}: {
  title: string;
  children: ReactNode;
  /** data-test-key of the section (src/testIds.ts). */
  testKey: string;
}) => (
  <div className="mb-3" {...repeatedTestId('device-stats-list', testKey)}>
    <div className="device-stats-section-title">{title}</div>
    {children}
  </div>
);

/** Django admin change form for a row (superusers only in the UI). */
const adminEditUrl = (
  model: 'progeodevice' | 'progeolocation',
  row: { id: number; database: string },
) =>
  `/aadmin/progeo/${model}/${row.id}/change/?db=${encodeURIComponent(row.database)}`;

/** "vor 5 Min." with the exact time as tooltip - devices and locations alike. */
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
  width: '135px',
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

/** Re-render the relative "last measurement" labels every 30 s. */
const useNow = (intervalMs = 30_000) => {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return now;
};

// The device's location in the device overview (the old /device/:id/detail
// view is retired).
const deviceDetailUrl = (row: StatisticsDevice) =>
  `/device/overview${row.location_id != null ? `?location=${row.location_id}` : ''}`;

const locationDetailUrl = (row: Pick<StatisticsLocation, 'id' | 'project_id'>) => locationPagePath(row);

/** The shared device table (device, type, chip id, location, last measurement). */
export const DeviceList = ({
  rows,
  selectable = false,
  selectionKey,
  onSelectionChange,
  showAdminEdit = false,
  testKey,
}: {
  rows: StatisticsDevice[];
  selectable?: boolean;
  selectionKey?: string;
  onSelectionChange?: (rows: StatisticsDevice[]) => void;
  showAdminEdit?: boolean;
  /** data-test-key of the list's empty state (src/testIds.ts). */
  testKey: string;
}) => {
  const { t } = useTranslation();
  const now = useNow();
  // The device's location switched off: the striped row (locationFlags.tsx).
  const { flagsOf, isOff } = useLocationFlags(
    rows.map((row) => row.location_id),
  );

  if (!rows.length) {
    return (
      <div
        className="small text-muted py-2"
        {...repeatedTestId('device-stats-list-empty', testKey)}
      >
        {t('device_stats_empty')}
      </div>
    );
  }

  const columns: TableColumn<StatisticsDevice>[] = [
    {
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
    },
    {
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
    },
    {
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
    },
    {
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
    },
    lastMeasurementColumn(t, now),
    ...(showAdminEdit ? [adminEditColumn<StatisticsDevice>(t, 'progeodevice', 'device-stats-device-admin-edit')] : []),
  ];

  return (
    <DataTable
      key={selectionKey}
      columns={columns}
      data={rows}
      dense
      customStyles={COMPACT_TABLE_STYLES}
      selectableRows={selectable}
      selectableRowsHighlight
      conditionalRowStyles={[
        locationOffRowStyle((row: StatisticsDevice) => isOff(row.location_id)),
      ]}
      onSelectedRowsChange={(state: { selectedRows: StatisticsDevice[] }) =>
        onSelectionChange?.(state.selectedRows)
      }
      pagination
      paginationPerPage={8}
      paginationRowsPerPageOptions={[8, 15, 25, 50]}
    />
  );
};

/** The shared location table (location, device count, measure points, Lageplan, status). */
export const LocationList = ({
  rows,
  selectable = false,
  selectionKey,
  onSelectionChange,
  showAdminEdit = false,
  onTogglePurgeable,
  purgeBusy = {},
  testKey,
}: {
  rows: StatisticsLocation[];
  selectable?: boolean;
  selectionKey?: string;
  onSelectionChange?: (rows: StatisticsLocation[]) => void;
  showAdminEdit?: boolean;
  /** Shows the "purgeable" column with a mark/unmark button per row. */
  onTogglePurgeable?: (row: StatisticsLocation) => void;
  /** Location ids whose flag is being saved. */
  purgeBusy?: Record<number, boolean>;
  /** data-test-key of the list's empty state (src/testIds.ts). */
  testKey: string;
}) => {
  const { t } = useTranslation();
  const now = useNow();
  const { flagsOf } = useLocationFlags(rows.map((row) => row.id));
  // The store (toggles of this visit included) - until it answers, the snapshot's mark.
  const flagsFor = (row: StatisticsLocation): LocationFlags =>
    flagsOf(row.id) ?? {
      notifications_disabled: null,
      purgeable: row.purgeable ?? null,
    };
  const purgeableOf = (row: StatisticsLocation) =>
    flagsFor(row).purgeable === true;

  if (!rows.length) {
    return (
      <div
        className="small text-muted py-2"
        {...repeatedTestId('device-stats-list-empty', testKey)}
      >
        {t('device_stats_empty')}
      </div>
    );
  }

  const columns: TableColumn<StatisticsLocation>[] = [
    {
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
    },
    {
      name: t('device_stats_col_devices'),
      selector: (row) => row.device_count,
      sortable: true,
      cell: (row) => <span className="small">{row.device_count}</span>,
      width: '90px',
    },
    lastMeasurementColumn(t, now),
    {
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
    },
    {
      name: t('device_stats_col_lageplan'),
      selector: (row) => (row.has_lageplan ? 1 : 0),
      sortable: true,
      cell: (row) => (
        <Badge bg={row.has_lageplan ? 'success' : 'secondary'}>
          {row.has_lageplan ? t('device_stats_yes') : t('device_stats_no')}
        </Badge>
      ),
      width: '90px',
    },
    {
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
    },
    ...(onTogglePurgeable
      ? [
          {
            name: t('device_stats_col_purgeable'),
            selector: (row: StatisticsLocation) => (purgeableOf(row) ? 1 : 0),
            sortable: true,
            cell: (row: StatisticsLocation) => (
              <Button
                size="sm"
                variant={
                  purgeableOf(row) ? 'outline-secondary' : 'outline-danger'
                }
                className="device-stats-purge-button"
                disabled={Boolean(purgeBusy[row.id])}
                title={
                  purgeableOf(row)
                    ? t('device_stats_purgeable_unmark_title')
                    : t('device_stats_purgeable_mark_title')
                }
                onClick={() =>
                  onTogglePurgeable({ ...row, purgeable: purgeableOf(row) })
                }
                {...repeatedTestId(
                  'device-stats-purge-toggle',
                  `${row.database}-${row.id}`,
                )}
              >
                {purgeableOf(row) ? (
                  <ArrowCounterclockwise size={12} className="me-1" />
                ) : (
                  <Trash3 size={12} className="me-1" />
                )}
                {purgeableOf(row)
                  ? t('device_stats_purgeable_unmark')
                  : t('device_stats_purgeable_mark')}
              </Button>
            ),
            width: '150px',
          },
        ]
      : []),
    ...(showAdminEdit ? [adminEditColumn<StatisticsLocation>(t, 'progeolocation', 'device-stats-location-admin-edit')] : []),
  ];

  return (
    <DataTable
      key={selectionKey}
      columns={columns}
      data={rows}
      dense
      customStyles={COMPACT_TABLE_STYLES}
      selectableRows={selectable}
      selectableRowsHighlight
      conditionalRowStyles={[
        locationOffRowStyle((row: StatisticsLocation) => {
          const flags = flagsFor(row);
          return (
            flags.notifications_disabled === true || flags.purgeable === true
          );
        }),
      ]}
      onSelectedRowsChange={(state: { selectedRows: StatisticsLocation[] }) =>
        onSelectionChange?.(state.selectedRows)
      }
      pagination
      paginationPerPage={8}
      paginationRowsPerPageOptions={[8, 15, 25, 50]}
    />
  );
};
