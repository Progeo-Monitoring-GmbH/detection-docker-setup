import { Badge, Button, Form, Spinner, Table } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';
import { repeatedTestId } from '../../testIds';
import { type AdminMember, type AdminVault, type Role, ROLES } from './vaultApi';
import { nameOf } from './vaultMessages';
import { ErrorNote } from './VaultParts';
import type { AdminConfirm } from './useVaultAdmin';

type Actions = {
  busy: boolean;
  /** A step that is asked for first (removing a member, deleting a vault). */
  onConfirm: (confirm: AdminConfirm) => void;
  onRole: (vault: AdminVault, member: AdminMember, role: Role) => void;
};

const keyLabel = (member: AdminMember) => {
  if (member.has_key) {
    return 'vault_key_held';
  }
  return member.enrolled ? 'vault_key_pending' : 'vault_key_not_enrolled';
};

/** A member of a shared vault: role, key and the button that takes access away. */
const AdminMemberRow = ({ vault, member, busy, onConfirm, onRole }: Actions & { vault: AdminVault; member: AdminMember }) => {
  const { t } = useTranslation();
  const testKey = `${vault.id}:${member.user_id}`;
  return (
    <tr data-testid="vault-admin-member" data-test-key={testKey}>
      <td>
        <span className="fw-bold">{nameOf(member)}</span>{' '}
        <span className="vault-hint">#{member.user_id}</span>{' '}
        {!member.active && <Badge bg="secondary">{t('vault_admin_inactive')}</Badge>}
      </td>
      <td>
        <Form.Select
          size="sm"
          value={member.role}
          disabled={busy}
          aria-label={t('vault_member_role')}
          onChange={(event) => onRole(vault, member, event.target.value as Role)}
          data-testid="vault-admin-role"
          data-test-key={testKey}
        >
          {ROLES.map((role) => (
            <option key={role} value={role}>
              {t(`vault_role_${role}`)}
            </option>
          ))}
        </Form.Select>
      </td>
      <td>
        <Badge bg={member.has_key ? 'success' : 'warning'} text={member.has_key ? undefined : 'dark'}>
          {t(keyLabel(member))}
        </Badge>
      </td>
      <td className="text-end">
        <Button
          size="sm"
          variant="outline-secondary"
          disabled={busy}
          onClick={() => onConfirm({ kind: 'remove', vault, member })}
          data-testid="vault-admin-remove"
          data-test-key={testKey}
        >
          {t('vault_member_remove')}
        </Button>
      </td>
    </tr>
  );
};

/** A shared vault by its id: counts, what is at risk, and its members. */
const AdminVaultCard = ({ vault, ...actions }: Actions & { vault: AdminVault }) => {
  const { t } = useTranslation();
  return (
    <div className="vault-admin-vault" {...repeatedTestId('vault-admin-vault', vault.id)}>
      <div className="vault-inline">
        <code title={vault.id}>{vault.id.slice(0, 8)}</code>
        <span className="vault-hint">
          {t('vault_admin_counts', {
            items: vault.items,
            version: vault.key_version,
            holders: vault.keyholders,
          })}
        </span>
        {vault.orphaned && (
          <Badge bg="danger" data-testid="vault-admin-orphaned" data-test-key={vault.id}>
            {t('vault_admin_orphaned')}
          </Badge>
        )}
        {vault.single_keyholder && (
          <Badge bg="warning" text="dark" title={t('vault_admin_single_hint')}>
            {t('vault_admin_single')}
          </Badge>
        )}
        {vault.rotation_required && (
          <Badge bg="warning" text="dark" title={t('vault_rotation_required')}>
            {t('vault_admin_rotation')}
          </Badge>
        )}
        {vault.orphaned && (
          <Button
            size="sm"
            variant="outline-danger"
            disabled={actions.busy}
            onClick={() => actions.onConfirm({ kind: 'orphan', vault })}
            {...repeatedTestId('vault-admin-delete', vault.id)}
          >
            {t('vault_delete_vault')}
          </Button>
        )}
      </div>
      <Table size="sm" responsive className="vault-members">
        <tbody>
          {vault.member_list.map((member) => (
            <AdminMemberRow key={member.user_id} vault={vault} member={member} {...actions} />
          ))}
        </tbody>
      </Table>
    </div>
  );
};

/** The shared vaults of all users (null: still loading). */
const VaultAdminVaults = ({ vaults, error, ...actions }: Actions & { vaults: AdminVault[] | null; error: unknown }) => {
  const { t } = useTranslation();
  let list;
  if (vaults === null) {
    list = !error && <Spinner size="sm" />;
  } else if (vaults.length === 0) {
    list = <div className="progeo-table-empty">{t('vault_admin_no_vaults')}</div>;
  } else {
    list = vaults.map((vault) => <AdminVaultCard key={vault.id} vault={vault} {...actions} />);
  }
  return (
    <>
      <ErrorNote error={error} />
      {list}
    </>
  );
};

export default VaultAdminVaults;
