import { useTranslation } from 'react-i18next';
import PillButton from '../ui/kit/PillButton';
import LabeledInput from '../ui/kit/LabeledInput';
import SegmentedControl from '../ui/kit/SegmentedControl';
import { RESISTANCE_OPTIONS } from './deviceParams';
import { childTestId } from '../../testIds';
import { formatDate } from '../../main/dateFormat';
import {
  type LegacyConfig,
  type LegacyForm,
  legacyIntervalOptions,
} from './legacyGprsConfig';

type ConfigProps = { config: LegacyConfig; testId: string };

/** The script name, and for a second project the one it follows. */
export const LegacyConfigHead = ({ config, testId }: ConfigProps) => {
  const { t } = useTranslation();
  return (
    <div className="legacy-config-head">
      <span
        className="legacy-config-script"
        data-testid={childTestId(testId, 'script')}
      >
        {config.script}
      </span>
      {config.role === 'second' && (
        <span
          className="legacy-config-note"
          data-testid={childTestId(testId, 'second')}
        >
          {t('legacycfg_second_of', {
            project: config.project_id,
            interval: config.values.main_interval ?? '?',
          })}
        </span>
      )}
    </div>
  );
};

type FieldsProps = ConfigProps & {
  form: LegacyForm;
  busy: boolean;
  setField: <K extends keyof LegacyForm>(name: K, value: LegacyForm[K]) => void;
};

