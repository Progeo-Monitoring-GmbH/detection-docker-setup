import { useState, type ReactNode } from 'react';
import { Alert, Button, Form, Modal, ProgressBar, Spinner } from 'react-bootstrap';
import {
  ArrowClockwise,
  Clipboard,
  CheckCircleFill,
  ClockHistory,
  DashCircleFill,
  ExclamationTriangleFill,
  XCircleFill,
} from 'react-bootstrap-icons';
import Plot from 'react-plotly.js';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { useSnackbar } from 'notistack';
import { showErrorBar, showSuccessBar } from '../../components/ui/Snackbar.jsx';
import DonutChart from '../../components/ui/kit/DonutChart';
import PanelCard from '../../components/ui/kit/PanelCard';
import PillButton from '../../components/ui/kit/PillButton';
import type { SearchableColumn } from '../../components/ui/kit/SearchableDataTable';
import SegmentedControl from '../../components/ui/kit/SegmentedControl';
import { PlotlyTouchScroll } from '../../components/ui/wheelZoom';
import { formatDate } from '../dateFormat';
import { baseLayout, formatBytes, plotConfig, STATUS_COLORS } from './chartTheme';
import {
  IN_USE,
  LARGEST,
  projectLabel,
  scriptId,
  STATUS_ORDER,
  type BuildProgress,
  type DatabaseRow,
  type Status,
  type StatusTotals,
  type Usage,
} from './databaseUsage';

/* The parts of the database usage page (DatabaseUsageView.tsx). */

const STATUS_ICONS: Record<Status, ReactNode> = {
  active: <CheckCircleFill aria-hidden />,
  stale: <ClockHistory aria-hidden />,
  no_measurements: <DashCircleFill aria-hidden />,
  no_devices: <XCircleFill aria-hidden />,
  error: <ExclamationTriangleFill aria-hidden />,
};

/** A status with its icon and label - its colour never stands alone. */
const StatusBadge = ({ status, label }: { status: Status; label: string }) => (
  <span className="staff-insights-status" data-status={status}>
    <span className="staff-insights-status-icon" style={{ color: STATUS_COLORS[status] }}>
      {STATUS_ICONS[status]}
    </span>
    {label}
  </span>
);

const WIPE_COMMAND = 'python manage.py wipe_project_databases --file <file with the ids>';

/** Below the ids: the selected ones still in use or unreadable, and how to wipe them. */
const SelectedIdsNotes = ({ rows }: { rows: DatabaseRow[] }) => {
  const { t } = useTranslation();
  const inUse = rows.filter((row) => IN_USE.includes(row.status));
  const unreadable = rows.filter((row) => row.status === 'error');
  return (
    <>
      {inUse.length > 0 && (
        <Alert variant="warning" className="mb-0 small" data-testid="database-usage-ids-in-use">
          {t('dbu_ids_in_use', { count: inUse.length, ids: inUse.map(scriptId).join(', ') })}
        </Alert>
      )}
      {unreadable.length > 0 && (
        <Alert variant="secondary" className="mb-0 small">
          {t('dbu_ids_unreadable', { count: unreadable.length })}
        </Alert>
      )}
      <div className="small">
        <div className="text-muted mb-1">{t('dbu_ids_how')}</div>
        <code className="d-block p-2 rounded staff-insights-command" data-testid="database-usage-ids-command">
          {WIPE_COMMAND}
        </code>
        <div className="text-muted mt-1">{t('dbu_ids_safety')}</div>
      </div>
    </>
  );
};

/**
 * The selected databases' ids, one per line, to copy - with how to hand
 * them to manage.py wipe_project_databases (by hand, on the server; it shows
 * every database in detail and asks before it deletes anything).
 */
export const SelectedIdsModal = ({ rows, onHide }: { rows: DatabaseRow[] | null; onHide: () => void }) => {
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();
  const ids = (rows ?? []).map(scriptId).join('\n');
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(ids);
      showSuccessBar(enqueueSnackbar, t('dbu_ids_copied', { count: rows?.length ?? 0 }));
    } catch {
      showErrorBar(enqueueSnackbar, t('dbu_ids_copy_failed'));
    }
  };
  return (
    <Modal show={rows != null} onHide={onHide} size="lg" data-testid="database-usage-ids-modal">
      <Modal.Header closeButton>
        <Modal.Title as="h5">{t('dbu_ids_title', { count: rows?.length ?? 0 })}</Modal.Title>
      </Modal.Header>
      <Modal.Body className="d-flex flex-column gap-3">
        <Form.Group controlId="database-usage-ids">
          <Form.Label className="small text-muted">{t('dbu_ids_label')}</Form.Label>
          <Form.Control
            as="textarea"
            readOnly
            rows={Math.min(14, Math.max(4, rows?.length ?? 0))}
            value={ids}
            className="font-monospace"
            onFocus={(event) => event.currentTarget.select()}
            data-testid="database-usage-ids"
          />
        </Form.Group>
        <SelectedIdsNotes rows={rows ?? []} />
      </Modal.Body>
      <Modal.Footer>
        <Button variant="outline-secondary" onClick={onHide} data-testid="database-usage-ids-close">
          {t('dbu_close')}
        </Button>
        <Button variant="primary" onClick={() => void copy()} data-testid="database-usage-ids-copy">
          <Clipboard className="me-1" aria-hidden />
          {t('dbu_ids_copy')}
        </Button>
      </Modal.Footer>
    </Modal>
  );
};

