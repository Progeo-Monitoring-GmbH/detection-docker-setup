import { useMemo, useRef, useState } from 'react';
import { useSnackbar } from 'notistack';
import type { useAuth } from '../../hooks/CoreAuthProvider.tsx';
import axiosConfig from '../axiosConfig';
import type { CadImportJob } from '../components/form/useCadImportJob';
import { showRequestError, showSuccessBar } from '../components/ui/Snackbar.jsx';
import {
  appliedMessage,
  appliedPreview,
  type KlemmlisteJob,
  type KlemmlisteRow,
  type Preview,
  previewLines,
  STATUS_URL,
  type Strategy,
  type UnitDevices,
  withJob,
} from './klemmlisteModel';

type Auth = ReturnType<typeof useAuth>;

/** One klemmliste/apply request - dry_run: only the preview. */
type ApplyRequest = {
  jobIds: string[];
  device: number | '';
  units: UnitDevices | null;
  strategy: Strategy | null;
  dryRun: boolean;
};

/** klemmliste/apply of the location's jobs `request.jobIds`. */
const postApply = (
  auth: Auth,
  locationId: number,
  request: ApplyRequest,
  onDone: (result: Preview) => void,
  onFail: (error: unknown) => void,
) => {
  const { jobIds, device, units, strategy, dryRun } = request;
  void axiosConfig.perform_post(
    auth,
    `${STATUS_URL}/klemmliste/apply/`,
    {
      location_id: locationId,
      job_ids: jobIds,
      device_id: device === '' ? null : device,
      ...(units ? { unit_devices: units } : {}),
      strategy: strategy ?? 'points',
      dry_run: dryRun,
    },
    (response) => onDone(response?.data?.result as Preview),
    onFail,
  );
};

/** The list of a finished Klemmliste job - null while it is not done or has no rows. */
const finishedJob = (finished: CadImportJob | undefined, result: unknown): KlemmlisteJob | null => {
  const data = (result ?? {}) as { rows?: KlemmlisteRow[]; warnings?: string[] };
  if (!finished || finished.status !== 'done' || !Array.isArray(data.rows)) {
    return null;
  }
  return {
    id: finished.job_id,
    name: finished.source_name ?? 'Klemmliste',
    rows: data.rows,
    warnings: Array.isArray(data.warnings) ? data.warnings : [],
  };
};

/** The preview of applying (dry run) and the strategy it was asked with. */
const useKlemmlistePreview = (auth: Auth, locationId: number) => {
  const { enqueueSnackbar } = useSnackbar();
  // Only the newest preview request is shown - an older answer arriving late is dropped.
  const previewRequest = useRef(0);
  const [preview, setPreview] = useState<Preview | null>(null);
  // null: not chosen yet - the backend's suggestion is taken with the first preview.
  const [strategy, setStrategy] = useState<Strategy | null>(null);
  const [previewing, setPreviewing] = useState(false);

  /** What applying would change - after reading a list and when another device is picked. */
  const loadPreview = (
    jobIds: string[],
    device: number | '',
    units: UnitDevices | null,
    chosen: Strategy | null = strategy,
  ) => {
    const request = ++previewRequest.current;
    if (!jobIds.length) {
      setPreview(null);
      setPreviewing(false);
      return;
    }
    setPreviewing(true);
    setPreview(null);
    const onPreview = (result: Preview) => {
      if (request !== previewRequest.current) {
        return;
      }
      // Nothing chosen yet: the suggestion - asked again when it is the other one.
      if (chosen === null && result.suggested_strategy && result.suggested_strategy !== 'points') {
        setStrategy(result.suggested_strategy);
        loadPreview(jobIds, device, units, result.suggested_strategy);
        return;
      }
      if (chosen === null) {
        setStrategy('points');
      }
      setPreview(result);
      setPreviewing(false);
    };
    const onFail = (error: unknown) => {
      if (request !== previewRequest.current) {
        return;
      }
      setPreviewing(false);
      showRequestError(enqueueSnackbar, 'The Klemmliste could not be compared with the measure points', error);
    };
    postApply(auth, locationId, { jobIds, device, units, strategy: chosen, dryRun: true }, onPreview, onFail);
  };

  const lines = useMemo(() => (preview ? previewLines(preview) : []), [preview]);

  return { preview, lines, setPreview, strategy, setStrategy, previewing, loadPreview };
};

