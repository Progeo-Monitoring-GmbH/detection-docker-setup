import { type ComponentProps, useState } from 'react';
import { useSnackbar } from 'notistack';
import { useTranslation } from 'react-i18next';
import { ArrowClockwise, Broadcast, FileEarmarkSpreadsheet, PlusCircle } from 'react-bootstrap-icons';
import { useNavigate } from 'react-router';
import { Spinner } from 'react-bootstrap';
import { useAuth } from '../../hooks/CoreAuthProvider.tsx';
import axiosConfig from '../axiosConfig';
import { showRequestError, showSuccessBar } from '../components/ui/Snackbar.jsx';
import LocationPicker from '../components/location/LocationPicker';
import ConfirmDialog from '../components/ui/kit/ConfirmDialog';
import KpiStrip from '../components/ui/kit/KpiStrip';
import PanelCard from '../components/ui/kit/PanelCard';
import PillButton from '../components/ui/kit/PillButton';
import SearchableDataTable, { type SearchableColumn } from '../components/ui/kit/SearchableDataTable';
import SegmentedControl from '../components/ui/kit/SegmentedControl';
import {
  type Filter,
  filterDevices,
  filterOptions,
  kpiTiles,
  locationQuery,
  type Overview,
  type OverviewDevice,
} from './deviceListModel';

/** The parts of the device overview (DeviceListView) around its table. */

/** Ping (staff), refresh and "Gerät hinzufügen" - each only where the user may. */
const DeviceListToolbar = ({
  showPing,
  showRefresh,
  showAdd,
  showDragino,
  pinging,
  loading,
  adding,
  onPing,
  onRefresh,
  onAdd,
  onDragino,
}: {
  showPing: boolean;
  showRefresh: boolean;
  showAdd: boolean;
  /** Staff: import the location's Dragino sensors from the production list. */
  showDragino: boolean;
  pinging: boolean;
  loading: boolean;
  adding: boolean;
  onPing: () => void;
  onRefresh: () => void;
  onAdd: () => void;
  onDragino: () => void;
}) => {
  const { t } = useTranslation();
  return (
    <div className="device-list-toolbar" data-testid="device-list-toolbar">
      {showDragino && (
        <PillButton
          variant="ghost"
          icon={<FileEarmarkSpreadsheet size={14} />}
          label={t('devices_dragino_list')}
          onClick={onDragino}
          testId="device-list-dragino-list"
        />
      )}
      {showPing && (
        <PillButton
          variant="ghost"
          icon={pinging ? <Spinner animation="border" size="sm" /> : <Broadcast size={14} />}
          label={pinging ? t('devices_pinging') : t('devices_ping')}
          disabled={pinging || loading}
          onClick={onPing}
          testId="device-list-ping-all"
        />
      )}
      {showRefresh && (
        <PillButton
          variant="ghost"
          icon={loading ? <Spinner animation="border" size="sm" /> : <ArrowClockwise size={14} />}
          label={t('devices_refresh')}
          disabled={loading}
          onClick={onRefresh}
          testId="device-list-refresh"
        />
      )}
      {showAdd && (
        <PillButton
          variant="accent"
          icon={<PlusCircle size={14} />}
          label={t('devices_add')}
          disabled={adding}
          onClick={onAdd}
          testId="device-list-add"
        />
      )}
    </div>
  );
};

/** The page's card: the LocationPicker (a hint while none is picked) and the toolbar. */
export const DeviceListHeader = ({
  locationId,
  onSelect,
  locations,
  locationsLoading,
  isStaff,
  canList,
  canProvision,
  pinging,
  loading,
  adding,
  onLoad,
  onAdd,
}: {
  locationId: number | null;
  onSelect: ComponentProps<typeof LocationPicker>['onChange'];
  locations: ComponentProps<typeof LocationPicker>['locations'];
  locationsLoading: boolean;
  isStaff: boolean;
  canList: boolean;
  canProvision: boolean;
  pinging: boolean;
  loading: boolean;
  adding: boolean;
  /** Reload the list of the location (`ping`: with the devices pinged). */
  onLoad: (id: number, ping: boolean) => void;
  onAdd: () => void;
}) => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const located = locationId !== null;
  const listed = located && canList;
  return (
    <PanelCard
      testId="device-list-header"
      title={t('devices_title')}
      actions={
        <DeviceListToolbar
          showPing={listed && isStaff}
          showRefresh={listed}
          showAdd={located && canProvision}
          showDragino={located && isStaff}
          pinging={pinging}
          loading={loading}
          adding={adding}
          onPing={() => onLoad(locationId!, true)}
          onRefresh={() => onLoad(locationId!, false)}
          onAdd={onAdd}
          onDragino={() => navigate(`/staff/dragino/?location=${locationId}&list=1`)}
        />
      }
    >
      <DeviceLocationPicker
        locationId={locationId}
        onSelect={onSelect}
        locations={locations}
        loading={locationsLoading}
      />
    </PanelCard>
  );
};

