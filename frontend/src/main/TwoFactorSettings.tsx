import { Spinner } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';

import {
  CodeActionPanel,
  OptionsPanel,
  RecoveryCodes,
  SetupPanel,
  StartPanel,
  TwoFactorStatusRow,
} from './TwoFactorPanels';
import { useTwoFactor } from './useTwoFactor';
import './TwoFactorSettings.css';

/**
 * "Zwei-Faktor-Anmeldung" (TOTP): set up with an authenticator app, turn
 * off, new recovery codes. Used in the profile drawer and on the page of
 * staff who have to set it up first (TwoFactorSetupRequired). Enabling and
 * disabling end every other login of the user - the backend answers with a
 * fresh token pair for this device, which replaces the stored one.
 */
const TwoFactorSettings = ({
  onEnabledChange,
}: {
  onEnabledChange?: (enabled: boolean) => void;
}) => {
  const { t } = useTranslation();
  const { status, forms, recoveryCodes, setRecoveryCodes, startSetup, confirmSetup, submitCodeAction } =
    useTwoFactor(onEnabledChange);
  const { setup, codeAction } = forms;

  if (!status) {
    return (
      <div className="d-flex align-items-center gap-2 text-muted" data-testid="two-factor-loading">
        <Spinner animation="border" size="sm" /> {t('profile_loading')}
      </div>
    );
  }

  return (
    <div className="tfa-settings" data-testid="two-factor-settings">
      <TwoFactorStatusRow status={status} />

      {recoveryCodes && (
        <RecoveryCodes codes={recoveryCodes} onDone={() => setRecoveryCodes(null)} />
      )}

      {!status.enabled && !setup && (
        <StartPanel needsPassword={status.has_usable_password} forms={forms} onStart={startSetup} />
      )}

      {!status.enabled && setup && <SetupPanel setup={setup} forms={forms} onConfirm={confirmSetup} />}

      {status.enabled && !codeAction && (
        <OptionsPanel required={status.required} onAction={forms.setCodeAction} />
      )}

      {status.enabled && codeAction && (
        <CodeActionPanel codeAction={codeAction} forms={forms} onSubmit={submitCodeAction} />
      )}
    </div>
  );
};

export default TwoFactorSettings;
