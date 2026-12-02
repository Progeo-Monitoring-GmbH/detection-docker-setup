import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from 'react';
import type { useAuth } from '../../../hooks/CoreAuthProvider.tsx';
import axiosConfig from '../../axiosConfig';
import { useLatestRef } from '../../components/ui/useLatestRef';

/** One device of the job's result (progeo/helper/device_status_job.py). */
export type DeviceStatusRow = {
  /** DeviceSerializer of the device. */
  device: {
    id: number;
    raw_hash?: string | null;
    display_name?: string | null;
    type?: string | null;
    device_ip?: string | null;
  };
  /** The precise model ("smartex dm") - null if hardware names no known one. */
  model: string | null;
  location: {
    id: number;
    project_id: number | null;
    name: string | null;
  } | null;
  /** The address pinged (newest measurement, hotspot lease or device_ip). */
  ip: string | null;
  /** Answered a ping; null: not pinged within the job's time limit. */
  online: boolean | null;
  last_alarm: {
    triggered: boolean;
    evaluated_at: string | null;
    max_value: number | null;
    threshold: number | null;
  } | null;
};

type DeviceStatusProgress = {
  stage: 'reading' | 'pinging';
  databases: number;
  databases_read: number;
  devices: number;
  to_ping: number;
  pinged: number;
};

export type DeviceStatusJob = {
  job_id: string;
  status: 'queued' | 'running' | 'done' | 'failed';
  progress: DeviceStatusProgress | null;
  result: {
    devices: DeviceStatusRow[];
    databases: number;
    ping_limit_reached: boolean;
  } | null;
  error: string | null;
  /** Still queued long after it was started - no worker took it. */
  stale?: boolean;
};

export const DEVICE_STATUS_URL = '/v1/status/devices/detailed/';
export const POLL_MS = 2000;

const isFinished = (job: DeviceStatusJob | null) =>
  job?.status === 'done' || job?.status === 'failed';

/** Percent of the job's work: reading the databases, then pinging. */
export const progressPercent = (job: DeviceStatusJob | null) => {
  if (!job || job.status === 'queued') {
    return 0;
  }
  if (isFinished(job)) {
    return 100;
  }
  const progress = job.progress;
  if (!progress) {
    return 0;
  }
  const share = (done: number, total: number) =>
    total > 0 ? Math.min(1, done / total) : 1;
  // Reading is the first half, pinging the second.
  return progress.stage === 'reading'
    ? Math.round(50 * share(progress.databases_read, progress.databases))
    : Math.round(50 + 50 * share(progress.pinged, progress.to_ping));
};

type Latest = {
  current: {
    auth: ReturnType<typeof useAuth>;
    onError: (error: unknown) => void;
  };
};
type SetJob = Dispatch<SetStateAction<DeviceStatusJob | null>>;

/** The job as start() returns it - progress and result come with the polls. */
const startedJob = (
  id: string,
  status: DeviceStatusJob['status'] | undefined,
): DeviceStatusJob => ({
  job_id: id,
  status: status ?? 'queued',
  progress: null,
  result: null,
  error: null,
});

/** One poll of the job (jobIdRef: the newest job - answers for an older one are dropped). */
const pollJob = (
  jobId: string,
  latest: Latest,
  jobIdRef: RefObject<string | null>,
  setJob: SetJob,
) => {
  void axiosConfig.perform_get(
    latest.current.auth,
    `${DEVICE_STATUS_URL}${jobId}/`,
    (response) => {
      const next = response?.data?.job as DeviceStatusJob | undefined;
      if (next && jobIdRef.current === next.job_id) {
        setJob(next);
      }
    },
    (error: { response?: { status?: number } }) => {
      // The job is gone (expired): stop. Anything else (a network
      // blip, a restarting server): the next poll tries again.
      if (error?.response?.status !== 404 || jobIdRef.current !== jobId) {
        return;
      }
      setJob((current) =>
        current && current.job_id === jobId
          ? {
              ...current,
              status: 'failed',
              error: current.error ?? 'Job not found',
            }
          : current,
      );
      latest.current.onError(error);
    },
  );
};

/**
 * Status of every device of every database, as a background job: start()
 * queues it (or finds the user's running one), then the job is polled every
 * POLL_MS until it is done or failed.
 */
const useDeviceStatusJob = (
  auth: ReturnType<typeof useAuth>,
  onError: (error: unknown) => void,
) => {
  const [job, setJob] = useState<DeviceStatusJob | null>(null);
  const [starting, setStarting] = useState(false);
  const latest = useLatestRef({ auth, onError });
  // Answers for an older job are dropped.
  const jobIdRef = useRef<string | null>(null);

  const start = useCallback(() => {
    setStarting(true);
    return axiosConfig.perform_post(
      latest.current.auth,
      DEVICE_STATUS_URL,
      {},
      (response) => {
        const id = String(response?.data?.job_id ?? '');
        setStarting(false);
        if (!id) {
          return;
        }
        jobIdRef.current = id;
        setJob(startedJob(id, response?.data?.status));
      },
      (error) => {
        setStarting(false);
        latest.current.onError(error);
      },
    );
  }, [latest]);

  const jobId = job?.job_id ?? null;
  const finished = isFinished(job);

  useEffect(() => {
    if (!jobId || finished) {
      return undefined;
    }
    const timer = setInterval(
      () => pollJob(jobId, latest, jobIdRef, setJob),
      POLL_MS,
    );
    return () => clearInterval(timer);
  }, [jobId, finished, latest]);

  const running = Boolean(job) && !finished;
  return { job, start, starting, running, percent: progressPercent(job) };
};

export default useDeviceStatusJob;
