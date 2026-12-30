import { useEffect, useState } from 'react';
import { Spinner } from 'react-bootstrap';
import { useAuth } from '../../hooks/CoreAuthProvider.tsx';
import usePermissions from '../../hooks/usePermissions';
import DeviceCommandsDialog from '../components/device/DeviceCommandsDialog';
import DeviceProvisionPanel, { type ProvisionedDevice } from '../components/device/DeviceProvisionPanel';
import ProvisionTestMeasurements from '../components/device/ProvisionTestMeasurements';
import { staffFlags } from './access';
import DeviceConfigDialog from './DeviceConfigDialog';
import useLocationParam from './useLocationParam';
import usePickableLocations from '../components/location/usePickableLocations';
import { type OverviewDevice, projectExampleOf } from './deviceListModel';
import type { ActionRights } from './DeviceListChips';
import { DeleteDeviceDialog, DeviceListHeader, DevicesPanel } from './DeviceListParts';
import useDeviceColumns from './useDeviceColumns';
import useDeviceOverview from './useDeviceOverview';
import MeasureTimeline from './MeasureTimeline';
import './DeviceListView.css';

/** What the user may do in the device overview. */
const useDeviceRights = (): ActionRights & { canList: boolean } => {
  const auth = useAuth();
  const { hasPermission } = usePermissions();
  // Ping is a staff tool (is_staff_admin in the backend).
  const { isStaffOrSuperuser: isStaff, isSuperuser } = staffFlags(auth?.user);
  return {
    isStaff,
    // update (writes a whole file) and command results (the config) are superuser-only.
    isSuperuser,
    // Controller commands: staff or module_devices_commands (also queueing them).
    canCommands: isStaff || hasPermission('module_devices_commands'),
    canEdit: hasPermission('module_devices_edit'),
    canDelete: hasPermission('module_devices_delete'),
    // Device setup: staff always, like the backend's require_module_permissions.
    canProvision: isStaff || hasPermission('module_devices_provision'),
    // The list (location_devices) needs module_devices_enabled - a user with
    // only the setup permission gets the setup alone.
    canList: isStaff || hasPermission('module_devices_enabled'),
  };
};

/** The device whose test measurements a list row opens. */
const testDeviceOf = (device: OverviewDevice): ProvisionedDevice => ({
  id: device.id,
  location: device.location!,
  raw_hash: device.raw_hash,
  is_m5: device.is_m5,
});

/** The test measurements of a device (new or picked in the list) - nothing without one. */
const TestMeasurementsOf = ({ device, onClose }: { device: ProvisionedDevice | null; onClose: () => void }) =>
  device && (
    <ProvisionTestMeasurements
      // A fresh instance per device: its polls merge new rows into the
      // shown ones, so a reused instance mixed the devices' measurements.
      key={`${device.location}-${device.id}`}
      locationId={device.location}
      deviceId={device.id}
      deviceHash={device.raw_hash}
      isM5={device.is_m5 === true}
      onClose={onClose}
    />
  );

/** The controller commands of a device (sample/cc) - nothing without one. */
const CommandsOf = ({
  device,
  rights,
  onClose,
}: {
  device: OverviewDevice | null;
  rights: ActionRights;
  onClose: () => void;
}) =>
  device && (
    <DeviceCommandsDialog
      device={device}
      isSuperuser={rights.isSuperuser}
      canEdit={rights.canCommands}
      isM5={device.is_m5 === true}
      onClose={onClose}
    />
  );

/**
 * Device overview of ONE location: pick it with the LocationPicker, then
 * only its devices are loaded (/v1/status/location_devices/) - instead of
 * every device of every project database at once (/v1/status/devices/).
 * KPIs and breakdowns come with the list; staff also get the devices
 * pinged (a second request, so the list shows without waiting for it).
 * The picked location is kept in ?location= (bookmarkable).
 *
 * Also the device setup (formerly /device/provision/, staff or
 * module_devices_provision): "Gerät hinzufügen" provisions a new controller
 * for the location (DeviceProvisionPanel), each device's "Test-Messungen"
 * follow its test measurements. ("Mit Airtable abgleichen" lives on the
 * location overview and the Verwaltung page: AirtableSyncButton.)
 *
 * Below the list, once it is shown: the measure timeline (MeasureTimeline) -
 * when each device measured and where two measured at the same time.
 */
