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
import { offerToSavePassword } from '../components/auth/savedPassword';
import { evaluatePasswordStrength } from '../components/ui/PasswordStrengthMeter';
import { isPhoneSavable } from '../components/ui/phone';
import { isDemoReadOnlyError } from './demo';
import type { MatrixAccount } from './MatrixSetupModal';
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
  /** Login by drawing a pattern (PatternLoginSettings) - where the server offers it. */
  pattern_login?: { available?: boolean; set?: boolean };
  /** False for users invited per link - they never chose a password. */
  has_usable_password?: boolean;
  /** The user already has a login token: "QR-Code zeigen" instead of "QR-Code generieren". */
  qr_code_exists?: boolean;
  /** The account on our Matrix server - null where there is none. */
  matrix?: MatrixAccount | null;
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

/** The server's reason for a failed request, with the texts of known codes. */
const serverReason = (t: (key: string) => string, error: unknown) =>
  serverErrorText(t, error, String(errorReason(error) || ''));

/** The label of the QR code button: hide a shown code, show or generate it. */
const qrCodeLabelKey = (shown: boolean, exists: boolean) => {
  if (shown) {
    return 'profile_qr_code_hide';
  }
  return exists ? 'profile_qr_code_show' : 'profile_qr_code_generate';
};

/** The shown QR code image and whether the user has a login token at all. */
const useQrCodeImage = () => {
  const { auth, enqueueSnackbar, t } = useNotify();
  const [qrCodeExists, setQrCodeExists] = React.useState(false);
  const [qrCode, setQrCode] = React.useState<string | null>(null);

  /** Posts to a QR code endpoint and shows the returned code; `done(ok)` afterwards. */
  const postQrCode = (
    url: string,
    errorKey: string,
    done: (ok: boolean) => void,
  ) => {
    void axiosConfig.perform_post(
      auth,
      url,
      {},
      (response) => {
        setQrCode(response?.data?.qr || null);
        setQrCodeExists(true);
        done(true);
      },
      (error) => {
        showErrorBar(enqueueSnackbar, `${t(errorKey)}: ${errorReason(error)}`);
        done(false);
      },
    );
  };

  /** A freshly loaded profile: only whether there is a token, no image. */
  const resetQrCode = (exists: boolean) => {
    setQrCodeExists(exists);
    setQrCode(null);
  };

  return { qrCode, setQrCode, qrCodeExists, postQrCode, resetQrCode };
};

