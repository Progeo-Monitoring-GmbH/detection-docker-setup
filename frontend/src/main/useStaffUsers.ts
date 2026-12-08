import { useCallback, useEffect, useState } from 'react';
import { useSnackbar } from 'notistack';
import { useTranslation } from 'react-i18next';

import { useAuth } from '../../hooks/CoreAuthProvider';
import axiosConfig from '../axiosConfig';
import {
  errorReason,
  showErrorBar,
  showInfoBar,
  showRequestError,
  showSuccessBar,
} from '../components/ui/Snackbar.jsx';
import { startImpersonation } from './impersonation';
import { downloadBlob } from '../download';
import {
  EMPTY_RESPONSE,
  type StaffUser,
  type UserAction,
  type UsersResponse,
} from './staffAdminData';

/* The users of the user administration (StaffAdmin.tsx) and what is done with them. */

const USERS_URL = '/api/auth-support/staff/users/';

type PasswordResult = { username: string; password: string };
type Notify = {
  enqueueSnackbar: ReturnType<typeof useSnackbar>['enqueueSnackbar'];
  t: ReturnType<typeof useTranslation>['t'];
};

/** The users of USERS_URL, loaded while `canManageUsers`. */
const useUserList = (canManageUsers: boolean) => {
  const { t } = useTranslation();
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const [response, setResponse] = useState<UsersResponse>(EMPTY_RESPONSE);
  const [loading, setLoading] = useState(true);

  const fetchUsers = useCallback(() => {
    setLoading(true);
    void axiosConfig.perform_get(
      auth,
      USERS_URL,
      (result) => {
        setResponse((result?.data || EMPTY_RESPONSE) as UsersResponse);
        setLoading(false);
      },
      (error) => {
        showRequestError(enqueueSnackbar, t('staff_load_error'), error);
        setLoading(false);
      },
    );
  }, [auth, enqueueSnackbar, t]);

  useEffect(() => {
    if (canManageUsers) {
      fetchUsers();
    } else {
      setLoading(false);
    }
  }, [canManageUsers, fetchUsers]);

  return { response, loading, fetchUsers };
};

/** What the server says besides "saved": refused permissions, a sent invitation, a generated password. */
const reportSaved = (
  data: Record<string, unknown> | undefined,
  { enqueueSnackbar, t }: Notify,
  setPasswordResult: (result: PasswordResult) => void,
) => {
  const denied = (data?.denied_permissions || []) as string[];
  const generated = (data?.generated_password || null) as string | null;
  if (denied.length > 0) {
    showInfoBar(
      enqueueSnackbar,
      t('staff_denied_permissions', { codes: denied.join(', ') }),
    );
  }
  if (data?.invite_sent) {
    showInfoBar(enqueueSnackbar, t('staff_invite_sent'));
  }
  if (generated) {
    setPasswordResult({
      username: (data?.user as { username?: string } | undefined)?.username || '',
      password: generated,
    });
  }
};

/** The create / edit dialogs and saving them. */
const useUserSave = (
  fetchUsers: () => void,
  setBusyId: (id: number | null) => void,
  setPasswordResult: (result: PasswordResult) => void,
) => {
  const { t } = useTranslation();
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const [showCreate, setShowCreate] = useState(false);
  const [editUser, setEditUser] = useState<StaffUser | null>(null);

  const handleSave =
    (user: StaffUser | null, isNew: boolean) =>
    (data: Record<string, unknown>) => {
      setBusyId(isNew ? -1 : (user?.id ?? -1));
      const url = isNew ? USERS_URL : `${USERS_URL}${user!.id}/update/`;
      void axiosConfig.perform_post(
        auth,
        url,
        data,
        (result) => {
          reportSaved(result?.data, { enqueueSnackbar, t }, setPasswordResult);
          showSuccessBar(
            enqueueSnackbar,
            isNew ? t('staff_user_created') : t('staff_user_updated'),
          );
          setShowCreate(false);
          setEditUser(null);
          setBusyId(null);
          fetchUsers();
        },
        (error) => {
          const reason = errorReason(error);
          showErrorBar(
            enqueueSnackbar,
            isNew
              ? t('staff_create_error', { reason })
              : t('staff_update_error', { reason }),
          );
          setBusyId(null);
        },
      );
    };

  return { showCreate, setShowCreate, editUser, setEditUser, handleSave };
};

