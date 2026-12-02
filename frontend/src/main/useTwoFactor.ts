import React from 'react';
import { useSnackbar } from 'notistack';
import { useTranslation } from 'react-i18next';

import { useAuth } from '../../hooks/CoreAuthProvider.tsx';
import axiosConfig from '../axiosConfig';
import {
  errorReason,
  showRequestError,
  showSuccessBar,
} from '../components/ui/Snackbar.jsx';
import { serverErrorText } from './twoFactor';

export type TwoFactorStatus = {
  enabled: boolean;
  /** Mandatory for this user (staff with TWO_FACTOR_REQUIRED_FOR_STAFF). */
  required: boolean;
  recovery_codes_left: number;
  has_usable_password: boolean;
};

export type TwoFactorSetup = {
  secret: string;
  otpauth_uri: string;
  /** data:image/png;base64,... */
  qr_code: string;
};

export type CodeAction = 'disable' | 'recovery';

/** The user's 2FA state (GET /v1/user/2fa/). */
const useTwoFactorStatus = () => {
  const auth = useAuth();
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();
  const [status, setStatus] = React.useState<TwoFactorStatus | null>(null);

  React.useEffect(() => {
    void axiosConfig.perform_get(
      auth,
      '/v1/user/2fa/',
      (response) => setStatus(response.data as TwoFactorStatus),
      (err) => showRequestError(enqueueSnackbar, t('tfa_load_error'), err),
    );
    // Reloads after a token swap (2FA change); not on every new auth object.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auth.token]);

  return { status, setStatus };
};

/** The open form (setup or code action), its inputs, busy flag and error. */
const useTwoFactorForms = () => {
  const { t } = useTranslation();
  const [password, setPassword] = React.useState('');
  const [setup, setSetup] = React.useState<TwoFactorSetup | null>(null);
  const [codeAction, setCodeAction] = React.useState<CodeAction | null>(null);
  const [code, setCode] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');

  const fail = (err) => {
    setError(serverErrorText(t, err, String(errorReason(err) || '') || t('tfa_error')));
    setBusy(false);
  };

  const begin = () => {
    setError('');
    setBusy(true);
  };

  const resetForms = () => {
    setSetup(null);
    setCodeAction(null);
    setCode('');
    setPassword('');
    setError('');
  };

  return {
    password,
    setPassword,
    setup,
    setSetup,
    codeAction,
    setCodeAction,
    code,
    setCode,
    busy,
    setBusy,
    error,
    fail,
    begin,
    resetForms,
  };
};

export type TwoFactorForms = ReturnType<typeof useTwoFactorForms>;

type TwoFactorContext = ReturnType<typeof useTwoFactorStatus> & {
  forms: TwoFactorForms;
  setRecoveryCodes: (codes: string[]) => void;
  onEnabledChange?: (enabled: boolean) => void;
};

/** Setting up: the password opens the QR code, the first app code turns 2FA on. */
const useSetupActions = ({
  status,
  setStatus,
  forms,
  setRecoveryCodes,
  onEnabledChange,
}: TwoFactorContext) => {
  const auth = useAuth();
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();

  const startSetup = () => {
    forms.begin();
    void axiosConfig.perform_post(
      auth,
      '/v1/user/2fa/setup/',
      status?.has_usable_password ? { password: forms.password } : {},
      (response) => {
        forms.setSetup(response.data as TwoFactorSetup);
        forms.setPassword('');
        forms.setCode('');
        forms.setBusy(false);
      },
      forms.fail,
    );
  };

  const confirmSetup = () => {
    forms.begin();
    void axiosConfig.perform_post(
      auth,
      '/v1/user/2fa/confirm/',
      { code: forms.code.trim() },
      (response) => {
        const codes = (response.data.recovery_codes || []) as string[];
        // Every other login of the user ended - this device continues with these.
        auth.loginWithTokens(response.data.access, response.data.refresh);
        setStatus((current) => current && { ...current, enabled: true, recovery_codes_left: codes.length });
        setRecoveryCodes(codes);
        forms.resetForms();
        forms.setBusy(false);
        showSuccessBar(enqueueSnackbar, t('tfa_enabled'));
        onEnabledChange?.(true);
      },
      forms.fail,
    );
  };

  return { startSetup, confirmSetup };
};

/** The actions that need a current code: new recovery codes, turning 2FA off. */
const useCodeAction = ({
  setStatus,
  forms,
  setRecoveryCodes,
  onEnabledChange,
}: TwoFactorContext) => {
  const auth = useAuth();
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();

  const regenerate = () =>
    void axiosConfig.perform_post(
      auth,
      '/v1/user/2fa/recovery-codes/',
      { code: forms.code.trim() },
      (response) => {
        const codes = (response.data.recovery_codes || []) as string[];
        setStatus((current) => current && { ...current, recovery_codes_left: codes.length });
        setRecoveryCodes(codes);
        forms.resetForms();
        forms.setBusy(false);
      },
      forms.fail,
    );

  const disable = () =>
    void axiosConfig.perform_post(
      auth,
      '/v1/user/2fa/disable/',
      { code: forms.code.trim() },
      (response) => {
        auth.loginWithTokens(response.data.access, response.data.refresh);
        setStatus((current) => current && { ...current, enabled: false, recovery_codes_left: 0 });
        forms.resetForms();
        forms.setBusy(false);
        showSuccessBar(enqueueSnackbar, t('tfa_disabled'));
        onEnabledChange?.(false);
      },
      forms.fail,
    );

  return () => {
    if (!forms.codeAction) {
      return;
    }
    forms.begin();
    if (forms.codeAction === 'recovery') {
      regenerate();
      return;
    }
    disable();
  };
};

/**
 * State and server calls of the 2FA settings (TwoFactorSettings). Enabling
 * and disabling end every other login of the user - the backend answers with
 * a fresh token pair for this device, which replaces the stored one.
 */
export const useTwoFactor = (onEnabledChange?: (enabled: boolean) => void) => {
  const { status, setStatus } = useTwoFactorStatus();
  const forms = useTwoFactorForms();
  const [recoveryCodes, setRecoveryCodes] = React.useState<string[] | null>(null);
  const context = { status, setStatus, forms, setRecoveryCodes, onEnabledChange };
  const { startSetup, confirmSetup } = useSetupActions(context);
  const submitCodeAction = useCodeAction(context);
  return {
    status,
    forms,
    recoveryCodes,
    setRecoveryCodes,
    startSetup,
    confirmSetup,
    submitCodeAction,
  };
};
