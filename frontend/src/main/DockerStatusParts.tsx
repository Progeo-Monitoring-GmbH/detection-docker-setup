import { useMemo, type RefObject } from 'react';
import { Modal, Spinner } from 'react-bootstrap';
import { ArrowClockwise, BootstrapReboot, Clipboard, FileText, PauseFill, PlayFill } from 'react-bootstrap-icons';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import ConfirmDialog from '../components/ui/kit/ConfirmDialog';
import DeleteIconButton from '../components/ui/kit/DeleteIconButton';
import PillButton from '../components/ui/kit/PillButton';
import type { SearchableColumn } from '../components/ui/kit/SearchableDataTable';
import SegmentedControl from '../components/ui/kit/SegmentedControl';
import { formatRelativeTime } from './dateFormat';
import { repeatedTestId } from '../testIds';
import {
  isRunning,
  LOG_TAILS,
  type Action,
  type ConfirmedAction,
  type ContainerLogs,
  type DockerContainer,
} from './useDockerStatus';

type Column = SearchableColumn<DockerContainer>;

/** The colours per tone: .docker-status-chip--<tone> / .docker-status-health--<tone> in DockerStatusView.css. */
type Tone = 'ok' | 'danger' | 'warn';
const STATUS_TONES: Record<string, Tone> = {
  running: 'ok',
  exited: 'danger',
  dead: 'danger',
  paused: 'warn',
  restarting: 'warn',
};
const HEALTH_TONES: Record<string, Tone> = { healthy: 'ok', unhealthy: 'danger', starting: 'warn' };

/** Without a tone (an unknown status) the chip is neutral grey. */
const Chip = ({ label, tone, testKey }: { label: string; tone?: Tone; testKey: string }) => (
  <span
    className={tone ? `docker-status-chip docker-status-chip--${tone}` : 'docker-status-chip'}
    {...repeatedTestId('docker-container-status', testKey)}
  >
    {label}
  </span>
);

const nameColumn = (t: TFunction): Column => ({
  id: 'name',
  name: t('docker_col_container'),
  sortable: true,
  grow: 2,
  selector: (container) => container.name,
  searchText: (container) => `${container.name} ${container.id} ${container.image ?? ''}`,
  cell: (container) => (
    <div className="docker-status-container">
      <div className="docker-status-name" {...repeatedTestId('docker-container-name', container.id)}>{container.name}</div>
      <div className="font-monospace docker-status-id" title={container.id}>
        {container.id.slice(0, 12)}
        {container.image ? ` · ${container.image}` : ''}
      </div>
    </div>
  ),
});

const statusColumn = (t: TFunction): Column => ({
  id: 'status',
  name: t('docker_col_status'),
  sortable: true,
  selector: (container) => container.status,
  searchText: (container) => `${container.status} ${container.health ?? ''}`,
  cell: (container) => (
    <span className="d-inline-flex align-items-center gap-2 flex-wrap">
      <Chip label={container.status} tone={STATUS_TONES[container.status]} testKey={container.id} />
      {container.health && (
        <span
          className={
            HEALTH_TONES[container.health]
              ? `docker-status-health docker-status-health--${HEALTH_TONES[container.health]}`
              : 'docker-status-health'
          }
          {...repeatedTestId('docker-container-health', container.id)}
        >
          {container.health}
        </span>
      )}
    </span>
  ),
});

const startedColumn = (t: TFunction): Column => ({
  id: 'started',
  name: t('docker_col_started'),
  sortable: true,
  selector: (container) => (isRunning(container) ? (container.started_at ?? '') : ''),
  cell: (container) =>
    isRunning(container) && container.started_at ? (
      <span title={container.started_at}>{formatRelativeTime(container.started_at)}</span>
    ) : (
      <span className="docker-status-muted">–</span>
    ),
});

export type ContainerHandlers = {
  run: (container: DockerContainer, action: Action) => void;
  ask: (container: DockerContainer, action: ConfirmedAction) => void;
  showLogs: (container: DockerContainer) => void;
};

/** Start / stop, restart, logs and remove of one container. */
const ContainerActions = ({
  container,
  action,
  handlers,
}: {
  container: DockerContainer;
  action: Action | undefined;
  handlers: ContainerHandlers;
}) => {
  const { t } = useTranslation();
  const running = isRunning(container);
  const startStop = running ? 'stop' : 'start';
  return (
    <div className="d-inline-flex gap-2 align-items-center">
      {action && <Spinner animation="border" size="sm" />}
      <button
        type="button"
        title={t(`docker_action_${startStop}`)}
        aria-label={t(`docker_action_${startStop}`)}
        disabled={Boolean(action)}
        // Stopping takes its service down - asked first; starting is not.
        onClick={() => (running ? handlers.ask(container, 'stop') : handlers.run(container, 'start'))}
        className="progeo-icon-button"
        {...repeatedTestId('docker-container-start-stop', container.id)}
      >
        {running ? <PauseFill size={15} /> : <PlayFill size={15} />}
      </button>
      <button
        type="button"
        title={t('docker_action_restart')}
        aria-label={t('docker_action_restart')}
        disabled={Boolean(action)}
        onClick={() => handlers.ask(container, 'restart')}
        className="progeo-icon-button"
        {...repeatedTestId('docker-container-restart', container.id)}
      >
        <BootstrapReboot size={14} />
      </button>
      <button
        type="button"
        title={t('docker_action_logs')}
        aria-label={t('docker_action_logs')}
        onClick={() => handlers.showLogs(container)}
        className="progeo-icon-button"
        {...repeatedTestId('docker-container-logs', container.id)}
      >
        <FileText size={14} />
      </button>
      <DeleteIconButton
        label={running ? t('docker_remove_running_hint') : t('docker_action_remove')}
        disabled={running || Boolean(action)}
        onClick={() => handlers.ask(container, 'remove')}
        testId="docker-container-remove"
        testKey={container.id}
      />
    </div>
  );
};