/** The user whose request runs (`busyId`) and posting for one user. */
const useUserPost = () => {
  const { t } = useTranslation();
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const [busyId, setBusyId] = useState<number | null>(null);

  /**
   * POST `path` of the user (busy meanwhile) - `done` with the answer's
   * data, else the error under `errorKey`.
   */
  const postForUser = (
    user: StaffUser,
    path: string,
    data: Record<string, unknown>,
    errorKey: string,
    done: (result: Record<string, unknown> | undefined) => void,
  ) => {
    setBusyId(user.id);
    void axiosConfig.perform_post(
      auth,
      `${USERS_URL}${user.id}/${path}`,
      data,
      (result) => {
        setBusyId(null);
        done(result?.data);
      },
      (error) => {
        showRequestError(enqueueSnackbar, t(errorKey), error);
        setBusyId(null);
      },
    );
  };

  return { busyId, setBusyId, postForUser };
};
type PostForUser = ReturnType<typeof useUserPost>['postForUser'];

/** A generated password, shown once in a dialog. */
const useGeneratedPassword = (postForUser: PostForUser) => {
  const [passwordResult, setPasswordResult] = useState<PasswordResult | null>(
    null,
  );

  const handleGeneratePassword = (user: StaffUser) =>
    postForUser(user, 'password/', {}, 'staff_password_error', (data) =>
      setPasswordResult({
        username: (data?.username as string) || user.username,
        password: (data?.new_password as string) || '',
      }),
    );

  return { passwordResult, setPasswordResult, handleGeneratePassword };
};

/** The confirmed row actions (USER_ACTIONS). */
const useUserActions = (
  postForUser: PostForUser,
  fetchUsers: () => void,
  handleGeneratePassword: (user: StaffUser) => void,
) => {
  const { t } = useTranslation();
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();

  const handleInvite = (user: StaffUser) =>
    postForUser(user, 'invite/', {}, 'staff_invite_error', () =>
      showSuccessBar(enqueueSnackbar, t('staff_invite_sent')),
    );

  // Lost phone: the user sets up 2FA again; all their logins end.
  const handleResetTwoFactor = (user: StaffUser) =>
    postForUser(
      user,
      'update/',
      { reset_two_factor: true },
      'staff_reset_two_factor_error',
      () => {
        showSuccessBar(
          enqueueSnackbar,
          t('staff_reset_two_factor_done', { username: user.username }),
        );
        fetchUsers();
      },
    );

  // Superusers only: see the portal as this user (no password, no 2FA).
  const handleImpersonate = (user: StaffUser) =>
    postForUser(user, 'impersonate/', {}, 'staff_impersonate_error', (data) => {
      startImpersonation(auth, data?.access as string);
      auth.navigate('/');
    });

  const handleDelete = (user: StaffUser) =>
    postForUser(user, 'delete/', {}, 'staff_delete_error', (data) => {
      showSuccessBar(
        enqueueSnackbar,
        t('staff_user_deleted', {
          username: (data?.deleted as string) || user.username,
        }),
      );
      fetchUsers();
    });

  const runAction: Record<UserAction, (user: StaffUser) => void> = {
    password: handleGeneratePassword,
    invite: handleInvite,
    'reset-two-factor': handleResetTwoFactor,
    impersonate: handleImpersonate,
    delete: handleDelete,
  };
  return runAction;
};

/** The users (loaded while `canManageUsers`), saving them and the row actions. */
export const useStaffUsers = (canManageUsers: boolean) => {
  const { response, loading, fetchUsers } = useUserList(canManageUsers);
  const { busyId, setBusyId, postForUser } = useUserPost();
  const password = useGeneratedPassword(postForUser);
  const save = useUserSave(fetchUsers, setBusyId, password.setPasswordResult);
  const runAction = useUserActions(
    postForUser,
    fetchUsers,
    password.handleGeneratePassword,
  );

  return {
    response,
    loading,
    busyId,
    fetchUsers,
    ...save,
    ...password,
    runAction,
  };
};

/** The ticked rows of the users table - for the QR code sheet and the permissions of several users. */
export const useUserSelection = () => {
  const [selected, setSelected] = useState<StaffUser[]>([]);
  // Toggled to untick every row (DataTable clearSelectedRows).
  const [clearToggle, setClearToggle] = useState(false);
  const clear = useCallback(() => {
    setSelected([]);
    setClearToggle((current) => !current);
  }, []);
  return { selected, setSelected, clearToggle, clear };
};