/** The running chunked build: databases scanned, then "merging". */
export const UsageProgress = ({ progress }: { progress: BuildProgress }) => {
  const { t } = useTranslation();
  return (
    <div aria-live="polite" data-testid="database-usage-progress">
      <div className="d-flex justify-content-between staff-insights-subtitle mb-1">
        <span>{t('dbu_scanning', { done: progress.databasesDone, total: progress.databases })}</span>
        <span>{progress.databases ? Math.round((progress.databasesDone / progress.databases) * 100) : 0} %</span>
      </div>
      <ProgressBar
        now={progress.databasesDone}
        max={Math.max(progress.databases, 1)}
        animated={progress.databasesDone < progress.databases}
        className="staff-insights-progress"
      />
      {progress.chunks > 0 && progress.chunksDone === progress.chunks && (
        <div className="staff-insights-note">{t('dbu_merging')}</div>
      )}
    </div>
  );
};

/** The error and the split-off warning above the tiles. */
export const UsageAlerts = ({ error, usage }: { error: string | null; usage: Usage | null }) => {
  const { t } = useTranslation();
  return (
    <>
      {error && (
        <Alert variant="danger" className="mb-0 small" data-testid="database-usage-error">
          {t('dbu_load_failed')}: {error}
        </Alert>
      )}

      {usage && !usage.split_enabled && (
        <Alert variant="warning" className="mb-0 small" data-testid="database-usage-split-off">
          {t('dbu_split_off')}
        </Alert>
      )}
    </>
  );
};

/** Title, the time of the result and Refresh. */
export const UsageHead = ({
  usage,
  loading,
  onRefresh,
}: {
  usage: Usage | null;
  loading: boolean;
  onRefresh: () => void;
}) => {
  const { t } = useTranslation();
  return (
    <div className="staff-insights-head">
      <div>
        <h1 className="staff-insights-title">{t('dbu_title')}</h1>
        <div className="staff-insights-subtitle">
          {usage
            ? t('dbu_subtitle', { at: formatDate(usage.generated_at, 'dateTime'), days: usage.stale_days })
            : t('dbu_intro')}
        </div>
      </div>
      <PillButton
        label={t('dbu_refresh')}
        icon={loading ? <Spinner animation="border" size="sm" /> : <ArrowClockwise />}
        onClick={onRefresh}
        disabled={loading}
        variant="ghost"
        title={t('dbu_refresh_hint')}
        testId="database-usage-refresh"
      />
    </div>
  );
};

const Placeholder = () => (
  <div className="staff-insights-placeholder"><Spinner animation="border" size="sm" /></div>
);

/** The pie by status - databases or storage; a slice filters the table. */
export const StatusCard = ({
  usage,
  totals,
  emptyText,
  statusLabel,
  onSelect,
}: {
  usage: Usage | null;
  totals: StatusTotals;
  emptyText: string;
  statusLabel: (status: Status) => string;
  onSelect: (status: Status) => void;
}) => {
  const { t } = useTranslation();
  const [pieBy, setPieBy] = useState<'count' | 'size'>('count');
  const byCount = pieBy === 'count';
  const slices = STATUS_ORDER.map((status) => ({
    key: status,
    label: statusLabel(status),
    count: byCount ? totals[status].databases : totals[status].size_bytes,
    color: STATUS_COLORS[status],
    icon: <span style={{ color: STATUS_COLORS[status], lineHeight: 1 }}>{STATUS_ICONS[status]}</span>,
  }));
  return (
    <PanelCard
      title={t('dbu_by_status')}
      actions={
        <SegmentedControl
          options={[
            { value: 'count', label: t('dbu_pie_count') },
            { value: 'size', label: t('dbu_pie_size') },
          ]}
          value={pieBy}
          onChange={(value) => setPieBy(value as 'count' | 'size')}
          testId="database-usage-pie-by"
        />
      }
      testId="database-usage-status"
    >
      {!usage ? (
        <Placeholder />
      ) : (
        <DonutChart
          slices={slices}
          centerLabel={byCount ? t('dbu_pie_center_count') : t('dbu_pie_center_size')}
          ariaLabel={t('dbu_by_status')}
          formatValue={byCount ? String : formatBytes}
          onSelect={(status) => onSelect(status as Status)}
          selectTitle={t('dbu_pie_select')}
          emptyLabel={emptyText}
          testId="database-usage-pie"
        />
      )}
      <div className="staff-insights-note">{t('dbu_status_help', { days: usage?.stale_days ?? 30 })}</div>
    </PanelCard>
  );
};

