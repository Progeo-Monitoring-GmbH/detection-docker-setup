import { useMemo } from 'react';
import { ProgressBar, Spinner } from 'react-bootstrap';
import { Broadcast } from 'react-bootstrap-icons';
import { useSnackbar } from 'notistack';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../../hooks/CoreAuthProvider.tsx';
import { showRequestError } from '../../components/ui/Snackbar.jsx';
import PanelCard from '../../components/ui/kit/PanelCard';
import PillButton from '../../components/ui/kit/PillButton';
import SearchableDataTable from '../../components/ui/kit/SearchableDataTable';
import { useDeviceStatusColumns, type TableRow } from './deviceStatusColumns';
import useDeviceStatusJob, { type DeviceStatusJob } from './useDeviceStatusJob';
import './DeviceStatusSection.css';

/** What the running job does: queued, reading the databases or pinging. */
const progressText = (t: TFunction, job: DeviceStatusJob | null) => {
  const progress = job?.progress;
  return !job
    ? ''
    : job.status === 'queued'
      ? t('admin_device_status_queued')
      : progress?.stage === 'pinging'
        ? t('admin_device_status_pinging', {
            done: progress.pinged,
            total: progress.to_ping,
          })
        : t('admin_device_status_reading', {
            done: progress?.databases_read ?? 0,
            total: progress?.databases ?? 0,
            devices: progress?.devices ?? 0,
          });
};

/** The running job's progress bar and stage. */
const JobProgress = ({
  job,
  percent,
}: {
  job: DeviceStatusJob | null;
  percent: number;
}) => {
  const { t } = useTranslation();
  return (
    <div
      className="admin-device-status-progress"
      data-testid="admin-device-status-progress"
    >
      <ProgressBar
        now={percent}
        animated={job?.status === 'queued'}
        label={`${percent} %`}
      />
      <div className="admin-muted">
        {progressText(t, job)}
        {job?.stale && (
          <span className="admin-warning-text">
            {' '}
            {t('admin_device_status_stale')}
          </span>
        )}
      </div>
    </div>
  );
};

/** The finished job's devices. */
const DeviceStatusTable = ({ job }: { job: DeviceStatusJob }) => {
  const { t } = useTranslation();
  const columns = useDeviceStatusColumns();
  const rows = useMemo<TableRow[]>(
    () => (job.result?.devices ?? []).map((row, key) => ({ ...row, key })),
    [job],
  );
  return (
    <>
      {job.result?.ping_limit_reached && (
        <div className="admin-warning-text admin-device-status-note">
          {t('admin_device_status_ping_limit')}
        </div>
      )}
      <SearchableDataTable
        testId="admin-device-status-table"
        columns={columns}
        data={rows}
        keyField="key"
        mobileColumns={['hash', 'online']}
        pagination
        paginationPerPage={50}
        labels={{
          placeholder: t('admin_device_status_search'),
          count: (shown, total) =>
            t('admin_device_status_count', { shown, total }),
        }}
      />
    </>
  );
};

/**
 * Status of every device of every database (staff): a background job reads
 * them with their newest alarm and pings them (/v1/status/devices/detailed/);
 * the section shows its progress, then the devices.
 */
const DeviceStatusSection = () => {
  const auth = useAuth();
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();
  const { job, start, starting, running, percent } = useDeviceStatusJob(
    auth,
    (error) =>
      showRequestError(enqueueSnackbar, t('admin_device_status_failed'), error),
  );

  return (
    <PanelCard
      testId="admin-device-status"
      title={t('admin_device_status_title')}
      actions={
        <PillButton
          variant="ghost"
          label={
            job
              ? t('admin_device_status_again')
              : t('admin_device_status_start')
          }
          icon={
            starting || running ? (
              <Spinner size="sm" animation="border" />
            ) : (
              <Broadcast />
            )
          }
          disabled={starting || running}
          onClick={() => void start()}
          testId="admin-device-status-start"
        />
      }
    >
      {!job && (
        <div className="admin-muted">{t('admin_device_status_hint')}</div>
      )}
      {running && <JobProgress job={job} percent={percent} />}
      {job?.status === 'failed' && (
        <div
          className="admin-warning-text"
          data-testid="admin-device-status-error"
        >
          {t('admin_device_status_job_failed', { reason: job.error ?? '-' })}
        </div>
      )}
      {job?.status === 'done' && <DeviceStatusTable job={job} />}
    </PanelCard>
  );
};

export default DeviceStatusSection;
