import { useEffect, useRef, useState } from 'react';
import { useSnackbar } from 'notistack';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../hooks/CoreAuthProvider.tsx';
import axiosConfig from '../axiosConfig';
import { showRequestError } from '../components/ui/Snackbar.jsx';
import {
  DAY_MS,
  TIMELINE_RANGES,
  mergeAnswer,
  missingChunks,
  type TimelineAnswer,
  type TimelineData,
  type TimelineRange,
} from './measureTimelineModel';

/** Measurements received a moment after "now" (clocks, the request's way) still count. */
const AHEAD_MS = 60_000;

/**
 * The measure timeline of one location (/v1/status/location_measure_timeline/):
 * a follow-up of the device overview - nothing is requested until `enabled`
 * (the overview is shown). Then the newest TIMELINE_RANGES[0] days; a longer
 * range loads what is missing backwards in chunks (missingChunks), each
 * merged in as it arrives, so the timeline and its overlaps grow with it.
 * Another location drops everything, running requests included.
 */
const useMeasureTimeline = (locationId: number | null, enabled: boolean) => {
  const auth = useAuth();
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();
  const [data, setData] = useState<TimelineData | null>(null);
  const [range, setRange] = useState<TimelineRange>(TIMELINE_RANGES[0]);
  // Chunk runs in progress (a longer range may start while a shorter one loads).
  const [running, setRunning] = useState(0);
  // "now" of the location's first request: every range ends there.
  const nowRef = useRef(0);
  // Answers of an older location (or an aborted run) are dropped.
  const runRef = useRef(0);
  // What is loaded or being loaded: the start of the furthest range asked for.
  const askedFromRef = useRef<number | null>(null);

  const fetchChunk = (id: number, from: number, to: number) =>
    new Promise<TimelineAnswer>((resolve, reject) => {
      void axiosConfig.perform_get(
        auth,
        `/v1/status/location_measure_timeline/?location=${id}&from=${Math.round(from)}&to=${Math.round(to)}`,
        (response) => resolve(response?.data as TimelineAnswer),
        reject,
      );
    });

  /** Loads [rangeStart, what is loaded) chunk by chunk, newest first. */
  const load = async (id: number, rangeStart: number) => {
    const loadedFrom = askedFromRef.current ?? nowRef.current + AHEAD_MS;
    if (rangeStart >= loadedFrom) {
      return;
    }
    askedFromRef.current = rangeStart;
    const run = runRef.current;
    setRunning((count) => count + 1);
    try {
      for (const [from, to] of missingChunks(loadedFrom, rangeStart)) {
        const answer = await fetchChunk(id, from, to);
        if (run !== runRef.current) {
          return;
        }
        setData((current) => mergeAnswer(current, answer));
      }
    } catch (error) {
      if (run === runRef.current) {
        // Asked again later: from what did arrive.
        askedFromRef.current = null;
        showRequestError(enqueueSnackbar, t('measure_timeline_load_failed'), error);
      }
    } finally {
      if (run === runRef.current) {
        setRunning((count) => count - 1);
      }
    }
  };

  // Another location: start over (once the overview is shown).
  useEffect(() => {
    runRef.current += 1;
    askedFromRef.current = null;
    setData(null);
    setRange(TIMELINE_RANGES[0]);
    setRunning(0);
  }, [locationId]);

  useEffect(() => {
    if (!enabled || locationId === null || askedFromRef.current !== null) {
      return;
    }
    nowRef.current = Date.now();
    void load(locationId, nowRef.current - TIMELINE_RANGES[0] * DAY_MS);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load reads the refs of this location
  }, [enabled, locationId]);

  /** Shows `days` - loading what is missing of them. */
  const showRange = (days: TimelineRange) => {
    setRange(days);
    if (locationId === null || !nowRef.current) {
      return;
    }
    // After a failed chunk: load on from what arrived.
    if (askedFromRef.current === null && data) {
      askedFromRef.current = data.from;
    }
    void load(locationId, nowRef.current - days * DAY_MS);
  };

  return { data, range, loading: running > 0, now: nowRef.current, showRange };
};

export default useMeasureTimeline;
