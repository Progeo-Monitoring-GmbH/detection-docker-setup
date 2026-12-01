import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSnackbar } from 'notistack';
import { useAuth } from '../../hooks/CoreAuthProvider';
import axiosConfig from '../axiosConfig';
import {
  showRequestError,
  showSuccessBar,
} from '../components/ui/Snackbar.jsx';

/* The project number check and the background job of "Merge projects" (MergeProjectsModal.tsx). */

/** Answer of GET /v1/location-selection/project-id/ - never names who uses a number. */
type ProjectIdCheck = {
  nr: number | null;
  free: boolean | null;
  suggestion: number;
};

/** GET /v1/location-selection/merge-job/ (helper/location_merge.py run_job). */
export type MergeJob = {
  status: 'queued' | 'running' | 'done' | 'incomplete' | 'failed';
  main: number;
  project_id: number | null;
  parts: number[];
  progress?: {
    step?: string;
    part_index?: number;
    parts?: number;
    device?: string;
    device_index?: number;
    devices?: number;
  };
  error?: string;
  /** Still queued long after it was started: no background worker took it. */
  stale?: boolean;
};

/** A started merge: its job id, the main project's location id and the job's last state. */
export type StartedMerge = { id: string; mainId: number; state: MergeJob | null };

const POLL_MS = 2000;

/** The job still runs (or waits for a worker). */
const isActive = (status: MergeJob['status'] | undefined) =>
  status === 'queued' || status === 'running';

/**
 * The new main project's number: the next free one as the proposal, and
 * whether the typed one is free (asked a moment after the last keystroke).
 */
export const useProjectNr = (isNew: boolean) => {
  const auth = useAuth();
  const [nr, setNr] = useState('');
  const [check, setCheck] = useState<ProjectIdCheck | null>(null);
  // The answer is for another number (still typing / asking): not known yet.
  const wellFormed = /^\d+$/.test(nr);
  const checking = isNew && wellFormed && check?.nr !== Number(nr);

  // The next free number as the proposal - once, when a new project is picked.
  useEffect(() => {
    if (!isNew) {
      return;
    }
    void axiosConfig.perform_get(
      auth,
      '/v1/location-selection/project-id/',
      (response) => {
        const suggestion = (response?.data as ProjectIdCheck | undefined)
          ?.suggestion;
        if (suggestion != null) {
          setNr((current) => current || String(suggestion));
        }
      },
    );
  }, [auth, isNew]);

  // Is the typed number free? Asked a moment after the last keystroke.
  useEffect(() => {
    if (!isNew || !wellFormed) {
      return undefined;
    }
    const timer = window.setTimeout(() => {
      void axiosConfig.perform_get(
        auth,
        `/v1/location-selection/project-id/?nr=${nr}`,
        (response) => setCheck(response?.data as ProjectIdCheck),
        () => setCheck({ nr: Number(nr), free: null, suggestion: 0 }),
      );
    }, 350);
    return () => window.clearTimeout(timer);
  }, [auth, isNew, nr, wellFormed]);

  // Known for this very number: free, or used (null: not known).
  const known = check?.nr === Number(nr) ? check.free : null;
  return { nr, setNr, checking, known, free: known === true };
};

/**
 * Starting the merge and following its job: asked again every POLL_MS until
 * it ends; `onDone` once it is done.
 */
export const useMergeJob = (onDone: (mainId: number) => void) => {
  const auth = useAuth();
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();
  const [saving, setSaving] = useState(false);
  const [job, setJob] = useState<StartedMerge | null>(null);

  // The running merge: asked again every POLL_MS until it ends.
  const jobId = job?.id;
  const jobStatus = job?.state?.status;
  useEffect(() => {
    if (!jobId || job?.state?.stale || (jobStatus && !isActive(jobStatus))) {
      return undefined;
    }
    const timer = window.setTimeout(() => {
      void axiosConfig.perform_get(
        auth,
        `/v1/location-selection/merge-job/?id=${jobId}`,
        (response) => {
          const state = (response?.data?.job ?? null) as MergeJob | null;
          setJob((current) => (current && current.id === jobId ? { ...current, state } : current));
        },
      );
    }, job?.state ? POLL_MS : 0);
    return () => window.clearTimeout(timer);
  }, [auth, job?.state, jobId, jobStatus]);

  // The end of the merge: told once.
  const told = useRef(false);
  useEffect(() => {
    if (!job || !jobStatus || isActive(jobStatus) || told.current) {
      return;
    }
    told.current = true;
    if (jobStatus === 'done') {
      showSuccessBar(
        enqueueSnackbar,
        t('selection_merge_done', { nr: job.state?.project_id ?? '' }),
      );
      onDone(job.mainId);
    }
    // 'incomplete' and 'failed' stay in the dialog (merge_state).
  }, [enqueueSnackbar, job, jobStatus, onDone, t]);

  /** Starts the merge (POST /v1/location-selection/merge/) with `payload`. */
  const start = (payload: Record<string, unknown>) => {
    setSaving(true);
    told.current = false;
    void axiosConfig.perform_post(
      auth,
      '/v1/location-selection/merge/',
      payload,
      (response) => {
        setSaving(false);
        setJob({
          id: String(response?.data?.job_id),
          mainId: Number(response?.data?.location),
          state: null,
        });
      },
      (error) => {
        setSaving(false);
        showRequestError(enqueueSnackbar, t('selection_merge_failed'), error);
      },
    );
  };

  const stale = Boolean(job?.state?.stale);
  return {
    job,
    saving,
    start,
    stale,
    running: Boolean(job) && !stale && (!jobStatus || isActive(jobStatus)),
  };
};
