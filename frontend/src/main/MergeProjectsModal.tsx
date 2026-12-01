import { useState, type ReactNode } from 'react';
import { Form, Modal, ProgressBar, Spinner } from 'react-bootstrap';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import LabeledInput from '../components/ui/kit/LabeledInput';
import { repeatedTestId } from '../testIds';
import {
  mergeMainDefault,
  selectedLocationLabel,
  type SelectedLocation,
} from './locationSelection';
import {
  useMergeJob,
  useProjectNr,
  type MergeJob,
  type StartedMerge,
} from './useMergeJob';
import './LocationSelection.css';

/** The main project picked: one of the selected locations, or a new project number. */
type MainChoice = number | 'new';

/** How far the job is (0-100): the parts done, the current part's devices. */
export const mergeProgress = (job: MergeJob | null) => {
  if (!job || job.status === 'queued') {
    return 0;
  }
  if (job.status !== 'running') {
    return 100;
  }
  const progress = job.progress ?? {};
  const parts = Math.max(progress.parts ?? 1, 1);
  const devices = Math.max(progress.devices ?? 1, 1);
  const inPart =
    progress.step === 'plans' ? 1 : (progress.device_index ?? 0) / devices;
  return Math.round((((progress.part_index ?? 0) + inPart) / parts) * 100);
};

/** The new main project: its number (with whether it is free) and name. */
const NewProjectFields = ({
  nr,
  onNr,
  name,
  onName,
  checking,
  known,
}: {
  nr: string;
  onNr: (nr: string) => void;
  name: string;
  onName: (name: string) => void;
  checking: boolean;
  /** Free (true), used (false) or not known (null). */
  known: boolean | null;
}) => {
  const { t } = useTranslation();
  let state: ReactNode = null;
  if (checking) {
    state = <Spinner animation="border" size="sm" />;
  } else if (known !== null) {
    state = (
      <span
        className={known ? 'location-selection-ok' : 'location-selection-error'}
      >
        {t(known ? 'anlegen_nr_free' : 'selection_merge_nr_used')}
      </span>
    );
  }
  return (
    <>
      <div className="location-selection-names">
        <LabeledInput
          label={t('selection_merge_nr')}
          value={nr}
          onChange={(value) => onNr(value.replace(/\D/g, ''))}
          testId="merge-projects-nr"
        />
        <LabeledInput
          label={t('selection_merge_name')}
          value={name}
          onChange={onName}
          testId="merge-projects-name"
        />
      </div>
      <div className="location-selection-nr" data-testid="merge-projects-nr-state">
        {state}
      </div>
    </>
  );
};

/** What the running merge does right now. */
const progressText = (t: TFunction, job: MergeJob | null) => {
  const progress = job?.progress;
  if (job?.status !== 'running' || progress?.step !== 'device') {
    return t('selection_merge_running');
  }
  return t('selection_merge_moving_device', {
    device: progress.device ?? '',
    index: (progress.device_index ?? 0) + 1,
    count: progress.devices ?? 0,
    part: (progress.part_index ?? 0) + 1,
    parts: progress.parts ?? 0,
  });
};

/**
 * The started merge: its progress - or that no worker took it (start it
 * again), that it failed or stayed incomplete.
 */
const MergeJobState = ({
  job,
  stale,
  saving,
  onRetry,
}: {
  job: StartedMerge;
  stale: boolean;
  saving: boolean;
  onRetry: () => void;
}) => {
  const { t } = useTranslation();
  if (stale) {
    return (
      <>
        <span className="location-selection-error" data-testid="merge-projects-stale">
          {t('selection_merge_stale')}
        </span>
        <button
          type="button"
          className="location-selection-confirm"
          onClick={onRetry}
          disabled={saving}
          data-testid="merge-projects-retry"
        >
          {t('selection_merge_retry')}
        </button>
      </>
    );
  }
  if (job.state?.status === 'failed') {
    return (
      <span className="location-selection-error" data-testid="merge-projects-failed">
        {t('selection_merge_job_failed', { reason: job.state.error ?? '' })}
      </span>
    );
  }
  if (job.state?.status === 'incomplete') {
    return (
      <span className="location-selection-error" data-testid="merge-projects-incomplete">
        {t('selection_merge_incomplete')}
      </span>
    );
  }
  return (
    <>
      <span>{progressText(t, job.state)}</span>
      <ProgressBar now={mergeProgress(job.state)} />
      <span className="location-selection-hint">
        {t('selection_merge_background')}
      </span>
    </>
  );
};

