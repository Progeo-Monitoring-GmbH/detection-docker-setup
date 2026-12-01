import React from 'react';
import { useSnackbar } from 'notistack';
import { useTranslation } from 'react-i18next';

import { useAuth } from '../../hooks/CoreAuthProvider.tsx';
import axiosConfig from '../axiosConfig';
import {
  errorReason,
  showErrorBar,
  showInfoBar,
  showSuccessBar,
} from '../components/ui/Snackbar.jsx';
import { evaluatePasswordStrength } from '../components/ui/PasswordStrengthMeter';
import { isPhoneSavable } from '../components/ui/phone';
import { isDemoReadOnlyError } from './demo';
import { serverErrorText } from './twoFactor';

/*
 * State and API calls of the "Mein Konto" drawer (UserProfile.tsx), one hook
 * per part: contact data, login QR code, password, access request, deletion.
 */

type UserProfileResponse = {
  username: string;
  first_name?: string | null;
  last_name?: string | null;
  email: string;
  mobile?: string | null;
  language: string;
  two_factor_enabled?: boolean;
  /** False for users invited per link - they never chose a password. */
  has_usable_password?: boolean;
  /** The user already has a login token: "QR-Code zeigen" instead of "QR-Code generieren". */
  qr_code_exists?: boolean;
};

/**
 * 'change': with the current password. 'set': with a 2FA code instead -
 * for users without a password (invited per link) or who forgot it.
 */
export type PasswordMode = 'change' | 'set';

const isValidEmail = (input: string): boolean => {
  const value = input.trim();
  if (!value) {
    return false;
  }
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
};

/** The server's reason, or the text for a known error code. */
const reasonFor = (
  error: { response?: { data?: { code?: string } } } | undefined,
  texts: Record<string, string>,
  fallback: () => string,
) => {
  const code = error?.response?.data?.code;
  return code && Object.prototype.hasOwnProperty.call(texts, code)
    ? texts[code]
    : fallback();
};

const useNotify = () => {
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const { t, i18n } = useTranslation();
  return { auth, enqueueSnackbar, t, i18n };
};

/** The login QR code; the image (data URI) holds the login token, so it is not kept. */
export const useProfileQrCode = () => {
  const { auth, enqueueSnackbar, t } = useNotify();
  const [qrCodeExists, setQrCodeExists] = React.useState(false);
  const [qrCode, setQrCode] = React.useState<string | null>(null);
  const [qrCodeLoading, setQrCodeLoading] = React.useState(false);
  const [qrRevokeOpen, setQrRevokeOpen] = React.useState(false);
  const [qrRevoking, setQrRevoking] = React.useState(false);

  /** Creates the login token if there is none and shows it as a QR code. */
  const loadQrCode = () => {
    setQrCodeLoading(true);
    void axiosConfig.perform_post(
      auth,
      '/v1/user/qr-code/',
      {},
      (response) => {
        setQrCode(response?.data?.qr || null);
        setQrCodeExists(true);
        setQrCodeLoading(false);
      },
      (error) => {
        showErrorBar(
          enqueueSnackbar,
          `${t('profile_qr_code_error')}: ${errorReason(error)}`,
        );
        setQrCodeLoading(false);
      },
    );
  };

  /** For a leaked code: the token is replaced, the new code is shown. */
  const revokeQrCode = () => {
    setQrRevoking(true);
    void axiosConfig.perform_post(
      auth,
      '/v1/user/qr-code/revoke/',
      {},
      (response) => {
        setQrCode(response?.data?.qr || null);
        setQrCodeExists(true);
        setQrRevoking(false);
        setQrRevokeOpen(false);
        showSuccessBar(enqueueSnackbar, t('profile_qr_code_revoked'));
      },
      (error) => {
        showErrorBar(
          enqueueSnackbar,
          `${t('profile_qr_code_revoke_error')}: ${errorReason(error)}`,
        );
        setQrRevoking(false);
        setQrRevokeOpen(false);
      },
    );
  };

  const toggleQrCode = () => (qrCode ? setQrCode(null) : loadQrCode());

  const qrCodeLabel = () => {
    if (qrCode) {
      return t('profile_qr_code_hide');
    }
    return qrCodeExists
      ? t('profile_qr_code_show')
      : t('profile_qr_code_generate');
  };

  /** A freshly loaded profile: only whether there is a token, no image. */
  const resetQrCode = (exists: boolean) => {
    setQrCodeExists(exists);
    setQrCode(null);
  };

  return {
    qrCode,
    qrCodeExists,
    qrCodeLoading,
    qrRevokeOpen,
    setQrRevokeOpen,
    qrRevoking,
    toggleQrCode,
    revokeQrCode,
    qrCodeLabel,
    resetQrCode,
  };
};
export type ProfileQrCode = ReturnType<typeof useProfileQrCode>;

