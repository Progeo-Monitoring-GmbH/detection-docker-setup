/**
 * The parts of useLocationsOverviewData (useLocationsOverviewData.ts): the
 * shown list with its cache, the background preload of details and alarm
 * summaries, and the rows whose loading failed.
 */
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSnackbar } from 'notistack';
import type { AxiosResponse } from 'axios';

import { useAuth, type AuthContextType } from '../../hooks/CoreAuthProvider';
import axiosConfig from '../axiosConfig';
import { showRequestError } from '../components/ui/Snackbar.jsx';
import { useChunkedPreload } from './overviewPreload';
import {
  overviewCacheKey,
  readOverviewCache,
  writeOverviewCache,
} from './overviewCache';
import {
  mergeAlarmSummary,
  mergeDetails,
  refreshRows,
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
export const useRowLoadState = () => {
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

type RowLoadState = ReturnType<typeof useRowLoadState>;

/** The rows and alarm summaries shown - from the cache, then the server. */
export const useOverviewList = () => {
  const [rows, setRows] = useState<LocationRow[]>([]);
  // Until the cache or the fresh list is there.
  const [loading, setLoading] = useState(true);
  const [alarmSummary, setAlarmSummary] = useState<
    Record<string, LocationAlarmSummary>
  >({});
  // The fresh /min list has arrived: from now on the rows are the server's
  // (a cache read finishing later is ignored), the refresh can start.
  const [listLoaded, setListLoaded] = useState(false);
  const listLoadedRef = useRef(false);

  return {
    rows,
    setRows,
    loading,
    setLoading,
    alarmSummary,
    setAlarmSummary,
    listLoaded,
    /** The cached list - unless the server's is there already. */
    showCached: (entry: {
      rows: LocationRow[];
      alarmSummary: Record<string, LocationAlarmSummary>;
    }) => {
      if (listLoadedRef.current) {
        return;
      }
      setRows(entry.rows);
      setAlarmSummary(entry.alarmSummary);
      setLoading(false);
    },
    /** The fresh list, over the shown rows (they keep their details). */
    showFresh: (next: LocationRow[]) => {
      setRows((shown) => refreshRows(shown, next));
      listLoadedRef.current = true;
      setListLoaded(true);
      setLoading(false);
    },
  };
};

type OverviewList = ReturnType<typeof useOverviewList>;

/**
 * The background refresh, chunk by chunk (useChunkedPreload): the rows'
 * details and alarm summaries - /min stays light, the rows on screen first.
 */
export const useOverviewPreload = (
  list: OverviewList,
  loadState: RowLoadState,
) => {
  const auth = useAuth();
  const { t } = useTranslation();

  /** The details of one chunk (device/measurement counts, last measurement). */
  const loadDetails = (ids: number[], current: () => boolean) =>
    getWhileCurrent(
      auth,
      `/v1/location/details/?ids=${ids.join(',')}&skip_lageplans=1`,
      current,
      (response) => {
        const loaded = (response?.data || []) as LocationRow[];
        list.setRows((prev) => mergeDetails(prev, loaded));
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
        list.setAlarmSummary((prev) => mergeAlarmSummary(prev, payload, ids));
      },
      (error) => {
        loadState.alarmsFailed(ids);
        loadState.showLoadError(t('locations_error_alarm_summary'), error);
      },
    );

  return useChunkedPreload(
    (ids: number[], _generation: number, current: () => boolean) =>
      Promise.all([loadDetails(ids, current), loadAlarms(ids, current)]).then(
        () => undefined,
      ),
  );
};

/**
 * Once per user: the cached list at once (when there is one), the fresh one
 * (`fetchLocations`) in parallel - whichever comes first is shown, the cache
 * never overwrites the server's list. What was loaded goes back to the
 * cache (overviewCache.ts).
 */
export const useOverviewCache = (
  list: OverviewList,
  fetchLocations: () => void,
) => {
  const auth = useAuth();
  const { rows, alarmSummary, listLoaded } = list;
  // The list of this user as last loaded - shown at once on the next visit
  // or reload, then refreshed (overviewCache.ts).
  const cacheKey = overviewCacheKey(
    auth?.user as { user_id?: unknown } | null,
    Boolean(auth?.viewAsUser),
  );

  useEffect(() => {
    let active = true;
    void readOverviewCache<LocationRow, LocationAlarmSummary>(cacheKey).then(
      (entry) => {
        if (active && entry) {
          list.showCached(entry);
        }
      },
    );
    fetchLocations();
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cacheKey]);

  // After the fresh list only (never a cached list written back as new), at
  // most once a second while the background refresh fills it in.
  useEffect(() => {
    if (!listLoaded) {
      return undefined;
    }
    const timer = window.setTimeout(() => {
      void writeOverviewCache(cacheKey, rows, alarmSummary);
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [cacheKey, listLoaded, rows, alarmSummary]);
};
