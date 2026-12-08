import { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Form,
  Modal,
  Spinner,
  Table,
} from 'react-bootstrap';
import { useTranslation } from 'react-i18next';
import { useSnackbar } from 'notistack';
import ConfirmDialog from '../../components/ui/kit/ConfirmDialog';
import LabeledInput from '../../components/ui/kit/LabeledInput';
import SegmentedControl from '../../components/ui/kit/SegmentedControl';
import { repeatedTestId } from '../../testIds';
import type { PublicKeys } from './protocol';
import {
  type AuditEntry,
  type DirectoryUser,
  type Role,
  ROLES,
} from './vaultApi';
import VaultAuditTable from './VaultAuditTable';
import {
  KeysChanged,
  type Member,
  type VaultClient,
  type VaultDetail,
} from './vaultClient';
import { ErrorNote, Fingerprint } from './VaultParts';
import type { VaultSession } from './vaultSession';

/**
 * Who has access to a shared vault - and, for its managers, handing the key
 * on, roles, taking access away, a new key afterwards, the vault's log.
 *
 * A key is only handed to keys this browser knows for the person. If the
 * server shows other ones (KeysChanged), the manager compares the new
 * fingerprint with that person first: KeyCheck.
 */

export type KeyCheckState = {
  userId: number;
  name: string;
  shown: PublicKeys;
  known: string | null;
};

export const keyCheckOf = (
  failure: KeysChanged,
  name: string,
): KeyCheckState => ({
  userId: failure.userId,
  name,
  shown: failure.shown,
  known: failure.known,
});

/** Other keys than known for a person: accepted only after comparing the fingerprint with them. */
export const KeyCheck = ({
  check,
  onAccept,
  onCancel,
}: {
  check: KeyCheckState;
  onAccept: () => void;
  onCancel: () => void;
}) => {
  const { t } = useTranslation();
  return (
    <ConfirmDialog
      show
      title={t('vault_keycheck_title', { name: check.name })}
      message={
        <div className="vault-keycheck">
          <p>{t('vault_keycheck_text', { name: check.name })}</p>
          <div className="progeo-field-label">{t('vault_keycheck_known')}</div>
          <Fingerprint value={check.known} testId="vault-keycheck-known" />
          <div className="progeo-field-label">{t('vault_keycheck_shown')}</div>
          <Fingerprint
            value={check.shown.fingerprint}
            testId="vault-keycheck-shown"
          />
          <p className="vault-hint">{t('vault_keycheck_how')}</p>
        </div>
      }
      confirmLabel={t('vault_keycheck_accept')}
      cancelLabel={t('vault_cancel')}
      onConfirm={onAccept}
      onCancel={onCancel}
      testId="vault-keycheck"
    />
  );
};

const nameOf = (person: { name: string; username: string; user_id: number }) =>
  person.name || person.username || `#${person.user_id}`;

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

type Confirm =
  { kind: 'remove'; member: Member } | { kind: 'rotate' } | { kind: 'delete' };

type Props = {
  session: VaultSession;
  vaultId: string;
  onHide: () => void;
  /** Members, name or key changed - or the vault is gone (`deleted`). */
  onChanged: (deleted?: boolean) => void;
};

