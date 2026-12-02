import { useState } from 'react';
import { Spinner } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';
import PanelCard from '../components/ui/kit/PanelCard';
import SearchableDataTable from '../components/ui/kit/SearchableDataTable';
import {
  DockerConfirm,
  DockerHeaderActions,
  DockerLogsModal,
  useDockerColumns,
  type ContainerConfirm,
  type ContainerHandlers,
} from './DockerStatusParts';
import { LOG_TAILS, useDockerContainers, useDockerLogs } from './useDockerStatus';
import './DockerStatusView.css';

export type { DockerContainer } from './useDockerStatus';

/**
 * Developer -> Docker: the host's containers (GET /api/docker/status/,
 * refreshed every REFRESH_MS and after each action) with start / stop,
 * restart, remove (stopped containers only) and their logs (the last lines,
 * with timestamps). Stop, restart and remove ask first. Staff only - the backend
 * also requires module_docker_enabled.
 */
const DockerStatusView = () => {
  const { t } = useTranslation();
  const { containers, loadError, refreshing, busy, load, run } = useDockerContainers();
  const { logs, logRef, loadLogs, copyLogs, closeLogs } = useDockerLogs();
  const [confirm, setConfirm] = useState<ContainerConfirm | null>(null);

  const handlers: ContainerHandlers = {
    run,
    ask: (container, action) => setConfirm({ container, action }),
    showLogs: (container) => loadLogs(container, logs?.tail ?? LOG_TAILS[1]),
  };
  const columns = useDockerColumns(busy, logs?.tail, handlers);

  return (
    <div className="d-flex flex-column gap-3" data-testid="page-docker">
      <PanelCard
        testId="docker-containers"
        title={t('docker_title')}
        actions={<DockerHeaderActions containers={containers} refreshing={refreshing} onRefresh={load} />}
      >
        {loadError && (
          <div className="docker-status-error" data-testid="docker-error">
            {t('docker_load_failed')}: {loadError}
          </div>
        )}
        {containers == null ? (
          !loadError && (
            <div className="d-flex justify-content-center py-4" data-testid="docker-loading">
              <Spinner animation="border" />
            </div>
          )
        ) : (
          <SearchableDataTable
            columns={columns}
            data={containers}
            keyField="id"
            defaultSortFieldId="name"
            highlightOnHover
            testId="docker-table"
            noDataComponent={<div className="docker-status-muted docker-status-empty" data-testid="docker-empty">{t('docker_none')}</div>}
          />
        )}
      </PanelCard>

      <DockerConfirm
        confirm={confirm}
        onCancel={() => setConfirm(null)}
        onConfirm={() => {
          if (confirm) {
            run(confirm.container, confirm.action);
          }
          setConfirm(null);
        }}
      />

      <DockerLogsModal logs={logs} logRef={logRef} onLoad={loadLogs} onCopy={copyLogs} onClose={closeLogs} />
    </div>
  );
};

export default DockerStatusView;
