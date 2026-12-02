import { useTranslation } from 'react-i18next';
import { childTestId } from '../../testIds';
import { type ConfigDevice, toLuaConfig } from './deviceConfigLua';
import useDeviceConfig from './useDeviceConfig';
import {
  DeviceConfigActions,
  DeviceConfigGrid,
  PeSwitchedRow,
} from './DeviceConfigFields';
import './DeviceConfigPanel.css';

export type { ConfigDevice } from './deviceConfigLua';

type DeviceConfigPanelProps = {
  device: ConfigDevice;
  /** Upload is gated by module_devices_edit on the backend. */
  canEdit: boolean;
  /** The device's location; PE geschaltet is ProgeoLocation.pe_geschaltet. */
  locationId: number | string;
  peSwitched: boolean;
  /** Called after ProgeoDevice.pull_resistance was saved. */
  onPullResistanceSaved?: (value: number) => void;
  /** Called after ProgeoLocation.pe_geschaltet was saved. */
  onPeSwitchedSaved?: (value: boolean) => void;
  /** data-testid of the panel (data-test-key: the device id); its fields are
   * "<testId>-<field>", its buttons "<testId>-load" / "-save". Pass one per
   * device when several panels can be open at once. */
  testId?: string;
};

/**
 * Reads/writes the device's config/device_config.lua (formerly the
 * standalone /device/:id/update page).
 *
 * Dämpfungswiderstand and PE geschaltet are also stored in the database
 * (ProgeoDevice.pull_resistance, ProgeoLocation.pe_geschaltet): changing
 * them saves that field and immediately sends the updated config to the
 * device - but only once the config was loaded from it, so an untouched
 * default form (empty WiFi etc.) is never pushed by accident.
 */
const DeviceConfigPanel = ({
  device,
  canEdit,
  locationId,
  peSwitched,
  onPullResistanceSaved,
  onPeSwitchedSaved,
  testId = 'device-config',
}: DeviceConfigPanelProps) => {
  const { t } = useTranslation();
  const config = useDeviceConfig({
    device,
    locationId,
    peSwitched,
    onPullResistanceSaved,
    onPeSwitchedSaved,
  });
  const fieldProps = { config, canEdit, testId };

  return (
    <div
      className="device-config"
      data-testid={testId}
      data-test-key={device.id}
    >
      <DeviceConfigGrid device={device} {...fieldProps} />
      <PeSwitchedRow {...fieldProps} />

      <label className="device-config-field">
        <span className="progeo-field-label">{t('devcfg_preview')}</span>
        <textarea
          rows={14}
          value={toLuaConfig(config.form)}
          readOnly
          className="device-config-preview"
          data-testid={childTestId(testId, 'preview')}
        />
      </label>

      <DeviceConfigActions {...fieldProps} />
    </div>
  );
};

export default DeviceConfigPanel;
