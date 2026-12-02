import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { SearchableColumn } from '../components/ui/kit/SearchableDataTable';
import type { OverviewDevice } from './deviceListModel';
import type { ActionHandlers, ActionRights } from './DeviceListChips';
import {
  deviceActionsColumn,
  deviceInfoColumns,
  deviceStaffColumns,
  type StaffColumnOptions,
} from './deviceColumns';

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
}: StaffColumnOptions & {
  rights: ActionRights;
  handlers: ActionHandlers;
  projectExample: string;
  /** Only a dependency: the handlers read it. */
  locationId: number | null;
}) => {
  const { t } = useTranslation();
  const { isStaff, isSuperuser, canEdit, canDelete, canProvision, canCommands } = rights;

  // Stable between renders - DataTable keeps its sorting, the search its texts.
  return useMemo<SearchableColumn<OverviewDevice>[]>(() => [
    ...deviceInfoColumns(t),
    ...(isStaff ? deviceStaffColumns(t, { pinged, pinging, notifySaving, onNotify }) : []),
    deviceActionsColumn(rights, handlers, projectExample),
    // The chips and buttons only read these.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  ], [t, isStaff, isSuperuser, canEdit, canDelete, canProvision, canCommands, pinged, pinging, projectExample,
    notifySaving, locationId]);
};

export default useDeviceColumns;
