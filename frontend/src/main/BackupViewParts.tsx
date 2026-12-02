import { useState } from 'react';
import type { TableColumn } from 'react-data-table-component';
import { useSearchParams } from 'react-router';
import { Trans, useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import ConfirmDialog from '../components/ui/kit/ConfirmDialog';
import PanelCard from '../components/ui/kit/PanelCard';
import PillButton from '../components/ui/kit/PillButton';
import DeleteIconButton from '../components/ui/kit/DeleteIconButton';
import { formatDate } from './dateFormat';
import { repeatedTestId } from '../testIds';
import {
  type BackupProject,
  type BackupProjectOption,
  backupListQuery,
  filterValueOf,
  parseDateFilter,
  parseProjectFilter,
  projectLabel,
} from './backupProjects';

/* The filters, columns and confirmations of the backup page (BackupView.tsx). */

export type BackupRow = {
  id: number;
  name: string;
  size: string | null;
  is_compressed: boolean;
  created_at: string | null;
  // Database the dump belongs to and its project - see backupProjects.ts.
  database: string | null;
  project: BackupProject;
  project_name: string | null;
};

/** A row's restore / delete, asked first: a restore overwrites a database. */
export type RowConfirm = { action: 'restore' | 'delete'; backup: BackupRow };

/**
 * The filters live in the URL (?project=4711&date=2026-10-24&latest=1), so
 * a filtered view can be linked. The backend filters - list, reload and
 * deleteAll all carry them, so "delete all" never reaches beyond the shown
 * backups. `onChange` after every change (the selection is dropped).
 */
export const useBackupFilters = (onChange: () => void) => {
  const [searchParams, setSearchParams] = useSearchParams();
  const projectFilter = parseProjectFilter(searchParams.get('project'));
  const dateFilter = parseDateFilter(searchParams.get('date'));
  const latestOnly = searchParams.get('latest') === '1';

  const changeFilters = (changes: Record<string, string | null>) => {
    setSearchParams(
      (prev) => {
        const params = new URLSearchParams(prev);
        Object.entries(changes).forEach(([key, value]) => {
          if (value) {
            params.set(key, value);
          } else {
            params.delete(key);
          }
        });
        return params;
      },
      { replace: true },
    );
    onChange();
  };

  return {
    projectFilter,
    dateFilter,
    latestOnly,
    listQuery: backupListQuery({ project: projectFilter, date: dateFilter, latest: latestOnly }),
    hasFilter: Boolean(projectFilter || dateFilter || latestOnly),
    changeFilters,
  };
};
type BackupFilterState = ReturnType<typeof useBackupFilters>;

/**
 * The project field: a project id typed (or picked from the suggestions,
 * which also match location names) instead of scrolling a long dropdown.
 */
const ProjectFilterInput = ({
  filters,
  projects,
  title,
}: {
  filters: BackupFilterState;
  projects: BackupProjectOption[];
  title: string | null;
}) => {
  const { t } = useTranslation();
  const { projectInput, applyProjectInput, onProjectInputChange } = useProjectInput(filters, projects);

  return (
    <>
      <input
        id="backup-project-filter"
        className="form-control form-control-sm backup-project-input"
        list="backup-project-options"
        data-testid="backup-filter-project"
        placeholder={t('backup_project_all')}
        title={title ?? undefined}
        value={projectInput}
        onChange={(event) => onProjectInputChange(event.target.value)}
        onBlur={(event) => applyProjectInput(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            applyProjectInput(event.currentTarget.value);
          }
        }}
      />
      <datalist id="backup-project-options">
        {projects.map((option) => (
          <option key={option.database} value={filterValueOf(option.project)}>
            {projectLabel(t, option.project, option.name, option.database)}
          </option>
        ))}
      </datalist>
    </>
  );
};

/** The project field's typed text and when it becomes the filter. */
const useProjectInput = (filters: BackupFilterState, projects: BackupProjectOption[]) => {
  const { projectFilter, changeFilters } = filters;
  // Typed text of the project field - applied on Enter/blur or when it
  // matches a project, so half-typed ids don't trigger requests.
  const [projectInput, setProjectInput] = useState<string>(projectFilter);
  // A changed URL filter resets the typed text (adjusted during render, no effect).
  const [inputFilter, setInputFilter] = useState(projectFilter);
  if (inputFilter !== projectFilter) {
    setInputFilter(projectFilter);
    setProjectInput(projectFilter);
  }

  const applyProjectInput = (value: string) => {
    const next = parseProjectFilter(value.trim());
    // Unparseable text (e.g. a half-typed name) keeps the current filter.
    if (next !== projectFilter && (next || !value.trim())) {
      changeFilters({ project: next });
    } else {
      setProjectInput(projectFilter);
    }
  };

  const onProjectInputChange = (value: string) => {
    setProjectInput(value);
    // Picked from the suggestions (or typed out in full) - apply right away.
    if (projects.some((option) => filterValueOf(option.project) === value)) {
      changeFilters({ project: value });
    }
  };
  return { projectInput, applyProjectInput, onProjectInputChange };
};

