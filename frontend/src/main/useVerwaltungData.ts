import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type Dispatch,
  type SetStateAction,
} from 'react';
import { useSnackbar } from 'notistack';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../hooks/CoreAuthProvider.tsx';
import axiosConfig from '../axiosConfig';
import { showRequestError, showSuccessBar } from '../components/ui/Snackbar.jsx';
import {
  seedLocationFlags,
  setLocationFlags,
  type LocationFlags,
} from '../components/location/locationFlags';
import { useLatestRef } from '../components/ui/useLatestRef';
import { announcePurgeableQa, type PurgeableQa } from './qaScoreboardData';
import {
  EMAIL_PATTERN,
  INVITE_MESSAGE_KEYS,
  pickableUsers,
  VERWALTUNG_CHUNK_SIZE,
  verwaltungRowKey,
  type VerwaltungAccess,
  type AccessUser,
  type InviteStatus,
  type VerwaltungRow,
} from './locationVerwaltungModel';

type OverviewChunk = {
  objects?: VerwaltungRow[];
  count?: unknown;
  next_offset?: unknown;
};

/** One admin_overview chunk: its rows (keyed), the total and the next offset. */
const parseOverviewChunk = (data: OverviewChunk | undefined) => ({
  objects: (data?.objects || []).map((row) => ({
    ...row,
    key: verwaltungRowKey(row),
  })),
  count: typeof data?.count === 'number' ? data.count : null,
  next: typeof data?.next_offset === 'number' ? data.next_offset : null,
});

/** The admin_overview chunks, requested one after the other; again on a new `reloadKey`. */
const useOverviewChunks = (reloadKey: number) => {
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const [rows, setRows] = useState<VerwaltungRow[]>([]);
  const [loading, setLoading] = useState(true);
  /** All locations (admin_overview "count") - known with the first chunk. */
  const [total, setTotal] = useState<number | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [denied, setDenied] = useState(false);

  // The chunks are requested one after the other - with the newest auth.
  const authRef = useLatestRef(auth);

  useEffect(() => {
    let cancelled = false;
    const loadChunk = (offset: number) => {
      void axiosConfig.perform_get(
        authRef.current,
        `/v1/location/admin_overview/?offset=${offset}&limit=${VERWALTUNG_CHUNK_SIZE}`,
        (response) => {
          if (cancelled) {
            return;
          }
          const { objects, count, next } = parseOverviewChunk(response?.data);
          // The flags came with the rows - no /v1/location/flags/ round trips.
          seedLocationFlags(objects.filter((row) => 'purgeable' in row));
          setRows((previous) =>
            offset === 0 ? objects : [...previous, ...objects],
          );
          setTotal(count);
          setLoading(false);
          setLoadingMore(next !== null);
          if (next !== null) {
            loadChunk(next);
          }
        },
        (error) => {
          if (cancelled) {
            return;
          }
          const status = error?.response?.status;
          if (status === 400 || status === 403) {
            setDenied(true);
          } else {
            showRequestError(enqueueSnackbar, 'Could not load objects', error);
          }
          setLoading(false);
          setLoadingMore(false);
        },
      );
    };
    loadChunk(0);
    return () => {
      cancelled = true;
    };
  }, [enqueueSnackbar, reloadKey, authRef]);

  return { rows, setRows, loading, total, loadingMore, denied };
};

/**
 * Every location of every account (admin_overview), in chunks: the first
 * VERWALTUNG_CHUNK_SIZE rows show at once (each chunk's alarm rollup covers
 * only its own locations), the rest follows. `reload` loads the list again
 * (the Airtable sync changed locations).
 */
export const useVerwaltungRows = () => {
  // Bumped to load the list again (the Airtable sync changed locations).
  const [reloadKey, setReloadKey] = useState(0);
  return {
    ...useOverviewChunks(reloadKey),
    reload: () => setReloadKey((key) => key + 1),
  };
};

