import { Link } from 'react-router';
import { useTranslation } from 'react-i18next';
import PillButton from '../ui/kit/PillButton';
import LabeledInput from '../ui/kit/LabeledInput';
import SegmentedControl from '../ui/kit/SegmentedControl';
import { INTERVAL_OPTIONS, paramOptionsFor } from './deviceParams';
import { childTestId } from '../../testIds';
import type { ConfigDevice, DeviceConfigForm } from './deviceConfigLua';
import type useDeviceConfig from './useDeviceConfig';

type DeviceConfig = ReturnType<typeof useDeviceConfig>;

type FieldsProps = {
  config: DeviceConfig;
  canEdit: boolean;
  testId: string;
};

type FieldProps = FieldsProps & {
  name: keyof DeviceConfigForm;
  labelKey: string;
};

const TextField = ({ config, canEdit, testId, name, labelKey }: FieldProps) => {
  const { t } = useTranslation();
  return (
    <LabeledInput
      label={t(labelKey)}
      value={String(config.form[name])}
      readOnly={!canEdit}
      onChange={(value) => config.setField(name, value)}
      testId={childTestId(testId, name)}
    />
  );
};

const NumberField = ({
  config,
  canEdit,
  testId,
  name,
  labelKey,
}: FieldProps) => {
  const { t } = useTranslation();
  return (
    <LabeledInput
      type="number"
      label={t(labelKey)}
      value={String(config.form[name])}
      readOnly={!canEdit}
      onChange={(value) => config.setField(name, Number(value) || 0)}
      testId={childTestId(testId, name)}
    />
  );
};

const IntervalSelect = ({ config, canEdit, testId }: FieldsProps) => {
  const { t } = useTranslation();
  return (
    <label className="device-config-field">
      <span className="progeo-field-label">{t('devcfg_interval')}</span>
      <select
        value={config.form.measurement_interval_sec}
        disabled={!canEdit}
        onChange={(event) =>
          config.setField(
            'measurement_interval_sec',
            Number(event.target.value),
          )
        }
        className="progeo-control"
        data-testid={childTestId(testId, 'interval')}
      >
        {INTERVAL_OPTIONS.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
};

const ResistanceSelect = ({
  config,
  canEdit,
  testId,
  isM5,
}: FieldsProps & { isM5: boolean }) => {
  const { t } = useTranslation();
  const { form, busy } = config;
  const resistanceOptions = paramOptionsFor('pulldown_resistance', isM5) as {
    value: number;
    labelKey: string;
  }[];
  return (
    <label className="device-config-field">
      <span className="progeo-field-label">{t('einstell_resistance')}</span>
      <select
        value={form.measurement_pulldown_resistance}
        disabled={!canEdit || busy}
        onChange={(event) =>
          void config.changePullResistance(Number(event.target.value))
        }
        className="progeo-control"
        data-testid={childTestId(testId, 'resistance')}
      >
        {/* A value on the device outside the known choices stays visible. */}
        {!resistanceOptions.some(
          (option) => option.value === form.measurement_pulldown_resistance,
        ) && (
          <option value={form.measurement_pulldown_resistance}>
            {form.measurement_pulldown_resistance}
          </option>
        )}
        {resistanceOptions.map((option) => (
          <option key={option.value} value={option.value}>
            {t(option.labelKey)}
          </option>
        ))}
      </select>
    </label>
  );
};

/** The grid of config file fields (device IP is read-only info). */
export const DeviceConfigGrid = ({
  device,
  ...props
}: FieldsProps & { device: ConfigDevice }) => {
  const { t } = useTranslation();
  const isM5 = device.is_m5 === true || device.hardware === 'M5 AIN4';
  return (
    <div className="device-config-grid">
      <LabeledInput
        label={t('devcfg_device_ip')}
        value={device.device_ip || ''}
        readOnly
        testId={childTestId(props.testId, 'device-ip')}
      />
      <TextField {...props} name="wifi_ssid" labelKey="devcfg_wifi_ssid" />
      <TextField {...props} name="wifi_pwd" labelKey="devcfg_wifi_pwd" />
      <TextField {...props} name="device_model" labelKey="devcfg_model" />
      <TextField {...props} name="device_version" labelKey="devcfg_version" />
      <TextField
        {...props}
        name="device_project_id"
        labelKey="devcfg_project_id"
      />
      <TextField {...props} name="device_hash" labelKey="devcfg_hash" />
      <IntervalSelect {...props} />
      <NumberField
        {...props}
        name="measurement_sensors"
        labelKey="devcfg_sensors"
      />
      <ResistanceSelect {...props} isM5={isM5} />
    </div>
  );
};

/** "PE geschaltet" yes/no, stored on the location. */
export const PeSwitchedRow = ({ config, canEdit, testId }: FieldsProps) => {
  const { t } = useTranslation();
  return (
    <div className="device-config-switch">
      <div className="device-config-switch-text">
        <div className="device-config-switch-title">
          {t('einstell_pe_geschaltet')}
        </div>
        <div className="device-config-switch-hint">
          {t('einstell_pe_geschaltet_hint')}
        </div>
      </div>
      <SegmentedControl
        options={[
          { value: 'ja', label: t('einstell_yes') },
          { value: 'nein', label: t('einstell_no') },
        ]}
        value={config.form.measurement_protective_earth ? 'ja' : 'nein'}
        onChange={
          canEdit && !config.busy
            ? (value) => void config.changePeSwitched(value === 'ja')
            : () => {}
        }
        testId={childTestId(testId, 'pe-switched')}
      />
    </div>
  );
};

/** Load / save buttons and the QR code link. */
export const DeviceConfigActions = ({
  config,
  canEdit,
  testId,
}: FieldsProps) => {
  const { t } = useTranslation();
  const { loading, saving, busy } = config;
  return (
    <div className="device-config-actions">
      <PillButton
        variant="ghost"
        label={loading ? t('devcfg_loading') : t('devcfg_load')}
        onClick={() => config.handleLoad()}
        disabled={busy}
        testId={childTestId(testId, 'load')}
      />
      {canEdit && (
        <PillButton
          label={saving ? t('devcfg_saving') : t('devcfg_save')}
          onClick={config.handleSave}
          disabled={busy}
          testId={childTestId(testId, 'save')}
        />
      )}
      <Link
        to="/setup/controller/qrcodes/"
        target="_blank"
        rel="noopener"
        className="device-config-qr-link"
        data-testid={childTestId(testId, 'qr-link')}
      >
        {t('devcfg_qrcodes')}
      </Link>
    </div>
  );
};
