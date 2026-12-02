import { useTranslation } from 'react-i18next';
// Section title, select and row are shared with the dialog it sits in.
import './DeviceCommandsDialog.css';
import { childTestId } from '../../testIds';
import useFirmwareUpdate, { bundleChoices } from './useFirmwareUpdate';
import {
  FirmwareLoading,
  FirmwareOthers,
  FirmwareStartDialog,
  FirmwareTargetRow,
  FirmwareUpdateState,
} from './DeviceFirmwareParts';

type DeviceFirmwareUpdateProps = {
  deviceId: number;
  /** Named in the confirmation. */
  deviceName: string;
  query: string;
  onChanged: () => void;
  /** data-testid of the section; its parts are "<testId>-current", "-target", "-start", ... */
  testId?: string;
};

/**
 * Remote firmware update of one controller (staff, in the commands dialog):
 * the bundle it runs, the bundles it can be taken to over its command poll
 * (helper/firmware_update.py) and the step that runs. `onChanged` reloads
 * the command history, which lists every step.
 */
const DeviceFirmwareUpdate = ({
  deviceId,
  deviceName,
  query,
  onChanged,
  testId = 'device-firmware',
}: DeviceFirmwareUpdateProps) => {
  const { t } = useTranslation();
  const { data, target, confirming, setConfirming, busy, start, selectTarget } = useFirmwareUpdate(
    deviceId,
    query,
    onChanged,
  );

  if (!data) {
    return <FirmwareLoading testId={testId} />;
  }

  const update = data.update;
  const { running, remote, others } = bundleChoices(data);

  return (
    <div data-testid={testId}>
      <div className="device-commands-section-title">{t('device_firmware_title')}</div>
      <div className="device-firmware-current" data-testid={childTestId(testId, 'current')}>
        {data.current ? t('device_firmware_current', { bundle: data.current }) : t('device_firmware_unknown')}
      </div>

      {update && <FirmwareUpdateState update={update} testId={testId} />}

      {data.current && !running && (
        <FirmwareTargetRow
          remote={remote}
          target={target}
          busy={busy}
          onSelect={selectTarget}
          onStart={() => setConfirming(true)}
          testId={testId}
        />
      )}

      {data.current && others.length > 0 && <FirmwareOthers others={others} testId={testId} />}
      <div className="device-firmware-hint">{t('device_firmware_hint')}</div>
      <FirmwareStartDialog
        show={confirming}
        deviceName={deviceName}
        current={data.current}
        target={target}
        onConfirm={start}
        onCancel={() => setConfirming(false)}
        testId={testId}
      />
    </div>
  );
};

export default DeviceFirmwareUpdate;