/** The login QR code; the image (data URI) holds the login token, so it is not kept. */
export const useProfileQrCode = () => {
  const { enqueueSnackbar, t } = useNotify();
  const { qrCode, setQrCode, qrCodeExists, postQrCode, resetQrCode } =
    useQrCodeImage();
  const [qrCodeLoading, setQrCodeLoading] = React.useState(false);
  const [qrRevokeOpen, setQrRevokeOpen] = React.useState(false);
  const [qrRevoking, setQrRevoking] = React.useState(false);

  /** Creates the login token if there is none and shows it as a QR code. */
  const loadQrCode = () => {
    setQrCodeLoading(true);
    postQrCode('/v1/user/qr-code/', 'profile_qr_code_error', () =>
      setQrCodeLoading(false),
    );
  };

  /** For a leaked code: the token is replaced, the new code is shown. */
  const revokeQrCode = () => {
    setQrRevoking(true);
    postQrCode(
      '/v1/user/qr-code/revoke/',
      'profile_qr_code_revoke_error',
      (ok) => {
        setQrRevoking(false);
        setQrRevokeOpen(false);
        if (ok) {
          showSuccessBar(enqueueSnackbar, t('profile_qr_code_revoked'));
        }
      },
    );
  };

  const toggleQrCode = () => (qrCode ? setQrCode(null) : loadQrCode());

  const qrCodeLabel = () => t(qrCodeLabelKey(Boolean(qrCode), qrCodeExists));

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

/** The first problem of the password input as an i18n key, else null. */
const passwordInputProblem = (
  proof: string,
  newPassword: string,
  newPasswordConfirm: string,
  strong: boolean,
) => {
  if (!proof || !newPassword || !newPasswordConfirm) {
    return 'profile_password_missing';
  }
  if (newPassword !== newPasswordConfirm) {
    return 'profile_password_mismatch';
  }
  return strong ? null : 'profile_password_weak';
};

/** The request saving the password: with the current one or a 2FA code. */
const passwordRequest = (isSet: boolean, proof: string, newPassword: string) =>
  isSet
    ? {
        url: '/v1/user/password/set/',
        body: { code: proof, new_password: newPassword },
      }
    : {
        url: '/v1/user/password/change/',
        body: { current_password: proof, new_password: newPassword },
      };

/** The mode and the text inputs of the password form, and the first problem in them. */
const usePasswordFormState = () => {
  const [passwordMode, setPasswordMode] = React.useState<PasswordMode | null>(
    null,
  );
  const [currentPassword, setCurrentPassword] = React.useState('');
  const [passwordCode, setPasswordCode] = React.useState('');
  const [newPassword, setNewPassword] = React.useState('');
  const [newPasswordConfirm, setNewPasswordConfirm] = React.useState('');

  const proof = passwordMode === 'set' ? passwordCode.trim() : currentPassword;
  const problem = passwordInputProblem(
    proof,
    newPassword,
    newPasswordConfirm,
    evaluatePasswordStrength(newPassword).valid,
  );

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

  const fields = {
    currentPassword,
    setCurrentPassword,
    passwordCode,
    setPasswordCode,
    newPassword,
    setNewPassword,
    newPasswordConfirm,
    setNewPasswordConfirm,
  };
  const request = passwordRequest(passwordMode === 'set', proof, newPassword);
  return {
    passwordMode,
    fields,
    request,
    problem,
    resetPasswordForm,
    togglePasswordMode,
  };
};

/** The password form ('change' / 'set') of `loginName`; `onSaved` after a successful save. */
export const usePasswordForm = (loginName: string, onSaved: () => void) => {
  const { auth, enqueueSnackbar, t } = useNotify();
  const [isSavingPassword, setIsSavingPassword] = React.useState(false);
  const {
    passwordMode,
    fields,
    request,
    problem,
    resetPasswordForm,
    togglePasswordMode,
  } = usePasswordFormState();

  const changePassword = () => {
    if (problem) {
      showErrorBar(enqueueSnackbar, t(problem));
      return;
    }

    setIsSavingPassword(true);
    // Every login of the user ends - this device gets a fresh token pair back.
    void axiosConfig.perform_post(
      auth,
      request.url,
      request.body,
      (response) => {
        if (response?.data?.access && response?.data?.refresh) {
          auth.loginWithTokens(response.data.access, response.data.refresh);
        }
        offerToSavePassword(loginName, fields.newPassword);
        showSuccessBar(enqueueSnackbar, t('profile_password_saved'));
        resetPasswordForm();
        onSaved();
        setIsSavingPassword(false);
      },
      (error) => {
        showErrorBar(
          enqueueSnackbar,
          `${t('profile_password_error')}: ${serverReason(t, error)}`,
        );
        setIsSavingPassword(false);
      },
    );
  };

  return {
    loginName,
    passwordMode,
    isSavingPassword,
    isPasswordInputValid: problem === null,
    ...fields,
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
            `${t('profile_password_link_error')}: ${serverReason(t, error)}`,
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
          () => serverReason(t, error),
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

/** The editable contact data of the profile. */
const useContactFields = () => {
  const [username, setUsername] = React.useState('');
  const [firstName, setFirstName] = React.useState('');
  const [lastName, setLastName] = React.useState('');
  const [email, setEmail] = React.useState('');
  const [mobile, setMobile] = React.useState('');
  const [language, setLanguage] = React.useState('de');

  const applyProfile = (data: UserProfileResponse) => {
    setUsername(data.username || '');
    setFirstName(data.first_name || '');
    setLastName(data.last_name || '');
    setEmail(data.email || '');
    setMobile(data.mobile || '');
    setLanguage(data.language || 'de');
  };

  const fields = {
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
  };
  return { fields, applyProfile };
};
type ContactFields = ReturnType<typeof useContactFields>['fields'];

/** Loads /v1/user/profile/: the account flags here, the rest to `apply`. */
const useProfileLoader = (apply: (data: UserProfileResponse) => void) => {
  const { auth, enqueueSnackbar, t } = useNotify();
  const [loading, setLoading] = React.useState(true);
  const [twoFactorEnabled, setTwoFactorEnabled] = React.useState(false);
  const [hasUsablePassword, setHasUsablePassword] = React.useState(true);
  // The pattern login: offered to this account here / a pattern is set.
  const [patternAvailable, setPatternAvailable] = React.useState(false);
  const [patternSet, setPatternSet] = React.useState(false);
  // As saved, not as typed in the contact data: what the browser's password manager knows.
  const [loginName, setLoginName] = React.useState('');
  const [matrixAccount, setMatrixAccount] = React.useState<MatrixAccount | null>(null);

  const loadProfile = React.useCallback(() => {
    setLoading(true);
    void axiosConfig.perform_get(
      auth,
      '/v1/user/profile/',
      (response) => {
        const data = (response?.data || {}) as UserProfileResponse;
        setTwoFactorEnabled(Boolean(data.two_factor_enabled));
        setHasUsablePassword(data.has_usable_password !== false);
        setPatternAvailable(data.pattern_login?.available === true);
        setPatternSet(data.pattern_login?.set === true);
        setLoginName(data.email || data.username || '');
        setMatrixAccount(data.matrix || null);
        apply(data);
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

  return {
    loading,
    twoFactorEnabled,
    setTwoFactorEnabled,
    hasUsablePassword,
    setHasUsablePassword,
    patternAvailable,
    patternSet,
    setPatternSet,
    loginName,
    matrixAccount,
    setMatrixAccount,
    loadProfile,
  };
};

/** The first problem of the contact input as an i18n key, else null. */
const contactInputProblem = (email: string, mobile: string) => {
  if (!isValidEmail(email)) {
    return 'profile_email_invalid';
  }
  return isPhoneSavable(mobile) ? null : 'phone_invalid';
};

/** Saves the contact data (/v1/user/settings/) and closes the drawer. */
const useContactSave = (fields: ContactFields, onHide: () => void) => {
  const { auth, enqueueSnackbar, t, i18n } = useNotify();
  const [saving, setSaving] = React.useState(false);
  const { firstName, lastName, email, mobile, language } = fields;

  const finish = async (showBar: typeof showSuccessBar, key: string) => {
    await i18n.changeLanguage(language);
    showBar(enqueueSnackbar, t(key));
    setSaving(false);
    onHide();
  };

  const save = () => {
    const problem = contactInputProblem(email, mobile);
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
      () => finish(showSuccessBar, 'profile_settings_saved'),
      async (error) => {
        if (isDemoReadOnlyError(error)) {
          // The demo keeps nothing, but the language switch works in the browser.
          await finish(showInfoBar, 'demo_read_only');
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

  return { saving, save };
};

/**
 * The contact data and the account flags of /v1/user/profile/, and saving
 * the contact data (/v1/user/settings/). `onLoaded` gets the loaded profile.
 */
export const useProfileForm = (
  onHide: () => void,
  onLoaded: (data: UserProfileResponse) => void,
) => {
  const { fields, applyProfile } = useContactFields();
  const loader = useProfileLoader((data) => {
    applyProfile(data);
    onLoaded(data);
  });
  const { saving, save } = useContactSave(fields, onHide);
  return { ...loader, saving, ...fields, save };
};
export type ProfileForm = ReturnType<typeof useProfileForm>;