/** The largest databases as horizontal bars (MB), coloured by status. */
const LargestChart = ({
  largest,
  statusLabel,
}: {
  largest: DatabaseRow[];
  statusLabel: (status: Status) => string;
}) => {
  const { t } = useTranslation();
  return (
    <PlotlyTouchScroll>
      <Plot
        data={[
          {
            type: 'bar',
            orientation: 'h',
            x: largest.map((row) => (row.size_bytes ?? 0) / 1024 ** 2),
            y: largest.map((row) => `${projectLabel(row)} ${row.name ? `· ${row.name.slice(0, 28)}` : ''}`),
            marker: { color: largest.map((row) => STATUS_COLORS[row.status]) },
            customdata: largest.map((row) => [formatBytes(row.size_bytes), statusLabel(row.status), row.devices]),
            hovertemplate: `%{y}<br>%{customdata[0]} · %{customdata[1]}<br>${t('dbu_col_devices')}: %{customdata[2]}<extra></extra>`,
          },
        ]}
        layout={baseLayout(Math.max(220, largest.length * 24 + 40), {
          xaxis: { title: { text: 'MB' }, rangemode: 'tozero', showgrid: true },
          yaxis: { gridcolor: 'transparent', ticks: '' },
        })}
        config={plotConfig}
        style={{ width: '100%' }}
        useResizeHandler
      />
    </PlotlyTouchScroll>
  );
};

/** The card of the largest databases - a dead one among them is storage to free. */
export const LargestCard = ({
  usage,
  largest,
  emptyText,
  statusLabel,
}: {
  usage: Usage | null;
  largest: DatabaseRow[];
  emptyText: string;
  statusLabel: (status: Status) => string;
}) => {
  const { t } = useTranslation();
  let content: ReactNode;
  if (!usage) {
    content = <Placeholder />;
  } else if (largest.length === 0) {
    content = <div className="small text-muted py-2">{emptyText}</div>;
  } else {
    content = <LargestChart largest={largest} statusLabel={statusLabel} />;
  }
  return (
    <PanelCard title={t('dbu_largest', { count: LARGEST })} testId="database-usage-largest">
      {content}
      <div className="staff-insights-note">{t('dbu_largest_note')}</div>
    </PanelCard>
  );
};

/** The columns of the database table: what it is, then its figures. */
export const usageColumns = (
  t: TFunction,
  statusLabel: (status: Status) => string,
): SearchableColumn<DatabaseRow>[] => [...identityColumns(t, statusLabel), ...figureColumns(t)];

/** The database, its locations and its status. */
const identityColumns = (
  t: TFunction,
  statusLabel: (status: Status) => string,
): SearchableColumn<DatabaseRow>[] => [
  {
    name: t('dbu_col_database'),
    selector: (row) => row.database,
    sortable: true,
    grow: 2,
    cell: (row) => (
      <div className="small">
        <div className="fw-semibold">{projectLabel(row)}</div>
        <code className="text-muted">{row.database}</code>
      </div>
    ),
    searchText: (row) => `${row.database} ${projectLabel(row)}`,
  },
  {
    name: t('dbu_col_locations'),
    selector: (row) => row.name ?? '',
    sortable: true,
    grow: 2,
    cell: (row) => <span className="small text-truncate" title={row.name ?? undefined}>{row.name ?? '–'}</span>,
  },
  {
    name: t('dbu_col_status'),
    selector: (row) => STATUS_ORDER.indexOf(row.status),
    sortable: true,
    cell: (row) => <StatusBadge status={row.status} label={statusLabel(row.status)} />,
    searchText: (row) => statusLabel(row.status),
    grow: 1.4,
  },
];

/** Its devices, measurements, newest measurement and size. */
const figureColumns = (t: TFunction): SearchableColumn<DatabaseRow>[] => [
  {
    name: t('dbu_col_devices'),
    selector: (row) => row.devices,
    sortable: true,
    right: true,
    cell: (row) => <span className="small staff-insights-num">{row.devices}</span>,
  },
  {
    name: t('dbu_col_measurements'),
    selector: (row) => row.measurements ?? -1,
    sortable: true,
    right: true,
    cell: (row) => (
      <span className="small staff-insights-num" title={row.stats_at ? t('dbu_counted_at', { at: formatDate(row.stats_at, 'dateTime') }) : undefined}>
        {row.measurements == null ? '–' : row.measurements.toLocaleString()}
      </span>
    ),
  },
  {
    name: t('dbu_col_last_measurement'),
    selector: (row) => row.last_measurement_at ?? '',
    sortable: true,
    grow: 1.3,
    cell: (row) => <span className="small">{row.last_measurement_at ? formatDate(row.last_measurement_at, 'dateTime') : '–'}</span>,
  },
  {
    id: 'size',
    name: t('dbu_col_size'),
    selector: (row) => row.size_bytes ?? 0,
    sortable: true,
    right: true,
    cell: (row) => <span className="small staff-insights-num">{formatBytes(row.size_bytes)}</span>,
  },
];
