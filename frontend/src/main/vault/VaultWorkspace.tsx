import { type FormEvent, useCallback, useMemo, useState } from 'react';
import { Alert, Badge, Button, Form, Modal, Spinner } from 'react-bootstrap';
import {
  ExclamationTriangle,
  People,
  PersonLock,
  PlusLg,
  Search,
  Upload,
} from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import { useSnackbar } from 'notistack';
import LabeledInput from '../../components/ui/kit/LabeledInput';
import PanelCard from '../../components/ui/kit/PanelCard';
import PillButton from '../../components/ui/kit/PillButton';
import SearchableDataTable from '../../components/ui/kit/SearchableDataTable';
import { repeatedTestId } from '../../testIds';
import { hostOf } from './hosts';
import { useVaultData } from './useVaultData';
import type { StatusAnswer } from './vaultApi';
import { type Item, KeysChanged, type VaultEntry } from './vaultClient';
import VaultImportModal from './VaultImportModal';
import { ItemActions, itemColumns } from './vaultItemColumns';
import VaultItemModal, { useCopy } from './VaultItemModal';
import VaultMembersModal, {
  KeyCheck,
  type KeyCheckState,
  keyCheckOf,
} from './VaultMembersModal';
import { messageOf } from './vaultMessages';
import { ErrorNote } from './VaultParts';
import type { VaultSession } from './vaultSession';

/** The open vault: the user's vaults, the items of the one picked, logins for an address. */

const useVaultName = () => {
  const { t } = useTranslation();
  return useCallback(
    (vault: VaultEntry) =>
      vault.kind === 'personal'
        ? t('vault_personal')
        : (vault.name ?? t('vault_name_unreadable')),
    [t],
  );
};

/** Fetch one item's secret and copy its password - the one request the audit log notes. */
const useCopyActions = (session: VaultSession) => {
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();
  const copy = useCopy();
  const onCopyUsername = useCallback(
    (item: Item) => void copy(item.meta?.username ?? '', false),
    [copy],
  );
  const onCopyPassword = useCallback(
    async (item: Item) => {
      try {
        const full = await session.run((client) => client.item(item.id));
        if (full.problem) {
          throw full.problem;
        }
        if (!full.secret?.password) {
          enqueueSnackbar(t('vault_no_password'), { variant: 'info' });
          return;
        }
        await copy(full.secret.password);
      } catch (failure) {
        enqueueSnackbar(messageOf(t, failure), { variant: 'error' });
      }
    },
    [session, copy, enqueueSnackbar, t],
  );
  return { onCopyUsername, onCopyPassword };
};

const NewVaultDialog = ({
  session,
  onHide,
  onCreated,
}: {
  session: VaultSession;
  onHide: () => void;
  onCreated: (id: string) => void;
}) => {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim() || busy) {
      return;
    }
    setBusy(true);
    try {
      onCreated(await session.run((client) => client.createVault(name)));
      onHide();
    } catch (failure) {
      setError(failure);
      setBusy(false);
    }
  };

  return (
    <Modal
      show
      onHide={busy ? undefined : onHide}
      data-testid="vault-new-dialog"
    >
      <Form onSubmit={(event) => void submit(event)}>
        <Modal.Header closeButton>
          <Modal.Title>{t('vault_new')}</Modal.Title>
        </Modal.Header>
        <Modal.Body className="vault-form">
          <p className="vault-text">{t('vault_new_text')}</p>
          <LabeledInput
            label={t('vault_name')}
            value={name}
            onChange={setName}
            maxLength={100}
            testId="vault-new-name"
          />
          <ErrorNote error={error} />
        </Modal.Body>
        <Modal.Footer>
          <Button variant="outline-secondary" onClick={onHide} disabled={busy}>
            {t('vault_cancel')}
          </Button>
          <Button
            type="submit"
            variant="primary"
            disabled={busy || !name.trim()}
            data-testid="vault-new-submit"
          >
            {busy && <Spinner size="sm" className="me-2" />}
            {t('vault_create')}
          </Button>
        </Modal.Footer>
      </Form>
    </Modal>
  );
};

/**
 * "Which logins do I have for this page?" - asked with tags only this
 * browser can compute: the server learns neither the address nor which item
 * fits (vaultClient.lookup).
 */
