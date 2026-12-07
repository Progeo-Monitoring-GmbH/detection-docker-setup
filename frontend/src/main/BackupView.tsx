import { useMemo, useState } from 'react';
import SearchableDataTable from '../components/ui/kit/SearchableDataTable';
import { useSnackbar } from 'notistack';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../hooks/CoreAuthProvider.tsx';
import usePermissions from '../../hooks/usePermissions';
import axiosConfig from '../axiosConfig';
import { errorReason, showErrorBar, showSuccessBar } from '../components/ui/Snackbar.jsx';
import PanelCard from '../components/ui/kit/PanelCard';
import { useRequest } from '../hooks/useRequest';
import './BackupView.css';
import {
  type BackupProjectOption,
  createBackupBody,
  filterValueOf,
  projectLabel,
  parseProjectFilter,
  projectOfFilter,
} from './backupProjects';
import {
  BackupActions,
  BackupFilters,
  BulkDeleteDialog,
  RowConfirmDialog,
  backupColumns,
  useBackupFilters,
  type BackupRow,
  type RowConfirm,
} from './BackupViewParts';

type ProjectFilter = ReturnType<typeof parseProjectFilter>;

const dataTableStyles = {
  headRow: {
    style: {
      background: 'var(--progeo-surface)',
      borderBottomWidth: '0px',
      borderRadius: 11,
    },
  },
  headCells: {
    style: {
      fontSize: 10.5,
      letterSpacing: '.06em',
      textTransform: 'uppercase' as const,
      color: '#8B8383',
      fontWeight: 500,
    },
  },
  rows: {
    style: {
      fontSize: 13,
      color: 'var(--progeo-blue)',
      borderBottomColor: 'var(--progeo-track-soft)',
      minHeight: '48px',
    },
  },
  pagination: {
    style: {
      background: 'transparent',
      borderTopWidth: '0px',
      color: '#8B8383',
    },
  },
};

/** The (filtered) list - read again when the filters change. */
const useBackupList = (listQuery: string) => {
  const auth = useAuth();
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();
  const {
    data: loadedBackups,
    loading,
    reload: reloadList,
    setData: setBackups,
  } = useRequest<BackupRow[]>(`/v1/backup/?${listQuery}`, {
    auth,
    transform: (body) => (body?.elements || []) as BackupRow[],
    onError: (error) =>
      showErrorBar(enqueueSnackbar, t('backup_load_error', { reason: errorReason(error) })),
  });
  const backups = useMemo(() => loadedBackups ?? [], [loadedBackups]);
  return { backups, loading, reloadList, setBackups };
};

/** The filtered project as "4711 · Musterhaus" - null without a project filter. */
const useProjectFilterLabel = (projects: BackupProjectOption[], projectFilter: ProjectFilter) => {
  const { t } = useTranslation();
  const selectedProject = useMemo(
    () => projects.find((option) => filterValueOf(option.project) === projectFilter),
    [projects, projectFilter],
  );
  const filteredProject = projectOfFilter(projectFilter);
  return filteredProject !== null ? projectLabel(t, filteredProject, selectedProject?.name) : null;
};

/** The project suggestions - none when they can't be read. */
const useBackupProjects = () => {
  const auth = useAuth();
  const { data: loadedProjects, error: projectsError } = useRequest<BackupProjectOption[]>(
    `/v1/backup/projects/`,
    { auth, transform: (body) => (body?.projects || []) as BackupProjectOption[] },
  );
  return useMemo(
    () => (projectsError ? [] : (loadedProjects ?? [])),
    [loadedProjects, projectsError],
  );
};

/**
 * Fetches a short-lived signed link, then lets the browser download the
 * file natively - dumps can be several GB, too big to buffer as a blob.
 */
const useBackupDownload = () => {
  const auth = useAuth();
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();
  return (backup: BackupRow) =>
    new Promise<void>((resolve) => {
      void axiosConfig.perform_get(
        auth,
        `/v1/backup/${backup.id}/download/`,
        (response) => {
          const token = response?.data?.token as string | undefined;
          if (token) {
            const link = document.createElement('a');
            link.href = axiosConfig.holder.getUri({
              url: `/v1/backup/download/file/`,
              params: { token },
            });
            link.download = backup.name;
            link.click();
          }
          resolve();
        },
        (error) => {
          const reason = errorReason(error);
          showErrorBar(
            enqueueSnackbar,
            t('backup_download_error', { reason: `${backup.name}: ${reason}` }),
          );
          resolve();
        },
      );
    });
};

