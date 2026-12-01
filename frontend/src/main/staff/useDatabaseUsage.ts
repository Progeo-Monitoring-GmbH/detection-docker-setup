import { useCallback, useEffect, useRef, useState } from 'react';

import { runChunkedBuild, runLatestRequest, useQueryGet } from '../chunkedBuild';
import { usageOf, type BuildProgress, type DatabaseRow, type Usage } from './databaseUsage';

const USAGE_URL = '/v1/database-usage/';
// Chunk requests at a time - each asks its databases in parallel on the server.
const CHUNK_CONCURRENCY = 2;

/**
 * GET /v1/database-usage/: the cached result, else a chunked build whose
 * rows are shown as they come. `refresh` builds it anew.
 */
export const useDatabaseUsage = () => {
  const [usage, setUsage] = useState<Usage | null>(null);
  // The databases so far - all of them once the build is done.
  const [rows, setRows] = useState<DatabaseRow[]>([]);
  const [progress, setProgress] = useState<BuildProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const requestRef = useRef(0);
  const inFlight = useRef(false);
  const get = useQueryGet(USAGE_URL);

  /**
   * The cached result, else a chunked build: every chunk's rows are shown
   * as they come; finish merges and caches them on the server. Loading,
   * the error and the rows are reset by the caller (Refresh) - not here,
   * the first call comes from an effect.
   */
  const load = useCallback(
    async (refresh: boolean) => {
      if (inFlight.current) {
        return;
      }
      inFlight.current = true;
      const showRows = (data: Record<string, unknown>) =>
        setRows((data.databases ?? []) as DatabaseRow[]);
      await runLatestRequest(
        requestRef,
        (stale) =>
          runChunkedBuild(get, refresh, CHUNK_CONCURRENCY, stale, {
            onPlan: (plan) => setUsage(usageOf(plan)),
            onCached: showRows,
            onStart: (chunks, databases) => {
              setRows([]);
              setProgress({ chunks, chunksDone: 0, databases, databasesDone: 0 });
            },
            onChunk: (chunk) => {
              const chunkRows = (chunk.rows ?? []) as DatabaseRow[];
              setRows((current) => [...current, ...chunkRows]);
              setProgress(
                (current) =>
                  current && {
                    ...current,
                    chunksDone: current.chunksDone + 1,
                    databasesDone: current.databasesDone + chunkRows.length,
                  },
              );
            },
            onFinish: (result) => {
              setUsage(usageOf(result));
              showRows(result);
            },
          }),
        setError,
        () => {
          inFlight.current = false;
          setLoading(false);
          setProgress(null);
        },
      );
    },
    [get],
  );
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- false positive: load() sets state only after its first await (data fetch on mount)
    void load(false);
  }, [load]);

  const refresh = () => {
    if (inFlight.current) {
      return;
    }
    setLoading(true);
    setError(null);
    void load(true);
  };

  return { usage, rows, progress, error, loading, refresh };
};