const LookupPanel = ({
  session,
  vaults,
  onOpen,
}: {
  session: VaultSession;
  vaults: VaultEntry[];
  onOpen: (item: Item) => void;
}) => {
  const { t } = useTranslation();
  const vaultName = useVaultName();
  const actions = useCopyActions(session);
  const [address, setAddress] = useState('');
  const [found, setFound] = useState<Item[] | null>(null);
  const [asked, setAsked] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const host = hostOf(address);
    if (!host || busy) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      setFound(await session.run((client) => client.lookup(address)));
      setAsked(host);
    } catch (failure) {
      setFound(null);
      setError(failure);
    } finally {
      setBusy(false);
    }
  };

  return (
    <PanelCard
      title={t('vault_lookup_title')}
      testId="vault-lookup"
      foldable={false}
    >
      <Form className="vault-inline" onSubmit={(event) => void submit(event)}>
        <LabeledInput
          label={t('vault_lookup_address')}
          value={address}
          onChange={setAddress}
          testId="vault-lookup-address"
        />
        <Button
          type="submit"
          size="sm"
          variant="primary"
          disabled={busy || !hostOf(address)}
          data-testid="vault-lookup-submit"
        >
          <Search size={12} /> {t('vault_lookup_submit')}
        </Button>
      </Form>
      <span className="vault-hint">{t('vault_lookup_hint')}</span>
      <ErrorNote error={error} />
      {found !== null && (
        <ul className="vault-found" data-testid="vault-lookup-results">
          {found.length === 0 && (
            <li className="vault-hint" data-testid="vault-lookup-none">
              {t('vault_lookup_none', { host: asked })}
            </li>
          )}
          {found.map((item) => {
            const vault = vaults.find((entry) => entry.id === item.vaultId);
            return (
              <li key={item.id} {...repeatedTestId('vault-found', item.id)}>
                <button
                  type="button"
                  className="vault-found-open"
                  onClick={() => onOpen(item)}
                >
                  <strong>{item.meta?.name}</strong>
                  <span>{item.meta?.username}</span>
                  <span className="vault-hint">
                    {vault ? vaultName(vault) : ''}
                  </span>
                </button>
                <ItemActions item={item} t={t} {...actions} />
              </li>
            );
          })}
        </ul>
      )}
    </PanelCard>
  );
};

type Props = { session: VaultSession; status: StatusAnswer };

