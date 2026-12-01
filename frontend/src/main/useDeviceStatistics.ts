import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSnackbar } from 'notistack';

import { useAuth } from '../../hooks/CoreAuthProvider';
import axiosConfig from '../axiosConfig';
import { showRequestError, showSuccessBar } from '../components/ui/Snackbar.jsx';
import { setLocationFlags } from '../components/location/locationFlags';
import { announcePurgeableQa, type PurgeableQa } from './qaScoreboardData';
import { runChunkedBuild, runLatestRequest, useQueryGet } from './chunkedBuild';
import {
  addChunkProgress,
  EMPTY_TOTALS,
  normalizeSection,
  REQUEST_SECTION,
  type BuildProgress,
  type DeviceStatisticsSection,
  type SelectedRow,
  type StatisticsDevice,
  type StatisticsLocation,
  type StatisticsRequestSection,
  type StatsSection,
} from './deviceStatisticsData';

/* State, loading and actions of the device statistics page (DeviceStatisticsView.tsx). */

const STATISTICS_URL = '/v1/status/device_statistics/';
// Chunk requests at a time - each already queries its databases in parallel.
const CHUNK_CONCURRENCY = 2;

/**
 * One response per requested API section. The base UI renders before any of
 * them arrives; the by-type tab (overview) is requested first.
 */