/** The day field and "latest only". */
const DayFilters = ({ filters }: { filters: BackupFilterState }) => {
  const { t } = useTranslation();
  const { changeFilters } = filters;
  return (
    <>
      <label htmlFor="backup-date-filter" className="backup-filter-label backup-filter-label--spaced">
        {t('backup_filter_date')}
      </label>
      <input
        id="backup-date-filter"
        type="date"
        className="form-control form-control-sm backup-date-input"
        data-testid="backup-filter-date"
        value={filters.dateFilter}
        onChange={(event) => changeFilters({ date: parseDateFilter(event.target.value) })}
      />
      <label className="backup-latest">
        <input
          type="checkbox"
          className="form-check-input backup-latest-check"
          data-testid="backup-filter-latest"
          checked={filters.latestOnly}
          onChange={(event) => changeFilters({ latest: event.target.checked ? '1' : null })}
        />
        {t('backup_filter_latest')}
      </label>
    </>
  );
};

/** Project, day and "latest only" - and downloading the selected (else the shown) backups. */
export const BackupFilters = ({
  filters,
  projects,
  projectTitle,
  downloadLabel,
  downloadDisabled,
  onDownload,
}: {
  filters: BackupFilterState;
  projects: BackupProjectOption[];
  projectTitle: string | null;
  downloadLabel: string;
  downloadDisabled: boolean;
  onDownload: () => void;
}) => {
  const { t } = useTranslation();
  const { changeFilters } = filters;
  return (
    <div className="backup-filters" data-testid="backup-filters">
      <label htmlFor="backup-project-filter" className="backup-filter-label">
        {t('backup_filter_project')}
      </label>
      {/* Type a project id (or pick from the suggestions, which also
          match location names) instead of scrolling a long dropdown. */}
      <ProjectFilterInput filters={filters} projects={projects} title={projectTitle} />
      <DayFilters filters={filters} />
      {filters.hasFilter && (
        <button
          type="button"
          onClick={() => changeFilters({ project: null, date: null, latest: null })}
          className="backup-small-button"
          data-testid="backup-filter-clear"
        >
          {t('backup_filter_clear')}
        </button>
      )}
      <button
        type="button"
        onClick={onDownload}
        disabled={downloadDisabled}
        className="backup-button backup-button--primary backup-button--download"
        data-testid="backup-download-many"
      >
        {downloadLabel}
      </button>
    </div>
  );
};

/** The backup table's columns: name (downloads it), project, date, size, compressed, actions. */
export const backupColumns = ({
  t,
  busyAction,
  isBulkBusy,
  canDelete,
  onDownload,
  onConfirm,
}: {
  t: TFunction;
  busyAction: string | null;
  isBulkBusy: boolean;
  canDelete: boolean;
  onDownload: (backup: BackupRow) => void;
  onConfirm: (confirm: RowConfirm) => void;
}): TableColumn<BackupRow>[] => [
  {
    name: t('backup_col_name'),
    selector: (row) => row.name,
    sortable: true,
    grow: 3,
    minWidth: '260px',
    wrap: true,
    cell: (row) => (
      <button
        type="button"
        onClick={() => onDownload(row)}
        disabled={busyAction === `download-${row.id}`}
        title={t('backup_download')}
        className={busyAction === `download-${row.id}` ? 'backup-name backup-name--busy' : 'backup-name'}
        {...repeatedTestId('backup-download', row.id)}
      >
        {row.name}
      </button>
    ),
  },
  {
    name: t('backup_col_project'),
    selector: (row) => projectLabel(t, row.project, row.project_name, row.database),
    sortable: true,
    grow: 2,
    minWidth: '200px',
    wrap: true,
  },
  {
    name: t('backup_col_date'),
    selector: (row) => row.created_at || '',
    sortable: true,
    cell: (row) => <span>{formatDate(row.created_at)}</span>,
    width: '150px',
  },
  {
    name: t('backup_col_size'),
    selector: (row) => row.size || '',
    sortable: true,
    width: '90px',
  },
  {
    name: t('backup_col_compressed'),
    selector: (row) => (row.is_compressed ? 1 : 0),
    sortable: true,
    cell: (row) => (
      <span className={row.is_compressed ? 'backup-compressed backup-compressed--yes' : 'backup-compressed'}>
        {row.is_compressed
          ? t('backup_compressed_yes')
          : t('backup_compressed_no')}
      </span>
    ),
    width: '125px',
  },
  {
    name: t('backup_col_actions'),
    cell: (row) => (
      <div className="backup-row-actions">
        <button
          type="button"
          onClick={() => onConfirm({ action: 'restore', backup: row })}
          disabled={isBulkBusy || busyAction === `restore-${row.id}`}
          className="backup-small-button"
          {...repeatedTestId('backup-restore', row.id)}
        >
          {t('backup_restore')}
        </button>
        {canDelete && (
          <DeleteIconButton
            label={t('backup_delete')}
            onClick={() => onConfirm({ action: 'delete', backup: row })}
            disabled={isBulkBusy || busyAction === `delete-${row.id}`}
            testId="backup-delete"
            testKey={row.id}
          />
        )}
      </div>
    ),
    width: '180px',
  },
];

