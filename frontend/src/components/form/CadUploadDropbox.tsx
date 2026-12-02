import { ProgressBar } from 'react-bootstrap';
import { useSnackbar } from 'notistack';
import { type ComponentProps, useEffect, useRef, useState } from 'react';
import { showErrorBar, showSuccessBar } from '../ui/Snackbar.jsx';
import RedDropbox from './RedDropbox.tsx';
import useCadImportJob, { type CadImportJob } from './useCadImportJob.ts';
import { repeatedTestId } from '../../testIds';
import './CadUploadDropbox.css';

type Props = ComponentProps<typeof RedDropbox>;

const STATUS_TEXT: Record<CadImportJob['status'], string> = {
  queued: 'Waiting for a worker…',
  running: 'Reading the file…',
  done: 'Import finished',
  failed: 'Import failed',
};

type FollowedJob = { id: string; name?: string };

/** The job's log - folded to one line when several jobs are shown (`compact`). */
const CadJobLog = ({
  lines,
  compact,
  jobId,
  testId,
}: {
  lines: string[];
  compact: boolean;
  jobId: string;
  testId: string;
}) => {
  const logRef = useRef<HTMLPreElement | null>(null);
  // Keep the newest line in view.
  useEffect(() => {
    if (logRef.current) {
      logRef.current.scrollTop = logRef.current.scrollHeight;
    }
  }, [lines.length]);
  const log = (
    <pre ref={logRef} className="cad-job-log" {...repeatedTestId(`${testId}-log`, jobId)}>
      {lines.length ? lines.join('\n') : 'Waiting for output…'}
    </pre>
  );
  return compact ? (
    <details>
      <summary className="cad-job-log-toggle" {...repeatedTestId(`${testId}-log-toggle`, jobId)}>Log ({lines.length} lines)</summary>
      {log}
    </details>
  ) : (
    log
  );
};

/**
 * One import job, followed live (useCadImportJob): its status, the log and
 * an error. `compact` (several jobs at once): one line each, the log folded.
 */
export const CadJobView = ({
  auth,
  jobId,
  name,
  compact,
  onFinished,
  testId,
}: {
  auth: Props['auth'];
  jobId: string;
  name?: string;
  compact: boolean;
  onFinished: (job: CadImportJob) => void;
  /** data-testid of the job (key: its id); its parts are "<testId>-status", "-log", "-error". */
  testId: string;
}) => {
  const { job, follow, running } = useCadImportJob(auth, onFinished);

  useEffect(() => {
    follow(jobId);
  }, [follow, jobId]);

  if (!job) {
    return null;
  }
  const source = job.source_name || name;
  return (
    <div className="cad-job" {...repeatedTestId(testId, jobId)}>
      <div
        className={job.status === 'failed' ? 'cad-job-status cad-job-status--failed' : 'cad-job-status'}
        {...repeatedTestId(`${testId}-status`, jobId)}
      >
        {STATUS_TEXT[job.status]}
        {source ? ` - ${source}` : ''}
      </div>
      {/* Indeterminate: the import reports no percentage. */}
      {running && <ProgressBar animated striped now={100} className="cad-job-progress" />}
      <CadJobLog lines={job.log} compact={compact} jobId={jobId} testId={testId} />
      {job.status === 'failed' && job.error && (
        <div className="cad-job-error" {...repeatedTestId(`${testId}-error`, jobId)}>
          {job.error}
        </div>
      )}
    </div>
  );
};

/** The snackbar text of a finished, successful job. */
const finishedText = (finished: CadImportJob, source: string) => {
  const result = finished.result ?? {};
  const rows = Array.isArray(result.rows) ? result.rows.length : 0;
  return finished.kind === 'lageplan'
    ? `Lageplan created from the PDF${source}`
    : finished.kind === 'klemmliste'
      ? `Klemmliste read: ${rows} sensor name(s)${source}`
      : `CAD import finished: ${result.stored ?? 0} point(s)`;
};

/** The jobs an upload's answer started - null for an answer without a job (text, PNG). */
const startedJobs = (data): FollowedJob[] | null =>
  Array.isArray(data?.jobs)
    ? data.jobs
        .filter((job) => typeof job?.job_id === 'string')
        .map((job) => ({ id: job.job_id, name: job.source_name }))
    : typeof data?.job_id === 'string'
      ? [{ id: data.job_id }]
      : null;

/** "<done> of <n> files done · <failed> failed" while several jobs are followed. */
const JobsSummary = ({
  jobs,
  outcomes,
  testId,
}: {
  jobs: FollowedJob[];
  outcomes: Record<string, CadImportJob['status']>;
  testId: string;
}) => {
  const done = jobs.filter((job) => outcomes[job.id]).length;
  const failed = jobs.filter((job) => outcomes[job.id] === 'failed').length;
  return (
    <div className="cad-jobs-summary" data-testid={`${testId}-summary`}>
      {done} of {jobs.length} files done{failed ? ` · ${failed} failed` : ''}
    </div>
  );
};

/**
 * RedDropbox for measure_points/upload_cad and from_pdf: a DWG/DXF/PDF upload
 * is answered with a job, from_pdf with one job per PDF (progeo/helper/
 * cad_import.py) - they run side by side on the server; each one's log is
 * shown live, and callBackProcessing gets every job's result as it finishes,
 * the same answer a text (upload_cad) or PNG (upload_png) upload gets right
 * away.
 */
const CadUploadDropbox = ({ callBackProcessing = () => {}, testId = 'cad-upload', ...props }: Props) => {
  const { enqueueSnackbar } = useSnackbar();
  const [jobs, setJobs] = useState<FollowedJob[]>([]);
  // How each followed job ended - a new upload drops the finished ones.
  const [outcomes, setOutcomes] = useState<Record<string, CadImportJob['status']>>({});
  const finishedRef = useRef(new Set<string>());

  const handleFinished = (finished: CadImportJob) => {
    finishedRef.current.add(finished.job_id);
    setOutcomes((current) => ({ ...current, [finished.job_id]: finished.status }));
    const source = finished.source_name ? ` (${finished.source_name})` : '';
    if (finished.status === 'done' && finished.result) {
      showSuccessBar(enqueueSnackbar, finishedText(finished, source));
      // The finished job too: a Klemmliste is applied by its job id.
      (callBackProcessing as (result: unknown, job?: CadImportJob) => void)(finished.result, finished);
    } else {
      showErrorBar(enqueueSnackbar, `Import failed${source}: ${finished.error || 'unknown error'}`);
    }
  };

  const handleResponse = (data) => {
    const started = startedJobs(data);
    if (started) {
      // Jobs still running stay followed - their plans still arrive.
      setJobs((current) => [...current.filter((job) => !finishedRef.current.has(job.id)), ...started]);
      return;
    }
    callBackProcessing(data);
  };

  const compact = jobs.length > 1;
  return (
    <>
      <RedDropbox {...props} callBackProcessing={handleResponse} testId={testId} />
      {compact && <JobsSummary jobs={jobs} outcomes={outcomes} testId={testId} />}
      {jobs.map((job) => (
        <CadJobView
          key={job.id}
          auth={props.auth}
          jobId={job.id}
          name={job.name}
          compact={compact}
          onFinished={handleFinished}
          testId={`${testId}-job`}
        />
      ))}
    </>
  );
};

export default CadUploadDropbox;