/** The password form ('change' / 'set'); `onSaved` after a successful save. */
export const usePasswordForm = (onSaved: () => void) => {
  const { auth, enqueueSnackbar, t } = useNotify();
  const [passwordMode, setPasswordMode] = React.useState<PasswordMode | null>(
    null,
  );
  const [isSavingPassword, setIsSavingPassword] = React.useState(false);
  const [currentPassword, setCurrentPassword] = React.useState('');
  const [passwordCode, setPasswordCode] = React.useState('');
  const [newPassword, setNewPassword] = React.useState('');
  const [newPasswordConfirm, setNewPasswordConfirm] = React.useState('');

  const passwordStrength = evaluatePasswordStrength(newPassword);
  const proof = passwordMode === 'set' ? passwordCode.trim() : currentPassword;
  const isPasswordInputValid =
    Boolean(proof) &&
    Boolean(newPassword) &&
    Boolean(newPasswordConfirm) &&
    newPassword === newPasswordConfirm &&
    passwordStrength.valid;

  const resetPasswordForm = () => {
    setPasswordMode(null);
    setCurrentPassword('');
    setPasswordCode('');
    setNewPassword('');
    setNewPasswordConfirm('');
  };

  const togglePasswordMode = (mode: PasswordMode) => {
    const next = passwordMode === mode ? null : mode;
    resetPasswordForm();
    setPasswordMode(next);
  };

  /** The first problem of the input as an i18n key, else null. */
  const inputProblem = () => {
    if (!proof || !newPassword || !newPasswordConfirm) {
      return 'profile_password_missing';
    }
    if (newPassword !== newPasswordConfirm) {
      return 'profile_password_mismatch';
    }
    return passwordStrength.valid ? null : 'profile_password_weak';
  };

  const changePassword = () => {
    const problem = inputProblem();
    if (problem) {
      showErrorBar(enqueueSnackbar, t(problem));
      return;
    }

    setIsSavingPassword(true);
    const isSet = passwordMode === 'set';
    // Every login of the user ends - this device gets a fresh token pair back.
    void axiosConfig.perform_post(
      auth,
      isSet ? '/v1/user/password/set/' : '/v1/user/password/change/',
      isSet
        ? { code: proof, new_password: newPassword }
        : { current_password: proof, new_password: newPassword },
      (response) => {
        if (response?.data?.access && response?.data?.refresh) {
          auth.loginWithTokens(response.data.access, response.data.refresh);
        }
        showSuccessBar(enqueueSnackbar, t('profile_password_saved'));
        resetPasswordForm();
        onSaved();
        setIsSavingPassword(false);
      },
      (error) => {
        const reason = serverErrorText(
          t,
          error,
          String(errorReason(error) || ''),
        );
        showErrorBar(
          enqueueSnackbar,
          `${t('profile_password_error')}: ${reason}`,
        );
        setIsSavingPassword(false);
      },
    );
  };

  return {
    passwordMode,
    isSavingPassword,
    isPasswordInputValid,
    currentPassword,
    setCurrentPassword,
    passwordCode,
    setPasswordCode,
    newPassword,
    setNewPassword,
    newPasswordConfirm,
    setNewPasswordConfirm,
    resetPasswordForm,
    togglePasswordMode,
    changePassword,
  };
};
export type PasswordForm = ReturnType<typeof usePasswordForm>;

