import { useMemo } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import type { SearchableColumn } from '../../components/ui/kit/SearchableDataTable';
import { formatDate } from '../dateFormat';
import type { DeviceStatusRow } from './useDeviceStatusJob';

type Tone = 'ok' | 'bad' | 'neutral';

/** A result row with a key of its own - device ids repeat between databases. */
export type TableRow = DeviceStatusRow & { key: number };

type Column = SearchableColumn<TableRow>;

const onlineTone = (online: boolean | null): Tone =>
  online == null ? 'neutral' : online ? 'ok' : 'bad';

const deviceColumn = (t: TFunction): Column => ({
  id: 'hash',
  name: t('admin_device_status_device'),
  selector: (row) => row.device.raw_hash ?? '',
  sortable: true,
  searchText: (row) =>
    `${row.device.raw_hash ?? ''} ${row.device.display_name ?? ''}`,
  cell: (row) => (
    <div>
      <div className="admin-device-status-strong">
        {row.device.raw_hash ?? '-'}
      </div>
      {row.device.display_name &&
        row.device.display_name !== row.device.raw_hash && (
          <div className="admin-muted">{row.device.display_name}</div>
        )}
    </div>
  ),
});

const locationColumn = (t: TFunction): Column => ({
  id: 'location',
  name: t('admin_device_status_location'),
  selector: (row) => row.location?.name ?? '',
  sortable: true,
  searchText: (row) =>
    `${row.location?.name ?? ''} ${row.location?.project_id ?? ''}`,
  cell: (row) =>
    row.location ? (
      <div>
        <div className="admin-device-status-strong">
          {row.location.name || '-'}
        </div>
        {row.location.project_id != null && (
          <div className="admin-muted">{row.location.project_id}</div>
        )}
      </div>
    ) : (
      '-'
    ),
});

const onlineColumn = (t: TFunction): Column => {
  const onlineLabel = (online: boolean | null) =>
    online == null
      ? t('admin_device_status_unknown')
      : online
        ? t('admin_device_status_online')
        : t('admin_device_status_offline');
  return {
    id: 'online',
    name: t('admin_device_status_reachable'),
    // Reachable first, then unreachable, then not pinged.
    selector: (row) => (row.online == null ? 2 : row.online ? 0 : 1),
    sortable: true,
    searchText: (row) => onlineLabel(row.online),
    cell: (row) => (
      <span
        className={`admin-device-status-chip admin-device-status-chip--${onlineTone(row.online)}`}
      >
        {onlineLabel(row.online)}
      </span>
    ),
  };
};

const alarmColumn = (t: TFunction): Column => ({
  id: 'alarm',
  name: t('admin_device_status_last_alarm'),
  selector: (row) => row.last_alarm?.evaluated_at ?? '',
  sortable: true,
  searchText: () => '',
  cell: (row) =>
    row.last_alarm ? (
      <div>
        <div className="admin-device-status-strong">
          {row.last_alarm.evaluated_at
            ? formatDate(row.last_alarm.evaluated_at, 'dateTime')
            : '-'}
        </div>
        {row.last_alarm.max_value != null && (
          <div className="admin-muted">
            {t('admin_device_status_alarm_value', {
              value: row.last_alarm.max_value,
              threshold: row.last_alarm.threshold ?? '-',
            })}
          </div>
        )}
      </div>
    ) : (
      '-'
    ),
});

/** The device status table's columns. */
export const useDeviceStatusColumns = () => {
  const { t } = useTranslation();
  return useMemo<Column[]>(
    () => [
      deviceColumn(t),
      {
        id: 'model',
        name: t('admin_device_status_model'),
        // The precise model ("smartex dm"); without one the technical class.
        selector: (row) => row.model || row.device.type || '',
        sortable: true,
        searchText: (row) => `${row.model ?? ''} ${row.device.type ?? ''}`,
      },
      locationColumn(t),
      {
        id: 'ip',
        name: t('admin_device_status_ip'),
        selector: (row) => row.ip ?? '',
        sortable: true,
      },
      onlineColumn(t),
      alarmColumn(t),
    ],
    [t],
  );
};
