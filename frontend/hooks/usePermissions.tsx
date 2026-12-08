import { useEffect, useState, useSyncExternalStore } from 'react';
import axiosConfig from '../src/axiosConfig';
import { AuthContextType, useAuth } from './CoreAuthProvider';
import { createListeners } from '../src/listeners';
import { isPendingUser } from '../src/main/pendingReview';
import { onPermissionsChanged } from '../src/permissionVersion';
import { tokenUserKey } from '../src/tokenRefresh';

type ModulePermissions = Record<string, boolean>;

type ModulePermissionPayload = {
  user_id?: number;
  username?: string;
  permissions: ModulePermissions;
  enabled: string[];
  /** Usage analysis on for this user (normal user, ACTIVITY_TRACKING_ENABLED). */
  activity_tracking?: boolean;
  /** Airtable is configured on the server (AIRTABLE_API_KEY): its buttons and panels show. */
  airtable?: boolean;
};

type PermissionResponsePayload =
  Partial<ModulePermissionPayload> | null | undefined;

type PermissionRouteConfig = {
  target: string;
  allowedPrefixes: string[];
};

const EMPTY_PERMISSIONS: ModulePermissionPayload = {
  permissions: {},
  enabled: [],
};

// Token and view (see viewAsUser) the cached payload belongs to.
let cachedToken = '';
let cachedPermissionPayload: ModulePermissionPayload | null = null;
let pendingPermissionRequest: Promise<ModulePermissionPayload> | null = null;

// A user with a single module permission is sent to its page. Only pages a
// normal user may open (access.ts) - superusers are never forwarded.
const PERMISSION_ROUTE_MAP: Record<string, PermissionRouteConfig> = {
  module_locations_enabled: {
    target: '/location/overview/',
    allowedPrefixes: ['/location/overview', '/location/'],
  },
  module_backup_enabled: {
    target: '/backup/overview/',
    allowedPrefixes: ['/backup/'],
  },
};

const normalizePermissionPayload = (
  payload: PermissionResponsePayload,
): ModulePermissionPayload => {
  const permissions = payload?.permissions || {};

  return {
    user_id: payload?.user_id,
    username: payload?.username,
    permissions,
    enabled:
      payload?.enabled ||
      Object.keys(permissions).filter((key) => permissions[key]),
    activity_tracking: payload?.activity_tracking === true,
    airtable: payload?.airtable === true,
  };
};

const getPermissionValue = (
  permissions: ModulePermissions,
  code: string,
  isAdmin = false,
) => {
  if (isAdmin) {
    return true;
  }

  return Boolean(permissions?.[code]);
};

const hasModulePermission = (
  permissions: ModulePermissions,
  code: string,
  isAdmin = false,
) => {
  return getPermissionValue(permissions, code, isAdmin);
};

const hasAnyModulePermission = (
  permissions: ModulePermissions,
  codes: string[] = [],
  isAdmin = false,
) => {
  if (isAdmin) {
    return true;
  }

  return codes.some((code) => getPermissionValue(permissions, code));
};

const hasAllModulePermissions = (
  permissions: ModulePermissions,
  codes: string[] = [],
  isAdmin = false,
) => {
  if (isAdmin) {
    return true;
  }

  return codes.every((code) => getPermissionValue(permissions, code));
};

const getEnabledModulePermissions = (permissions: ModulePermissions) => {
  return Object.keys(permissions).filter((code) => permissions[code]);
};

const getPermissionRoute = (code: string) => {
  return PERMISSION_ROUTE_MAP[code]?.target || null;
};

export const getSinglePermissionForwardUrl = (
  permissions: ModulePermissions,
) => {
  const enabledPermissions = getEnabledModulePermissions(permissions);

  if (enabledPermissions.length !== 1) {
    return null;
  }

  return getPermissionRoute(enabledPermissions[0]);
};

const clearPermissionsCache = () => {
  cachedToken = '';
  cachedPermissionPayload = null;
  pendingPermissionRequest = null;
};

// The permissions changed (a new X-Permissions-Version, permissionVersion.ts):
// the cache is dropped once, then every mounted hook fetches - one request,
// they share it (pendingPermissionRequest).
const refetchers = new Set<() => void>();
onPermissionsChanged(() => {
  clearPermissionsCache();
  refetchers.forEach((refetch) => refetch());
});

/**
 * The user plus the view: as a normal user (viewAsUser) a superuser gets
 * a new user's default permissions plus the ones granted to it, not all.
 * Not the token - a renewed access token (every ~55 min) is the same
 * session; keying by it showed RequireAccess's spinner in place of the
 * page, which lost everything typed into it. Changed permissions arrive
 * via X-Permissions-Version.
 */
