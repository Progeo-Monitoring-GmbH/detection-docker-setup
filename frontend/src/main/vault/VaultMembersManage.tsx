import { Button, Form } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';
import LabeledInput from '../../components/ui/kit/LabeledInput';
import type { VaultMembers } from './useVaultMembers';
import { type Role, ROLES } from './vaultApi';
import type { VaultDetail } from './vaultClient';
import { nameOf } from './vaultMessages';

type Props = { vaultId: string; members: VaultMembers; detail: VaultDetail };

const usableOf = (detail: VaultDetail) => !detail.pending && !detail.problem;

/** Add a person from the directory with a role (without keys: the key follows once they enrolled). */
const MemberAddSection = ({ vaultId, members, detail }: Props) => {
  const { t } = useTranslation();
  // Kept in the hook: a choice survives a look at the log tab.
  const { directory, busy, act, adding, setAdding, addingRole, setAddingRole } = members;
  const candidates = directory.filter(
    (user) => !detail.memberList.some((member) => member.user_id === user.user_id),
  );
  const chosen = candidates.find((user) => String(user.user_id) === adding);
  return (
    <div className="vault-section" data-testid="vault-member-add">
      <div className="progeo-field-label">{t('vault_member_add')}</div>
      <div className="vault-inline">
        <Form.Select
          size="sm"
          value={adding}
          aria-label={t('vault_member_add')}
          onChange={(event) => setAdding(event.target.value)}
          data-testid="vault-member-add-user"
        >
          <option value="">{t('vault_member_pick')}</option>
          {candidates.map((user) => (
            <option key={user.user_id} value={user.user_id}>
              {nameOf(user)}
              {user.enrolled ? '' : ` ${t('vault_member_no_keys')}`}
            </option>
          ))}
        </Form.Select>
        <Form.Select
          size="sm"
          value={addingRole}
          aria-label={t('vault_member_role')}
          onChange={(event) => setAddingRole(event.target.value as Role)}
          data-testid="vault-member-add-role"
        >
          {ROLES.map((role) => (
            <option key={role} value={role}>
              {t(`vault_role_${role}`)}
            </option>
          ))}
        </Form.Select>
        <Button
          size="sm"
          variant="primary"
          disabled={busy || !chosen || !usableOf(detail)}
          onClick={() =>
            chosen &&
            void act(
              (client) => client.addMember(vaultId, chosen, addingRole),
              t('vault_member_added', { name: nameOf(chosen) }),
            ).then(() => setAdding(''))
          }
          data-testid="vault-member-add-submit"
        >
          {t('vault_add')}
        </Button>
      </div>
      <span className="vault-hint">
        {chosen && !chosen.enrolled
          ? t('vault_member_add_pending_hint')
          : t('vault_roles_hint')}
      </span>
    </div>
  );
};

/** A new name for the vault. */
const RenameSection = ({ vaultId, members, detail }: Props) => {
  const { t } = useTranslation();
  const { name, setName, busy, act } = members;
  const unchanged = !name.trim() || name.trim() === detail.name;
  return (
    <div className="vault-section">
      <div className="vault-inline">
        <LabeledInput
          label={t('vault_name')}
          value={name}
          onChange={setName}
          maxLength={100}
          testId="vault-rename"
        />
        <Button
          size="sm"
          variant="outline-primary"
          disabled={busy || !usableOf(detail) || unchanged}
          onClick={() =>
            void act(
              (client) => client.renameVault(vaultId, name),
              t('vault_renamed'),
            )
          }
          data-testid="vault-rename-submit"
        >
          {t('vault_rename')}
        </Button>
      </div>
    </div>
  );
};

/** What only the managers of a shared vault do: add people, rename, a new key, delete. */
const VaultMembersManage = (props: Props) => {
  const { t } = useTranslation();
  const { members, detail } = props;
  const { busy, setConfirm } = members;
  return (
    <>
      <MemberAddSection {...props} />
      <RenameSection {...props} />
      <div className="vault-section vault-actions">
        <Button
          size="sm"
          variant={detail.rotationRequired ? 'warning' : 'outline-secondary'}
          disabled={busy || !usableOf(detail)}
          onClick={() => setConfirm({ kind: 'rotate' })}
          data-testid="vault-rotate"
        >
          {t('vault_rotate')}
        </Button>
        <Button
          size="sm"
          variant="outline-danger"
          disabled={busy}
          onClick={() => setConfirm({ kind: 'delete' })}
          data-testid="vault-delete"
        >
          {t('vault_delete_vault')}
        </Button>
      </div>
    </>
  );
};

export default VaultMembersManage;