/** Writing the names (klemmliste/apply without dry run). */
const useApplyNames = (
  auth: Auth,
  locationId: number,
  onNamesApplied: () => void,
  setPreview: (preview: Preview) => void,
) => {
  const { enqueueSnackbar } = useSnackbar();
  // Bumped when a mapping was written: the mapping panel reads again.
  const [mappingRevision, setMappingRevision] = useState(0);
  const [applying, setApplying] = useState(false);

  const onApplied = (result: Preview) => {
    setApplying(false);
    // Applied: what it moved, mapped and named is now as the list says.
    setPreview(appliedPreview(result));
    showSuccessBar(enqueueSnackbar, appliedMessage(result));
    if (result.strategy === 'map') {
      setMappingRevision((revision) => revision + 1);
    }
    onNamesApplied();
  };

  const applyNames = (request: Omit<ApplyRequest, 'dryRun'>) => {
    setApplying(true);
    postApply(auth, locationId, { ...request, dryRun: false }, onApplied, (error) => {
      setApplying(false);
      showRequestError(enqueueSnackbar, 'The names could not be written', error);
    });
  };

  return { mappingRevision, applying, applyNames };
};

/** The read Klemmlisten; `onChange` gets every new set of lists. */
const useKlemmlisteJobs = (onChange: (next: KlemmlisteJob[]) => void) => {
  // The finished Klemmliste jobs (upload or Airtable) - applied together, one measuring unit each.
  const [jobs, setJobs] = useState<KlemmlisteJob[]>([]);
  // The jobs as the latest handler saw them: jobs finish one after another, between renders.
  const jobsRef = useRef<KlemmlisteJob[]>([]);

  const changeJobs = (next: KlemmlisteJob[]) => {
    jobsRef.current = next;
    setJobs(next);
    onChange(next);
  };

  const jobFinished = (finished: CadImportJob | undefined, result: unknown) => {
    const job = finishedJob(finished, result);
    if (job) {
      changeJobs(withJob(jobsRef.current, job));
    }
  };

  /** A list taken out again - the others stay. */
  const removeJob = (id: string) => {
    changeJobs(jobsRef.current.filter((job) => job.id !== id));
  };

  return {
    jobs,
    jobIds: () => jobsRef.current.map((job) => job.id),
    jobFinished,
    removeJob,
    // Several lists are one measuring unit each - their device is picked per list, not for all.
    hasUnits: jobs.length > 1 || jobs.some((job) => job.rows.some((row) => row.unit)),
    sensorCount: jobs.reduce((sum, job) => sum + job.rows.length, 0),
  };
};

/**
 * The read Klemmlisten of LageplanKlemmliste and applying them
 * (klemmliste/apply): the preview against the measure points - again for
 * every other list, device, unit device or strategy - and writing it.
 */
export const useKlemmlisteApply = (auth: Auth, locationId: number, onNamesApplied: () => void) => {
  const [deviceId, setDeviceId] = useState<number | ''>('');
  // Measuring units: the device picked per unit (none: the backend's order - first sensor numbers).
  const [unitDevices, setUnitDevices] = useState<UnitDevices | null>(null);
  const previewState = useKlemmlistePreview(auth, locationId);
  const { preview, setPreview, strategy, setStrategy, loadPreview } = previewState;
  const { mappingRevision, applying, applyNames } = useApplyNames(auth, locationId, onNamesApplied, setPreview);

  /** Another set of lists: their units go to the devices in order again, the strategy is suggested again. */
  const { jobIds, ...jobState } = useKlemmlisteJobs((next) => {
    setUnitDevices(null);
    setStrategy(null);
    loadPreview(
      next.map((job) => job.id),
      deviceId,
      null,
      null,
    );
  });

  const pickStrategy = (next: Strategy) => {
    setStrategy(next);
    loadPreview(jobIds(), deviceId, unitDevices, next);
  };

  const pickDevice = (device: number | '') => {
    setDeviceId(device);
    loadPreview(jobIds(), device, unitDevices);
  };

  /** Another device for a measuring unit (with several lists: a list) - the others keep theirs. */
  const pickUnitDevice = (unit: string, device: number | null) => {
    const current = Object.fromEntries((preview?.units ?? []).map((entry) => [entry.unit, entry.device_id]));
    const next = { ...current, ...unitDevices, [unit]: device };
    setUnitDevices(next);
    loadPreview(jobIds(), deviceId, next);
  };

  const apply = () => {
    if (jobState.jobs.length) {
      applyNames({ jobIds: jobIds(), device: deviceId, units: unitDevices, strategy });
    }
  };

  return {
    ...jobState,
    deviceId,
    preview,
    lines: previewState.lines,
    strategy,
    mappingRevision,
    previewing: previewState.previewing,
    applying,
    pickStrategy,
    pickDevice,
    pickUnitDevice,
    apply,
  };
};

export type KlemmlisteApplyState = ReturnType<typeof useKlemmlisteApply>;