const permissionCacheKey = (auth: AuthContextType, token: string) => {
  const key = tokenUserKey(token);
  return key && auth?.viewAsUser ? `${key}|as_user` : key;
};

const fetchPermissionPayload = async (auth: AuthContextType, token: string) => {
  const cacheKey = permissionCacheKey(auth, token);
  if (!token) {
    clearPermissionsCache();
    return EMPTY_PERMISSIONS;
  }
  // Awaiting review: the backend refuses everything but the review status -
  // no permissions to ask for (the request would only be a 403).
  if (isPendingUser(auth?.user)) {
    return EMPTY_PERMISSIONS;
  }

  if (cachedPermissionPayload && cachedToken === cacheKey) {
    return cachedPermissionPayload;
  }

  if (pendingPermissionRequest && cachedToken === cacheKey) {
    return pendingPermissionRequest;
  }

  cachedToken = cacheKey;
  cachedPermissionPayload = null;
  pendingPermissionRequest = new Promise((resolve, reject) => {
    axiosConfig.perform_get(
      auth,
      auth?.viewAsUser
        ? '/api/auth-support/module-permissions/?as_user=1'
        : '/api/auth-support/module-permissions/',
      (response: { data?: PermissionResponsePayload }) => {
        const nextPayload = normalizePermissionPayload(response?.data);
        // The view may have been switched meanwhile - keep its cache.
        if (cachedToken === cacheKey) {
          cachedPermissionPayload = nextPayload;
          pendingPermissionRequest = null;
        }
        resolve(nextPayload);
      },
      (error) => {
        if (cachedToken === cacheKey) {
          pendingPermissionRequest = null;
          cachedPermissionPayload = null;
        }
        reject(error);
      },
    );
  });

  return pendingPermissionRequest;
};

type UserClaims = { user_id?: number | string } | null;

/**
 * A flag of the logged-in user's module-permissions payload (cached) -
 * without usePermissions' forwarding of single-module users, so it can run
 * on every page. It belongs to one user: false until that user's payload
 * has loaded.
 */
const usePayloadFlag = (flag: 'activity_tracking' | 'airtable') => {
  const auth = useAuth();
  const token = auth?.token || '';
  const userId = (auth?.user as UserClaims)?.user_id ?? null;
  const [state, setState] = useState<{ userId: unknown; on: boolean }>({
    userId: null,
    on: false,
  });

  useEffect(() => {
    if (!token) {
      return undefined;
    }
    let isMounted = true;
    fetchPermissionPayload(auth, token)
      .then(
        (payload) =>
          isMounted && setState({ userId, on: Boolean(payload[flag]) }),
      )
      .catch(() => isMounted && setState({ userId, on: false }));
    return () => {
      isMounted = false;
    };
  }, [auth, token, userId, flag]);

  return (
    Boolean(token) && userId != null && state.userId === userId && state.on
  );
};

/** The backend's `activity_tracking` flag (useActivityTracking). */
export const useActivityTrackingFlag = () =>
  usePayloadFlag('activity_tracking');

/**
 * Airtable is configured on the server (the backend's `airtable` flag):
 * without it the Airtable buttons and panels are hidden - false while loading.
 */
export const useAirtableEnabled = () => usePayloadFlag('airtable');

/**
 * The state every usePermissions shares: a component that mounts later has
 * the permissions at its first render (each hook used to start as "loading"
 * with none and render a second time), and a change reaches all of them at
 * once. It belongs to one user and view (permissionCacheKey).
 */
type PermissionState = {
  /** The user and view it belongs to ('' logged out). */
  key: string;
  payload: ModulePermissionPayload;
  isLoading: boolean;
  error: unknown;
};

const LOGGED_OUT: PermissionState = {
  key: '',
  payload: EMPTY_PERMISSIONS,
  isLoading: false,
  error: null,
};

let permissionState = LOGGED_OUT;
const stateListeners = createListeners();
const getPermissionState = () => permissionState;

const setPermissionState = (next: PermissionState) => {
  const same =
    next.key === permissionState.key &&
    next.payload === permissionState.payload &&
    next.isLoading === permissionState.isLoading &&
    next.error === permissionState.error;
  if (!same) {
    permissionState = next;
    stateListeners.notify();
  }
};

/** The user of a permissionCacheKey - its views (viewAsUser) share it. */
const userOfKey = (key: string) => key.replace(/\|as_user$/, '');

/**
 * What `key`'s hooks show of `state`. Another view of the same user keeps
 * its permissions while the new ones load, as before; another user's are
 * never shown, not even for a render.
 */
