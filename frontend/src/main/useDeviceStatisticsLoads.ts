import {
  useCallback,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from 'react';

import { runChunkedBuild, runLatestRequest, useQueryGet } from './chunkedBuild';
import {
  addChunkProgress,
  EMPTY_TOTALS,
  normalizeSection,
  type BuildProgress,
  type DeviceStatisticsSection,
  type StatisticsRequestSection,
} from './deviceStatisticsData';

/* The requests behind useStatisticsSections (useDeviceStatistics.ts): the
 * overview snapshot, built chunk by chunk, and one tab's lists. */

export const STATISTICS_URL = '/v1/status/device_statistics/';
// Chunk requests at a time - each already queries its databases in parallel.
const CHUNK_CONCURRENCY = 2;

export type StatisticsSections = Partial<
  Record<StatisticsRequestSection, DeviceStatisticsSection>
>;
type SetSections = Dispatch<SetStateAction<StatisticsSections>>;
type QueryGet = ReturnType<typeof useQueryGet>;

type RunSteps = {
  /** Right after the request started (not when it was skipped). */
  before?: () => void;
  /** When it settled. */
  after?: () => void;
};

/**
 * One statistics request at a time (staff only), and only the latest may
 * set the data (runLatestRequest) - with the page's loading and error.
 */
export const useExclusiveRequest = (isStaff: boolean) => {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const requestRef = useRef(0);
  const inFlight = useRef(false);

  const run = useCallback(
    async (
      task: (stale: () => boolean) => Promise<void>,
      steps: RunSteps = {},
    ) => {
      if (!isStaff || inFlight.current) {
        return;
      }
      inFlight.current = true;
      setLoading(true);
      setError(null);
      steps.before?.();
      await runLatestRequest(requestRef, task, setError, () => {
        inFlight.current = false;
        setLoading(false);
        steps.after?.();
      });
    },
    [isStaff],
  );

  return { loading, error, inFlight, run };
};

type ExclusiveRun = ReturnType<typeof useExclusiveRequest>['run'];

const startedProgress = (chunks: number, databases: number): BuildProgress => ({
  chunks,
  chunksDone: 0,
  databases,
  databasesDone: 0,
  totals: EMPTY_TOTALS,
  byType: [],
});

/**
 * The overview: from the server's cached snapshot, else built chunk by
 * chunk (a few project databases per request) - the KPI tiles and the
 * charts fill up with every chunk, the lists follow when all are scanned.
 */
export const useSnapshotLoad = (
  get: QueryGet,
  run: ExclusiveRun,
  setSections: SetSections,
) => {
  // The running chunked build (null otherwise): progress and counts so far.
  const [progress, setProgress] = useState<BuildProgress | null>(null);

  const loadSnapshot = useCallback(
    async (refresh = false) => {
      const showOverview = (data: Record<string, unknown>) =>
        setSections({ overview: normalizeSection(data) });
      await run(
        (stale) =>
          runChunkedBuild(get, refresh, CHUNK_CONCURRENCY, stale, {
            onCached: showOverview,
            onStart: (chunks, databases) =>
              setProgress(startedProgress(chunks, databases)),
            onChunk: (chunk) =>
              setProgress(
                (current) => current && addChunkProgress(current, chunk),
              ),
            onFinish: showOverview,
          }),
        { before: () => setProgress(null), after: () => setProgress(null) },
      );
    },
    [get, run, setSections],
  );

  return { progress, loadSnapshot };
};

/** One tab's lists - from the cached snapshot; expired: build it again. */
export const useSectionLoad = (
  get: QueryGet,
  run: ExclusiveRun,
  setSections: SetSections,
  loadSnapshot: (refresh?: boolean) => Promise<void>,
) =>
  useCallback(
    async (key: StatisticsRequestSection) => {
      let expired = false;
      await run(async (stale) => {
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
      });
      if (expired) {
        // The snapshot expired on the server: rebuild it (with progress);
        // the tab effect then asks for this section again.
        setSections({});
        void loadSnapshot(false);
      }
    },
    [get, run, setSections, loadSnapshot],
  );