/** The LocationPicker - and a hint while no location is picked. */
const DeviceLocationPicker = ({
  locationId,
  onSelect,
  locations,
  loading,
}: {
  locationId: number | null;
  onSelect: ComponentProps<typeof LocationPicker>['onChange'];
  locations: ComponentProps<typeof LocationPicker>['locations'];
  loading: boolean;
}) => {
  const { t } = useTranslation();
  return (
    <>
      <div className="device-list-picker">
        <LocationPicker
          id="device-overview-location"
          locations={locations}
          value={locationId}
          onChange={onSelect}
          loading={loading}
          testId="device-list-location"
        />
      </div>
      {locationId === null && (
        <div className="device-list-hint device-list-hint--pick" data-testid="device-list-pick-hint">{t('devices_pick_location')}</div>
      )}
    </>
  );
};

/** Asks before a device is deleted; `onDeleted` after it is gone. */
export const DeleteDeviceDialog = ({
  target,
  onClose,
  onDeleted,
}: {
  target: OverviewDevice | null;
  onClose: () => void;
  onDeleted: () => void;
}) => {
  const auth = useAuth();
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();
  const [deleting, setDeleting] = useState(false);

  const confirmDelete = () => {
    if (!target) {
      return;
    }
    setDeleting(true);
    void axiosConfig.perform_post(
      auth,
      // ?location=: device ids are only unique within one project database.
      `/v1/device/${target.id}/delete/${locationQuery(target.location)}`,
      {},
      () => {
        showSuccessBar(enqueueSnackbar, t('devices_deleted'));
        setDeleting(false);
        onClose();
        onDeleted();
      },
      (error) => {
        showRequestError(enqueueSnackbar, t('devices_delete_failed'), error);
        setDeleting(false);
        onClose();
      },
    );
  };

  return (
    <ConfirmDialog
      show={target !== null}
      title={t('devices_delete_title')}
      message={t('devices_delete_message', { name: target?.display_name || target?.raw_hash })}
      confirmLabel={t('devices_action_delete')}
      cancelLabel={t('devices_cancel')}
      confirming={deleting}
      onConfirm={confirmDelete}
      onCancel={onClose}
      testId="device-list-delete-confirm"
    />
  );
};

/** The KPIs and the filtered, searchable list of the location's devices. */
export const DevicesPanel = ({
  overview,
  columns,
  isStaff,
  pinging,
  projectExample,
}: {
  overview: Overview;
  columns: SearchableColumn<OverviewDevice>[];
  isStaff: boolean;
  pinging: boolean;
  projectExample: string;
}) => {
  const { t } = useTranslation();
  const [filter, setFilter] = useState<Filter>('all');
  const { stats, devices } = overview;
  const shown = filterDevices(devices, filter);
  return (
    <>
      <KpiStrip tiles={kpiTiles(t, stats, { isStaff, pinging, projectExample })} testId="device-list-kpis" />

      <PanelCard
        testId="device-list-devices"
        title={t('devices_list', { name: overview.location.name || `#${overview.location.id}` })}
        actions={
          <SegmentedControl
            options={filterOptions(t, stats)}
            value={filter}
            onChange={(value) => setFilter(value as Filter)}
            testId="device-list-filter"
          />
        }
      >
        {shown.length === 0 ? (
          <div className="device-list-empty" data-testid="device-list-empty">
            {devices.length === 0 ? t('devices_none') : t('devices_none_filtered')}
          </div>
        ) : (
          <SearchableDataTable
            // Phones: device and status in the row, the rest (the actions too) in its expander.
            mobileColumns={['device', 'status']}
            columns={columns}
            data={shown}
            keyField="id"
            defaultSortFieldId="device"
            testId="device-list-table"
            highlightOnHover
            labels={{
              placeholder: t('devices_search'),
              count: (count, total) => t('devices_search_count', { count, total }),
            }}
          />
        )}
        <div className="device-list-hint">{t('devices_online_hint')}</div>
      </PanelCard>
    </>
  );
};