/** Superusers: the QR code sheet of the ticked users (StaffUserQrCodesView) - `done` after the export. */
export const useQrCodeExport = (done: () => void) => {
  const { t } = useTranslation();
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const [qrBusy, setQrBusy] = useState(false);

  const handleExportQrCodes = (users: StaffUser[]) => {
    setQrBusy(true);
    void axiosConfig.perform_post(
      auth,
      `${USERS_URL}qr-codes/`,
      { user_ids: users.map((user) => user.id) },
      (result) => {
        const data = result?.data as {
          html: string;
          filename: string;
          created: string[];
          skipped: { username: string }[];
        };
        downloadBlob(
          new Blob([data.html], { type: 'text/html;charset=utf-8' }),
          data.filename,
        );
        showSuccessBar(
          enqueueSnackbar,
          t('staff_qr_codes_done', {
            count: users.length - data.skipped.length,
            created: data.created.length,
          }),
        );
        if (data.skipped.length > 0) {
          showInfoBar(
            enqueueSnackbar,
            t('staff_qr_codes_skipped', {
              usernames: data.skipped.map((entry) => entry.username).join(', '),
            }),
          );
        }
        done();
        setQrBusy(false);
      },
      (error) => {
        showRequestError(enqueueSnackbar, t('staff_qr_codes_error'), error);
        setQrBusy(false);
      },
    );
  };

  return { qrBusy, handleExportQrCodes };
};

type BulkAnswer = {
  updated: string[];
  skipped: { username: string; reason: string }[];
  denied_permissions: string[];
};

/**
 * Permissions granted to / taken from several ticked users at once
 * (StaffUserBulkPermissionsView) - `done` after saving.
 */
export const useBulkPermissions = (fetchUsers: () => void, done: () => void) => {
  const { t } = useTranslation();
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const [showBulk, setShowBulk] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);

  const applyBulk = (users: StaffUser[], grant: string[], revoke: string[]) => {
    setBulkBusy(true);
    void axiosConfig.perform_post(
      auth,
      `${USERS_URL}permissions/`,
      { user_ids: users.map((user) => user.id), grant, revoke },
      (result) => {
        const data = result?.data as BulkAnswer;
        showSuccessBar(
          enqueueSnackbar,
          t('staff_bulk_done', { count: data.updated.length }),
        );
        if (data.skipped.length > 0) {
          showInfoBar(
            enqueueSnackbar,
            t('staff_bulk_skipped', {
              usernames: data.skipped.map((entry) => entry.username).join(', '),
            }),
          );
        }
        if (data.denied_permissions.length > 0) {
          showInfoBar(
            enqueueSnackbar,
            t('staff_denied_permissions', {
              codes: data.denied_permissions.join(', '),
            }),
          );
        }
        setBulkBusy(false);
        setShowBulk(false);
        done();
        fetchUsers();
      },
      (error) => {
        showRequestError(enqueueSnackbar, t('staff_bulk_error'), error);
        setBulkBusy(false);
      },
    );
  };

  return { showBulk, setShowBulk, bulkBusy, applyBulk };
};

/**
 * "Rechte vergeben" (StaffPermissionAssign.tsx): one permission granted to
 * some users and taken from others - two requests of
 * StaffUserBulkPermissionsView, the grants first. `done` after both
 * succeeded; the list is reloaded either way, so it shows what was saved.
 */
export const useAssignPermission = (fetchUsers: () => void) => {
  const { t } = useTranslation();
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const [assignBusy, setAssignBusy] = useState(false);

  const post = (
    userIds: number[],
    change: { grant?: string[]; revoke?: string[] },
    next: () => void,
    fail: () => void,
  ) => {
    if (userIds.length === 0) {
      next();
      return;
    }
    void axiosConfig.perform_post(
      auth,
      `${USERS_URL}permissions/`,
      { user_ids: userIds, ...change },
      next,
      (error) => {
        showRequestError(enqueueSnackbar, t('staff_assign_error'), error);
        fail();
      },
    );
  };

  const saveAssignment = (
    code: string,
    grantIds: number[],
    revokeIds: number[],
    done: () => void,
  ) => {
    setAssignBusy(true);
    const finish = () => {
      setAssignBusy(false);
      fetchUsers();
    };
    post(
      grantIds,
      { grant: [code] },
      () =>
        post(
          revokeIds,
          { revoke: [code] },
          () => {
            showSuccessBar(
              enqueueSnackbar,
              t('staff_assign_done', {
                grant: grantIds.length,
                revoke: revokeIds.length,
              }),
            );
            done();
            finish();
          },
          finish,
        ),
      finish,
    );
  };

  return { assignBusy, saveAssignment };
};
