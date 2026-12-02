import { startTransition, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../hooks/CoreAuthProvider.tsx';
import axiosConfig from '../axiosConfig';
import {
  eventLanesOf,
  type MeasureEventTimeline,
  timelineUrl,
} from './analyseEventLanes';
import type { AnalyseDevice } from './useAnalyseLoads';

type EventLanesOptions = {
  /** Staff on the leak data - nothing is loaded otherwise. */
  enabled: boolean;
  /** The page's own data (heatmap, measurements) is there - the events wait
   * for it, they must not hold up the rest of the page. */
  ready: boolean;
  locationId: number;
  /** The slider's frames (Unix seconds, oldest first) - their period is loaded. */
  frameSeconds: number[];
  /** The location's devices - their names in the tooltips. */
  devices: AnalyseDevice[];
};

/** Longest wait (ms) for an idle browser before the events load anyway. */
const EVENTS_IDLE_TIMEOUT_MS = 2000;

/** `run` once the browser is idle (at the latest after EVENTS_IDLE_TIMEOUT_MS)
 * - a timer where requestIdleCallback is missing (Safari). Returns the cancel. */
const whenIdle = (run: () => void) => {
  if (typeof window.requestIdleCallback === 'function') {
    const handle = window.requestIdleCallback(run, {
      timeout: EVENTS_IDLE_TIMEOUT_MS,
    });
    return () => window.cancelIdleCallback(handle);
  }
  const timer = window.setTimeout(run, 0);
  return () => window.clearTimeout(timer);
};

/**
 * Staff on the Analyse page: the measure events of the location in the
 * frame slider's period as its event lanes (analyseEventLanes.ts). Deferred:
 * loaded only once the page's own data is there and the browser is idle,
 * drawn as a low-priority update; loaded again when the period changes; a
 * failed load just shows none.
 */
const useAnalyseEventLanes = ({
  enabled,
  ready,
  locationId,
  frameSeconds,
  devices,
}: EventLanesOptions) => {
  const { t } = useTranslation();
  const count = frameSeconds.length;
  const url =
    enabled && count > 1
      ? timelineUrl(
          locationId,
          frameSeconds[0] * 1000,
          frameSeconds[count - 1] * 1000,
        )
      : null;
  const timeline = useIdleTimeline(url, ready);
  return useMemo(
    () =>
      eventLanesOf(
        t,
        timeline,
        new Map(devices.map((device) => [device.id, device.display_name])),
      ),
    [devices, t, timeline],
  );
};

/**
 * GET `url` once `ready` and the browser is idle, drawn as a low-priority
 * update; null while loading, on failure and without `url` - another
 * period's events are not shown while this one loads.
 */
const useIdleTimeline = (url: string | null, ready: boolean) => {
  const auth = useAuth();
  const [loaded, setLoaded] = useState<{
    url: string;
    timeline: MeasureEventTimeline | null;
  } | null>(null);

  useEffect(() => {
    if (url == null || !ready) {
      return undefined;
    }
    let current = true;
    const show = (timeline: MeasureEventTimeline | null) => {
      if (current) {
        // The lanes after everything else the page draws.
        startTransition(() => setLoaded({ url, timeline }));
      }
    };
    const cancel = whenIdle(() => {
      if (current) {
        void axiosConfig.perform_get(
          auth,
          url,
          (response: { data?: MeasureEventTimeline }) =>
            show(response?.data ?? null),
          () => show(null),
        );
      }
    });
    return () => {
      current = false;
      cancel();
    };
  }, [auth, ready, url]);

  return loaded != null && loaded.url === url ? loaded.timeline : null;
};

export default useAnalyseEventLanes;