/** The password change link to the own address (normal users). */
export const usePasswordLink = (email: string) => {
  const { auth, enqueueSnackbar, t, i18n } = useNotify();
  const [linkSending, setLinkSending] = React.useState(false);
  // The address the change link went to (shown until the drawer closes).
  const [linkSentTo, setLinkSentTo] = React.useState<string | null>(null);

  const sendPasswordLink = () => {
    setLinkSending(true);
    void axiosConfig.perform_post(
      auth,
      '/v1/user/password/link/',
      { language: i18n.language },
      (response) => {
        const address = String(response?.data?.email || email);
        setLinkSentTo(address);
        showSuccessBar(enqueueSnackbar, t('profile_password_link_sent', { email: address }));
        setLinkSending(false);
      },
      (error) => {
        showErrorBar(
          enqueueSnackbar,
          reasonFor(error, { no_email: t('profile_password_link_no_email') }, () =>
            `${t('profile_password_link_error')}: ${serverErrorText(t, error, String(errorReason(error) || ''))}`,
          ),
        );
        setLinkSending(false);
      },
    );
  };

  return { linkSending, linkSentTo, sendPasswordLink };
};
export type PasswordLink = ReturnType<typeof usePasswordLink>;

/** "Request access to another project" - a form mailed to the ProGeo staff. */
export const useAccessRequest = () => {
  const { auth, enqueueSnackbar, t } = useNotify();
  const [requestOpen, setRequestOpen] = React.useState(false);
  const [requestProject, setRequestProject] = React.useState('');
  const [requestMessage, setRequestMessage] = React.useState('');
  const [requestSending, setRequestSending] = React.useState(false);

  const openRequest = () => {
    setRequestProject('');
    setRequestMessage('');
    setRequestOpen(true);
  };

  const sendRequest = () => {
    setRequestSending(true);
    void axiosConfig.perform_post(
      auth,
      '/v1/user/request-access/',
      { project: requestProject.trim(), message: requestMessage.trim() },
      () => {
        setRequestSending(false);
        setRequestOpen(false);
        showSuccessBar(enqueueSnackbar, t('profile_request_access_sent'));
      },
      (error) => {
        setRequestSending(false);
        if (isDemoReadOnlyError(error)) {
          setRequestOpen(false);
          showInfoBar(enqueueSnackbar, t('demo_read_only'));
          return;
        }
        const reason = reasonFor(
          error,
          { too_many_requests: t('profile_request_access_too_many') },
          () => errorReason(error),
        );
        showErrorBar(
          enqueueSnackbar,
          `${t('profile_request_access_error')}: ${reason}`,
        );
      },
    );
  };

  return {
    requestOpen,
    setRequestOpen,
    requestProject,
    setRequestProject,
    requestMessage,
    setRequestMessage,
    requestSending,
    openRequest,
    sendRequest,
  };
};
export type AccessRequest = ReturnType<typeof useAccessRequest>;

/** Self-service deletion, confirmed with the password or a 2FA code. */
export const useDeleteAccount = (
  hasUsablePassword: boolean,
  twoFactorEnabled: boolean,
  onHide: () => void,
) => {
  const { auth, enqueueSnackbar, t } = useNotify();
  const [deleteOpen, setDeleteOpen] = React.useState(false);
  const [deleteProof, setDeleteProof] = React.useState('');
  const [deleting, setDeleting] = React.useState(false);
  // Without a password the deletion is confirmed with a 2FA code (if there is 2FA).
  const deleteNeedsCode = !hasUsablePassword && twoFactorEnabled;
  const deleteNeedsProof = hasUsablePassword || twoFactorEnabled;

  const openDelete = () => {
    setDeleteProof('');
    setDeleteOpen(true);
  };

  const deleteAccount = () => {
    setDeleting(true);
    void axiosConfig.perform_post(
      auth,
      '/v1/user/delete-account/',
      deleteNeedsCode
        ? { confirm: true, code: deleteProof.trim() }
        : { confirm: true, password: deleteProof },
      () => {
        setDeleting(false);
        setDeleteOpen(false);
        showSuccessBar(enqueueSnackbar, t('profile_delete_account_done'));
        onHide();
        auth.logoutAction();
      },
      (error) => {
        setDeleting(false);
        const reason = reasonFor(
          error,
          { last_superuser: t('profile_delete_account_last_superuser') },
          () => serverErrorText(t, error, String(errorReason(error) || '')),
        );
        showErrorBar(
          enqueueSnackbar,
          `${t('profile_delete_account_error')}: ${reason}`,
        );
      },
    );
  };

  return {
    deleteOpen,
    setDeleteOpen,
    deleteProof,
    setDeleteProof,
    deleting,
    deleteNeedsCode,
    deleteNeedsProof,
    openDelete,
    deleteAccount,
  };
};
export type DeleteAccount = ReturnType<typeof useDeleteAccount>;

