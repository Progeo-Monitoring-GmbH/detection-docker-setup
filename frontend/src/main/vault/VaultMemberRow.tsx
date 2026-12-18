import { Badge, Button, Form } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';
import { repeatedTestId } from '../../testIds';
import type { VaultMembers } from './useVaultMembers';
import { type Role, ROLES } from './vaultApi';
import type { Member, VaultDetail } from './vaultClient';
import { nameOf } from './vaultMessages';
import { Fingerprint } from './VaultParts';

type RowProps = {
  member: Member;
  vaultId: string;
  ownId: number;
  members: VaultMembers;
};

/** Whether the member's keys are new or changed - nothing for known ones. */
const TrustBadge = ({ member }: { member: Member }) => {
  const { t } = useTranslation();
  if (member.trust === 'known' || member.trust === 'none') {
    return null;
  }
  return (
    <Badge
      bg={member.trust === 'new' ? 'info' : 'danger'}
      title={t(`vault_trust_${member.trust}_hint`)}
      data-testid="vault-member-trust"
      data-test-key={String(member.user_id)}
      data-trust={member.trust}
    >
      {t(`vault_trust_${member.trust}`)}
    </Badge>
  );
};

/** The member's role - a select for the managers of a shared vault. */
const RoleCell = ({ member, vaultId, members }: Omit<RowProps, 'ownId'>) => {
  const { t } = useTranslation();
  const { detail, busy, act } = members;
  if (detail?.role !== 'manager' || detail.kind !== 'shared') {
    return t(`vault_role_${member.role}`);
  }
  return (
    <Form.Select
      size="sm"
      value={member.role}
      disabled={busy}
      aria-label={t('vault_member_role')}
      onChange={(event) =>
        void act((client) =>
          client.setRole(vaultId, member.user_id, event.target.value as Role),
        )
      }
      {...repeatedTestId('vault-member-role', member.user_id)}
    >
      {ROLES.map((role) => (
        <option key={role} value={role}>
          {t(`vault_role_${role}`)}
        </option>
      ))}
    </Form.Select>
  );
};

/** Holds the key - or still waits for it (enrolled or not). */
const KeyBadge = ({ member }: { member: Member }) => {
  const { t } = useTranslation();
  if (member.has_key) {
    return <Badge bg="success">{t('vault_key_held')}</Badge>;
  }
  return (
    <Badge
      bg="warning"
      text="dark"
      {...repeatedTestId('vault-member-pending', member.user_id)}
    >
      {t(member.enrolled ? 'vault_key_pending' : 'vault_key_not_enrolled')}
    </Badge>
  );
};

/** Hand the key on (managers of a usable vault, to keys without it), remove (managers) or leave a shared vault. */
const memberRights = (detail: VaultDetail | null, member: Member, own: boolean) => {
  const manager = detail?.role === 'manager';
  const usable = detail !== null && !detail.pending && !detail.problem;
  return {
    grant: manager && usable && !member.has_key && Boolean(member.keys),
    remove: detail?.kind === 'shared' && (manager || own),
  };
};

/** Check changed keys, hand the key on (managers), remove or leave. */
const MemberActions = ({ member, vaultId, ownId, members }: RowProps) => {
  const { t } = useTranslation();
  const { detail, busy, act, checkMember, setConfirm } = members;
  const own = member.user_id === ownId;
  const rights = memberRights(detail, member, own);
  return (
    <>
      {member.trust === 'changed' && (
        <Button
          size="sm"
          variant="outline-danger"
          className="me-1"
          onClick={() => checkMember(member)}
          {...repeatedTestId('vault-member-check', member.user_id)}
        >
          {t('vault_keycheck_open')}
        </Button>
      )}
      {rights.grant && (
        <Button
          size="sm"
          variant="outline-primary"
          className="me-1"
          disabled={busy}
          onClick={() =>
            void act(
              (client) =>
                client.grantKey(vaultId, {
                  user_id: member.user_id,
                  keys: member.keys!,
                }),
              t('vault_key_granted', { name: nameOf(member) }),
            )
          }
          {...repeatedTestId('vault-member-grant', member.user_id)}
        >
          {t('vault_key_grant')}
        </Button>
      )}
      {rights.remove && (
        <Button
          size="sm"
          variant="outline-secondary"
          disabled={busy}
          onClick={() => setConfirm({ kind: 'remove', member })}
          {...repeatedTestId('vault-member-remove', member.user_id)}
        >
          {own ? t('vault_member_leave') : t('vault_member_remove')}
        </Button>
      )}
    </>
  );
};

/** One member of the vault: name and fingerprint, role, key, actions. */
const VaultMemberRow = (props: RowProps) => {
  const { t } = useTranslation();
  const { member, ownId } = props;
  return (
    <tr {...repeatedTestId('vault-member', member.user_id)}>
      <td>
        <div className="fw-bold">
          {nameOf(member)}{' '}
          {member.user_id === ownId && (
            <span className="vault-hint">{t('vault_member_you')}</span>
          )}{' '}
          <TrustBadge member={member} />
        </div>
        {member.keys && <Fingerprint value={member.keys.fingerprint} />}
      </td>
      <td>
        <RoleCell {...props} />
      </td>
      <td>
        <KeyBadge member={member} />
      </td>
      <td className="text-end text-nowrap">
        <MemberActions {...props} />
      </td>
    </tr>
  );
};

export default VaultMemberRow;
