import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSnackbar } from 'notistack';
import { useNavigate } from 'react-router';

import { useAuth } from '../../hooks/CoreAuthProvider';
import axiosConfig from '../axiosConfig';
import { showRequestError } from '../components/ui/Snackbar.jsx';
import { locationPagePath } from './portalNav';
import { type ActiveAlarm, type LocationRow } from './locationsOverviewModel';
import {
  useOverviewCache,
  useOverviewList,
  useOverviewPreload,
  useRowLoadState,
} from './useLocationsOverviewList';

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
  const list = useOverviewList();
  const loadState = useRowLoadState();
  const preload = useOverviewPreload(list, loadState);

  /**
   * The fast part: the locations (/min - no state, no alarms). Over the
   * shown rows, which keep their details until the background refresh
   * (useOverviewPreload) replaces them; the "only connected" switch and the
   * search filter in the view, they never reload.
   */
  const fetchLocations = () => {
    // Shared with the sidebar's request for the same list (its location count).
    void axiosConfig.perform_get_shared(
      auth,
      '/v1/location/min/',
      (response) => {
        const next = (response?.data || []) as LocationRow[];
        // A new list: what was queued for the old one is dropped.
        preload.reset();
        loadState.reset();
        list.showFresh(next);
        // State and alarms in the background - the rows on screen move ahead.
        preload.enqueue(next.map((row) => row.id));
        forwardSingle(next);
      },
      (error) => {
        showRequestError(enqueueSnackbar, t('locations_error_load'), error);
        list.setLoading(false);
      },
    );
  };

  useOverviewCache(list, fetchLocations);

  // How far the background refresh is: rows with fresh details (or given up).
  const { rows, listLoaded } = list;
  const preloaded = listLoaded
    ? rows.filter((row) => loadState.refreshed.has(row.id)).length
    : 0;

  return {
    rows,
    loading: list.loading,
    alarmSummary: list.alarmSummary,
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
