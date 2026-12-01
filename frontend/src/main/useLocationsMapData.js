import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSnackbar } from 'notistack';
import { getWsBaseUrl } from '../backendUrl';
import { useAuth } from '../../hooks/CoreAuthProvider';
import axiosConfig from '../axiosConfig';
import { showInfoBar, showRequestError, showSuccessBar } from '../components/ui/Snackbar.jsx';
import { useLatestRef } from '../components/ui/useLatestRef';
import { setLocationFlags } from '../components/location/locationFlags';
import { runChunks } from './deviceStatisticsBuild';
import {
  buildLocationLabel,
  CHUNK_CONCURRENCY,
  FLASH_DURATION_MS,
  flashStrength,
  isPurgeable,
  MAP_URL,
  readToastsMuted,
  storeToastsMuted,
  withActivity,
} from './locationsMapModel';

/** Whether the live measurement messages are muted - remembered per browser. */
export const useToastsMuted = () => {
  const [toastsMuted, setToastsMuted] = useState(readToastsMuted);
  // The websocket handler is set up once - it reads this through a ref.
  const toastsMutedRef = useRef(toastsMuted);
  useEffect(() => {
    toastsMutedRef.current = toastsMuted;
    storeToastsMuted(toastsMuted);
  }, [toastsMuted]);
  return { toastsMuted, toastsMutedRef, toggleToastsMuted: () => setToastsMuted((muted) => !muted) };
};