/** Mark / unmark as purgeable (unmark = reviewed, kept: false) - like the /map/ list. */
export const useVerwaltungPurge = (
  flagsOf: (id: number) => LocationFlags | null,
  setRows: (update: (current: VerwaltungRow[]) => VerwaltungRow[]) => void,
) => {
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const { t } = useTranslation();
  const authRef = useLatestRef(auth);
  const [purgeBusy, setPurgeBusy] = useState<Record<string, boolean>>({});

  const togglePurgeable = useCallback(
    (row: VerwaltungRow) => {
      const key = verwaltungRowKey(row);
      const purgeable = flagsOf(row.id)?.purgeable !== true;
      setPurgeBusy((current) => ({ ...current, [key]: true }));
      void axiosConfig.perform_post(
        authRef.current,
        `/v1/location/${row.id}/purgeable/`,
        { purgeable },
        (response) => {
          const saved = (response?.data?.location?.purgeable ?? purgeable) as
            boolean | null;
          setLocationFlags(row.id, { purgeable: saved });
          setRows((current) =>
            current.map((candidate) =>
              verwaltungRowKey(candidate) === key
                ? { ...candidate, purgeable: saved }
                : candidate,
            ),
          );
          setPurgeBusy((current) => ({ ...current, [key]: false }));
          showSuccessBar(
            enqueueSnackbar,
            t(
              saved
                ? 'locmap_purgeable_marked_toast'
                : 'locmap_purgeable_unmarked_toast',
              {
                name: row.name || row.nr || row.id,
              },
            ),
          );
          announcePurgeableQa(
            response?.data?.qa as PurgeableQa,
            (text) => enqueueSnackbar(text, { variant: 'info' }),
            t,
          );
        },
        (error) => {
          setPurgeBusy((current) => ({ ...current, [key]: false }));
          showRequestError(enqueueSnackbar, t('locmap_purgeable_error'), error);
        },
      );
    },
    [enqueueSnackbar, flagsOf, t, authRef, setRows],
  );
  return { purgeBusy, togglePurgeable };
};

/** The invitation form of the permissions dialog: mail and name of a new user. */
const useInviteForm = () => {
  const [email, setEmail] = useState('');
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  return {
    email,
    setEmail,
    firstName,
    setFirstName,
    lastName,
    setLastName,
    valid: EMAIL_PATTERN.test(email.trim()),
    clear: () => {
      setEmail('');
      setFirstName('');
      setLastName('');
    },
  };
};

type SetRules = Dispatch<SetStateAction<VerwaltungAccess[]>>;

