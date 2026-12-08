import { type ChangeEvent, useMemo, useState } from 'react';
import { Alert, Badge, Button, Modal, ProgressBar } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';
import SearchableDataTable, {
  type SearchableColumn,
} from '../../components/ui/kit/SearchableDataTable';
import { repeatedTestId } from '../../testIds';
import {
  alreadyIn,
  IMPORT_MAX_BYTES,
  type ImportEntry,
  importEntries,
  type ImportFile,
  type ImportOutcome,
  readLoginExport,
} from './browserImport';
import { hostsOf } from './hosts';
import type { Item, VaultEntry } from './vaultClient';
import { messageOf } from './vaultMessages';
import { ErrorNote } from './VaultParts';
import type { VaultSession } from './vaultSession';

/**
 * Bring the passwords a browser has saved into a vault: the user exports
 * them from the browser's password manager (a CSV file) and picks the file
 * here. It is read in this page only; every login is encrypted like an item
 * typed in by hand. The list shows what was found - never a password.
 */

type Row = ImportEntry & { exists: boolean };

type Props = {
  session: VaultSession;
  vault: VaultEntry;
  vaultName: string;
  /** The items the vault has - what is in it already is not offered again. */
  items: readonly Item[];
  /** The most items a vault holds (the policy's limit). */
  limit: number;
  onHide: () => void;
  /** Items were added. */
  onImported: () => void;
};

type Step =
  | { at: 'choose'; problem: 'unreadable' | 'too_large' | 'empty' | null }
  | { at: 'review'; file: ImportFile; fileName: string }
  | { at: 'running'; done: number; total: number }
  | { at: 'done'; outcome: ImportOutcome };

const VaultImportModal = ({
  session,
  vault,
  vaultName,
  items,
  limit,
  onHide,
  onImported,
}: Props) => {
  const { t } = useTranslation();
  const [step, setStep] = useState<Step>({ at: 'choose', problem: null });
  const [selected, setSelected] = useState<ReadonlySet<number>>(new Set());

  const rows = useMemo<Row[]>(
    () =>
      step.at === 'review'
        ? step.file.entries.map((entry) => ({
            ...entry,
            exists: alreadyIn(entry, items),
          }))
        : [],
    [step, items],
  );

  const columns = useMemo<SearchableColumn<Row>[]>(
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

  const choose = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) {
      return;
    }
    if (file.size > IMPORT_MAX_BYTES) {
      setStep({ at: 'choose', problem: 'too_large' });
      return;
    }
    try {
      const read = readLoginExport(await file.text());
      if (!read.entries.length) {
        setStep({ at: 'choose', problem: 'empty' });
        return;
      }
      setSelected(
        new Set(
          read.entries
            .filter((entry) => !alreadyIn(entry, items))
            .map((entry) => entry.key),
        ),
      );
      setStep({ at: 'review', file: read, fileName: file.name });
    } catch {
      setStep({ at: 'choose', problem: 'unreadable' });
    }
  };

  const chosen = rows.filter((row) => selected.has(row.key));
  const room = Math.max(0, limit - items.length);

  const run = async () => {
    const entries = chosen;
    setStep({ at: 'running', done: 0, total: entries.length });
    const outcome = await importEntries(
      entries,
      (entry) =>
        session.run((client) =>
          client.createItem(vault.id, entry.meta, entry.secret),
        ),
      (done) => setStep({ at: 'running', done, total: entries.length }),
    );
    // The passwords read from the file are let go of here.
    setSelected(new Set());
    setStep({ at: 'done', outcome });
    if (outcome.imported) {
      onImported();
    }
  };

  return (
    <Modal
      show
      onHide={step.at === 'running' ? undefined : onHide}
      backdrop="static"
      dialogClassName="vault-modal vault-modal--wide"
      data-testid="vault-import"
    >
      <Modal.Header closeButton={step.at !== 'running'}>
        <Modal.Title>{t('vault_import_title')}</Modal.Title>
      </Modal.Header>
      <Modal.Body className="vault-form">
        {step.at === 'choose' && (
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
                onChange={(event) => void choose(event)}
                data-testid="vault-import-file"
              />
            </div>
            {step.problem && (
              <Alert
                variant="danger"
                className="vault-note"
                data-testid="vault-import-problem"
              >
                {t(`vault_import_problem_${step.problem}`)}
              </Alert>
            )}
          </>
        )}

        {step.at === 'review' && (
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
                onChange: setSelected,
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
            {chosen.length > room && (
              <Alert
                variant="danger"
                className="vault-note"
                data-testid="vault-import-full"
              >
                {t('vault_import_too_many', { room })}
              </Alert>
            )}
          </div>
        )}

        {step.at === 'running' && (
          <div className="vault-progress" data-testid="vault-import-running">
            <ProgressBar
              now={Math.round((step.done / Math.max(1, step.total)) * 100)}
            />
            <span>
              {t('vault_import_running', {
                done: step.done,
                total: step.total,
              })}
            </span>
          </div>
        )}

        {step.at === 'done' && (
          <div className="vault-form" data-testid="vault-import-done">
            <Alert
              variant={step.outcome.imported ? 'success' : 'warning'}
              className="vault-note"
              data-testid="vault-import-result"
            >
              {t('vault_import_done', {
                count: step.outcome.imported,
                vault: vaultName,
              })}
            </Alert>
            {step.outcome.stoppedBy !== null && (
              <>
                <ErrorNote
                  error={step.outcome.stoppedBy}
                  testId="vault-import-stopped"
                />
                <span className="vault-hint vault-hint--warn">
                  {t('vault_import_left', { count: step.outcome.left })}
                </span>
              </>
            )}
            {step.outcome.failed.length > 0 && (
              <div data-testid="vault-import-failed">
                <span className="vault-hint vault-hint--warn">
                  {t('vault_import_failed', {
                    count: step.outcome.failed.length,
                  })}
                </span>
                <ul className="vault-steps">
                  {step.outcome.failed.map(({ entry, error }) => (
                    <li key={entry.key}>
                      <strong>{entry.meta.name}</strong>
                      {entry.meta.username
                        ? ` (${entry.meta.username})`
                        : ''}: {messageOf(t, error)}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {step.outcome.imported > 0 && (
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
        )}
      </Modal.Body>
      <Modal.Footer>
        {step.at === 'review' && (
          <>
            <Button
              variant="outline-secondary"
              onClick={() => setStep({ at: 'choose', problem: null })}
            >
              {t('vault_import_other_file')}
            </Button>
            <Button
              variant="primary"
              disabled={!chosen.length || chosen.length > room}
              onClick={() => void run()}
              data-testid="vault-import-submit"
            >
              {t('vault_import_submit', { count: chosen.length })}
            </Button>
          </>
        )}
        {step.at !== 'review' && (
          <Button
            variant="outline-secondary"
            onClick={onHide}
            disabled={step.at === 'running'}
            data-testid="vault-import-close"
          >
            {t(step.at === 'done' ? 'vault_close' : 'vault_cancel')}
          </Button>
        )}
      </Modal.Footer>
    </Modal>
  );
};

export default VaultImportModal;
