import { useEffect, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { useSnackbar } from 'notistack';
import { useAuth } from '../../hooks/CoreAuthProvider';
import axiosConfig from '../axiosConfig';
import { showErrorBar, showRequestError } from '../components/ui/Snackbar.jsx';
import { staffFlags } from './access';
import { isDemoUser } from './demo';
import { createListeners } from '../listeners';
import { tokenUserKey } from '../tokenRefresh';
import { readFavoritesSnapshot, writeFavoritesSnapshot, type FavoriteLocation } from './favoritesSnapshot';

/**
 * Favorite locations of the user (/v1/favorite/, FavoriteViewSet) - the
 * favorites bar at the top and every star toggle share this one store, so
 * pinning a location anywhere shows up everywhere at once. Loaded once per
 * login - per user (tokenUserKey), so a renewed token keeps them.
 *
 * Shown at once: the last answer is kept in localStorage per user and shown
 * until the server's arrives (right after a login the server is busy with
 * the warm-up of the favorites - helper/login_warmup.py). "warm": the
 * favorites that warm-up loaded (framed green in the bar), asked again while
 * it runs (useFavoritesWarmth).
 */

type FavoritesState = {
  /** The login the favorites belong to (tokenUserKey). */
  session: string | null;
  favorites: FavoriteLocation[];
  max: number;
  /** Locations whose toggle is on its way. */
  pending: number[];
  /** Favorites the login warm-up loaded (opening them is fast). */
  warm: number[];
  /** The warm-up still runs. */
  warming: boolean;
};

const FAVORITES_URL = '/v1/favorite/';
const WARM_URL = '/v1/favorite/warm/';
/** How often the bar asks for the warm-up's progress while it runs. */
export const WARM_POLL_MS = 3000;

let state: FavoritesState = { session: null, favorites: [], max: 10, pending: [], warm: [], warming: false };
const { subscribe, notify } = createListeners();

const setState = (change: Partial<FavoritesState>) => {
  state = { ...state, ...change };
  notify();
};

const getState = () => state;

type WarmData = { warm?: number[]; warming?: boolean };
type FavoritesResponse = { data?: { favorites?: FavoriteLocation[]; max?: number } & WarmData };

const warmChange = (data: WarmData | undefined): Partial<FavoritesState> =>
  Array.isArray(data?.warm) ? { warm: data.warm, warming: Boolean(data.warming) } : {};

/** The server's favorites of `session` - dropped if another login took over meanwhile. */
const adopt = (session: string | null) => (response: FavoritesResponse) => {
  if (!session || state.session !== session) {
    return;
  }
  const favorites = response?.data?.favorites ?? [];
  const max = response?.data?.max ?? state.max;
  writeFavoritesSnapshot(session, { favorites, max });
  setState({ favorites, max, ...warmChange(response?.data) });
};

/** Whether the user is staff. */
export const isStaffUser = (user: unknown) =>
  staffFlags(user).isStaffOrSuperuser;

export const useFavorites = () => {
  const { t } = useTranslation();
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  // Every logged-in user has favorites; the demo user's are its projects (read-only).
  const enabled = Boolean(auth?.user);
  const readOnly = isDemoUser(auth?.user);
  const session = tokenUserKey(auth?.token) || null;
  const current = useSyncExternalStore(subscribe, getState);

  useEffect(() => {
    if (!session) {
      // Logged out: the next login loads them again, also the same user's.
      if (state.session) {
        setState({ session: null, favorites: [], pending: [], warm: [], warming: false });
      }
      return;
    }
    if (!enabled || state.session === session) {
      return;
    }
    // The kept favorites at once, the server's when they arrive (a failure keeps them).
    const kept = readFavoritesSnapshot(session);
    setState({
      session,
      favorites: kept?.favorites ?? [],
      max: kept?.max ?? state.max,
      pending: [],
      warm: [],
      warming: false,
    });
    void axiosConfig.perform_get(auth, FAVORITES_URL, adopt(session), () => undefined);
    // Once per login - `auth` changes with the path.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, session]);

  const favorites = enabled && current.session === session ? current.favorites : [];
  const isFavorite = (locationId: number) => favorites.some((row) => row.location === locationId);

  const toggle = (locationId: number) => {
    if (!enabled || state.pending.includes(locationId)) {
      return;
    }
    if (readOnly) {
      enqueueSnackbar(t('demo_read_only'), { variant: 'info' });
      return;
    }
    const favorite = !isFavorite(locationId);
    if (favorite && favorites.length >= current.max) {
      showErrorBar(enqueueSnackbar, t('favorites_full', { max: current.max }));
      return;
    }
    setState({ pending: [...state.pending, locationId] });
    const done = () => setState({ pending: state.pending.filter((id) => id !== locationId) });
    void axiosConfig.perform_post(
      auth,
      FAVORITES_URL,
      { location: locationId, favorite },
      (response) => {
        adopt(session)(response);
        done();
      },
      (error) => {
        done();
        showRequestError(enqueueSnackbar, t('favorites_failed'), error);
      },
    );
  };

  return {
    enabled,
    favorites,
    max: current.max,
    isFavorite,
    isPending: (locationId: number) => current.pending.includes(locationId),
    isWarm: (locationId: number) => enabled && current.session === session && current.warm.includes(locationId),
    warming: enabled && current.session === session && current.warming,
    toggle,
  };
};

/**
 * Asks for the warm-up's progress (/v1/favorite/warm/) every WARM_POLL_MS
 * while it runs - once, in the favorites bar (not in every star).
 */
export const useFavoritesWarmth = () => {
  const auth = useAuth();
  const session = tokenUserKey(auth?.token) || null;
  const { warming } = useFavorites();

  useEffect(() => {
    if (!warming || !session) {
      return undefined;
    }
    let stopped = false;
    let timer = 0;
    const ask = () => {
      timer = window.setTimeout(() => {
        void axiosConfig.perform_get(
          auth,
          WARM_URL,
          (response: { data?: WarmData }) => {
            if (stopped || state.session !== session) {
              return;
            }
            setState(warmChange(response?.data));
            // Done: `warming` turned false and this effect ends.
            if (state.warming) {
              ask();
            }
          },
          // A failed question: no more frames are coming.
          () => {
            if (!stopped && state.session === session) {
              setState({ warming: false });
            }
          },
        );
      }, WARM_POLL_MS);
    };
    ask();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
    // While it runs - `auth` changes with the path.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [warming, session]);
};

// -- recently visited ------------------------------------------------------------

/**
 * The locations the user opened last (/v1/favorite/recent/, at most 50 -
 * kept per user on the server): the quick filter of the favorites bar. Loaded
 * whenever the filter opens (a visit in another tab counts too); every
 * location the portal opens is recorded (useRecordVisit). Not for the demo
 * user - its locations live in the demo database.
 */

export type RecentLocation = FavoriteLocation & { visited: string };

type RecentState = {
  /** The login the list belongs to (tokenUserKey). */
  session: string | null;
  recent: RecentLocation[];
  loading: boolean;
};

const RECENT_URL = '/v1/favorite/recent/';

let recentState: RecentState = { session: null, recent: [], loading: false };
const recentListeners = createListeners();

const setRecentState = (change: Partial<RecentState>) => {
  recentState = { ...recentState, ...change };
  recentListeners.notify();
};

const getRecentState = () => recentState;

type RecentResponse = { data?: { recent?: RecentLocation[] } };

export const useRecentLocations = () => {
  const auth = useAuth();
  const enabled = Boolean(auth?.user) && !isDemoUser(auth?.user);
  const session = tokenUserKey(auth?.token) || null;
  const current = useSyncExternalStore(recentListeners.subscribe, getRecentState);

  const load = () => {
    if (!enabled || !session) {
      return;
    }
    if (recentState.session !== session) {
      // Another login: never show the previous user's list, not even briefly.
      setRecentState({ session, recent: [] });
    }
    setRecentState({ loading: true });
    void axiosConfig.perform_get(
      auth,
      RECENT_URL,
      (response: RecentResponse) => {
        if (recentState.session === session) {
          setRecentState({ recent: response?.data?.recent ?? [], loading: false });
        }
      },
      () => setRecentState({ loading: false }),
    );
  };

  return {
    enabled,
    recent: enabled && current.session === session ? current.recent : [],
    loading: current.loading,
    load,
  };
};

/** Record that the portal opened `locationId` (NaN: none yet) - once per location opened. */
export const useRecordVisit = (locationId: number) => {
  const auth = useAuth();
  const enabled = Boolean(auth?.user) && !isDemoUser(auth?.user);
  useEffect(() => {
    if (!enabled || !Number.isFinite(locationId)) {
      return;
    }
    // A lost visit is no error worth a message.
    void axiosConfig.perform_post(auth, RECENT_URL, { location: locationId }, () => undefined, () => undefined);
    // Per location opened - `auth` changes with the path.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, locationId]);
};

const searchable = (value: string) =>
  value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

/** The rows matching every word of `query` in number, name or city (accents and case ignored). */
export const filterRecent = <Row extends FavoriteLocation>(rows: Row[], query: string): Row[] => {
  const words = searchable(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) {
    return rows;
  }
  return rows.filter((row) => {
    const text = searchable([row.project_id, row.name, row.city].filter((part) => part != null).join(' '));
    return words.every((word) => text.includes(word));
  });
};
