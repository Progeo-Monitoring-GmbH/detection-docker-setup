import { useMemo } from 'react';
import { ProgressBar, Spinner } from 'react-bootstrap';
import { Broadcast } from 'react-bootstrap-icons';
import { useSnackbar } from 'notistack';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../../hooks/CoreAuthProvider.tsx';
import { showRequestError } from '../../components/ui/Snackbar.jsx';
import PanelCard from '../../components/ui/kit/PanelCard';
import PillButton from '../../components/ui/kit/PillButton';
import SearchableDataTable, {
  type SearchableColumn,
} from '../../components/ui/kit/SearchableDataTable';
import { formatDate } from '../dateFormat';
import useDeviceStatusJob, { type DeviceStatusRow } from './useDeviceStatusJob';
import './DeviceStatusSection.css';

type Tone = 'ok' | 'bad' | 'neutral';

/** A result row with a key of its own - device ids repeat between databases. */
type TableRow = DeviceStatusRow & { key: number };

const onlineTone = (online: boolean | null): Tone =>
  online == null ? 'neutral' : online ? 'ok' : 'bad';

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

  const columns = useMemo<SearchableColumn<TableRow>[]>(() => {
    const onlineLabel = (online: boolean | null) =>
      online == null
        ? t('admin_device_status_unknown')
        : online
          ? t('admin_device_status_online')
          : t('admin_device_status_offline');
    return [
      {
        id: 'hash',
        name: t('admin_device_status_device'),
        selector: (row) => row.device.raw_hash ?? '',
        sortable: true,
        searchText: (row) =>
          `${row.device.raw_hash ?? ''} ${row.device.display_name ?? ''}`,
        cell: (row) => (
          <div>
            <div className="admin-device-status-strong">
              {row.device.raw_hash ?? '-'}
            </div>
            {row.device.display_name &&
              row.device.display_name !== row.device.raw_hash && (
                <div className="admin-muted">{row.device.display_name}</div>
              )}
          </div>
        ),
      },
      {
        id: 'model',
        name: t('admin_device_status_model'),
        // The precise model ("smartex dm"); without one the technical class.
        selector: (row) => row.model || row.device.type || '',
        sortable: true,
        searchText: (row) => `${row.model ?? ''} ${row.device.type ?? ''}`,
      },
      {
        id: 'location',
        name: t('admin_device_status_location'),
        selector: (row) => row.location?.name ?? '',
        sortable: true,
        searchText: (row) =>
          `${row.location?.name ?? ''} ${row.location?.project_id ?? ''}`,
        cell: (row) =>
          row.location ? (
            <div>
              <div className="admin-device-status-strong">
                {row.location.name || '-'}
              </div>
              {row.location.project_id != null && (
                <div className="admin-muted">{row.location.project_id}</div>
              )}
            </div>
          ) : (
            '-'
          ),
      },
      {
        id: 'ip',
        name: t('admin_device_status_ip'),
        selector: (row) => row.ip ?? '',
        sortable: true,
      },
      {
        id: 'online',
        name: t('admin_device_status_reachable'),
        // Reachable first, then unreachable, then not pinged.
        selector: (row) => (row.online == null ? 2 : row.online ? 0 : 1),
        sortable: true,
        searchText: (row) => onlineLabel(row.online),
        cell: (row) => (
          <span
            className={`admin-device-status-chip admin-device-status-chip--${onlineTone(row.online)}`}
          >
            {onlineLabel(row.online)}
          </span>
        ),
      },
      {
        id: 'alarm',
        name: t('admin_device_status_last_alarm'),
        selector: (row) => row.last_alarm?.evaluated_at ?? '',
        sortable: true,
        searchText: () => '',
        cell: (row) =>
          row.last_alarm ? (
            <div>
              <div className="admin-device-status-strong">
                {row.last_alarm.evaluated_at
                  ? formatDate(row.last_alarm.evaluated_at, 'dateTime')
                  : '-'}
              </div>
              {row.last_alarm.max_value != null && (
                <div className="admin-muted">
                  {t('admin_device_status_alarm_value', {
                    value: row.last_alarm.max_value,
                    threshold: row.last_alarm.threshold ?? '-',
                  })}
                </div>
              )}
            </div>
          ) : (
            '-'
          ),
      },
    ];
  }, [t]);

  const progress = job?.progress;
  const progressText = !job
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

  const rows = useMemo<TableRow[]>(
    () =>
      job?.status === 'done'
        ? (job.result?.devices ?? []).map((row, key) => ({ ...row, key }))
        : [],
    [job],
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
      {running && (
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
            {progressText}
            {job?.stale && (
              <span className="admin-warning-text">
                {' '}
                {t('admin_device_status_stale')}
              </span>
            )}
          </div>
        </div>
      )}
      {job?.status === 'failed' && (
        <div
          className="admin-warning-text"
          data-testid="admin-device-status-error"
        >
          {t('admin_device_status_job_failed', { reason: job.error ?? '-' })}
        </div>
      )}
      {job?.status === 'done' && (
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
      )}
    </PanelCard>
  );
};

export default DeviceStatusSection;
