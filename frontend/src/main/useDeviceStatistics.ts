import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { useSnackbar, type EnqueueSnackbar } from 'notistack';

import { useAuth } from '../../hooks/CoreAuthProvider';
import axiosConfig from '../axiosConfig';
import {
  showRequestError,
  showSuccessBar,
} from '../components/ui/Snackbar.jsx';
import { setLocationFlags } from '../components/location/locationFlags';
import { announcePurgeableQa, type PurgeableQa } from './qaScoreboardData';
import { useQueryGet } from './chunkedBuild';
import {
  REQUEST_SECTION,
  type DeviceStatisticsSection,
  type SelectedRow,
  type StatisticsDevice,
  type StatisticsLocation,
  type StatsSection,
} from './deviceStatisticsData';
import {
  STATISTICS_URL,
  type StatisticsSections,
  useExclusiveRequest,
  useSectionLoad,
  useSnapshotLoad,
} from './useDeviceStatisticsLoads';

/* State, loading and actions of the device statistics page (DeviceStatisticsView.tsx). */

/**
 * One response per requested API section. The base UI renders before any of
 * them arrives; the by-type tab (overview) is requested first.
 */
export const useStatisticsSections = (
  isStaff: boolean,
  section: StatsSection,
) => {
  const [sections, setSections] = useState<StatisticsSections>({});
  const get = useQueryGet(STATISTICS_URL);
  const { loading, error, inFlight, run } = useExclusiveRequest(isStaff);
  const { progress, loadSnapshot } = useSnapshotLoad(get, run, setSections);
  const loadSection = useSectionLoad(get, run, setSections, loadSnapshot);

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

/** The selected rows of all tables. */
const useTableSelection = () => {
  const [selections, setSelections] = useState<Record<string, SelectedRow[]>>(
    {},
  );
  // Remounts the tables after a tab switch/delete, clearing their own checkboxes.
  const [selectionEpoch, setSelectionEpoch] = useState(0);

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
  return {
    selectionEpoch,
    clearSelection,
    selectionHandler,
    selected,
    selectedDevices: selected.filter((row) => row.kind === 'device'),
    selectedLocations: selected.filter((row) => row.kind === 'location'),
  };
};

/** The toasts after a bulk deletion: what was deleted, what was skipped. */
const announceDeleted = (
  data: Record<string, unknown>,
  t: TFunction,
  enqueueSnackbar: EnqueueSnackbar,
) => {
  const skipped = Array.isArray(data.skipped) ? data.skipped : [];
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
};

/** The selected rows of all tables and their bulk deletion. */
export const useSelectionDelete = (onDeleted: () => void) => {
  const auth = useAuth();
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();
  const selection = useTableSelection();
  const { selectedDevices, selectedLocations } = selection;
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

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
        setDeleting(false);
        setConfirmDelete(false);
        selection.clearSelection();
        announceDeleted(response?.data || {}, t, enqueueSnackbar);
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
    ...selection,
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