const stateFor = (
  state: PermissionState,
  key: string,
  token: string,
): PermissionState => {
  if (!token) {
    return LOGGED_OUT;
  }
  if (state.key === key) {
    return state;
  }
  const sameUser = Boolean(state.key) && userOfKey(state.key) === userOfKey(key);
  return {
    key,
    payload: sameUser ? state.payload : EMPTY_PERMISSIONS,
    isLoading: true,
    error: null,
  };
};

/** Load the permissions of `auth`'s user and view into the shared state. */
const loadPermissions = (auth: AuthContextType, token: string) => {
  const key = permissionCacheKey(auth, token);
  if (!token) {
    clearPermissionsCache();
    setPermissionState(LOGGED_OUT);
    return;
  }
  if (cachedPermissionPayload && cachedToken === key) {
    setPermissionState({
      key,
      payload: cachedPermissionPayload,
      isLoading: false,
      error: null,
    });
    return;
  }
  if (isPendingUser(auth?.user)) {
    // Nothing to ask for (fetchPermissionPayload) - no "loading" in between.
    setPermissionState({ ...LOGGED_OUT, key });
    return;
  }
  setPermissionState({
    key,
    payload: stateFor(permissionState, key, token).payload,
    isLoading: true,
    error: null,
  });
  fetchPermissionPayload(auth, token)
    .then((payload) => {
      if (permissionState.key === key) {
        setPermissionState({ key, payload, isLoading: false, error: null });
      }
    })
    .catch((error: unknown) => {
      if (permissionState.key === key) {
        setPermissionState({
          key,
          payload: EMPTY_PERMISSIONS,
          isLoading: false,
          error,
        });
      }
    });
};

const usePermissions = () => {
  const auth = useAuth();
  const token = auth?.token || '';
  const cacheKey = permissionCacheKey(auth, token);
  const isAdmin = Boolean(
    (auth?.user as { is_superuser?: boolean } | null)?.is_superuser,
  );
  const shared = useSyncExternalStore(
    stateListeners.subscribe,
    getPermissionState,
  );
  const {
    payload: permissionPayload,
    isLoading,
    error,
  } = stateFor(shared, cacheKey, token);

  // Also after a failed request: asked again when the page changes (`auth`).
  useEffect(() => {
    loadPermissions(auth, token);
  }, [auth, token, cacheKey]);

  // The permissions changed on the server (a new X-Permissions-Version):
  // fetched again - the sidebar and the route guards follow without a new login.
  useEffect(() => {
    if (!token) {
      return undefined;
    }
    const refetch = () => {
      fetchPermissionPayload(auth, token)
        .then((payload) => {
          if (permissionState.key === cacheKey) {
            setPermissionState({ ...permissionState, payload, error: null });
          }
        })
        .catch(() => undefined);
    };
    refetchers.add(refetch);
    return () => {
      refetchers.delete(refetch);
    };
  }, [auth, token, cacheKey]);

  const permissions = permissionPayload.permissions;

  useEffect(() => {
    if (isAdmin || isLoading) {
      return;
    }

    if (permissionPayload.enabled.length !== 1) {
      return;
    }

    const permissionCode = permissionPayload.enabled[0];
    const routeConfig = PERMISSION_ROUTE_MAP[permissionCode];

    if (!routeConfig) {
      return;
    }

    const currentLocation = auth?.location || '';
    const isAlreadyInAllowedArea = routeConfig.allowedPrefixes.some((prefix) =>
      currentLocation.startsWith(prefix),
    );

    if (!isAlreadyInAllowedArea) {
      auth.navigate(routeConfig.target);
    }
  }, [auth, isAdmin, isLoading, permissionPayload.enabled]);

  return {
    permissions,
    enabledPermissions: permissionPayload.enabled,
    isAdmin,
    isLoading,
    error,
    hasPermission: (code: string) =>
      hasModulePermission(permissions, code, isAdmin),
    hasAnyPermission: (codes: string[] = []) =>
      hasAnyModulePermission(permissions, codes, isAdmin),
    hasAllPermissions: (codes: string[] = []) =>
      hasAllModulePermissions(permissions, codes, isAdmin),
    refreshPermissions: async () => {
      clearPermissionsCache();
      try {
        const payload = await fetchPermissionPayload(auth, token);
        setPermissionState({
          key: cacheKey,
          payload,
          isLoading: false,
          error: null,
        });
        return payload;
      } catch (nextError) {
        // Kept apart from "no permissions": the caller shows a load error.
        setPermissionState({
          ...stateFor(permissionState, cacheKey, token),
          isLoading: false,
          error: nextError,
        });
        throw nextError;
      }
    },
  };
};

export default usePermissions;
