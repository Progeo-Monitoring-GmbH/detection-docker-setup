import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSnackbar } from 'notistack';
import { useNavigate } from 'react-router';
import type { AxiosResponse } from 'axios';

import { useAuth, type AuthContextType } from '../../hooks/CoreAuthProvider';
import axiosConfig from '../axiosConfig';
import { showRequestError } from '../components/ui/Snackbar.jsx';
import { useChunkedPreload } from './overviewPreload';
import { overviewCacheKey, readOverviewCache, writeOverviewCache } from './overviewCache';
import { locationPagePath } from './portalNav';
import {
  mergeAlarmSummary,
  mergeDetails,
  refreshRows,
  type ActiveAlarm,
  type LocationAlarmSummary,
  type LocationRow,
} from './locationsOverviewModel';

type IdSetter = (update: (current: Set<number>) => Set<number>) => void;

const addIds = (setter: IdSetter, ids: number[]) =>
  setter((current) => new Set([...current, ...ids]));

/**
 * One GET of a preload chunk: resolves when answered (also on an error); the
 * handlers only run while the chunk's list is still the current one.
 */
const getWhileCurrent = (
  auth: AuthContextType,
  url: string,
  current: () => boolean,
  onLoaded: (response: AxiosResponse | undefined) => void,
  onFailed: (error: unknown) => void,
) =>
  new Promise<void>((resolve) => {
    void axiosConfig.perform_get(
      auth,
      url,
      (response) => {
        if (current()) {
          onLoaded(response);
        }
        resolve();
      },
      (error) => {
        if (current()) {
          onFailed(error);
        }
        resolve();
      },
    );
  });

/**
 * Rows whose details / alarm summary could not be loaded - a dash, not a
 * placeholder forever; one error message per list. And the rows whose
 * details were refreshed in this visit (or failed) - the progress.
 */
const useRowLoadState = () => {
  const { enqueueSnackbar } = useSnackbar();
  const [failedDetails, setFailedDetails] = useState<Set<number>>(new Set());
  const [failedAlarms, setFailedAlarms] = useState<Set<number>>(new Set());
  const [refreshed, setRefreshed] = useState<Set<number>>(new Set());
  const errorShown = useRef(false);
  return {
    failedDetails,
    failedAlarms,
    refreshed,
    detailsFailed: (ids: number[]) => addIds(setFailedDetails, ids),
    alarmsFailed: (ids: number[]) => addIds(setFailedAlarms, ids),
    detailsRefreshed: (ids: number[]) => addIds(setRefreshed, ids),
    showLoadError: (message: string, error: unknown) => {
      if (!errorShown.current) {
        errorShown.current = true;
        showRequestError(enqueueSnackbar, message, error);
      }
    },
    /** A new list: nothing failed or refreshed yet. */
    reset: () => {
      errorShown.current = false;
      setFailedDetails(new Set());
      setFailedAlarms(new Set());
      setRefreshed(new Set());
    },
  };
};

/** The single-location account goes straight to its location (once). */
const useForwardSingle = () => {
  const navigate = useNavigate();
  // Only auto-forward on the very first load (an account with a single
  // location goes straight into the LocationDetailView).
  const autoForwarded = useRef(false);
  return (list: LocationRow[]) => {
    if (!autoForwarded.current && list.length === 1 && list[0]?.id != null) {
      autoForwarded.current = true;
      navigate(locationPagePath(list[0]));
    }
  };
};

/**
 * The rows of the locations overview: the cached list at once, the fresh
 * /min list over it, then details and alarm summaries chunk by chunk in the
 * background (useChunkedPreload) - plus the failure and progress sets.
 */
