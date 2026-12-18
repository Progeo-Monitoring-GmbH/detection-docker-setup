import { Badge } from 'react-bootstrap';
import {
  ExclamationTriangle,
  People,
  PersonLock,
  PlusLg,
} from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import PanelCard from '../../components/ui/kit/PanelCard';
import PillButton from '../../components/ui/kit/PillButton';
import { repeatedTestId } from '../../testIds';
import type { VaultEntry } from './vaultClient';
import { useVaultName } from './vaultWorkspaceHooks';

/** One vault in the list: its kind, name, a pending badge and a warning sign. */
const VaultListEntry = ({
  entry,
  active,
  onSelect,
}: {
  entry: VaultEntry;
  active: boolean;
  onSelect: (id: string) => void;
}) => {
  const { t } = useTranslation();
  const vaultName = useVaultName();
  return (
    <button
      type="button"
      className={
        active ? 'vault-list-entry vault-list-entry--active' : 'vault-list-entry'
      }
      aria-current={active}
      onClick={() => onSelect(entry.id)}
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
          title={t(entry.problem ? 'vault_problem' : 'vault_rotation_required')}
        />
      )}
    </button>
  );
};

/** The user's vaults - a new shared one for those allowed to share. */
const VaultListPanel = ({
  vaults,
  activeId,
  canShare,
  onSelect,
  onNew,
}: {
  vaults: VaultEntry[];
  activeId: string | undefined;
  canShare: boolean;
  onSelect: (id: string) => void;
  onNew: () => void;
}) => {
  const { t } = useTranslation();
  return (
    <PanelCard
      title={t('vault_vaults')}
      testId="vault-list"
      foldable={false}
      actions={
        canShare && (
          <PillButton
            label={t('vault_new')}
            icon={<PlusLg size={12} />}
            onClick={onNew}
            testId="vault-new"
          />
        )
      }
    >
      <ul className="vault-list">
        {vaults.map((entry) => (
          <li key={entry.id}>
            <VaultListEntry
              entry={entry}
              active={entry.id === activeId}
              onSelect={onSelect}
            />
          </li>
        ))}
      </ul>
      {!canShare && (
        <span className="vault-hint">{t('vault_no_share_hint')}</span>
      )}
    </PanelCard>
  );
};

export default VaultListPanel;