const DeviceListView = () => {
  const rights = useDeviceRights();
  const { isStaff, canProvision, canList } = rights;

  const { locations, locationsLoading } = usePickableLocations('devices_locations_failed');
  const { overview, loading, pinging, notifySaving, loadOverview, showLocation, reload, setNotify } =
    useDeviceOverview(canList, isStaff);
  const [deleteTarget, setDeleteTarget] = useState<OverviewDevice | null>(null);
  // Controller commands (sample/cc) of this device - staff only.
  const [commandsTarget, setCommandsTarget] = useState<OverviewDevice | null>(null);
  // The device whose config the live editor shows (its id: the row is
  // looked up in the overview, which is reloaded after a save).
  const [configId, setConfigId] = useState<number | null>(null);
  // "Gerät hinzufügen" is open.
  const [adding, setAdding] = useState(false);
  // The device whose test measurements are shown (new or picked in the list).
  const [testDevice, setTestDevice] = useState<ProvisionedDevice | null>(null);

  const { locationId, selectLocation } = useLocationParam();
  const located = locationId !== null;

  useEffect(() => {
    // Setup and test measurements belong to the previous location.
    setAdding(false);
    setTestDevice(null);
    setConfigId(null);
    showLocation(locationId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locationId]);

  // -- setup -------------------------------------------------------------------

  const deviceCreated = (device: ProvisionedDevice) => {
    setTestDevice(device);
    reload(locationId);
  };

  // -- rendering ---------------------------------------------------------------

  const projectExample = projectExampleOf(overview);
  const configDevice = overview?.devices.find((device) => device.id === configId) ?? null;
  const columns = useDeviceColumns({
    rights,
    handlers: {
      onCommands: setCommandsTarget,
      onConfigure: (device) => setConfigId(device.id),
      onTestMeasurements: (device) => setTestDevice(testDeviceOf(device)),
      onDelete: setDeleteTarget,
    },
    pinged: Boolean(overview?.pinged),
    pinging,
    projectExample,
    notifySaving,
    onNotify: (device, enabled) => setNotify(device, enabled, locationId),
    locationId,
    showMux: isStaff && Boolean(overview?.devices.some((device) => device.mux)),
  });

  return (
    <div className="device-list" data-testid="page-device-overview">
      <DeviceListHeader
        locationId={locationId}
        onSelect={selectLocation}
        locations={locations}
        locationsLoading={locationsLoading}
        isStaff={isStaff}
        canList={canList}
        canProvision={canProvision}
        pinging={pinging}
        loading={loading}
        adding={adding}
        onLoad={(id, ping) => void loadOverview(id, ping)}
        onAdd={() => setAdding(true)}
      />

      {located && adding && (
        <DeviceProvisionPanel
          key={locationId}
          locationId={locationId}
          onCreated={deviceCreated}
          onClose={() => setAdding(false)}
        />
      )}

      <TestMeasurementsOf device={testDevice} onClose={() => setTestDevice(null)} />

      {located && loading && !overview && (
        <div className="device-list-loading" data-testid="device-list-loading">
          <Spinner animation="border" />
        </div>
      )}

      {overview?.stats && (
        <DevicesPanel
          overview={overview}
          columns={columns}
          isStaff={isStaff}
          pinging={pinging}
          projectExample={projectExample}
        />
      )}

      {canList && (
        <MeasureTimeline
          // Its own per location: zoom and picked overlap start over.
          key={locationId ?? 'none'}
          locationId={locationId}
          // A follow-up: only once this location's list (and, for staff, the ping) is shown.
          enabled={overview?.location.id === locationId && !loading && !pinging}
        />
      )}

      <CommandsOf device={commandsTarget} rights={rights} onClose={() => setCommandsTarget(null)} />

      {configDevice && overview && (
        <DeviceConfigDialog
          // A fresh editor per device: its form starts from the device's config.
          key={configDevice.id}
          device={configDevice}
          locationId={overview.location.id}
          peSwitched={Boolean(overview.location.pe_geschaltet)}
          canEdit={rights.canEdit}
          onSaved={() => reload(locationId)}
          onClose={() => setConfigId(null)}
        />
      )}

      <DeleteDeviceDialog
        target={deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onDeleted={() => reload(locationId)}
      />
    </div>
  );
};

export default DeviceListView;