export const useLocationsOverviewData = () => {
  const auth = useAuth();
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();
  const forwardSingle = useForwardSingle();
  const [rows, setRows] = useState<LocationRow[]>([]);
  // Until the cache or the fresh list is there.
  const [loading, setLoading] = useState(true);
  const [alarmSummary, setAlarmSummary] = useState<
    Record<string, LocationAlarmSummary>
  >({});
  const loadState = useRowLoadState();

  // The list of this user as last loaded - shown at once on the next visit
  // or reload, then refreshed (overviewCache.ts).
  const cacheKey = overviewCacheKey(
    auth?.user as { user_id?: unknown } | null,
    Boolean(auth?.viewAsUser),
  );
  // The fresh /min list has arrived: from now on the rows are the server's
  // (a cache read finishing later is ignored), the refresh can start.
  const [listLoaded, setListLoaded] = useState(false);
  const listLoadedRef = useRef(false);

  /** The details of one chunk (device/measurement counts, last measurement). */
  const loadDetails = (ids: number[], current: () => boolean) =>
    getWhileCurrent(
      auth,
      `/v1/location/details/?ids=${ids.join(',')}&skip_lageplans=1`,
      current,
      (response) => {
        const loaded = (response?.data || []) as LocationRow[];
        setRows((prev) => mergeDetails(prev, loaded));
        const found = new Set(loaded.map((detail) => detail.id));
        const missing = ids.filter((id) => !found.has(id));
        if (missing.length) {
          loadState.detailsFailed(missing);
        }
        loadState.detailsRefreshed(ids);
      },
      (error) => {
        // A cached value stays shown; only rows without one get the dash.
        loadState.detailsFailed(ids);
        loadState.detailsRefreshed(ids);
        loadState.showLoadError(t('locations_error_details'), error);
      },
    );

  /** The alarm summary of one chunk. */
  const loadAlarms = (ids: number[], current: () => boolean) =>
    getWhileCurrent(
      auth,
      `/v1/alarm/location_summary/?ids=${ids.join(',')}`,
      current,
      (response) => {
        const payload = (response?.data?.locations || {}) as Record<
          string,
          LocationAlarmSummary
        >;
        setAlarmSummary((prev) => mergeAlarmSummary(prev, payload, ids));
      },
      (error) => {
        loadState.alarmsFailed(ids);
        loadState.showLoadError(t('locations_error_alarm_summary'), error);
      },
    );

  /**
   * One chunk of rows: their details and alarm summary - /min stays light,
   * the rest follows in the background (useChunkedPreload), the rows on
   * screen first.
   */
  const loadChunk = (ids: number[], _generation: number, current: () => boolean) =>
    Promise.all([loadDetails(ids, current), loadAlarms(ids, current)]).then(
      () => undefined,
    );
  const preload = useChunkedPreload(loadChunk);

  /**
   * The fast part: the locations (/min - no state, no alarms). Over the
   * shown rows, which keep their details until the background refresh
   * (loadChunk) replaces them; the "only connected" switch and the search
   * filter in the view, they never reload.
   */
  const fetchLocations = () => {
    void axiosConfig.perform_get(
      auth,
      '/v1/location/min/',
      (response) => {
        const next = (response?.data || []) as LocationRow[];
        // A new list: what was queued for the old one is dropped.
        preload.reset();
        loadState.reset();
        setRows((shown) => refreshRows(shown, next));
        listLoadedRef.current = true;
        setListLoaded(true);
        setLoading(false);
        // State and alarms in the background - the rows on screen move ahead.
        preload.enqueue(next.map((row) => row.id));
        forwardSingle(next);
      },
      (error) => {
        showRequestError(enqueueSnackbar, t('locations_error_load'), error);
        setLoading(false);
      },
    );
  };

  // Once per user: the cached list at once (when there is one), the fresh
  // one in parallel - whichever comes first is shown, the cache never
  // overwrites the server's list.
  useEffect(() => {
    let active = true;
    void readOverviewCache<LocationRow, LocationAlarmSummary>(cacheKey).then((entry) => {
      if (!active || !entry || listLoadedRef.current) {
        return;
      }
      setRows(entry.rows);
      setAlarmSummary(entry.alarmSummary);
      setLoading(false);
    });
    fetchLocations();
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cacheKey]);

  // What was loaded goes to the cache - after the fresh list only (never a
  // cached list written back as new), at most once a second while the
  // background refresh fills it in.
  useEffect(() => {
    if (!listLoaded) {
      return undefined;
    }
    const timer = window.setTimeout(() => {
      void writeOverviewCache(cacheKey, rows, alarmSummary);
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [cacheKey, listLoaded, rows, alarmSummary]);

  // How far the background refresh is: rows with fresh details (or given up).
  const preloaded = listLoaded
    ? rows.filter((row) => loadState.refreshed.has(row.id)).length
    : 0;

  return {
    rows,
    loading,
    alarmSummary,
    failedDetails: loadState.failedDetails,
    failedAlarms: loadState.failedAlarms,
    listLoaded,
    preloaded,
    preload,
    fetchLocations,
  };
};

/** The rows on screen go to the front of the loading queue. */
export const useVisibleRowsFirst = (
  visibleIds: number[],
  listLoaded: boolean,
  enqueue: (ids: number[], front?: boolean) => void,
) => {
  const visibleKey = visibleIds.join(',');
  useEffect(() => {
    // Not for cached rows before the fresh list: its reset would drop them again.
    if (listLoaded && visibleIds.length) {
      enqueue(visibleIds, true);
    }
    // Per set of visible rows (visibleKey), not per new array.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visibleKey, listLoaded, enqueue]);
};

/** "Active alarms": every open alarm of all locations, loaded on demand. */
export const useActiveAlarms = () => {
  const auth = useAuth();
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();
  const [activeAlarms, setActiveAlarms] = useState<ActiveAlarm[] | null>(null);
  const [activeTruncated, setActiveTruncated] = useState(false);
  const [loadingActive, setLoadingActive] = useState(false);

  const fetchActiveAlarms = () => {
    setLoadingActive(true);
    void axiosConfig.perform_get(
      auth,
      '/v1/alarm/active/',
      (response) => {
        setActiveAlarms((response?.data?.alarms || []) as ActiveAlarm[]);
        setActiveTruncated(Boolean(response?.data?.truncated));
        setLoadingActive(false);
      },
      (error) => {
        showRequestError(
          enqueueSnackbar,
          t('locations_error_active_alarms'),
          error,
        );
        setLoadingActive(false);
      },
    );
  };

  return {
    activeAlarms,
    activeTruncated,
    loadingActive,
    fetchActiveAlarms,
    closeActiveAlarms: () => setActiveAlarms(null),
  };
};
