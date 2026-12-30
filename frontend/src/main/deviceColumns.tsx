import type { TFunction } from 'i18next';
import { Form } from 'react-bootstrap';
import type { SearchableColumn } from '../components/ui/kit/SearchableDataTable';
import { repeatedTestId } from '../testIds';
import { formatDate, formatRelativeTime } from './dateFormat';
import {
  deviceStatus,
  muxDetails,
  muxProblems,
  type OverviewDevice,
  STATUS_KEY,
  STATUS_RANK,
} from './deviceListModel';
import {
  type ActionHandlers,
  type ActionRights,
  DeviceActions,
  DeviceCell,
  HashChip,
  muted,
  MuxCell,
  PingChip,
  StatusChip,
  TypeCell,
} from './DeviceListChips';

/* The column groups of the device overview's table (useDeviceColumns.tsx). */

type DeviceColumn = SearchableColumn<OverviewDevice>;

const lastSeen = (device: OverviewDevice) =>
  device.last_seen_at ? formatDate(device.last_seen_at, 'dateTimeSeconds') : '';

/** What every user sees of a device: name, model, hash, status, last contact. */
export const deviceInfoColumns = (t: TFunction): DeviceColumn[] => [
  {
    id: 'device',
    name: t('devices_col_device'),
    sortable: true,
    grow: 2,
    selector: (device) => device.display_name || device.raw_hash,
    searchText: (device) => `${device.display_name ?? ''} ${device.raw_hash} #${device.id}`,
    cell: (device) => <DeviceCell device={device} />,
  },
  {
    id: 'type',
    name: t('devices_col_type'),
    sortable: true,
    // The precise model ("smartex dm"); without one the technical class.
    selector: (device) => device.model || device.type || '',
    searchText: (device) => `${device.model ?? ''} ${device.type ?? ''}`,
    cell: (device) => <TypeCell device={device} />,
  },
  {
    id: 'hash',
    name: t('devices_col_hash'),
    sortable: true,
    selector: (device) => device.hash_kind,
    searchText: (device) => t(`devices_hash_short_${device.hash_kind}`),
    cell: (device) => <HashChip device={device} />,
  },
  {
    id: 'status',
    name: t('devices_col_status'),
    sortable: true,
    selector: (device) => STATUS_RANK[deviceStatus(device)],
    searchText: (device) => t(STATUS_KEY[deviceStatus(device)]),
    cell: (device) => <StatusChip device={device} />,
  },
  {
    id: 'last_seen',
    name: t('devices_col_last_seen'),
    sortable: true,
    // Its text does not wrap.
    minWidth: '140px',
    selector: (device) => device.last_seen_at ?? '',
    searchText: lastSeen,
    // "vor 7min, 36sec" with the exact time as tooltip, as in the device statistics.
    cell: (device) =>
      device.last_seen_at ? (
        <span className="device-list-nowrap" title={lastSeen(device)}>
          {formatRelativeTime(device.last_seen_at)}
        </span>
      ) : (
        <span className="device-list-nowrap">{muted}</span>
      ),
  },
];

/** Staff only: the MUXes the newest measurement reported - shown if any device of the location reports them. */
export const deviceMuxColumn = (t: TFunction): DeviceColumn => ({
  id: 'mux',
  name: t('devices_col_mux'),
  sortable: true,
  grow: 1.5,
  selector: (device) => muxProblems(device.mux),
  searchText: (device) =>
    device.mux
      ? muxDetails(t, device.mux)
          .map(({ text }) => text)
          .join(' ')
      : '',
  cell: (device) => <MuxCell device={device} />,
});

export type StaffColumnOptions = {
  pinged: boolean;
  pinging: boolean;
  notifySaving: number[];
  onNotify: (device: OverviewDevice, enabled: boolean) => void;
};

/** Staff only: the ping result and the notify-on-measurements switch. */
export const deviceStaffColumns = (
  t: TFunction,
  { pinged, pinging, notifySaving, onNotify }: StaffColumnOptions,
): DeviceColumn[] => [
  {
    id: 'ping',
    name: t('devices_col_ping'),
    selector: (device: OverviewDevice) => (device.ping === null ? -1 : Number(device.ping)),
    sortable: true,
    cell: (device: OverviewDevice) => <PingChip device={device} pinged={pinged} pinging={pinging} />,
  },
  {
    id: 'notify',
    name: t('devices_col_notify'),
    selector: (device: OverviewDevice) => Number(Boolean(device.notify_on_measurements)),
    sortable: true,
    ignoreRowClick: true,
    cell: (device: OverviewDevice) => (
      <span title={t('devices_notify_hint')}>
        <Form.Check
          type="switch"
          id={`device-notify-${device.id}`}
          className="mb-0"
          aria-label={t('devices_col_notify')}
          checked={Boolean(device.notify_on_measurements)}
          disabled={notifySaving.includes(device.id)}
          onChange={(event) => onNotify(device, event.target.checked)}
          {...repeatedTestId('device-list-notify', device.id)}
        />
      </span>
    ),
  },
];

/** The row's buttons (edit, delete, provision, commands - by the rights). */
export const deviceActionsColumn = (
  rights: ActionRights,
  handlers: ActionHandlers,
  projectExample: string,
): DeviceColumn => ({
  id: 'actions',
  name: '',
  right: true,
  grow: 0,
  width: '210px',
  ignoreRowClick: true,
  cell: (device) => (
    <DeviceActions device={device} rights={rights} handlers={handlers} projectExample={projectExample} />
  ),
});