const VaultWorkspace = ({ session, status }: Props) => {
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();
  const data = useVaultData(session);
  const vaultName = useVaultName();
  const actions = useCopyActions(session);
  const [opened, setOpened] = useState<{
    vault: VaultEntry;
    itemId: string | null;
  } | null>(null);
  const [members, setMembers] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [importing, setImporting] = useState<VaultEntry | null>(null);
  const [check, setCheck] = useState<KeyCheckState | null>(null);
  const columns = useMemo(() => itemColumns(t, actions), [t, actions]);
  const { vault, vaults, items, loadVaults, loadItems } = data;

  const openItem = (item: Item) => {
    const owner = vaults?.find((entry) => entry.id === item.vaultId);
    if (owner && item.meta) {
      setOpened({ vault: owner, itemId: item.id });
    }
  };

  /** The key of this vault came from keys other than the ones known for that person. */
  const checkKeys = async (entry: VaultEntry, problem: KeysChanged) => {
    let name = `#${problem.userId}`;
    try {
      const detail = await session.run((client) => client.vault(entry.id));
      const granter = detail.memberList.find(
        (member) => member.user_id === problem.userId,
      );
      name = granter?.name || granter?.username || name;
    } catch {
      // The number says who, too.
    }
    setCheck(keyCheckOf(problem, name));
  };

  const acceptKeys = () => {
    if (!check) {
      return;
    }
    try {
      session.client.acceptKeys(check.userId, check.shown);
    } catch (failure) {
      enqueueSnackbar(messageOf(t, failure), { variant: 'error' });
    }
    setCheck(null);
    void loadVaults();
  };

  if (vaults === null) {
    return data.error ? (
      <ErrorNote error={data.error} />
    ) : (
      <Spinner size="sm" />
    );
  }

  return (
    <>
      <LookupPanel session={session} vaults={vaults} onOpen={openItem} />
      <div className="vault-columns">
        <PanelCard
          title={t('vault_vaults')}
          testId="vault-list"
          foldable={false}
          actions={
            status.permissions.share && (
              <PillButton
                label={t('vault_new')}
                icon={<PlusLg size={12} />}
                onClick={() => setCreating(true)}
                testId="vault-new"
              />
            )
          }
        >
          <ul className="vault-list">
            {vaults.map((entry) => (
              <li key={entry.id}>
                <button
                  type="button"
                  className={
                    entry.id === vault?.id
                      ? 'vault-list-entry vault-list-entry--active'
                      : 'vault-list-entry'
                  }
                  aria-current={entry.id === vault?.id}
                  onClick={() => data.select(entry.id)}
                  {...repeatedTestId('vault-entry', entry.id)}
                >
                  {entry.kind === 'personal' ? (
                    <PersonLock size={15} />
                  ) : (
                    <People size={15} />
                  )}
                  <span className="vault-list-name">{vaultName(entry)}</span>
                  {entry.pending && (
                    <Badge bg="warning" text="dark">
                      {t('vault_pending')}
                    </Badge>
                  )}
                  {(entry.problem || entry.rotationRequired) && (
                    <ExclamationTriangle
                      size={14}
                      className="vault-warn"
                      title={t(
                        entry.problem
                          ? 'vault_problem'
                          : 'vault_rotation_required',
                      )}
                    />
                  )}
                </button>
              </li>
            ))}
          </ul>
          {!status.permissions.share && (
            <span className="vault-hint">{t('vault_no_share_hint')}</span>
          )}
        </PanelCard>

        {vault && (
          <PanelCard
            title={vaultName(vault)}
            testId="vault-items-panel"
            foldable={false}
            actions={
              <>
                <span className="vault-hint" data-testid="vault-role">
                  {t(`vault_role_${vault.role}`)}
                </span>
                {vault.kind === 'shared' && (
                  <PillButton
                    label={t('vault_members')}
                    icon={<People size={12} />}
                    onClick={() => setMembers(vault.id)}
                    testId="vault-members-open"
                  />
                )}
                {data.usable && vault.role !== 'reader' && items !== null && (
                  <PillButton
                    label={t('vault_import')}
                    icon={<Upload size={12} />}
                    onClick={() => setImporting(vault)}
                    testId="vault-import-open"
                  />
                )}
                {data.usable && vault.role !== 'reader' && (
                  <PillButton
                    label={t('vault_item_new')}
                    icon={<PlusLg size={12} />}
                    variant="accent"
                    onClick={() => setOpened({ vault, itemId: null })}
                    testId="vault-item-new"
                  />
                )}
              </>
            }
          >
            {vault.pending && (
              <Alert
                variant="info"
                className="vault-note"
                data-testid="vault-pending"
              >
                {t('vault_pending_text')}
              </Alert>
            )}
            {vault.problem && (
              <Alert
                variant="danger"
                className="vault-note"
                data-testid="vault-problem"
              >
                {messageOf(t, vault.problem)}{' '}
                {vault.problem instanceof KeysChanged && (
                  <Button
                    size="sm"
                    variant="outline-danger"
                    onClick={() =>
                      void checkKeys(vault, vault.problem as KeysChanged)
                    }
                    data-testid="vault-problem-check"
                  >
                    {t('vault_keycheck_open')}
                  </Button>
                )}
              </Alert>
            )}
            {vault.rotationRequired && !vault.problem && !vault.pending && (
              <Alert
                variant="warning"
                className="vault-note"
                data-testid="vault-rotation-note"
              >
                {t(
                  vault.role === 'manager'
                    ? 'vault_rotation_required_manager'
                    : 'vault_rotation_required',
                )}
              </Alert>
            )}
            <ErrorNote error={data.itemsError} testId="vault-items-error" />
            {data.usable && !data.itemsError && items === null && (
              <Spinner size="sm" />
            )}
            {items !== null && (
              <SearchableDataTable
                columns={columns}
                data={items}
                testId="vault-items"
                labels={{
                  placeholder: t('vault_search'),
                  count: (shown: number, total: number) =>
                    t('vault_search_count', { shown, total }),
                  noMatches: t('vault_search_none'),
                }}
                onRowClicked={openItem}
                pointerOnHover
                highlightOnHover
                defaultSortFieldId="name"
                pagination
                paginationPerPage={25}
                mobileColumns={['name', 'actions']}
                noDataComponent={
                  <div className="progeo-table-empty">
                    {t('vault_items_none')}
                  </div>
                }
              />
            )}
          </PanelCard>
        )}
      </div>

      {opened && (
        <VaultItemModal
          key={opened.itemId ?? 'new'}
          session={session}
          vault={opened.vault}
          itemId={opened.itemId}
          onHide={() => setOpened(null)}
          onChanged={() => void loadItems()}
        />
      )}
      {members && (
        <VaultMembersModal
          session={session}
          vaultId={members}
          onHide={() => setMembers(null)}
          onChanged={() => void loadVaults()}
        />
      )}
      {importing && (
        <VaultImportModal
          session={session}
          vault={importing}
          vaultName={vaultName(importing)}
          items={items ?? []}
          limit={status.policy.limits.items_per_vault}
          onHide={() => setImporting(null)}
          onImported={() => void loadItems()}
        />
      )}
      {creating && (
        <NewVaultDialog
          session={session}
          onHide={() => setCreating(false)}
          onCreated={(id) => void loadVaults(id)}
        />
      )}
      {check && (
        <KeyCheck
          check={check}
          onAccept={acceptKeys}
          onCancel={() => setCheck(null)}
        />
      )}
    </>
  );
};

export default VaultWorkspace;