/** Reload, create (for the filtered project) and delete selected / all. */
export const BackupActions = ({
  busyAction,
  canDelete,
  bulkBusy,
  projectLabel: project,
  selectedCount,
  onReload,
  onCreate,
  onBulkDelete,
}: {
  busyAction: string | null;
  canDelete: boolean;
  bulkBusy: boolean;
  /** The filtered project, null without a project filter. */
  projectLabel: string | null;
  selectedCount: number;
  onReload: () => void;
  onCreate: () => void;
  onBulkDelete: () => void;
}) => {
  const { t } = useTranslation();
  return (
    <PanelCard title={t('backup_actions')} testId="backup-actions">
      <div className="backup-actions">
        <PillButton
          label={t('backup_reload')}
          onClick={onReload}
          disabled={busyAction === 'reload'}
          testId="backup-reload"
        />
        {/* Backs up the selected project's database, or "default" when no
            project (or the main database) is selected. */}
        <button
          type="button"
          onClick={onCreate}
          disabled={busyAction === 'create'}
          className="backup-button backup-button--primary"
          data-testid="backup-create"
        >
          {project ? t('backup_create_for', { project }) : t('backup_create')}
        </button>
        {canDelete && (
          <button
            type="button"
            onClick={onBulkDelete}
            disabled={bulkBusy}
            className="backup-button backup-button--danger"
            data-testid="backup-delete-bulk"
          >
            {selectedCount > 0
              ? t('backup_delete_selected', { count: selectedCount })
              : t('backup_delete_all')}
          </button>
        )}
      </div>
    </PanelCard>
  );
};

/** "Delete selected" / "delete all": the backups it reaches, listed. */
export const BulkDeleteDialog = ({
  show,
  selected,
  shown,
  busy,
  onConfirm,
  onCancel,
}: {
  show: boolean;
  /** The selected backups - none: all shown ones. */
  selected: BackupRow[];
  shown: BackupRow[];
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) => {
  const { t } = useTranslation();
  const hasSelection = selected.length > 0;
  return (
    <ConfirmDialog
      show={show}
      title={
        hasSelection
          ? t('backup_delete_selected_confirm_title', { count: selected.length })
          : t('backup_delete_all_confirm_title')
      }
      message={
        <div>
          <div>
            {hasSelection
              ? t('backup_delete_selected_confirm_body')
              : t('backup_delete_all_confirm_body')}
          </div>
          <ul className="backup-confirm-list" data-testid="backup-delete-confirm-list">
            {(hasSelection ? selected : shown).map((backup) => (
              <li key={backup.id} {...repeatedTestId('backup-delete-confirm-item', backup.id)}>
                <strong>{backup.name}</strong>
              </li>
            ))}
          </ul>
        </div>
      }
      confirmLabel={t('backup_confirm_yes')}
      cancelLabel={t('backup_confirm_cancel')}
      onConfirm={onConfirm}
      onCancel={onCancel}
      confirming={busy}
      testId="backup-delete-confirm"
    />
  );
};

/** A row's restore or delete, asked first. */
export const RowConfirmDialog = ({
  confirm,
  onRun,
  onClose,
}: {
  confirm: RowConfirm | null;
  onRun: (confirm: RowConfirm) => void;
  onClose: () => void;
}) => {
  const { t } = useTranslation();
  const restore = confirm?.action === 'restore';
  return (
    <ConfirmDialog
      show={confirm !== null}
      title={restore ? t('backup_restore_confirm_title') : t('backup_delete_one_confirm_title')}
      message={
        confirm ? (
          // The backup's name, date, size and database in bold - what the user has to check.
          <Trans
            i18nKey={restore ? 'backup_restore_confirm_body' : 'backup_delete_one_confirm_body'}
            values={{
              name: confirm.backup.name,
              date: formatDate(confirm.backup.created_at),
              size: confirm.backup.size || '–',
              target: projectLabel(
                t,
                confirm.backup.project,
                confirm.backup.project_name,
                confirm.backup.database,
              ),
            }}
            components={{ strong: <strong /> }}
          />
        ) : (
          ''
        )
      }
      confirmLabel={restore ? t('backup_restore_confirm_yes') : t('backup_confirm_yes')}
      cancelLabel={t('backup_confirm_cancel')}
      onConfirm={() => {
        if (confirm) {
          onRun(confirm);
        }
        onClose();
      }}
      onCancel={onClose}
      testId={restore ? 'backup-restore-dialog' : 'backup-delete-dialog'}
    />
  );
};
