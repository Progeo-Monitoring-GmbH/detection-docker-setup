import { useCallback, type RefObject } from 'react';

import { useAuth } from '../../hooks/CoreAuthProvider';
import axiosConfig from '../axiosConfig';
import { errorReason } from '../components/ui/Snackbar.jsx';
import { useLatestRef } from '../components/ui/useLatestRef';
import { runChunks } from './deviceStatisticsBuild';

/*
 * The chunked build protocol of the staff statistics (device statistics,
 * database usage): ?plan=1 answers the cached result or a build id with its
 * chunk count, ?build=..&chunk=k scans a few databases, ?build=..&finish=1
 * merges and caches the result on the server.
 */

type Get = (query: string) => Promise<Record<string, unknown>>;

/** GET `url`?query as a promise of the response data - with the latest auth context. */
export const useQueryGet = (url: string): Get => {
  const auth = useAuth();
  const authRef = useLatestRef(auth);
  return useCallback(
    (query: string) =>
      new Promise<Record<string, unknown>>((resolve, reject) => {
        void axiosConfig.perform_get(
          authRef.current,
          `${url}?${query}`,
          (response) => resolve((response?.data ?? {}) as Record<string, unknown>),
          reject,
        );
      }),
    [authRef, url],
  );
};

type ChunkedBuildSteps = {
  /** Every plan answer, cached or not. */
  onPlan?: (plan: Record<string, unknown>) => void;
  /** The cached result - no build. */
  onCached: (plan: Record<string, unknown>) => void;
  /** A build starts: its chunk and database count. */
  onStart: (chunks: number, databases: number) => void;
  onChunk: (chunk: Record<string, unknown>) => void;
  onFinish: (result: Record<string, unknown>) => void;
};

/** Plan, chunks (`concurrency` at a time) and finish; nothing is reported once `stale()`. */
export const runChunkedBuild = async (
  get: Get,
  refresh: boolean,
  concurrency: number,
  stale: () => boolean,
  steps: ChunkedBuildSteps,
): Promise<void> => {
  const plan = await get(`plan=1${refresh ? '&refresh=1' : ''}`);
  if (stale()) {
    return;
  }
  steps.onPlan?.(plan);
  if (plan.cached) {
    steps.onCached(plan);
    return;
  }
  const build = String(plan.build);
  const chunks = Number(plan.chunks) || 0;
  steps.onStart(chunks, Number(plan.databases) || 0);
  await runChunks(
    chunks,
    concurrency,
    async (index) => {
      const chunk = await get(`build=${build}&chunk=${index}`);
      if (!stale()) {
        steps.onChunk(chunk);
      }
    },
    stale,
  );
  if (stale()) {
    return;
  }
  const result = await get(`build=${build}&finish=1`);
  if (!stale()) {
    steps.onFinish(result);
  }
};

/**
 * Runs `task` as the newest request of `requestRef`: a later request makes
 * it stale, then neither its error nor its end is reported any more.
 */
export const runLatestRequest = async (
  requestRef: RefObject<number>,
  task: (stale: () => boolean) => Promise<void>,
  onError: (reason: string) => void,
  onSettled: () => void,
): Promise<void> => {
  const request = ++requestRef.current;
  const stale = () => request !== requestRef.current;
  try {
    await task(stale);
  } catch (requestError) {
    if (!stale()) {
      onError(errorReason(requestError) || 'Unknown error');
    }
  } finally {
    if (!stale()) {
      onSettled();
    }
  }
};
