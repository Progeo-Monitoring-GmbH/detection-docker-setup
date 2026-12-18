import { Alert, Modal, Spinner, Table } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import ConfirmDialog from '../../components/ui/kit/ConfirmDialog';
import SegmentedControl from '../../components/ui/kit/SegmentedControl';
import {
  type MembersConfirm,
  type VaultMembers,
  useVaultMembers,
} from './useVaultMembers';
import VaultAuditTable from './VaultAuditTable';
import { KeyCheck } from './VaultKeyCheck';
import VaultMemberRow from './VaultMemberRow';
import VaultMembersManage from './VaultMembersManage';
import type { VaultDetail } from './vaultClient';
import { nameOf } from './vaultMessages';
import { ErrorNote } from './VaultParts';
import type { VaultSession } from './vaultSession';

/**
 * Who has access to a shared vault - and, for its managers, handing the key
 * on, roles, taking access away, a new key afterwards, the vault's log.
 *
 * A key is only handed to keys this browser knows for the person. If the
 * server shows other ones (KeysChanged), the manager compares the new
 * fingerprint with that person first: KeyCheck.
 */

type Props = {
  session: VaultSession;
  vaultId: string;
  onHide: () => void;
  /** Members, name or key changed - or the vault is gone (`deleted`). */
  onChanged: (deleted?: boolean) => void;
};

type TabProps = { vaultId: string; ownId: number; members: VaultMembers; detail: VaultDetail };

/** The members table - for the managers of a shared vault also adding, renaming, a new key, deleting. */
const MembersTab = ({ vaultId, ownId, members, detail }: TabProps) => {
  const { t } = useTranslation();
  const manager = detail.role === 'manager';
  return (
    <>
      {detail.rotationRequired && (
        <Alert
          variant="warning"
          className="vault-note"
          data-testid="vault-rotation-required"
        >
          {t(
            manager
              ? 'vault_rotation_required_manager'
              : 'vault_rotation_required',
          )}
        </Alert>
      )}
      <Table size="sm" responsive className="vault-members">
        <thead>
          <tr>
            <th>{t('vault_member')}</th>
            <th>{t('vault_member_role')}</th>
            <th>{t('vault_member_key')}</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {detail.memberList.map((member) => (
            <VaultMemberRow
              key={member.user_id}
              member={member}
              vaultId={vaultId}
              ownId={ownId}
              members={members}
            />
          ))}
        </tbody>
      </Table>
      {manager && detail.kind === 'shared' && (
        <VaultMembersManage vaultId={vaultId} members={members} detail={detail} />
      )}
    </>
  );
};

/** The members or (managers) the vault's log. */
const MembersBody = (props: TabProps) => {
  const { t } = useTranslation();
  const { tab, setTab, audit } = props.members;
  const auditView =
    audit === null ? <Spinner size="sm" /> : <VaultAuditTable entries={audit} />;
  return (
    <>
      {props.detail.role === 'manager' && (
        <SegmentedControl
          options={[
            { value: 'members', label: t('vault_tab_members') },
            { value: 'audit', label: t('vault_tab_audit') },
          ]}
          value={tab}
          onChange={(value) => setTab(value as typeof tab)}
          testId="vault-members-tab"
        />
      )}
      {tab === 'audit' ? auditView : <MembersTab {...props} />}
    </>
  );
};

/** Title, text and action of the question asked before removing a member, a new key or deleting. */
const confirmTextOf = (
  t: TFunction,
  confirm: MembersConfirm,
  { vaultId, ownId, members }: Omit<TabProps, 'detail'>,
) => {
  const { act, remove, detail } = members;
  if (confirm.kind === 'remove') {
    return {
      title: t('vault_member_remove_title'),
      message: t(
        confirm.member.user_id === ownId
          ? 'vault_member_leave_text'
          : 'vault_member_remove_text',
        { name: nameOf(confirm.member) },
      ),
      label: t('vault_member_remove'),
      run: () =>
        void act((client) => client.removeMember(vaultId, confirm.member.user_id)),
    };
  }
  if (confirm.kind === 'rotate') {
    return {
      title: t('vault_rotate_title'),
      message: t('vault_rotate_text'),
      label: t('vault_rotate'),
      run: () => void act((client) => client.rotate(vaultId), t('vault_rotated')),
    };
  }
  return {
    title: t('vault_delete_title'),
    message: t('vault_delete_text', { name: detail?.name ?? '' }),
    label: t('vault_delete'),
    run: () => void remove(),
  };
};

const VaultMembersModal = ({ session, vaultId, onHide, onChanged }: Props) => {
  const { t } = useTranslation();
  const members = useVaultMembers(session, vaultId, onHide, onChanged);
  const { detail, busy, error, check, setCheck, confirm, setConfirm, accept } =
    members;
  const ownId = session.userId;
  const asked = confirm
    ? confirmTextOf(t, confirm, { vaultId, ownId, members })
    : null;

  return (
    <Modal
      show
      onHide={busy ? undefined : onHide}
      dialogClassName="vault-modal vault-modal--wide"
      data-testid="vault-members-modal"
    >
      <Modal.Header closeButton>
        <Modal.Title>
          {t('vault_members_title', { name: detail?.name ?? '…' })}
        </Modal.Title>
      </Modal.Header>
      <Modal.Body className="vault-form">
        <ErrorNote error={error} testId="vault-members-error" />
        {detail === null ? (
          !error && <Spinner size="sm" />
        ) : (
          <MembersBody
            vaultId={vaultId}
            ownId={ownId}
            members={members}
            detail={detail}
          />
        )}
      </Modal.Body>
      {asked && (
        <ConfirmDialog
          show
          title={asked.title}
          message={asked.message}
          confirmLabel={asked.label}
          cancelLabel={t('vault_cancel')}
          confirming={busy}
          danger={confirm?.kind !== 'rotate'}
          onConfirm={asked.run}
          onCancel={() => setConfirm(null)}
          testId="vault-members-confirm"
        />
      )}
      {check && (
        <KeyCheck
          check={check}
          onAccept={accept}
          onCancel={() => setCheck(null)}
        />
      )}
    </Modal>
  );
};

export default VaultMembersModal;