const VaultMembersModal = ({ session, vaultId, onHide, onChanged }: Props) => {
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();
  const [detail, setDetail] = useState<VaultDetail | null>(null);
  const [directory, setDirectory] = useState<DirectoryUser[]>([]);
  const [audit, setAudit] = useState<AuditEntry[] | null>(null);
  const [tab, setTab] = useState<'members' | 'audit'>('members');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [check, setCheck] = useState<KeyCheckState | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [adding, setAdding] = useState('');
  const [addingRole, setAddingRole] = useState<Role>('reader');
  const [name, setName] = useState('');
  const ownId = session.userId;

  const load = useCallback(async () => {
    try {
      const loaded = await session.run((client) => client.vault(vaultId));
      setDetail(loaded);
      setName(loaded.name ?? '');
      if (loaded.role === 'manager' && loaded.kind === 'shared') {
        setDirectory(await session.run((client) => client.directory()));
      }
    } catch (failure) {
      setError(failure);
    }
  }, [session, vaultId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (tab !== 'audit') {
      return;
    }
    session
      .run((client) => client.vaultAudit(vaultId, { limit: 200 }))
      .then((page) => setAudit(page.entries))
      .catch(setError);
  }, [session, vaultId, tab]);

  const personOf = (userId: number) => {
    const person =
      detail?.memberList.find((member) => member.user_id === userId) ??
      directory.find((user) => user.user_id === userId);
    return person ? nameOf(person) : `#${userId}`;
  };

  /** A change of the vault - then everything anew. Other keys than known: ask first. */
  const act = async (
    work: (client: VaultClient) => Promise<unknown>,
    done?: string,
  ) => {
    setBusy(true);
    setError(null);
    try {
      await session.run(work);
      if (done) {
        enqueueSnackbar(done, { variant: 'success' });
      }
      await load();
      onChanged();
    } catch (failure) {
      if (failure instanceof KeysChanged) {
        setCheck(keyCheckOf(failure, personOf(failure.userId)));
      } else {
        setError(failure);
      }
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  };

  const accept = () => {
    if (!check) {
      return;
    }
    try {
      session.client.acceptKeys(check.userId, check.shown);
      enqueueSnackbar(t('vault_keycheck_accepted', { name: check.name }), {
        variant: 'success',
      });
    } catch (failure) {
      setError(failure);
    }
    setCheck(null);
    void load().then(() => onChanged());
  };

  const remove = async () => {
    setBusy(true);
    try {
      await session.run((client) => client.deleteVault(vaultId));
      onChanged(true);
      onHide();
    } catch (failure) {
      setError(failure);
      setBusy(false);
      setConfirm(null);
    }
  };

  const manager = detail?.role === 'manager';
  const shared = detail?.kind === 'shared';
  const usable = detail !== null && !detail.pending && !detail.problem;
  const candidates = directory.filter(
    (user) =>
      !detail?.memberList.some((member) => member.user_id === user.user_id),
  );
  const chosen = candidates.find((user) => String(user.user_id) === adding);

  const confirmText = () => {
    if (confirm?.kind === 'remove') {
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
          void act((client) =>
            client.removeMember(vaultId, confirm.member.user_id),
          ),
      };
    }
    if (confirm?.kind === 'rotate') {
      return {
        title: t('vault_rotate_title'),
        message: t('vault_rotate_text'),
        label: t('vault_rotate'),
        run: () =>
          void act((client) => client.rotate(vaultId), t('vault_rotated')),
      };
    }
    return {
      title: t('vault_delete_title'),
      message: t('vault_delete_text', { name: detail?.name ?? '' }),
      label: t('vault_delete'),
      run: () => void remove(),
    };
  };
  const asked = confirm ? confirmText() : null;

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
          <>
            {manager && (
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
            {tab === 'audit' ? (
              audit === null ? (
                <Spinner size="sm" />
              ) : (
                <VaultAuditTable entries={audit} />
              )
            ) : (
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
                      <tr
                        key={member.user_id}
                        {...repeatedTestId('vault-member', member.user_id)}
                      >
                        <td>
                          <div className="fw-bold">
                            {nameOf(member)}{' '}
                            {member.user_id === ownId && (
                              <span className="vault-hint">
                                {t('vault_member_you')}
                              </span>
                            )}{' '}
                            <TrustBadge member={member} />
                          </div>
                          {member.keys && (
                            <Fingerprint value={member.keys.fingerprint} />
                          )}
                        </td>
                        <td>
                          {manager && shared ? (
                            <Form.Select
                              size="sm"
                              value={member.role}
                              disabled={busy}
                              aria-label={t('vault_member_role')}
                              onChange={(event) =>
                                void act((client) =>
                                  client.setRole(
                                    vaultId,
                                    member.user_id,
                                    event.target.value as Role,
                                  ),
                                )
                              }
                              {...repeatedTestId(
                                'vault-member-role',
                                member.user_id,
                              )}
                            >
                              {ROLES.map((role) => (
                                <option key={role} value={role}>
                                  {t(`vault_role_${role}`)}
                                </option>
                              ))}
                            </Form.Select>
                          ) : (
                            t(`vault_role_${member.role}`)
                          )}
                        </td>
                        <td>
                          {member.has_key ? (
                            <Badge bg="success">{t('vault_key_held')}</Badge>
                          ) : (
                            <Badge
                              bg="warning"
                              text="dark"
                              {...repeatedTestId(
                                'vault-member-pending',
                                member.user_id,
                              )}
                            >
                              {t(
                                member.enrolled
                                  ? 'vault_key_pending'
                                  : 'vault_key_not_enrolled',
                              )}
                            </Badge>
                          )}
                        </td>
                        <td className="text-end text-nowrap">
                          {member.trust === 'changed' && (
                            <Button
                              size="sm"
                              variant="outline-danger"
                              className="me-1"
                              onClick={() =>
                                setCheck({
                                  userId: member.user_id,
                                  name: nameOf(member),
                                  shown: member.keys!,
                                  known: session.client.knownFingerprint(
                                    member.user_id,
                                  ),
                                })
                              }
                              {...repeatedTestId(
                                'vault-member-check',
                                member.user_id,
                              )}
                            >
                              {t('vault_keycheck_open')}
                            </Button>
                          )}
                          {manager &&
                            usable &&
                            !member.has_key &&
                            member.keys && (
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
                                    t('vault_key_granted', {
                                      name: nameOf(member),
                                    }),
                                  )
                                }
                                {...repeatedTestId(
                                  'vault-member-grant',
                                  member.user_id,
                                )}
                              >
                                {t('vault_key_grant')}
                              </Button>
                            )}
                          {shared && (manager || member.user_id === ownId) && (
                            <Button
                              size="sm"
                              variant="outline-secondary"
                              disabled={busy}
                              onClick={() =>
                                setConfirm({ kind: 'remove', member })
                              }
                              {...repeatedTestId(
                                'vault-member-remove',
                                member.user_id,
                              )}
                            >
                              {member.user_id === ownId
                                ? t('vault_member_leave')
                                : t('vault_member_remove')}
                            </Button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </Table>

                {manager && shared && (
                  <>
                    <div
                      className="vault-section"
                      data-testid="vault-member-add"
                    >
                      <div className="progeo-field-label">
                        {t('vault_member_add')}
                      </div>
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
                              {user.enrolled
                                ? ''
                                : ` ${t('vault_member_no_keys')}`}
                            </option>
                          ))}
                        </Form.Select>
                        <Form.Select
                          size="sm"
                          value={addingRole}
                          aria-label={t('vault_member_role')}
                          onChange={(event) =>
                            setAddingRole(event.target.value as Role)
                          }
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
                          disabled={busy || !chosen || !usable}
                          onClick={() =>
                            chosen &&
                            void act(
                              (client) =>
                                client.addMember(vaultId, chosen, addingRole),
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
                          disabled={
                            busy ||
                            !usable ||
                            !name.trim() ||
                            name.trim() === detail.name
                          }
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

                    <div className="vault-section vault-actions">
                      <Button
                        size="sm"
                        variant={
                          detail.rotationRequired
                            ? 'warning'
                            : 'outline-secondary'
                        }
                        disabled={busy || !usable}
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
                )}
              </>
            )}
          </>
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