/** The containers table's columns; `busy` maps a container id to its running action. */
export const useDockerColumns = (
  busy: Record<string, Action>,
  logsTail: number | undefined,
  handlers: ContainerHandlers,
) => {
  const { t } = useTranslation();
  return useMemo<Column[]>(
    () => [
      nameColumn(t),
      statusColumn(t),
      startedColumn(t),
      {
        id: 'actions',
        name: '',
        right: true,
        width: '190px',
        cell: (container) => (
          <ContainerActions container={container} action={busy[container.id]} handlers={handlers} />
        ),
      },
    ],
    // The handlers only use refs, setters and t; showLogs reads the tail.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [t, busy, logsTail],
  );
};

/** Tail length, refresh and copy above the log. */
const LogsToolbar = ({
  logs,
  onLoad,
  onCopy,
}: {
  logs: ContainerLogs;
  onLoad: (container: DockerContainer, tail: number) => void;
  onCopy: () => void;
}) => {
  const { t } = useTranslation();
  return (
    <div className="d-flex align-items-center gap-2 flex-wrap mb-2">
      <span className="docker-status-note">{t('docker_logs_tail')}</span>
      <SegmentedControl
        options={LOG_TAILS.map((tail) => ({ value: String(tail), label: String(tail) }))}
        value={String(logs.tail)}
        onChange={(value) => onLoad(logs.container, Number(value))}
        testId="docker-logs-tail"
      />
      <span className="docker-logs-spacer" />
      <PillButton
        variant="ghost"
        icon={<ArrowClockwise size={13} />}
        label={t('docker_refresh')}
        disabled={logs.text == null}
        onClick={() => onLoad(logs.container, logs.tail)}
        testId="docker-logs-refresh"
      />
      <PillButton
        variant="ghost"
        icon={<Clipboard size={13} />}
        label={t('docker_logs_copy')}
        disabled={!logs.text}
        onClick={onCopy}
        testId="docker-logs-copy"
      />
    </div>
  );
};

/** The last lines of one container's log, with tail choice, refresh and copy. */
export const DockerLogsModal = ({
  logs,
  logRef,
  onLoad,
  onCopy,
  onClose,
}: {
  logs: ContainerLogs | null;
  logRef: RefObject<HTMLPreElement | null>;
  onLoad: (container: DockerContainer, tail: number) => void;
  onCopy: () => void;
  onClose: () => void;
}) => {
  const { t } = useTranslation();
  return (
    <Modal show={logs !== null} onHide={onClose} size="xl" scrollable data-testid="docker-logs-dialog">
      <Modal.Header closeButton>
        <Modal.Title className="docker-logs-title" data-testid="docker-logs-title">
          {logs ? t('docker_logs_title', { name: logs.container.name }) : ''}
        </Modal.Title>
      </Modal.Header>
      <Modal.Body>
        {logs && <LogsToolbar logs={logs} onLoad={onLoad} onCopy={onCopy} />}
        {logs?.text == null ? (
          <div className="d-flex justify-content-center py-4" data-testid="docker-logs-loading">
            <Spinner animation="border" />
          </div>
        ) : (
          <pre
            ref={logRef}
            data-testid="docker-logs"
            className="docker-logs"
          >
            {logs.text || t('docker_logs_empty')}
          </pre>
        )}
      </Modal.Body>
    </Modal>
  );
};

export type ContainerConfirm = { container: DockerContainer; action: ConfirmedAction };

/** Asks before stop, restart and remove. */
export const DockerConfirm = ({
  confirm,
  onConfirm,
  onCancel,
}: {
  confirm: ContainerConfirm | null;
  onConfirm: () => void;
  onCancel: () => void;
}) => {
  const { t } = useTranslation();
  return (
    <ConfirmDialog
      show={confirm !== null}
      title={confirm ? t(`docker_confirm_${confirm.action}_title`) : ''}
      message={confirm ? t(`docker_confirm_${confirm.action}_message`, { name: confirm.container.name }) : ''}
      confirmLabel={confirm ? t(`docker_action_${confirm.action}`) : ''}
      cancelLabel={t('docker_cancel')}
      danger={confirm?.action !== 'restart'}
      testId="docker-confirm"
      onCancel={onCancel}
      onConfirm={onConfirm}
    />
  );
};

/** The running count and the refresh button in the panel header. */
export const DockerHeaderActions = ({
  containers,
  refreshing,
  onRefresh,
}: {
  containers: DockerContainer[] | null;
  refreshing: boolean;
  onRefresh: () => void;
}) => {
  const { t } = useTranslation();
  const runningCount = containers?.filter(isRunning).length ?? 0;
  return (
    <div className="d-flex align-items-center gap-2">
      {containers && (
        <span className="docker-status-note" data-testid="docker-running-count">
          {t('docker_running_count', { running: runningCount, total: containers.length })}
        </span>
      )}
      <PillButton
        variant="ghost"
        icon={refreshing ? <Spinner animation="border" size="sm" /> : <ArrowClockwise size={14} />}
        label={t('docker_refresh')}
        disabled={refreshing}
        onClick={onRefresh}
        testId="docker-refresh"
      />
    </div>
  );
};
