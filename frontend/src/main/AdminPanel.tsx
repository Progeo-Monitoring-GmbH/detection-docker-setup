import { useState, type ReactNode } from 'react';
import { Spinner } from 'react-bootstrap';
import { ArrowClockwise, FileEarmarkZip } from 'react-bootstrap-icons';
import { useSnackbar } from 'notistack';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../hooks/CoreAuthProvider.tsx';
import axiosConfig from '../axiosConfig.tsx';
import { downloadBlob } from '../download';
import {
  showErrorBar,
  showRequestError,
  showSuccessBar,
} from '../components/ui/Snackbar.jsx';
import PanelCard from '../components/ui/kit/PanelCard';
import PillButton from '../components/ui/kit/PillButton';
import PillSelect from '../components/ui/kit/PillSelect';
import DeviceStatusSection from './admin/DeviceStatusSection';
import LogsSection from './AdminLogsSection';
import { bytesToReadable, formatTime } from './adminFormat';
import usePermissions from '../../hooks/usePermissions';
import { repeatedTestId } from '../testIds';
import { useRequest } from '../hooks/useRequest';
import { staffFlags } from './access';
import './AdminPanel.css';

type DiskInfo = {
  filesystem?: string;
  mount?: string;
  path?: string;
  total_bytes?: number;
  used_bytes?: number;
  available_bytes?: number;
  used_percent?: string;
  directory_size_bytes?: number;
};

/** storage_info.json (tasks.collect_host_storage_info). */
type StorageInfo = {
  generated_at?: string;
  host?: { hostname?: string; kernel?: string };
  storage?: { root?: DiskInfo; media?: DiskInfo; logs?: DiskInfo };
};

const LAGEPLAN_PERIODS = ['1', '3', '7', '14', '30'];

/** "attachment; filename="x.tar"" -> x.tar */
const attachmentName = (header?: string | null) =>
  header?.match(/filename="?([^";]+)"?/)?.[1] ?? null;

// ------------------------------------------------------------------- storage

const UsageBar = ({ percent }: { percent: number | null }) => {
  const value = percent == null ? 0 : Math.max(0, Math.min(100, percent));
  const level =
    value >= 90
      ? ' admin-usage-fill--danger'
      : value >= 75
        ? ' admin-usage-fill--warn'
        : '';
  return (
    <div className="admin-usage-bar">
      <div
        className={`admin-usage-fill${level}`}
        style={{ width: `${value}%` }}
      />
    </div>
  );
};

const StorageTile = ({
  label,
  value,
  percent,
  lines,
  testKey,
}: {
  label: string;
  value: string;
  percent: number | null;
  lines: Array<string | null>;
  /** data-test-key of the tile (src/testIds.ts). */
  testKey: string;
}) => (
  <div
    className="admin-storage-tile"
    {...repeatedTestId('admin-storage-tile', testKey)}
  >
    <div className="admin-storage-label">{label}</div>
    <div
      className="admin-storage-value"
      {...repeatedTestId('admin-storage-tile-value', testKey)}
    >
      {value}
    </div>
    {percent != null && <UsageBar percent={percent} />}
    {lines.filter(Boolean).map((line) => (
      <div key={line} className="admin-storage-line">
        {line}
      </div>
    ))}
  </div>
);

const usedPercent = (disk?: DiskInfo) => {
  const fromText = Number.parseFloat(String(disk?.used_percent ?? ''));
  if (Number.isFinite(fromText)) {
    return fromText;
  }
  return disk?.total_bytes && disk.used_bytes != null
    ? (disk.used_bytes / disk.total_bytes) * 100
    : null;
};

const STORAGE_URL = '/v1/status/admin/storage_info/';

