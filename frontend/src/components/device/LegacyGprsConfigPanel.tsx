import { useTranslation } from 'react-i18next';
import { changedValues } from './legacyGprsConfig';
import useLegacyGprsConfig from './useLegacyGprsConfig';
import {
  LegacyConfigActions,
  LegacyConfigFields,
  LegacyConfigHead,
  LegacyConfigModem,
  LegacyConfigReply,
} from './LegacyGprsConfigParts';
import './LegacyGprsConfigPanel.css';

export {
  changedValues,
  legacyIntervalOptions,
  type LegacyConfig,
} from './legacyGprsConfig';

type LegacyGprsConfigPanelProps = {
  deviceId: number;
  /** device ids are only unique within one project database. */
  locationId: number | string;
  /** Saving is gated by module_devices_edit on the backend. */
  canEdit: boolean;
  testId?: string;
};

/**
 * The configuration of a legacy GPRS controller (gprs_<project>.php): it
 * gets interval, pulldown, sensor count and PE in the answer to its next
 * transmission (backend: progeo/v1/legacy/gprs_config.py), so saving here
 * is all it takes - no file on the device.
 */
const LegacyGprsConfigPanel = ({
  deviceId,
  locationId,
  canEdit,
  testId = 'legacy-config',
}: LegacyGprsConfigPanelProps) => {
  const { t } = useTranslation();
  const { config, form, saving, load, save, setField } = useLegacyGprsConfig(
    deviceId,
    locationId,
  );

  if (!config || !form) {
    return (
      <div
        className="legacy-config legacy-config--loading"
        data-testid={testId}
      >
        {t('legacycfg_loading')}
      </div>
    );
  }

  const changes = changedValues(config, form);
  const dirty = Object.keys(changes).length > 0;
  const busy = saving || !canEdit;

  return (
    <div
      className="legacy-config"
      data-testid={testId}
      data-test-key={deviceId}
    >
      <LegacyConfigHead config={config} testId={testId} />
      <LegacyConfigFields
        config={config}
        form={form}
        busy={busy}
        setField={setField}
        testId={testId}
      />
      <LegacyConfigReply config={config} testId={testId} />
      <LegacyConfigModem config={config} testId={testId} />
      <LegacyConfigActions
        canEdit={canEdit}
        saving={saving}
        dirty={dirty}
        onReload={() => void load()}
        onSave={() => void save(changes)}
        testId={testId}
      />
    </div>
  );
};

export default LegacyGprsConfigPanel;
