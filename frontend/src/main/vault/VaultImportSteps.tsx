import type { ChangeEvent } from 'react';
import { useMemo } from 'react';
import { Alert, Badge, ProgressBar } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';
import SearchableDataTable, {
  type SearchableColumn,
} from '../../components/ui/kit/SearchableDataTable';
import { repeatedTestId } from '../../testIds';
import type { ImportOutcome } from './browserImport';
import { hostsOf } from './hosts';
import { messageOf } from './vaultMessages';
import { ErrorNote } from './VaultParts';
import type { ImportRow, ImportStep } from './useVaultImport';

/**
 * The steps of VaultImportModal: the file picked, the logins found in it,
 * the import running and what came of it.
 */

/** How to export the browser's passwords, and the file field. */
export const ImportChoose = ({
  vaultName,
  problem,
  onFile,
}: {
  vaultName: string;
  problem: Extract<ImportStep, { at: 'choose' }>['problem'];
  onFile: (event: ChangeEvent<HTMLInputElement>) => void;
}) => {
  const { t } = useTranslation();
  return (
    <>
      <p className="vault-text">
        {t('vault_import_text', { vault: vaultName })}
      </p>
      <ol className="vault-steps">
        <li>{t('vault_import_how_chrome')}</li>
        <li>{t('vault_import_how_edge')}</li>
        <li>{t('vault_import_how_firefox')}</li>
      </ol>
      <Alert variant="warning" className="vault-note">
        {t('vault_import_file_warning')}
      </Alert>
      <div className="progeo-field">
        <label className="progeo-field-label" htmlFor="vault-import-file">
          {t('vault_import_file')}
        </label>
        <input
          id="vault-import-file"
          className="form-control form-control-sm"
          type="file"
          accept=".csv,text/csv"
          onChange={onFile}
          data-testid="vault-import-file"
        />
      </div>
      {problem && (
        <Alert
          variant="danger"
          className="vault-note"
          data-testid="vault-import-problem"
        >
          {t(`vault_import_problem_${problem}`)}
        </Alert>
      )}
    </>
  );
};

const useImportColumns = () => {
  const { t } = useTranslation();
  return useMemo<SearchableColumn<ImportRow>[]>(
    () => [
      {
        id: 'name',
        name: t('vault_item_name'),
        selector: (row) => row.meta.name,
        cell: (row) => (
          <span
            className="fw-bold"
            {...repeatedTestId('vault-import-row', row.key)}
          >
            {row.meta.name}
          </span>
        ),
        sortable: true,
        grow: 2,
      },
      {
        id: 'address',
        name: t('vault_item_address'),
        selector: (row) => hostsOf(row.meta.urls)[0] ?? '',
        sortable: true,
        grow: 2,
      },
      {
        id: 'username',
        name: t('vault_item_username'),
        selector: (row) => row.meta.username ?? '',
        sortable: true,
        grow: 2,
      },
      {
        id: 'state',
        name: '',
        selector: (row) => (row.exists ? 1 : 0),
        searchText: (row) => (row.exists ? t('vault_import_exists') : ''),
        cell: (row) =>
          row.exists && (
            <Badge
              bg="secondary"
              {...repeatedTestId('vault-import-exists', row.key)}
            >
              {t('vault_import_exists')}
            </Badge>
          ),
        sortable: true,
      },
    ],
    [t],
  );
};

/** The logins of the file - never a password - to tick for the import. */
export const ImportReview = ({
  step,
  rows,
  selected,
  onSelect,
  chosen,
  room,
}: {
  step: Extract<ImportStep, { at: 'review' }>;
  rows: ImportRow[];
  selected: ReadonlySet<number>;
  onSelect: (selected: ReadonlySet<number>) => void;
  /** How many are ticked. */
  chosen: number;
  /** How many more items the vault takes. */
  room: number;
}) => {
  const { t } = useTranslation();
  const columns = useImportColumns();
  return (
    <div className="vault-form" data-testid="vault-import-review">
      <p className="vault-text">
        {t('vault_import_found', {
          count: step.file.entries.length,
          file: step.fileName,
        })}{' '}
        {step.file.withoutPassword > 0 &&
          t('vault_import_without_password', {
            count: step.file.withoutPassword,
          })}{' '}
        {step.file.repeated > 0 &&
          t('vault_import_repeated', { count: step.file.repeated })}
      </p>
      <SearchableDataTable
        columns={columns}
        data={rows}
        testId="vault-import-rows"
        selection={{
          rowKey: (row) => row.key,
          selected,
          onChange: onSelect,
          toggleOnRowClick: false,
        }}
        labels={{
          placeholder: t('vault_search'),
          count: (shown: number, total: number) =>
            t('vault_search_count', { shown, total }),
          noMatches: t('vault_search_none'),
        }}
        defaultSortFieldId="name"
        pagination
        paginationPerPage={10}
        mobileColumns={['name', 'state']}
      />
      <span className="vault-hint">{t('vault_import_exists_hint')}</span>
      {chosen > room && (
        <Alert
          variant="danger"
          className="vault-note"
          data-testid="vault-import-full"
        >
          {t('vault_import_too_many', { room })}
        </Alert>
      )}
    </div>
  );
};

/** How far the import is. */
export const ImportRunning = ({ done, total }: { done: number; total: number }) => {
  const { t } = useTranslation();
  return (
    <div className="vault-progress" data-testid="vault-import-running">
      <ProgressBar now={Math.round((done / Math.max(1, total)) * 100)} />
      <span>{t('vault_import_running', { done, total })}</span>
    </div>
  );
};

/** The logins the server did not take, each with its reason. */
const ImportFailures = ({ failed }: { failed: ImportOutcome['failed'] }) => {
  const { t } = useTranslation();
  return (
    <div data-testid="vault-import-failed">
      <span className="vault-hint vault-hint--warn">
        {t('vault_import_failed', { count: failed.length })}
      </span>
      <ul className="vault-steps">
        {failed.map(({ entry, error }) => (
          <li key={entry.key}>
            <strong>{entry.meta.name}</strong>
            {entry.meta.username ? ` (${entry.meta.username})` : ''}: {messageOf(t, error)}
          </li>
        ))}
      </ul>
    </div>
  );
};

/** What came of the import - and what to do with the file and the browser now. */
export const ImportDone = ({ outcome, vaultName }: { outcome: ImportOutcome; vaultName: string }) => {
  const { t } = useTranslation();
  return (
    <div className="vault-form" data-testid="vault-import-done">
      <Alert
        variant={outcome.imported ? 'success' : 'warning'}
        className="vault-note"
        data-testid="vault-import-result"
      >
        {t('vault_import_done', { count: outcome.imported, vault: vaultName })}
      </Alert>
      {outcome.stoppedBy !== null && (
        <>
          <ErrorNote error={outcome.stoppedBy} testId="vault-import-stopped" />
          <span className="vault-hint vault-hint--warn">
            {t('vault_import_left', { count: outcome.left })}
          </span>
        </>
      )}
      {outcome.failed.length > 0 && <ImportFailures failed={outcome.failed} />}
      {outcome.imported > 0 && (
        <div className="vault-section">
          <div className="vault-section-title">
            {t('vault_import_after_title')}
          </div>
          <ol className="vault-steps">
            <li>{t('vault_import_after_file')}</li>
            <li>{t('vault_import_after_browser')}</li>
            <li>{t('vault_import_after_off')}</li>
          </ol>
        </div>
      )}
    </div>
  );
};