/** The access rules (staff left out) and pickable users of the opened location; `onOpen` resets the form. */
const useAccessData = (onOpen: () => void) => {
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const [permsFor, setPermsFor] = useState<VerwaltungRow | null>(null);
  const [rules, setRules] = useState<VerwaltungAccess[]>([]);
  const [accessUsers, setAccessUsers] = useState<AccessUser[]>([]);
  const [permsLoading, setPermsLoading] = useState(false);

  const loadPerms = useCallback((row: VerwaltungRow) => {
    setPermsFor(row);
    setPermsLoading(true);
    onOpen();
    void axiosConfig.perform_get(
      auth,
      `/v1/location/${row.id}/access/`,
      (response) => {
        const allRules = (response?.data?.access || []) as VerwaltungAccess[];
        setRules(allRules.filter((rule) => !rule.is_staff));
        setAccessUsers((response?.data?.users || []) as AccessUser[]);
        setPermsLoading(false);
      },
      (error) => {
        showRequestError(enqueueSnackbar, 'Could not load permissions', error);
        setPermsLoading(false);
      },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return {
    permsFor,
    setPermsFor,
    rules,
    setRules,
    accessUsers,
    permsLoading,
    loadPerms,
  };
};

/** Adds the picked user (`newUserId`) to the location's access rules. */
const useAddUser = (
  permsFor: VerwaltungRow | null,
  setRules: SetRules,
  newUserId: string,
  setNewUserId: (id: string) => void,
) => {
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const { t } = useTranslation();

  return () => {
    if (!permsFor || !newUserId) {
      return;
    }
    void axiosConfig.perform_post(
      auth,
      `/v1/location/${permsFor.id}/access/`,
      { user_id: Number(newUserId), transport: 1, type: 1 },
      (response) => {
        const saved = response?.data?.access as VerwaltungAccess | undefined;
        if (saved) {
          setRules((prev) => [...prev, saved]);
        }
        setNewUserId('');
        showSuccessBar(enqueueSnackbar, t('rechte_added'));
      },
      (error) => {
        showRequestError(enqueueSnackbar, 'Could not add user', error);
      },
    );
  };
};

/** Revoking an access rule after the confirmation. */
const useRevokeRule = (permsFor: VerwaltungRow | null, setRules: SetRules) => {
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const { t } = useTranslation();
  // The rule whose revoke waits for the confirmation.
  const [revokeTarget, setRevokeTarget] = useState<VerwaltungAccess | null>(null);
  const [revoking, setRevoking] = useState(false);

  const removeRule = () => {
    if (!permsFor || !revokeTarget) {
      return;
    }
    const rule = revokeTarget;
    setRevoking(true);
    void axiosConfig.perform_post(
      auth,
      `/v1/location/${permsFor.id}/access/delete/`,
      { id: rule.id },
      () => {
        setRules((prev) => prev.filter((r) => r.id !== rule.id));
        showSuccessBar(enqueueSnackbar, t('rechte_removed'));
        setRevoking(false);
        setRevokeTarget(null);
      },
      (error) => {
        showRequestError(enqueueSnackbar, 'Could not remove access', error);
        setRevoking(false);
      },
    );
  };

  return { revokeTarget, setRevokeTarget, revoking, removeRule };
};

/** Sends the invitation of the form, then loads the location's rules again. */
const useInviteSend = (
  permsFor: VerwaltungRow | null,
  invite: ReturnType<typeof useInviteForm>,
  loadPerms: (row: VerwaltungRow) => void,
) => {
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const { t } = useTranslation();
  const [inviting, setInviting] = useState(false);

  /** A new address gets an invitation, a known one access plus a notice (access/invite). */
  const inviteUser = () => {
    if (!permsFor || !invite.valid) {
      return;
    }
    const row = permsFor;
    const email = invite.email.trim();
    setInviting(true);
    void axiosConfig.perform_post(
      auth,
      `/v1/location/${row.id}/access/invite/`,
      {
        email,
        scope: 'single',
        first_name: invite.firstName.trim(),
        last_name: invite.lastName.trim(),
      },
      (response) => {
        const status = response?.data?.status as InviteStatus | undefined;
        showSuccessBar(
          enqueueSnackbar,
          t((status && INVITE_MESSAGE_KEYS[status]) || 'rechte_added', {
            email,
          }),
        );
        setInviting(false);
        // Reload: the new rule (and a newly created user for the picker).
        loadPerms(row);
      },
      (error) => {
        showRequestError(
          enqueueSnackbar,
          'Could not send the invitation',
          error,
        );
        setInviting(false);
      },
    );
  };

  return { inviting, inviteUser };
};

/**
 * The permissions dialog of one location: its access rules (staff left
 * out), the users to pick from, adding / revoking one, and inviting by mail.
 */
export const useLocationPermissions = () => {
  const [newUserId, setNewUserId] = useState('');
  const [userFilter, setUserFilter] = useState('');
  const invite = useInviteForm();
  const data = useAccessData(() => {
    setNewUserId('');
    setUserFilter('');
    invite.clear();
  });
  const { permsFor, setPermsFor, rules, setRules, accessUsers } = data;
  const addUser = useAddUser(permsFor, setRules, newUserId, setNewUserId);
  const revoke = useRevokeRule(permsFor, setRules);
  const sender = useInviteSend(permsFor, invite, data.loadPerms);

  const availableUsers = useMemo(
    () => pickableUsers(accessUsers, rules, userFilter),
    [accessUsers, rules, userFilter],
  );

  return {
    permsFor,
    close: () => setPermsFor(null),
    rules,
    permsLoading: data.permsLoading,
    ...revoke,
    newUserId,
    setNewUserId,
    userFilter,
    setUserFilter,
    availableUsers,
    invite,
    ...sender,
    loadPerms: data.loadPerms,
    addUser,
  };
};

export type LocationPermissions = ReturnType<typeof useLocationPermissions>;
