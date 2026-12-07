import { useState } from 'react';
import { Alert, Button, Card, Form, Spinner } from 'react-bootstrap';
import { Broadcast, Cpu, Terminal, Trash } from 'react-bootstrap-icons';
import SearchableDataTable from '../ui/kit/SearchableDataTable';
import { useSnackbar } from 'notistack';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../../hooks/CoreAuthProvider';
import usePermissions from '../../../hooks/usePermissions';
import BoldTrans from '../ui/kit/BoldTrans';
import ConfirmDialog from '../ui/kit/ConfirmDialog';
import DeviceCommandsDialog from './DeviceCommandsDialog';
import MuxStatusPanel from './MuxStatusPanel';
import { showErrorBar, showSuccessBar } from '../ui/Snackbar.jsx';
import { staffFlags } from '../../main/access';
import { muxCountOf, type TestMeasurement, type TestState } from './testMeasurements';
import { formatTime, testMeasurementColumns } from './testMeasurementColumns';
import useTestMeasurements, { POLL_MS } from './useTestMeasurements';
import './ProvisionTestMeasurements.css';

type ProvisionTestMeasurementsProps = {
  /** pk of the location the device was provisioned for. */
  locationId: number;
  deviceId: number;
  deviceHash: string;
  /** M5 AIN4: no firmware update, fewer set_params values in the commands dialog. */
  isM5?: boolean;
  /** Shows a close button (the device overview hides the panel). */
  onClose?: () => void;
};

/** Superusers: "Emulate Measurement" of a chosen MUX. */
const EmulateControls = ({
  muxCount,
  emulating,
  onEmulate,
}: {
  muxCount: number;
  emulating: boolean;
  onEmulate: (mux: number) => void;
}) => {
  const [mux, setMux] = useState(1);
  return (
    <>
      <Form.Select
        aria-label="MUX"
        value={mux}
        onChange={(event) => setMux(Number(event.target.value))}
        disabled={emulating}
        className="provision-test-mux"
        data-testid="provision-test-mux"
      >
        {Array.from(
          { length: Math.max(muxCount, mux) },
          (_, index) => (
            <option key={index + 1} value={index + 1}>
              MUX-{index + 1}
            </option>
          ),
        )}
      </Form.Select>
      <Button
        variant="outline-secondary"
        onClick={() => onEmulate(mux)}
        disabled={emulating}
        data-testid="provision-test-emulate"
      >
        {emulating ? (
          <Spinner size="sm" animation="border" className="me-2" />
        ) : (
          <Cpu className="me-2" />
        )}
        Emulate Measurement
      </Button>
    </>
  );
};

/** What the controller does about its commands: a requested measurement waits, or its last poll. */
const commandPollText = (state: TestState | null) => {
  if ((state?.pending_commands ?? []).includes('measure')) {
    return 'Measurement requested - waiting for the controller to poll its commands.';
  }
  return state?.last_command_poll
    ? `Last command poll: ${formatTime(state.last_command_poll)}.`
    : 'The controller has not polled its commands yet.';
};

/** The list itself: loading, empty, or the table. */
const MeasurementsTable = ({
  loaded,
  measurements,
  expected,
}: {
  loaded: boolean;
  measurements: TestMeasurement[];
  expected: number;
}) => {
  const { enqueueSnackbar } = useSnackbar();
  const copyMeasurement = (row: TestMeasurement) => {
    const text = row.pairs.join(', ');
    if (!navigator.clipboard?.writeText) {
      showErrorBar(enqueueSnackbar, 'Clipboard is not available in this browser.');
      return;
    }
    void navigator.clipboard.writeText(text).then(
      () => showSuccessBar(enqueueSnackbar, 'Measurement data copied to the clipboard.'),
      () => showErrorBar(enqueueSnackbar, 'Could not copy the measurement data.'),
    );
  };
  if (!loaded) {
    return (
      <div className="d-flex align-items-center gap-2 text-muted py-3" data-testid="provision-test-loading">
        <Spinner size="sm" animation="border" /> Loading…
      </div>
    );
  }
  if (measurements.length === 0) {
    return (
      <Alert variant="light" className="mb-0" data-testid="provision-test-empty">
        No measurements yet - power the controller on or request a
        measurement.
      </Alert>
    );
  }
  return (
    <SearchableDataTable
      columns={testMeasurementColumns(expected, copyMeasurement)}
      data={measurements}
      hideSearch
      dense
      defaultSortFieldId="time"
      defaultSortAsc={false}
    />
  );
};