const StorageSection = () => {
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const { t } = useTranslation();
  const { data, loading, reload } = useRequest<{
    info: StorageInfo;
    refreshTaskId?: string;
  }>(STORAGE_URL, {
    auth,
    transform: (body) => ({
      info: (body?.storage_info || {}) as StorageInfo,
      refreshTaskId: body?.refresh_task_id,
    }),
    onError: (error) =>
      showRequestError(enqueueSnackbar, 'Could not load storage info', error),
  });
  const info = data?.info ?? null;

  // Refresh: the backend also queues collecting the numbers anew - said by a toast.
  const refresh = async () => {
    const answer = await reload(`${STORAGE_URL}?refresh=true`);
    if (answer?.refreshTaskId) {
      showSuccessBar(enqueueSnackbar, t('admin_storage_queued'));
    }
  };

  const storage = info?.storage || {};
  const root = storage.root || {};
  const media = storage.media || {};
  const logs = storage.logs || {};
  const rootPercent = usedPercent(root);
  const mediaPercent = usedPercent(media);

  return (
    <PanelCard
      testId="admin-storage"
      title={t('admin_storage_title')}
      actions={
        <>
          <span className="admin-muted" data-testid="admin-storage-host">
            {[
              info?.host?.hostname,
              info?.host?.kernel,
              info?.generated_at &&
                t('admin_storage_generated', {
                  time: formatTime(info.generated_at),
                }),
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
          <PillButton
            variant="ghost"
            label={t('admin_refresh')}
            icon={
              loading ? (
                <Spinner size="sm" animation="border" />
              ) : (
                <ArrowClockwise />
              )
            }
            disabled={loading}
            onClick={() => void refresh()}
            testId="admin-storage-refresh"
          />
        </>
      }
    >
      <div className="admin-storage-grid">
        <StorageTile
          testKey="root"
          label={t('admin_storage_root')}
          value={rootPercent != null ? `${rootPercent.toFixed(0)} %` : '-'}
          percent={rootPercent}
          lines={[
            t('admin_storage_used', {
              used: bytesToReadable(root.used_bytes),
              total: bytesToReadable(root.total_bytes),
            }),
            t('admin_storage_free', {
              free: bytesToReadable(root.available_bytes),
            }),
          ]}
        />
        <StorageTile
          testKey="media"
          label={t('admin_storage_media')}
          value={bytesToReadable(media.directory_size_bytes)}
          percent={mediaPercent}
          lines={[
            media.total_bytes
              ? t('admin_storage_used', {
                  used: bytesToReadable(media.used_bytes),
                  total: bytesToReadable(media.total_bytes),
                })
              : null,
            media.path ?? null,
          ]}
        />
        <StorageTile
          testKey="logs"
          label={t('admin_storage_logs')}
          value={bytesToReadable(logs.directory_size_bytes)}
          percent={null}
          lines={[logs.path ?? null]}
        />
      </div>
    </PanelCard>
  );
};

// ---------------------------------------------------------- Lageplan export

const LageplanExportSection = () => {
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const { t } = useTranslation();
  const [days, setDays] = useState('7');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ReactNode>(null);

  const exportLageplans = () => {
    setBusy(true);
    setResult(null);
    void axiosConfig.perform_get(
      auth,
      `/v1/status/admin/lageplan_export/?days=${days}`,
      (response) => {
        const headers = response?.headers || {};
        const usedDays = Number(headers['x-lageplan-days'] ?? days);
        const count = Number(headers['x-lageplan-count'] ?? 0);
        downloadBlob(
          new Blob([response.data], { type: 'application/x-tar' }),
          attachmentName(headers['content-disposition']) ??
            `lageplans_${usedDays}d.tar`,
        );
        setResult(
          <>
            {t('admin_lageplan_done', { count, days: usedDays })}
            {usedDays !== Number(days) && (
              <span className="admin-warning-text">
                {' '}
                {t('admin_lageplan_widened', { days: usedDays })}
              </span>
            )}
          </>,
        );
        setBusy(false);
      },
      (error) => {
        setBusy(false);
        if (error?.response?.status === 404) {
          showErrorBar(enqueueSnackbar, t('admin_lageplan_none'));
        } else {
          showRequestError(
            enqueueSnackbar,
            'Could not export Lageplans',
            error,
          );
        }
      },
      { responseType: 'blob' },
    );
  };

  return (
    <PanelCard title={t('admin_lageplan_title')} testId="admin-lageplan">
      <div className="admin-lageplan-row">
        <PillSelect
          label={t('admin_lageplan_period')}
          options={LAGEPLAN_PERIODS.map((value) => ({
            value,
            label: t('admin_days', { count: Number(value) }),
          }))}
          value={days}
          onChange={setDays}
          testId="admin-lageplan-period"
        />
        <button
          type="button"
          className="btn btn-primary btn-sm d-inline-flex align-items-center gap-2 admin-lageplan-download"
          disabled={busy}
          onClick={exportLageplans}
          data-testid="admin-lageplan-download"
        >
          {busy ? <Spinner size="sm" animation="border" /> : <FileEarmarkZip />}
          {t('admin_lageplan_download')}
        </button>
        {result && (
          <span
            className="admin-lageplan-result"
            data-testid="admin-lageplan-result"
          >
            {result}
          </span>
        )}
      </div>
      <div className="admin-muted admin-lageplan-hint">
        {t('admin_lageplan_hint')}
      </div>
    </PanelCard>
  );
};

/** Admin Panel (/admin/panel/, module_admin_enabled): host storage, the
 * Lageplan export and the live log viewer - each with its own permission
 * (module_admin_storage / _lageplan_export / _logs; the backend checks the same).
 * The status of all devices (status/devices/detailed): staff or superuser
 * (is_staff_admin; require_module_permissions lets both pass anyway). */
const AdminPanelView = () => {
  const { t } = useTranslation();
  const auth = useAuth();
  const { hasPermission } = usePermissions();
  const isStaff = staffFlags(auth?.user).isStaffOrSuperuser;
  const sections = [
    hasPermission('module_admin_storage') && <StorageSection key="storage" />,
    hasPermission('module_admin_lageplan_export') && (
      <LageplanExportSection key="lageplan" />
    ),
    hasPermission('module_admin_logs') && <LogsSection key="logs" />,
    isStaff && <DeviceStatusSection key="device-status" />,
  ].filter(Boolean);
  return (
    <div className="admin-panel" data-testid="page-admin-panel">
      <h2 className="mb-0">{t('admin_title')}</h2>
      {sections.length ? (
        sections
      ) : (
        <div className="text-muted small" data-testid="admin-panel-empty">
          {t('admin_no_sections')}
        </div>
      )}
    </div>
  );
};

export default AdminPanelView;