/** The main project: one of the selected locations' projects or a new one. */
const MainChoices = ({
  locations,
  main,
  onMain,
  disabled,
}: {
  locations: SelectedLocation[];
  main: MainChoice;
  onMain: (main: MainChoice) => void;
  disabled: boolean;
}) => {
  const { t } = useTranslation();
  return (
    <fieldset
      className="location-selection-mains"
      disabled={disabled}
      data-testid="merge-projects-main"
    >
      <legend className="location-selection-targets">
        {t('selection_merge_main')}
      </legend>
      {locations.map((location) => (
        <Form.Check
          key={location.id}
          type="radio"
          name="merge-main"
          id={`merge-main-${location.id}`}
          checked={main === location.id}
          onChange={() => onMain(location.id)}
          label={<strong>{selectedLocationLabel(location)}</strong>}
          {...repeatedTestId('merge-projects-main-option', location.id)}
        />
      ))}
      <Form.Check
        type="radio"
        name="merge-main"
        id="merge-main-new"
        checked={main === 'new'}
        onChange={() => onMain('new')}
        label={t('selection_merge_main_new')}
        data-testid="merge-projects-main-new"
      />
    </fieldset>
  );
};

/**
 * What the merge is started with: into the picked main project or a new
 * one - or again (`retryInto`: the main project of a merge no worker took,
 * a new one exists now).
 */
const mergePayload = (
  ids: number[],
  choice: { main: MainChoice; nr: string; name: string },
  retryInto?: number,
) => {
  if (retryInto != null) {
    return { ids: ids.includes(retryInto) ? ids : [...ids, retryInto], main: retryInto };
  }
  return {
    ids,
    ...(choice.main === 'new'
      ? { project_id: Number(choice.nr), name: choice.name.trim() }
      : { main: choice.main }),
  };
};

/** Cancel (close, once started), "Merge" and the spinner while the job runs. */
const MergeFooter = ({
  started,
  running,
  ready,
  saving,
  count,
  onHide,
  onConfirm,
}: {
  started: boolean;
  running: boolean;
  ready: boolean;
  saving: boolean;
  count: number;
  onHide: () => void;
  onConfirm: () => void;
}) => {
  const { t } = useTranslation();
  return (
    <Modal.Footer>
      <button
        type="button"
        className="location-selection-cancel"
        onClick={onHide}
      >
        {t(started ? 'selection_merge_close' : 'rechte_cancel')}
      </button>
      {!started && (
        <button
          type="button"
          className="location-selection-confirm"
          onClick={onConfirm}
          disabled={!ready || saving}
          data-testid="merge-projects-confirm"
        >
          {saving && <Spinner animation="border" size="sm" />}
          {t('selection_merge_confirm', { count })}
        </button>
      )}
      {running && <Spinner animation="border" size="sm" />}
    </Modal.Footer>
  );
};

/**
 * "Merge projects" of the location overview (backend helper/location_merge.py):
 * the devices of the selected projects move - with their measurements and
 * alarms - into a main project, one of them or a new one; plans, measure
 * points and users go along, the sensor numbers behind the main project's.
 * The other projects are hidden afterwards. Moving runs as a background job:
 * the dialog follows it and may be closed meanwhile.
 */
const MergeProjectsModal = ({
  locations,
  onHide,
  onDone,
}: {
  locations: SelectedLocation[];
  onHide: () => void;
  /** The main project's location id. */
  onDone: (mainId: number) => void;
}) => {
  const { t } = useTranslation();
  const [main, setMain] = useState<MainChoice>(() => mergeMainDefault(locations));
  const [name, setName] = useState(locations[0]?.name ?? '');
  const isNew = main === 'new';
  const projectNr = useProjectNr(isNew);
  const { nr } = projectNr;
  const { job, saving, start, stale, running } = useMergeJob(onDone);
  const ready = isNew ? projectNr.free && !projectNr.checking : true;

  /** Start the merge - again (`retryInto`: the main project of a merge no worker took, a new one exists now). */
  const submit = (retryInto?: number) =>
    start(
      mergePayload(
        locations.map((location) => location.id),
        { main, nr, name },
        retryInto,
      ),
    );

  return (
    <Modal show onHide={onHide} centered data-testid="merge-projects-modal">
      <Modal.Header closeButton>
        <Modal.Title className="location-selection-title">
          {t('selection_merge_title')}
        </Modal.Title>
      </Modal.Header>
      <Modal.Body className="location-selection-body">
        <div className="location-selection-hint">
          {t('selection_merge_intro')}
        </div>
        <MainChoices
          locations={locations}
          main={main}
          onMain={setMain}
          disabled={Boolean(job) || saving}
        />
        {isNew && (
          <NewProjectFields
            nr={nr}
            onNr={projectNr.setNr}
            name={name}
            onName={setName}
            checking={projectNr.checking}
            known={projectNr.known}
          />
        )}
        <div className="location-selection-hint">
          {t(isNew ? 'selection_merge_main_hint_new' : 'selection_merge_main_hint')}
        </div>
        {job && (
          <div className="location-selection-job" data-testid="merge-projects-job">
            <MergeJobState
              job={job}
              stale={stale}
              saving={saving}
              onRetry={() => submit(job.mainId)}
            />
          </div>
        )}
      </Modal.Body>
      <MergeFooter
        started={Boolean(job)}
        running={running}
        ready={ready}
        saving={saving}
        count={locations.length}
        onHide={onHide}
        onConfirm={() => submit()}
      />
    </Modal>
  );
};

export default MergeProjectsModal;