const IntervalField = ({ form, busy, setField, testId }: FieldsProps) => {
  const { t } = useTranslation();
  return (
    <label className="legacy-config-field">
      <span className="progeo-field-label">{t('legacycfg_interval')}</span>
      <select
        value={form.interval}
        disabled={busy}
        onChange={(event) => setField('interval', Number(event.target.value))}
        className="progeo-control"
        data-testid={childTestId(testId, 'interval')}
      >
        {legacyIntervalOptions(form.interval).map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
};

const ResistanceField = ({ form, busy, setField, testId }: FieldsProps) => {
  const { t } = useTranslation();
  return (
    <label className="legacy-config-field">
      <span className="progeo-field-label">{t('einstell_resistance')}</span>
      <select
        value={form.pull_resistance}
        disabled={busy}
        onChange={(event) =>
          setField('pull_resistance', Number(event.target.value))
        }
        className="progeo-control"
        data-testid={childTestId(testId, 'resistance')}
      >
        {RESISTANCE_OPTIONS.map((option) => (
          <option key={option.value} value={option.value}>
            {t(option.labelKey)}
          </option>
        ))}
      </select>
    </label>
  );
};

/** The editable values; interval and PE only where the script has them. */
export const LegacyConfigFields = (props: FieldsProps) => {
  const { t } = useTranslation();
  const { config, form, busy, setField, testId } = props;
  return (
    <>
      <div className="legacy-config-grid">
        {config.editable.interval && <IntervalField {...props} />}
        <ResistanceField {...props} />
        <LabeledInput
          type="number"
          label={t('legacycfg_sensors')}
          value={form.sensor_count}
          readOnly={busy}
          onChange={(value) =>
            setField('sensor_count', value.replace(/\D/g, '').slice(0, 3))
          }
          testId={childTestId(testId, 'sensors')}
        />
      </div>

      {config.editable.pe && (
        <div className="legacy-config-switch">
          <div className="legacy-config-switch-title">
            {t('einstell_pe_geschaltet')}
          </div>
          <SegmentedControl
            options={[
              { value: 'ja', label: t('einstell_yes') },
              { value: 'nein', label: t('einstell_no') },
            ]}
            value={form.pe ? 'ja' : 'nein'}
            disabled={busy}
            onChange={(value) => setField('pe', value === 'ja')}
            testId={childTestId(testId, 'pe')}
          />
        </div>
      )}
    </>
  );
};

/** What the controller gets in its next answer, or which values are missing. */
export const LegacyConfigReply = ({ config, testId }: ConfigProps) => {
  const { t } = useTranslation();
  const missing = Object.entries(config.missing)
    .map(
      ([project, fields]) =>
        `${project}: ${fields.map((field) => t(`legacycfg_field_${field}`)).join(', ')}`,
    )
    .join('; ');

  return (
    <div className="legacy-config-reply">
      <span className="progeo-field-label">{t('legacycfg_reply')}</span>
      {config.answered ? (
        <>
          <code
            className="legacy-config-reply-text"
            data-testid={childTestId(testId, 'reply')}
          >
            {config.reply.trim()}
          </code>
          {config.fields && (
            <span
              className="legacy-config-note"
              data-testid={childTestId(testId, 'fields')}
            >
              {t('legacycfg_fields', {
                pd: config.fields.pd,
                interval: config.fields.interval ?? '-',
                sensors: config.fields.sensors ?? '-',
                earth: config.fields.earth ?? '-',
              })}
            </span>
          )}
        </>
      ) : (
        <span
          className="legacy-config-warning"
          data-testid={childTestId(testId, 'not-answered')}
        >
          {t('legacycfg_not_answered', { fields: missing })}
        </span>
      )}
      <span className="legacy-config-note">{t('legacycfg_reply_hint')}</span>
    </div>
  );
};

type ActionsProps = {
  canEdit: boolean;
  saving: boolean;
  dirty: boolean;
  onReload: () => void;
  onSave: () => void;
  testId: string;
};

export const LegacyConfigActions = ({
  canEdit,
  saving,
  dirty,
  onReload,
  onSave,
  testId,
}: ActionsProps) => {
  const { t } = useTranslation();
  return (
    <div className="legacy-config-actions">
      <PillButton
        variant="ghost"
        label={t('legacycfg_reload')}
        onClick={onReload}
        disabled={saving}
        testId={childTestId(testId, 'reload')}
      />
      {canEdit && (
        <PillButton
          label={saving ? t('legacycfg_saving') : t('legacycfg_save')}
          onClick={onSave}
          disabled={saving || !dirty}
          testId={childTestId(testId, 'save')}
        />
      )}
    </div>
  );
};

/**
 * Battery voltage, network and signal the ATOM DTU bridge sent with the
 * latest measurement - nothing for controllers without such a bridge.
 */
export const LegacyConfigModem = ({ config, testId }: ConfigProps) => {
  const { t } = useTranslation();
  const modem = config.modem;
  if (!modem) {
    return null;
  }
  const provider =
    modem.provider == null
      ? '–'
      : (modem.provider_name ?? t('legacycfg_modem_provider_other'));
  let signal = '–';
  if (modem.csq === 99) {
    signal = t('legacycfg_modem_no_signal');
  } else if (modem.csq != null) {
    signal = `CSQ ${modem.csq} (${modem.rssi_dbm} dBm)`;
  }

  return (
    <div className="legacy-config-modem" data-testid={childTestId(testId, 'modem')}>
      <span className="progeo-field-label">{t('legacycfg_modem')}</span>
      <div className="legacy-config-modem-values">
        <span>
          {t('legacycfg_modem_battery')}{' '}
          <strong data-testid={childTestId(testId, 'modem-battery')}>
            {modem.battery_v == null
              ? t('legacycfg_modem_battery_none')
              : `${modem.battery_v.toFixed(2)} V`}
          </strong>
        </span>
        <span>
          {t('legacycfg_modem_provider')}{' '}
          <strong data-testid={childTestId(testId, 'modem-provider')}>{provider}</strong>
        </span>
        <span>
          {t('legacycfg_modem_signal')}{' '}
          <strong data-testid={childTestId(testId, 'modem-signal')}>{signal}</strong>
        </span>
      </div>
      <span className="legacy-config-note">
        {t('legacycfg_modem_measured', { date: formatDate(modem.measured_at) })}
      </span>
    </div>
  );
};
