import { useEffect, useRef, useState } from 'react';
import { useSnackbar } from 'notistack';
import { useAuth } from '../../hooks/CoreAuthProvider.tsx';
import axiosConfig from '../axiosConfig';
import { heatmapQuery, type HeatmapWindow } from '../components/device/heatmapSteps';
import {
  type HeatProfile,
  heatProfileQuery,
  type SensorHeatmapResponse,
} from '../components/device/sensorHeatmapTypes';
import { showRequestError } from '../components/ui/Snackbar.jsx';
import type { DeviceKind } from './locationTypes';
import { cachedHistory, forgetHistory, keepHistory } from './historyCache';

type LocationHistory = {
  history: SensorHeatmapResponse | null;
  /** When the history arrived - the "now" the views' windows end at. */
  loadedAt: number | null;
  loading: boolean;
  /** No permission to see the location's measurements. */
  denied: boolean;
};

/** The start: the kept history (shown, not loading - the fresh one replaces
 * it quietly), else nothing yet. */
const initialHistory = (cacheKey: string | null): LocationHistory => {
  const kept = cachedHistory(cacheKey);
  return kept
    ? { history: kept.history, loadedAt: kept.loadedAt, loading: false, denied: false }
    : { history: null, loadedAt: null, loading: true, denied: false };
};

/**
 * The location's whole history in a fine base step (`spec`, see
 * historyWindow), loaded once: every window and step of the plan, and the
 * Zeitreihe, are cut out of it in the browser (heatmapData.ts) - nothing is
 * refetched, except when `revision` goes up (new data,
 * useLocationLiveRevision): then it is loaded again, the old one shown until
 * the new one is there. Nothing is loaded while `spec` is null.
 */
export const useLocationHistory = (
  locationId: number,
  demo: boolean,
  /** The window - or 'latest': the newest 10 measurements, one frame each
   * (?latest=1, the status page's "Letzte Messung"). */
  spec: HeatmapWindow | 'latest' | null,
  /** The value per sensor (?profile=) - |WP - EP| by default. */
  profile: HeatProfile = 'diff',
  revision = 0,
  /** Only the devices of that kind (&kind=, a location with climate
   * sensors too) - without it all of them. */
  kind?: DeviceKind,
  /** Keeps the history in this tab's memory (historyCache.ts, per user):
   * the next visit shows it at once - as on a revision, until the fresh one
   * is there. Null: nothing kept. */
  cacheKey: string | null = null,
): LocationHistory => {
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const requested = useRef<string | null>(null);
  const [state, setState] = useState<LocationHistory>(() => initialHistory(cacheKey));
  // Another location (or user) in the same view: its own start.
  const [stateKey, setStateKey] = useState(cacheKey);
  if (stateKey !== cacheKey) {
    setStateKey(cacheKey);
    setState(initialHistory(cacheKey));
  }

  useEffect(() => {
    if (!spec) {
      return;
    }
    const query = spec === 'latest' ? 'latest=1' : heatmapQuery(spec);
    const url = `${demo ? '/v1/demo' : '/v1/location'}/${locationId}/heatmap/?${query}${heatProfileQuery(profile)}${kind ? `&kind=${kind}` : ''}`;
    const request = `${url}#${revision}`;
    if (requested.current === request) {
      return;
    }
    requested.current = request;
    void axiosConfig.perform_get(
      auth,
      url,
      (response) => {
        if (requested.current !== request) {
          return;
        }
        const history = (response?.data || null) as SensorHeatmapResponse | null;
        const loadedAt = Date.now();
        if (history) {
          keepHistory(cacheKey, { history, loadedAt });
        }
        setState({ history, loadedAt, loading: false, denied: false });
      },
      (error) => {
        if (requested.current !== request) {
          return;
        }
        const denied = error?.response?.status === 403;
        if (denied) {
          // No access (any more): nothing of it stays - neither kept nor shown.
          forgetHistory(cacheKey);
          setState({ history: null, loadedAt: null, loading: false, denied: true });
          return;
        }
        showRequestError(enqueueSnackbar, 'Could not load heatmap', error);
        setState((prev) => ({ ...prev, loading: false, denied }));
      },
    );
  }, [auth, cacheKey, demo, enqueueSnackbar, kind, locationId, profile, revision, spec]);

  return state;
};