/**
 * The contact data and the account flags of /v1/user/profile/, and saving
 * the contact data (/v1/user/settings/). `onLoaded` gets the loaded profile.
 */
export const useProfileForm = (
  onHide: () => void,
  onLoaded: (data: UserProfileResponse) => void,
) => {
  const { auth, enqueueSnackbar, t, i18n } = useNotify();
  const [loading, setLoading] = React.useState(true);
  const [saving, setSaving] = React.useState(false);
  const [twoFactorEnabled, setTwoFactorEnabled] = React.useState(false);
  const [hasUsablePassword, setHasUsablePassword] = React.useState(true);

  const [username, setUsername] = React.useState('');
  const [firstName, setFirstName] = React.useState('');
  const [lastName, setLastName] = React.useState('');
  const [email, setEmail] = React.useState('');
  const [mobile, setMobile] = React.useState('');
  const [language, setLanguage] = React.useState('de');

  const loadProfile = React.useCallback(() => {
    setLoading(true);
    void axiosConfig.perform_get(
      auth,
      '/v1/user/profile/',
      (response) => {
        const data = (response?.data || {}) as UserProfileResponse;
        setUsername(data.username || '');
        setFirstName(data.first_name || '');
        setLastName(data.last_name || '');
        setEmail(data.email || '');
        setMobile(data.mobile || '');
        setLanguage(data.language || 'de');
        setTwoFactorEnabled(Boolean(data.two_factor_enabled));
        setHasUsablePassword(data.has_usable_password !== false);
        onLoaded(data);
        setLoading(false);
      },
      (error) => {
        const reason = errorReason(error);
        showErrorBar(enqueueSnackbar, `${t('profile_load_error')}: ${reason}`);
        setLoading(false);
      },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auth, enqueueSnackbar]);

  /** The first problem of the input as an i18n key, else null. */
  const inputProblem = () => {
    if (!isValidEmail(email)) {
      return 'profile_email_invalid';
    }
    return isPhoneSavable(mobile) ? null : 'phone_invalid';
  };

  const save = () => {
    const problem = inputProblem();
    if (problem) {
      showErrorBar(enqueueSnackbar, t(problem));
      return;
    }
    setSaving(true);
    void axiosConfig.perform_post(
      auth,
      '/v1/user/settings/',
      // No messenger fields: the channel is chosen on the notifications tab,
      // the stored messenger stays as it is.
      {
        first_name: firstName,
        last_name: lastName,
        email,
        mobile,
        language,
      },
      async () => {
        await i18n.changeLanguage(language);
        showSuccessBar(enqueueSnackbar, t('profile_settings_saved'));
        setSaving(false);
        onHide();
      },
      async (error) => {
        if (isDemoReadOnlyError(error)) {
          // The demo keeps nothing, but the language switch works in the browser.
          await i18n.changeLanguage(language);
          showInfoBar(enqueueSnackbar, t('demo_read_only'));
          setSaving(false);
          onHide();
          return;
        }
        const reason = reasonFor(
          error,
          { phone_invalid: t('phone_invalid') },
          () => errorReason(error),
        );
        showErrorBar(
          enqueueSnackbar,
          `${t('profile_settings_error')}: ${reason}`,
        );
        setSaving(false);
      },
    );
  };

  return {
    loading,
    saving,
    twoFactorEnabled,
    setTwoFactorEnabled,
    hasUsablePassword,
    setHasUsablePassword,
    username,
    firstName,
    setFirstName,
    lastName,
    setLastName,
    email,
    setEmail,
    mobile,
    setMobile,
    language,
    setLanguage,
    loadProfile,
    save,
  };
};
export type ProfileForm = ReturnType<typeof useProfileForm>;