/** POST /v1/backup/<id>/delete/ for each backup - every failure told, done when all answered. */
const useDeleteMany = () => {
  const auth = useAuth();
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();
  return (targets: BackupRow[]) =>
    Promise.all(
      targets.map(
        (backup) =>
          new Promise<void>((resolve) => {
            void axiosConfig.perform_post(
              auth,
              `/v1/backup/${backup.id}/delete/`,
              {},
              () => resolve(),
              (error) => {
                const reason = errorReason(error);
                showErrorBar(
                  enqueueSnackbar,
                  t('backup_delete_error', { reason: `${backup.name}: ${reason}` }),
                );
                resolve();
              },
            );
          }),
      ),
    );
};

/**
 * The actions of the page and which one runs (`busyAction`): reload, create,
 * restore / delete one, delete or download the selected (else all shown:
 * `targets`) backups.
 */
const useBackupActions = ({
  listQuery,
  setBackups,
  reloadList,
  targets,
  selectedRows,
  clearSelection,
}: {
  listQuery: string;
  setBackups: (rows: BackupRow[]) => void;
  reloadList: () => Promise<unknown>;
  targets: BackupRow[];
  selectedRows: BackupRow[];
  clearSelection: () => void;
}) => {
  const auth = useAuth();
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();
  const startDownload = useBackupDownload();
  const deleteMany = useDeleteMany();
  const [busyAction, setBusyAction] = useState<string | null>(null);

  // The actions answer with the (filtered) list.
  const runAction = (
    key: string,
    url: string,
    successMessage: string,
    errorMessageKey: string,
    body: Record<string, unknown> = {},
  ) => {
    setBusyAction(key);
    void axiosConfig.perform_post(
      auth,
      `${url}${url.includes('?') ? '&' : '?'}${listQuery}`,
      body,
      (response) => {
        setBackups((response?.data?.elements || []) as BackupRow[]);
        showSuccessBar(enqueueSnackbar, successMessage);
        setBusyAction(null);
      },
      (error) => {
        showErrorBar(enqueueSnackbar, t(errorMessageKey, { reason: errorReason(error) }));
        setBusyAction(null);
      },
    );
  };

  /** Deletes the selected backups, else all shown ones (deleteAll carries the filters). */
  const bulkDelete = () => {
    if (!selectedRows.length) {
      runAction(
        'delete-all',
        `/v1/backup/deleteAll/`,
        t('backup_deleted_all'),
        'backup_delete_all_error',
      );
      return;
    }
    const targets = selectedRows;
    setBusyAction('delete-selected');
    void deleteMany(targets).then(() => {
      showSuccessBar(
        enqueueSnackbar,
        t('backup_deleted_selected', { count: targets.length }),
      );
      clearSelection();
      setBusyAction(null);
      void reloadList();
    });
  };

  /** A confirmed row action: restore (overwrites the database) or delete. */
  const runRowAction = ({ action, backup }: RowConfirm) =>
    action === 'restore'
      ? runAction(
          `restore-${backup.id}`,
          `/v1/backup/${backup.id}/restore/`,
          t('backup_restored', { name: backup.name }),
          'backup_restore_error',
        )
      : runAction(
          `delete-${backup.id}`,
          `/v1/backup/${backup.id}/delete/`,
          t('backup_deleted'),
          'backup_delete_error',
        );

  const downloadBackup = (backup: BackupRow) => {
    setBusyAction(`download-${backup.id}`);
    void startDownload(backup).then(() => setBusyAction(null));
  };

  // Downloads the selected backups, else every shown one (e.g. all of a day,
  // or the latest per project). One after another with a pause - browsers
  // drop downloads started in the same instant (and may ask once to allow
  // multiple downloads). Each gets a fresh token, so they never expire.
  const downloadBackups = async () => {
    setBusyAction('download-many');
    for (const [index, backup] of targets.entries()) {
      if (index > 0) {
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
      await startDownload(backup);
    }
    setBusyAction(null);
  };

  const reload = () =>
    runAction('reload', `/v1/backup/reload/`, t('backup_reloaded'), 'backup_reload_error');

  // Backs up the selected project's database, or "default" when no project
  // (or the main database) is selected.
  const create = (projectFilter: ProjectFilter) =>
    runAction(
      'create',
      `/v1/backup/create/`,
      t('backup_created'),
      'backup_create_error',
      createBackupBody(projectFilter),
    );

  return {
    busyAction,
    reload,
    create,
    isBulkBusy: busyAction === 'delete-all' || busyAction === 'delete-selected',
    isDownloading: busyAction === 'download-many',
    bulkDelete,
    runRowAction,
    downloadBackup,
    downloadBackups,
  };
};

const BackupView = () => {
  const { t } = useTranslation();
  const { hasPermission } = usePermissions();
  // Backend: delete/deleteAll require module_backup_delete.
  const canDelete = hasPermission('module_backup_delete');

  const [confirmOpen, setConfirmOpen] = useState(false);
  // A row's restore / delete, asked first: a restore overwrites a database.
  const [rowConfirm, setRowConfirm] = useState<RowConfirm | null>(null);
  const [selectedRows, setSelectedRows] = useState<BackupRow[]>([]);
  const [clearSelectionToggle, setClearSelectionToggle] = useState(false);
  const clearSelection = () => {
    setSelectedRows([]);
    setClearSelectionToggle((prev) => !prev);
  };

  const filters = useBackupFilters(clearSelection);
  const { projectFilter, listQuery } = filters;

  const { backups, loading, reloadList, setBackups } = useBackupList(listQuery);
  const projects = useBackupProjects();
  const hasSelection = selectedRows.length > 0;
  const actions = useBackupActions({
    listQuery,
    setBackups,
    reloadList,
    targets: hasSelection ? selectedRows : backups,
    selectedRows,
    clearSelection,
  });
  const { busyAction, isBulkBusy } = actions;
  const projectFilterLabel = useProjectFilterLabel(projects, projectFilter);

  const columns = backupColumns({
    t,
    busyAction,
    isBulkBusy,
    canDelete,
    onDownload: actions.downloadBackup,
    onConfirm: setRowConfirm,
  });

  return (
    <div className="backup-view" data-testid="page-backup">
      <BackupActions
        busyAction={busyAction}
        canDelete={canDelete}
        bulkBusy={isBulkBusy}
        projectLabel={projectFilterLabel}
        selectedCount={selectedRows.length}
        onReload={actions.reload}
        onCreate={() => actions.create(projectFilter)}
        onBulkDelete={() => setConfirmOpen(true)}
      />

      <PanelCard title={t('backup_available')} testId="backup-list">
        <BackupFilters
          filters={filters}
          projects={projects}
          projectTitle={projectFilterLabel}
          downloadLabel={
            hasSelection
              ? t('backup_download_selected', { count: selectedRows.length })
              : t('backup_download_shown', { count: backups.length })
          }
          downloadDisabled={actions.isDownloading || backups.length === 0}
          onDownload={() => void actions.downloadBackups()}
        />
        <SearchableDataTable
          columns={columns}
          data={backups}
          hideSearch
          pagination
          progressPending={loading}
          highlightOnHover
          dense
          // Row selection feeds "download selected" and "delete selected".
          selectableRows
          onSelectedRowsChange={({ selectedRows: rows }) => setSelectedRows(rows)}
          clearSelectedRows={clearSelectionToggle}
          noDataComponent={
            <div className="backup-empty" data-testid="backup-empty">
              {t('backup_empty')}
            </div>
          }
          customStyles={dataTableStyles}
        />
      </PanelCard>

      <BulkDeleteDialog
        show={confirmOpen}
        selected={selectedRows}
        shown={backups}
        busy={isBulkBusy}
        onConfirm={() => {
          setConfirmOpen(false);
          actions.bulkDelete();
        }}
        onCancel={() => setConfirmOpen(false)}
      />

      <RowConfirmDialog
        confirm={rowConfirm}
        onRun={actions.runRowAction}
        onClose={() => setRowConfirm(null)}
      />
    </div>
  );
};

export default BackupView;
