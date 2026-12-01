import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Form } from 'react-bootstrap';
import type { SearchableColumn } from '../components/ui/kit/SearchableDataTable';
import { repeatedTestId } from '../testIds';
import { formatDate } from './dateFormat';
import { deviceStatus, type OverviewDevice, STATUS_KEY, STATUS_RANK } from './deviceListModel';
import {
  type ActionHandlers,
  type ActionRights,
  DeviceActions,
  DeviceCell,
  HashChip,
  muted,
  PingChip,
  StatusChip,
  TypeCell,
} from './DeviceListChips';

const lastSeen = (device: OverviewDevice) =>
  device.last_seen_at ? formatDate(device.last_seen_at, 'dateTimeSeconds') : '';

/** The columns of the device overview's table; ping and notify for staff only. */
const useDeviceColumns = ({
  rights,
  handlers,
  pinged,
  pinging,
  projectExample,
  notifySaving,
  onNotify,
  locationId,
}: {
  rights: ActionRights;
  handlers: ActionHandlers;
  pinged: boolean;
  pinging: boolean;
  projectExample: string;
  notifySaving: number[];
  onNotify: (device: OverviewDevice, enabled: boolean) => void;
  /** Only a dependency: the handlers read it. */
  locationId: number | null;
}) => {
  const { t } = useTranslation();
  const { isStaff, isSuperuser, canEdit, canDelete, canProvision, canCommands } = rights;

  // Stable between renders - DataTable keeps its sorting, the search its texts.
  return useMemo<SearchableColumn<OverviewDevice>[]>(() => [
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
      selector: (device) => device.last_seen_at ?? '',
      searchText: lastSeen,
      cell: (device) => (
        <span className="device-list-nowrap">
          {device.last_seen_at ? lastSeen(device) : muted}
        </span>
      ),
    },
    ...(isStaff
      ? [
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
        ]
      : []),
    {
      id: 'actions',
      name: '',
      right: true,
      grow: 0,
      width: '210px',
      ignoreRowClick: true,
      cell: (device) => (
        <DeviceActions device={device} rights={rights} handlers={handlers} projectExample={projectExample} />
      ),
    },
    // The chips and buttons only read these.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  ], [t, isStaff, isSuperuser, canEdit, canDelete, canProvision, canCommands, pinged, pinging, projectExample,
    notifySaving, locationId]);
};

export default useDeviceColumns;
