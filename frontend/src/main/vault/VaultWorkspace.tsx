import { type FormEvent, useMemo, useState } from 'react';
import { Button, Form, Modal, Spinner } from 'react-bootstrap';
import { Search } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import LabeledInput from '../../components/ui/kit/LabeledInput';
import PanelCard from '../../components/ui/kit/PanelCard';
import { repeatedTestId } from '../../testIds';
import { hostOf } from './hosts';
import { useVaultData } from './useVaultData';
import { useVaultKeyCheck } from './useVaultKeyCheck';
import type { StatusAnswer } from './vaultApi';
import type { Item, VaultEntry } from './vaultClient';
import VaultImportModal from './VaultImportModal';
import { ItemActions, itemColumns } from './vaultItemColumns';
import VaultItemModal from './VaultItemModal';
import VaultItemsPanel from './VaultItemsPanel';
import VaultListPanel from './VaultListPanel';
import { KeyCheck } from './VaultKeyCheck';
import VaultMembersModal from './VaultMembersModal';
import { ErrorNote } from './VaultParts';
import type { VaultSession } from './vaultSession';
import { useCopyActions, useVaultName } from './vaultWorkspaceHooks';

/** The open vault: the user's vaults, the items of the one picked, logins for an address. */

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
  const columns = useMemo(() => itemColumns(t, actions), [t, actions]);
  const { vault, vaults, items, loadVaults, loadItems } = data;
  const keyCheck = useVaultKeyCheck(session, () => void loadVaults());

  const openItem = (item: Item) => {
    const owner = vaults?.find((entry) => entry.id === item.vaultId);
    if (owner && item.meta) {
      setOpened({ vault: owner, itemId: item.id });
    }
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
        <VaultListPanel
          vaults={vaults}
          activeId={vault?.id}
          canShare={status.permissions.share}
          onSelect={data.select}
          onNew={() => setCreating(true)}
        />
        {vault && (
          <VaultItemsPanel
            vault={vault}
            usable={data.usable}
            items={items}
            itemsError={data.itemsError}
            columns={columns}
            onMembers={() => setMembers(vault.id)}
            onImport={() => setImporting(vault)}
            onNewItem={() => setOpened({ vault, itemId: null })}
            onOpenItem={openItem}
            onCheckKeys={(problem) => void keyCheck.checkKeys(vault, problem)}
          />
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
      {keyCheck.check && (
        <KeyCheck
          check={keyCheck.check}
          onAccept={keyCheck.acceptKeys}
          onCancel={keyCheck.cancel}
        />
      )}
    </>
  );
};

export default VaultWorkspace;
