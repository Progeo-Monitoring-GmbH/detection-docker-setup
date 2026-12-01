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

/**
 * The read Klemmlisten of LageplanKlemmliste and applying them
 * (klemmliste/apply): the preview against the measure points - again for
 * every other list, device, unit device or strategy - and writing it.
 */
export const useKlemmlisteApply = (auth: Auth, locationId: number, onNamesApplied: () => void) => {
  const { enqueueSnackbar } = useSnackbar();
  // The finished Klemmliste jobs (upload or Airtable) - applied together, one measuring unit each.
  const [jobs, setJobs] = useState<KlemmlisteJob[]>([]);
  // The jobs as the latest handler saw them: jobs finish one after another, between renders.
  const jobsRef = useRef<KlemmlisteJob[]>([]);
  // Only the newest preview request is shown - an older answer arriving late is dropped.
  const previewRequest = useRef(0);
  const [deviceId, setDeviceId] = useState<number | ''>('');
  // Measuring units: the device picked per unit (none: the backend's order - first sensor numbers).
  const [unitDevices, setUnitDevices] = useState<UnitDevices | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  // null: not chosen yet - the backend's suggestion is taken with the first preview.
  const [strategy, setStrategy] = useState<Strategy | null>(null);
  // Bumped when a mapping was written: the mapping panel reads again.
  const [mappingRevision, setMappingRevision] = useState(0);
  const [previewing, setPreviewing] = useState(false);
  const [applying, setApplying] = useState(false);

  /** klemmliste/apply of the jobs `jobIds` - dry_run: only the preview. */
  const post = (
    jobIds: string[],
    device: number | '',
    units: UnitDevices | null,
    dryRun: boolean,
    onDone: (result: Preview) => void,
    onFail: (error: unknown) => void,
    chosen: Strategy | null = strategy,
  ) => {
    void axiosConfig.perform_post(
      auth,
      `${STATUS_URL}/klemmliste/apply/`,
      {
        location_id: locationId,
        job_ids: jobIds,
        device_id: device === '' ? null : device,
        ...(units ? { unit_devices: units } : {}),
        strategy: chosen ?? 'points',
        dry_run: dryRun,
      },
      (response) => onDone(response?.data?.result as Preview),
      onFail,
    );
  };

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
    post(jobIds, device, units, true, onPreview, onFail, chosen);
  };

  const jobIds = () => jobsRef.current.map((job) => job.id);

  /** Another set of lists: their units go to the devices in order again, the strategy is suggested again. */
  const changeJobs = (next: KlemmlisteJob[]) => {
    jobsRef.current = next;
    setJobs(next);
    setUnitDevices(null);
    setStrategy(null);
    loadPreview(
      next.map((job) => job.id),
      deviceId,
      null,
      null,
    );
  };

  const pickStrategy = (next: Strategy) => {
    setStrategy(next);
    loadPreview(jobIds(), deviceId, unitDevices, next);
  };

  const jobFinished = (finished: CadImportJob | undefined, result: unknown) => {
    const data = (result ?? {}) as { rows?: KlemmlisteRow[]; warnings?: string[] };
    if (!finished || finished.status !== 'done' || !Array.isArray(data.rows)) {
      return;
    }
    changeJobs(
      withJob(jobsRef.current, {
        id: finished.job_id,
        name: finished.source_name ?? 'Klemmliste',
        rows: data.rows,
        warnings: Array.isArray(data.warnings) ? data.warnings : [],
      }),
    );
  };

  /** A list taken out again - the others stay. */
  const removeJob = (id: string) => {
    changeJobs(jobsRef.current.filter((job) => job.id !== id));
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

  const apply = () => {
    if (!jobs.length) {
      return;
    }
    setApplying(true);
    post(jobIds(), deviceId, unitDevices, false, onApplied, (error) => {
      setApplying(false);
      showRequestError(enqueueSnackbar, 'The names could not be written', error);
    });
  };

  const lines = useMemo(() => (preview ? previewLines(preview) : []), [preview]);

  return {
    jobs,
    deviceId,
    preview,
    lines,
    strategy,
    mappingRevision,
    previewing,
    applying,
    // Several lists are one measuring unit each - their device is picked per list, not for all.
    hasUnits: jobs.length > 1 || jobs.some((job) => job.rows.some((row) => row.unit)),
    sensorCount: jobs.reduce((sum, job) => sum + job.rows.length, 0),
    jobFinished,
    removeJob,
    pickStrategy,
    pickDevice,
    pickUnitDevice,
    apply,
  };
};

export type KlemmlisteApplyState = ReturnType<typeof useKlemmlisteApply>;