/** The locations come at once, their activity chunk by chunk (MAP_URL). */
export const useLocationMapRows = () => {
  const auth = useAuth();
  // The load runs once per mount - through a ref, a new auth object doesn't restart the chunks.
  const authRef = useLatestRef(auth);
  const { enqueueSnackbar } = useSnackbar();
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(false);
  // While the activity chunks load: {done, total} databases.
  const [activityProgress, setActivityProgress] = useState(null);

  useEffect(() => {
    let cancelled = false;
    const get = (query) =>
      new Promise((resolve, reject) => {
        void axiosConfig.perform_get(
          authRef.current,
          `${MAP_URL}${query}`,
          (response) => resolve(response?.data ?? {}),
          reject,
        );
      });
    const loadChunk = async (index) => {
      const chunk = await get(`?chunk=${index}`);
      if (cancelled) {
        return;
      }
      setRows((current) => withActivity(current, chunk.activity));
      setActivityProgress(
        (current) => current && { ...current, done: current.done + (Number(chunk.databases) || 0) },
      );
    };
    const load = async () => {
      setLoading(true);
      try {
        const plan = await get('');
        if (cancelled) {
          return;
        }
        setRows(withActivity(plan.locations || [], plan.activity));
        setLoading(false);
        const chunks = Number(plan.chunks) || 0;
        if (!chunks) {
          return;
        }
        setActivityProgress({ done: 0, total: Number(plan.databases) || 0 });
        await runChunks(chunks, CHUNK_CONCURRENCY, loadChunk, () => cancelled);
      } catch (error) {
        if (!cancelled) {
          showRequestError(enqueueSnackbar, 'Could not load locations', error);
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
          setActivityProgress(null);
        }
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [authRef, enqueueSnackbar]);

  return { rows, setRows, loading, activityProgress, authRef };
};

/** One toast per batch of live measurements, not one per location. */
const announceLive = (enqueueSnackbar, known, unknownProjects) => {
  if (known.length === 1) {
    showInfoBar(
      enqueueSnackbar,
      `Live update: ${buildLocationLabel(known[0])} received new legacy measurement`,
    );
  } else if (known.length > 1) {
    showInfoBar(enqueueSnackbar, `Live update: ${known.length} locations received new legacy measurements`);
  }
  if (unknownProjects.length) {
    showInfoBar(
      enqueueSnackbar,
      `Legacy measurement parsed for project ${unknownProjects.join(', ')}`,
    );
  }
};

/**
 * The flash of the markers that just measured - fading over
 * FLASH_DURATION_MS; `flash(ids)` starts it, `flashOf(id)` is its strength.
 */
export const useMarkerFlash = () => {
  const [flashMarkers, setFlashMarkers] = useState({});
  const [flashTick, setFlashTick] = useState(() => Date.now());
  const flash = useCallback((ids) => {
    const flashUntil = Date.now() + FLASH_DURATION_MS;
    setFlashMarkers((prev) => ({
      ...prev,
      ...Object.fromEntries([...ids].map((id) => [id, flashUntil])),
    }));
  }, []);

  const hasActiveFlash = Object.keys(flashMarkers).length > 0;
  useEffect(() => {
    if (!hasActiveFlash) {
      return undefined;
    }
    const timer = setInterval(() => {
      const now = Date.now();
      setFlashTick(now);
      setFlashMarkers((prev) => {
        const entries = Object.entries(prev).filter(([, expiresAt]) => expiresAt > now);
        return entries.length === Object.keys(prev).length ? prev : Object.fromEntries(entries);
      });
    }, 500);
    return () => clearInterval(timer);
  }, [hasActiveFlash]);

  return { flash, flashOf: (id) => flashStrength(flashMarkers[id], flashTick) };
};

/**
 * Live measurements over the websocket: the rows that measured get the
 * time and flash, and (unless muted) one message per batch.
 */
export const useLiveLocationEvents = ({ rows, setRows, flash, toastsMutedRef }) => {
  const { enqueueSnackbar } = useSnackbar();
  // The websocket handler is set up once - it reads the rows through a ref
  // (by id: one lookup per event instead of a search).
  const rowsById = useMemo(() => new Map(rows.map((row) => [row.id, row])), [rows]);
  const rowsByIdRef = useLatestRef(rowsById);

  useEffect(() => {
    const ws = new WebSocket(`${getWsBaseUrl()}/ws/commands/list`);

    ws.onmessage = (event) => {
      try {
        const message = JSON.parse(event.data);
        if (message?.type !== 'legacy_location_events' || !Array.isArray(message.events)) {
          return;
        }

        // Every project that measured since the last batch (backend: every
        // 10 s, v1/legacy/live_events.py) - ids only, the details are in the
        // loaded rows.
        const known = [];
        const unknownProjects = [];
        message.events.forEach((item) => {
          const location = rowsByIdRef.current.get(item?.location_id);
          if (location) {
            known.push(location);
          } else {
            unknownProjects.push(item?.project_id);
          }
        });

        if (known.length) {
          const ids = new Set(known.map((location) => location.id));
          const nowIso = new Date().toISOString();
          setRows((prev) =>
            prev.map((row) => (ids.has(row.id) ? { ...row, last_measurement_at: nowIso } : row)),
          );
          flash(ids);
        }

        if (!toastsMutedRef.current) {
          announceLive(enqueueSnackbar, known, unknownProjects);
        }
      } catch {
        // Ignore malformed websocket payloads.
      }
    };

    return () => {
      ws.close();
    };
  }, [enqueueSnackbar, rowsByIdRef, setRows, flash, toastsMutedRef]);
};

/** Mark / unmark a location as purgeable (unmark = reviewed, kept: false). */
export const useMapPurgeToggle = (authRef, setRows) => {
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();
  // Locations whose purgeable flag is being saved.
  const [purgeBusy, setPurgeBusy] = useState({});
  const togglePurgeable = useCallback(
    (location) => {
      const purgeable = !isPurgeable(location);
      setPurgeBusy((current) => ({ ...current, [location.id]: true }));
      void axiosConfig.perform_post(
        authRef.current,
        `/v1/location/${location.id}/purgeable/`,
        { purgeable },
        (response) => {
          const saved = response?.data?.location?.purgeable ?? purgeable;
          setRows((current) => current.map((row) => (row.id === location.id ? { ...row, purgeable: saved } : row)));
          setLocationFlags(location.id, { purgeable: saved });
          setPurgeBusy((current) => ({ ...current, [location.id]: false }));
          showSuccessBar(
            enqueueSnackbar,
            t(saved ? 'locmap_purgeable_marked_toast' : 'locmap_purgeable_unmarked_toast', {
              name: buildLocationLabel(location),
            }),
          );
        },
        (error) => {
          setPurgeBusy((current) => ({ ...current, [location.id]: false }));
          showRequestError(enqueueSnackbar, t('locmap_purgeable_error'), error);
        },
      );
    },
    [authRef, enqueueSnackbar, t, setRows],
  );
  return { purgeBusy, togglePurgeable };
};
