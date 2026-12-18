import { Alert, Button, Spinner } from 'react-bootstrap';
import { People, PlusLg, Upload } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import PanelCard from '../../components/ui/kit/PanelCard';
import PillButton from '../../components/ui/kit/PillButton';
import SearchableDataTable, {
  type SearchableColumn,
} from '../../components/ui/kit/SearchableDataTable';
import { type Item, KeysChanged, type VaultEntry } from './vaultClient';
import { messageOf } from './vaultMessages';
import { ErrorNote } from './VaultParts';
import { useVaultName } from './vaultWorkspaceHooks';

type Handlers = {
  onMembers: () => void;
  onImport: () => void;
  onNewItem: () => void;
  onOpenItem: (item: Item) => void;
  onCheckKeys: (problem: KeysChanged) => void;
};

/** The vault's role, then members / import / new item - the last two for writers of a usable vault. */
const VaultItemsActions = ({
  vault,
  writable,
  loaded,
  onMembers,
  onImport,
  onNewItem,
}: Pick<Handlers, 'onMembers' | 'onImport' | 'onNewItem'> & {
  vault: VaultEntry;
  writable: boolean;
  loaded: boolean;
}) => {
  const { t } = useTranslation();
  return (
    <>
      <span className="vault-hint" data-testid="vault-role">
        {t(`vault_role_${vault.role}`)}
      </span>
      {vault.kind === 'shared' && (
        <PillButton
          label={t('vault_members')}
          icon={<People size={12} />}
          onClick={onMembers}
          testId="vault-members-open"
        />
      )}
      {writable && loaded && (
        <PillButton
          label={t('vault_import')}
          icon={<Upload size={12} />}
          onClick={onImport}
          testId="vault-import-open"
        />
      )}
      {writable && (
        <PillButton
          label={t('vault_item_new')}
          icon={<PlusLg size={12} />}
          variant="accent"
          onClick={onNewItem}
          testId="vault-item-new"
        />
      )}
    </>
  );
};

/** Pending, a problem (other keys: check them) or a key rotation due. */
const VaultNotes = ({
  vault,
  onCheckKeys,
}: Pick<Handlers, 'onCheckKeys'> & { vault: VaultEntry }) => {
  const { t } = useTranslation();
  const { problem } = vault;
  return (
    <>
      {vault.pending && (
        <Alert variant="info" className="vault-note" data-testid="vault-pending">
          {t('vault_pending_text')}
        </Alert>
      )}
      {problem && (
        <Alert variant="danger" className="vault-note" data-testid="vault-problem">
          {messageOf(t, problem)}{' '}
          {problem instanceof KeysChanged && (
            <Button
              size="sm"
              variant="outline-danger"
              onClick={() => onCheckKeys(problem)}
              data-testid="vault-problem-check"
            >
              {t('vault_keycheck_open')}
            </Button>
          )}
        </Alert>
      )}
      {vault.rotationRequired && !problem && !vault.pending && (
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
    </>
  );
};

/** The vault picked: its notes, actions and items. */
const VaultItemsPanel = ({
  vault,
  usable,
  items,
  itemsError,
  columns,
  ...handlers
}: Handlers & {
  vault: VaultEntry;
  usable: boolean;
  items: Item[] | null;
  itemsError: unknown;
  columns: SearchableColumn<Item>[];
}) => {
  const { t } = useTranslation();
  const vaultName = useVaultName();
  return (
    <PanelCard
      title={vaultName(vault)}
      testId="vault-items-panel"
      foldable={false}
      actions={
        <VaultItemsActions
          vault={vault}
          writable={usable && vault.role !== 'reader'}
          loaded={items !== null}
          onMembers={handlers.onMembers}
          onImport={handlers.onImport}
          onNewItem={handlers.onNewItem}
        />
      }
    >
      <VaultNotes vault={vault} onCheckKeys={handlers.onCheckKeys} />
      <ErrorNote error={itemsError} testId="vault-items-error" />
      {usable && !itemsError && items === null && <Spinner size="sm" />}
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
          onRowClicked={handlers.onOpenItem}
          pointerOnHover
          highlightOnHover
          defaultSortFieldId="name"
          pagination
          paginationPerPage={25}
          mobileColumns={['name', 'actions']}
          noDataComponent={
            <div className="progeo-table-empty">{t('vault_items_none')}</div>
          }
        />
      )}
    </PanelCard>
  );
};

export default VaultItemsPanel;