export const useStatisticsSections = (
  isStaff: boolean,
  section: StatsSection,
) => {
  const [sections, setSections] = useState<
    Partial<Record<StatisticsRequestSection, DeviceStatisticsSection>>
  >({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // The running chunked build (null otherwise): progress and counts so far.
  const [progress, setProgress] = useState<BuildProgress | null>(null);
  const requestRef = useRef(0);
  const inFlight = useRef(false);
  const get = useQueryGet(STATISTICS_URL);

  /**
   * The overview: from the server's cached snapshot, else built chunk by
   * chunk (a few project databases per request) - the KPI tiles and the
   * charts fill up with every chunk, the lists follow when all are scanned.
   */
  const loadSnapshot = useCallback(
    async (refresh = false) => {
      if (!isStaff || inFlight.current) {
        return;
      }
      inFlight.current = true;
      setLoading(true);
      setError(null);
      setProgress(null);
      const showOverview = (data: Record<string, unknown>) =>
        setSections({ overview: normalizeSection(data) });
      await runLatestRequest(
        requestRef,
        (stale) =>
          runChunkedBuild(get, refresh, CHUNK_CONCURRENCY, stale, {
            onCached: showOverview,
            onStart: (chunks, databases) =>
              setProgress({
                chunks,
                chunksDone: 0,
                databases,
                databasesDone: 0,
                totals: EMPTY_TOTALS,
                byType: [],
              }),
            onChunk: (chunk) =>
              setProgress((current) => current && addChunkProgress(current, chunk)),
            onFinish: showOverview,
          }),
        setError,
        () => {
          inFlight.current = false;
          setLoading(false);
          setProgress(null);
        },
      );
    },
    [isStaff, get],
  );

  /** One tab's lists - from the cached snapshot; expired: build it again. */
  const loadSection = useCallback(
    async (key: StatisticsRequestSection) => {
      if (!isStaff || inFlight.current) {
        return;
      }
      inFlight.current = true;
      setLoading(true);
      setError(null);
      let expired = false;
      await runLatestRequest(
        requestRef,
        async (stale) => {
          const data = await get(`section=${key}&cached_only=1`);
          if (stale()) {
            return;
          }
          if (data.missing) {
            expired = true;
          } else {
            setSections((current) => ({
              ...current,
              [key]: normalizeSection(data),
            }));
          }
        },
        setError,
        () => {
          inFlight.current = false;
          setLoading(false);
        },
      );
      if (expired) {
        // The snapshot expired on the server: rebuild it (with progress);
        // the tab effect then asks for this section again.
        setSections({});
        void loadSnapshot(false);
      }
    },
    [isStaff, get, loadSnapshot],
  );

  useEffect(() => {
    if (!isStaff) {
      return;
    }
    // The shell is already on screen; this builds (or reuses) the snapshot.
    void loadSnapshot(false);
    // Once per staff state / auth context.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isStaff, loadSnapshot]);

  const requestKey = REQUEST_SECTION[section];
  const hasCurrent = Boolean(sections[requestKey]);

  // Every tab request waits until the overview (the snapshot is built) is
  // there, so switching tabs early cannot start two expensive scans.
  useEffect(() => {
    if (!isStaff || !sections.overview || hasCurrent) {
      return;
    }
    void loadSection(requestKey);
    // Runs when the overview arrives or the tab changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isStaff, sections.overview, hasCurrent, requestKey, loadSection]);

  /** Drops the cached snapshot and builds it anew; the tab effect then fetches the current section. */
  const rebuild = () => {
    setSections({});
    void loadSnapshot(true);
  };

  return {
    sections,
    current: sections[requestKey] ?? null,
    loading,
    error,
    progress,
    inFlight,
    rebuild,
  };
};

/** Type clicked in the pie chart: scroll to its table once the tab renders. */
export const useScrollToType = (
  isStaff: boolean,
  section: StatsSection,
  byType: DeviceStatisticsSection | undefined,
) => {
  const [scrollToType, setScrollToType] = useState<string | null>(null);
  useEffect(() => {
    if (!isStaff || !scrollToType || section !== 'by_type' || !byType) {
      return;
    }
    document
      .getElementById(`device-stats-type-${scrollToType}`)
      ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    setScrollToType(null);
    // Scroll once, when the target table is actually rendered.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isStaff, scrollToType, section, byType]);
  return setScrollToType;
};

/** The selected rows of all tables and their bulk deletion. */
export const useSelectionDelete = (onDeleted: () => void) => {
  const auth = useAuth();
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();
  const [selections, setSelections] = useState<Record<string, SelectedRow[]>>(
    {},
  );
  // Remounts the tables after a tab switch/delete, clearing their own checkboxes.
  const [selectionEpoch, setSelectionEpoch] = useState(0);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const clearSelection = () => {
    setSelections({});
    setSelectionEpoch((epoch) => epoch + 1);
  };

  const selectionHandler =
    (key: string, kind: SelectedRow['kind']) =>
    (rows: Array<StatisticsDevice | StatisticsLocation>) =>
      setSelections((current) => ({
        ...current,
        [key]: rows.map((row) => ({
          kind,
          id: row.id,
          database: row.database,
        })),
      }));

  const selected = Object.values(selections).flat();
  const selectedDevices = selected.filter((row) => row.kind === 'device');
  const selectedLocations = selected.filter((row) => row.kind === 'location');

  const performDelete = () => {
    if (deleting) {
      return;
    }
    setDeleting(true);
    void axiosConfig.perform_post(
      auth,
      '/v1/status/device_statistics/delete/',
      {
        devices: selectedDevices.map(({ id, database }) => ({ id, database })),
        locations: selectedLocations.map(({ id, database }) => ({
          id,
          database,
        })),
      },
      (response) => {
        const data = response?.data || {};
        const skipped = Array.isArray(data.skipped) ? data.skipped : [];
        setDeleting(false);
        setConfirmDelete(false);
        clearSelection();
        showSuccessBar(
          enqueueSnackbar,
          t('device_stats_deleted', {
            devices: Number(data.deleted_devices ?? 0),
            locations: Number(data.deleted_locations ?? 0),
          }),
        );
        if (skipped.length) {
          enqueueSnackbar(
            t('device_stats_delete_skipped', { count: skipped.length }),
            { variant: 'warning' },
          );
        }
        // Drop the cached snapshot and reload the current tab.
        onDeleted();
      },
      (requestError) => {
        setDeleting(false);
        showRequestError(
          enqueueSnackbar,
          t('device_stats_delete_failed'),
          requestError,
        );
      },
    );
  };

  return {
    selectionEpoch,
    clearSelection,
    selectionHandler,
    selected,
    selectedDevices,
    selectedLocations,
    confirmDelete,
    setConfirmDelete,
    deleting,
    performDelete,
  };
};

/** Mark / unmark a location as purgeable (unmark = reviewed, kept: false). */
export const usePurgeToggle = () => {
  const auth = useAuth();
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();
  const [purgeBusy, setPurgeBusy] = useState<Record<number, boolean>>({});

  const togglePurgeable = (row: StatisticsLocation) => {
    const purgeable = row.purgeable !== true;
    setPurgeBusy((busy) => ({ ...busy, [row.id]: true }));
    void axiosConfig.perform_post(
      auth,
      `/v1/location/${row.id}/purgeable/`,
      { purgeable },
      (response) => {
        const saved = (response?.data?.location?.purgeable ?? purgeable) as
          boolean | null;
        // Every table of the visit follows (locationFlags store).
        setLocationFlags(row.id, { purgeable: saved });
        setPurgeBusy((busy) => ({ ...busy, [row.id]: false }));
        showSuccessBar(
          enqueueSnackbar,
          t(
            saved
              ? 'device_stats_purgeable_marked_toast'
              : 'device_stats_purgeable_unmarked_toast',
            {
              name: row.name || row.project_id || row.id,
            },
          ),
        );
        announcePurgeableQa(
          response?.data?.qa as PurgeableQa,
          (text) => enqueueSnackbar(text, { variant: 'info' }),
          t,
        );
      },
      (requestError) => {
        setPurgeBusy((busy) => ({ ...busy, [row.id]: false }));
        showRequestError(
          enqueueSnackbar,
          t('device_stats_purgeable_error'),
          requestError,
        );
      },
    );
  };

  return { purgeBusy, togglePurgeable };
};
