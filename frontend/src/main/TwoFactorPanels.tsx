import { Clipboard, Download } from 'react-bootstrap-icons';
import { useSnackbar } from 'notistack';
import { useTranslation } from 'react-i18next';

import { downloadBlob } from '../download';
import { showSuccessBar } from '../components/ui/Snackbar.jsx';
import LabeledInput from '../components/ui/kit/LabeledInput';
import PillButton from '../components/ui/kit/PillButton';
import { recoveryCodesText } from './twoFactor';
import { repeatedTestId } from '../testIds';
import type { CodeAction, TwoFactorForms, TwoFactorSetup, TwoFactorStatus } from './useTwoFactor';

/**
 * The recovery codes - shown once, right after they were generated; the
 * backend only keeps their hashes.
 */
export const RecoveryCodes = ({
  codes,
  onDone,
}: {
  codes: string[];
  onDone: () => void;
}) => {
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();
  const text = recoveryCodesText(t('tfa_recovery_title'), codes);

  const copy = () => {
    void navigator.clipboard
      ?.writeText(text)
      .then(() => showSuccessBar(enqueueSnackbar, t('tfa_recovery_copied')));
  };

  const download = () =>
    downloadBlob(new Blob([text], { type: 'text/plain' }), 'progeo-wiederherstellungscodes.txt');

  return (
    <div className="tfa-panel tfa-panel--alert" data-testid="two-factor-recovery-codes">
      <div className="tfa-title">{t('tfa_recovery_title')}</div>
      <p className="tfa-hint tfa-hint--alert">{t('tfa_recovery_hint')}</p>
      <div className="tfa-codes" data-testid="two-factor-recovery-code-list">
        {codes.map((code) => (
          <span key={code} {...repeatedTestId('two-factor-recovery-code', code)}>{code}</span>
        ))}
      </div>
      <div className="tfa-buttons tfa-buttons--wrap">
        <PillButton label={t('tfa_recovery_copy')} icon={<Clipboard size={13} />} onClick={copy} testId="two-factor-recovery-copy" />
        <PillButton label={t('tfa_recovery_download')} icon={<Download size={13} />} onClick={download} testId="two-factor-recovery-download" />
        <PillButton label={t('tfa_recovery_done')} onClick={onDone} testId="two-factor-recovery-done" />
      </div>
    </div>
  );
};

/** On / off, the recovery codes left and the hints above the forms. */
export const TwoFactorStatusRow = ({ status }: { status: TwoFactorStatus }) => {
  const { t } = useTranslation();
  return (
    <>
      <div className="tfa-status-row">
        <span className={status.enabled ? 'tfa-status tfa-status--on' : 'tfa-status'} data-testid="two-factor-status">
          {status.enabled ? t('tfa_status_on') : t('tfa_status_off')}
        </span>
        {status.enabled && (
          <span className="tfa-hint" data-testid="two-factor-codes-left">
            {t('tfa_codes_left', { count: status.recovery_codes_left })}
          </span>
        )}
      </div>
      {!status.enabled && <p className="tfa-hint">{t('tfa_intro')}</p>}
      {status.required && <p className="tfa-hint" data-testid="two-factor-required-hint">{t('tfa_required_hint')}</p>}
    </>
  );
};

const ErrorText = ({ error }: { error: string }) =>
  error ? <p className="tfa-error" data-testid="two-factor-error">{error}</p> : null;

const CodeInput = ({ forms }: { forms: TwoFactorForms }) => {
  const { t } = useTranslation();
  return (
    <LabeledInput
      label={t('tfa_code')}
      value={forms.code}
      onChange={forms.setCode}
      autoComplete="one-time-code"
      testId="two-factor-code"
    />
  );
};

/** Off: the current password (if the user has one) opens the setup. */
export const StartPanel = ({
  needsPassword,
  forms,
  onStart,
}: {
  needsPassword: boolean;
  forms: TwoFactorForms;
  onStart: () => void;
}) => {
  const { t } = useTranslation();
  return (
    <div className="tfa-panel" data-testid="two-factor-start">
      {needsPassword && (
        <LabeledInput
          label={t('profile_current_password')}
          value={forms.password}
          onChange={forms.setPassword}
          type="password"
          autoComplete="current-password"
          testId="two-factor-password"
        />
      )}
      <ErrorText error={forms.error} />
      <PillButton
        label={t('tfa_setup')}
        onClick={onStart}
        disabled={forms.busy || (needsPassword && !forms.password)}
        testId="two-factor-setup-start"
      />
    </div>
  );
};

/** Setup: QR code and secret for the app, then its first code. */
export const SetupPanel = ({
  setup,
  forms,
  onConfirm,
}: {
  setup: TwoFactorSetup;
  forms: TwoFactorForms;
  onConfirm: () => void;
}) => {
  const { t } = useTranslation();
  const { code, busy } = forms;
  return (
    <div className="tfa-panel" data-testid="two-factor-setup">
      <p className="tfa-hint">{t('tfa_scan')}</p>
      <img
        src={setup.qr_code}
        alt={t('tfa_qr_alt')}
        className="tfa-qr"
        data-testid="two-factor-qr-code"
      />
      <div>
        <p className="tfa-hint">{t('tfa_secret')}</p>
        <code className="tfa-secret" data-testid="two-factor-secret">{setup.secret}</code>
      </div>
      <CodeInput forms={forms} />
      <ErrorText error={forms.error} />
      <div className="tfa-buttons">
        <PillButton label={t('tfa_confirm')} onClick={onConfirm} disabled={busy || !code.trim()} testId="two-factor-confirm" />
        <PillButton label={t('tfa_cancel')} variant="ghost" onClick={forms.resetForms} disabled={busy} testId="two-factor-cancel" />
      </div>
    </div>
  );
};

/** On: new recovery codes, or (unless mandatory) turning it off. */
export const OptionsPanel = ({
  required,
  onAction,
}: {
  required: boolean;
  onAction: (action: CodeAction) => void;
}) => {
  const { t } = useTranslation();
  return (
    <div className="tfa-options" data-testid="two-factor-options">
      <PillButton label={t('tfa_recovery_regenerate')} onClick={() => onAction('recovery')} testId="two-factor-regenerate" />
      {!required && (
        <PillButton label={t('tfa_disable')} onClick={() => onAction('disable')} testId="two-factor-disable" />
      )}
    </div>
  );
};

/** The chosen option - it needs a current code. */
export const CodeActionPanel = ({
  codeAction,
  forms,
  onSubmit,
}: {
  codeAction: CodeAction;
  forms: TwoFactorForms;
  onSubmit: () => void;
}) => {
  const { t } = useTranslation();
  const { code, busy } = forms;
  return (
    <div className="tfa-panel" data-testid="two-factor-code-action">
      <p className="tfa-hint">
        {codeAction === 'recovery' ? t('tfa_recovery_regenerate_hint') : t('tfa_disable_hint')}
      </p>
      <CodeInput forms={forms} />
      <ErrorText error={forms.error} />
      <div className="tfa-buttons">
        <PillButton
          label={codeAction === 'recovery' ? t('tfa_recovery_regenerate') : t('tfa_disable')}
          onClick={onSubmit}
          disabled={busy || !code.trim()}
          testId="two-factor-code-action-submit"
        />
        <PillButton label={t('tfa_cancel')} variant="ghost" onClick={forms.resetForms} disabled={busy} testId="two-factor-cancel" />
      </div>
    </div>
  );
};