/** Title and actions: emulate (superusers), request a measurement, commands, clear (superusers), close. */
const TestToolbar = ({
  muxCount,
  isSuperuser,
  canCommands,
  hasMeasurements,
  requesting,
  emulating,
  clearing,
  onEmulate,
  onRequest,
  onCommands,
  onClear,
  onClose,
}: {
  muxCount: number;
  isSuperuser: boolean;
  canCommands: boolean;
  hasMeasurements: boolean;
  requesting: boolean;
  emulating: boolean;
  clearing: boolean;
  onEmulate: (mux: number) => void;
  onRequest: () => void;
  onCommands: () => void;
  onClear: () => void;
  onClose?: () => void;
}) => {
  const { t } = useTranslation();
  return (
    <div className="d-flex flex-wrap align-items-center gap-2 mb-3">
      <h5 className="mb-0 me-auto">Test-Messungen</h5>
      {isSuperuser && (
        <EmulateControls muxCount={muxCount} emulating={emulating} onEmulate={onEmulate} />
      )}
      <Button
        variant="outline-primary"
        onClick={onRequest}
        disabled={requesting}
        data-testid="provision-test-request"
      >
        {requesting ? (
          <Spinner size="sm" animation="border" className="me-2" />
        ) : (
          <Broadcast className="me-2" />
        )}
        Messung anfragen
      </Button>
      {canCommands && (
        <Button variant="outline-primary" onClick={onCommands} data-testid="provision-test-commands">
          <Terminal className="me-2" />
          {t('devices_action_commands')}
        </Button>
      )}
      {isSuperuser && (
        <Button
          variant="outline-danger"
          onClick={onClear}
          disabled={!hasMeasurements || clearing}
          data-testid="provision-test-clear"
        >
          <Trash className="me-2" />
          {t('provision_test_clear')}
        </Button>
      )}
      {onClose && (
        <Button variant="link" size="sm" className="p-0 ms-1" onClick={onClose} data-testid="provision-test-close">
          {t('provision_add_close')}
        </Button>
      )}
    </div>
  );
};

/**
 * "Test-Messungen" of a freshly provisioned controller: polls its
 * measurements, checks each (16 rising sensors, the rest empty - see
 * helper/device_commands.py) and shows its pairs as a small chart. "Messung
 * anfragen" queues a measurement for the controller's next command poll
 * (sample/cc), "Test-Messungen bereinigen" deletes the listed ones.
 * Superusers can "Emulate Measurement": the backend POSTs a sample like the
 * controller's to its control.url - the chosen MUX rising, the rest 0.
 */
const ProvisionTestMeasurements = ({
  locationId,
  deviceId,
  deviceHash,
  isM5 = false,
  onClose,
}: ProvisionTestMeasurementsProps) => {
  const auth = useAuth();
  const { t } = useTranslation();
  const { hasPermission } = usePermissions();
  // Controller commands (sample/cc) - staff or module_devices_commands, like the device overview.
  const [showCommands, setShowCommands] = useState(false);
  const { isStaffOrSuperuser, isSuperuser } = staffFlags(auth?.user);
  const canCommands = isStaffOrSuperuser || hasPermission('module_devices_commands');
  const [confirmClear, setConfirmClear] = useState(false);
  const { state, requesting, emulating, clearing, requestMeasurement, emulateMeasurement, clearMeasurements } =
    useTestMeasurements(locationId, deviceId);

  const measurements = state?.measurements ?? [];
  const muxCount = muxCountOf(state, measurements);
  const expected = state?.expected_rising ?? 16;

  return (
    <>
      {state && (
        <MuxStatusPanel muxCount={muxCount} measurements={measurements} />
      )}
      <Card className="border-0 shadow-sm p-3 mt-3" data-testid="provision-test">
        <Card.Body>
        <TestToolbar
          muxCount={muxCount}
          isSuperuser={isSuperuser}
          canCommands={canCommands}
          hasMeasurements={measurements.length > 0}
          requesting={requesting}
          emulating={emulating}
          clearing={clearing}
          onEmulate={emulateMeasurement}
          onRequest={requestMeasurement}
          onCommands={() => setShowCommands(true)}
          onClear={() => setConfirmClear(true)}
          onClose={onClose}
        />

        <div className="small text-muted mb-3" data-testid="provision-test-status">
          Measurements of <code>{deviceHash}</code>, newest first - refreshed
          every {POLL_MS / 1000} s. Expected: {expected} sensors with rising
          values, every other sensor empty.{' '}
          {commandPollText(state)}
        </div>

        <MeasurementsTable loaded={state !== null} measurements={measurements} expected={expected} />

        <ConfirmDialog
          show={confirmClear}
          title={t('provision_test_clear')}
          message={
            <BoldTrans
              i18nKey="provision_test_clear_message"
              values={{ count: measurements.length, device: deviceHash }}
            />
          }
          confirmLabel={t('provision_test_clear_confirm')}
          cancelLabel={t('provision_test_clear_cancel')}
          onConfirm={() => clearMeasurements(() => setConfirmClear(false))}
          onCancel={() => setConfirmClear(false)}
          confirming={clearing}
          testId="provision-test-clear-dialog"
        />
        </Card.Body>
      </Card>
      {showCommands && (
        <DeviceCommandsDialog
          device={{ id: deviceId, location: locationId, raw_hash: deviceHash }}
          isSuperuser={isSuperuser}
          canEdit={canCommands}
          isM5={isM5}
          onClose={() => setShowCommands(false)}
          testId="provision-test-commands-dialog"
        />
      )}
    </>
  );
};

export default ProvisionTestMeasurements;
