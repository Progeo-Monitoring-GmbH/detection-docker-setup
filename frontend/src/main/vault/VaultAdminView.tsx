import {
  type FormEvent,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { Alert, Badge, Button, Form, Spinner, Table } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';
import { useSnackbar } from 'notistack';
import ConfirmDialog from '../../components/ui/kit/ConfirmDialog';
import LabeledInput from '../../components/ui/kit/LabeledInput';
import PanelCard from '../../components/ui/kit/PanelCard';
import PillButton from '../../components/ui/kit/PillButton';
import { repeatedTestId } from '../../testIds';
import {
  adminApi,
  type AdminMember,
  type AdminVault,
  type AuditEntry,
  type AuditFilter,
  type AuditVerification,
  type Role,
  ROLES,
} from './vaultApi';
import VaultAuditTable from './VaultAuditTable';
import { vaultEnvironment } from './vaultHttp';
import { codeOf, messageOf } from './vaultMessages';
import { ErrorNote } from './VaultParts';
import '../staff/StaffInsights.css';
import './VaultView.css';

/**
 * /vault/admin/ - the administration of the password manager
 * (module_vault_admin): who is in which shared vault, taking access away
 * when someone left, a user's keys, the audit log and its integrity.
 *
 * An administrator holds no key: no name of a vault, no item, no password
 * is visible here - the server could not show them either.
 */

const AUDIT_ACTIONS = [
  'keys_enrolled',
  'keys_reset',
  'password_changed',
  'unlocked',
  'unlock_failed',
  'unlock_locked',
  'locked',
  'sessions_revoked',
  'vault_created',
  'vault_renamed',
  'vault_deleted',
  'vault_lost',
  'vault_rotated',
  'member_added',
  'member_key_granted',
  'member_role_changed',
  'member_removed',
  'item_created',
  'item_updated',
  'item_deleted',
  'item_secret_read',
  'denied',
  'refused',
];

const PAGE = 100;

type Confirm =
  | { kind: 'remove'; vault: AdminVault; member: AdminMember }
  | { kind: 'orphan'; vault: AdminVault }
  | { kind: 'reset'; userId: number; name: string; lost: boolean }
  | { kind: 'sessions'; userId: number; name: string };

const nameOf = (member: AdminMember) =>
  member.name || member.username || `#${member.user_id}`;

const VaultAdminView = () => {
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();
  const api = useMemo(() => adminApi(vaultEnvironment.transport), []);
  const [vaults, setVaults] = useState<AdminVault[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [userId, setUserId] = useState('');

  const [filter, setFilter] = useState<AuditFilter>({});
  const [entries, setEntries] = useState<AuditEntry[] | null>(null);
  const [nextBefore, setNextBefore] = useState<number | null>(null);
  const [auditError, setAuditError] = useState<unknown>(null);
  const [verification, setVerification] = useState<AuditVerification | null>(
    null,
  );
  const [verifying, setVerifying] = useState(false);

  const loadVaults = useCallback(async () => {
    try {
      setVaults((await api.vaults()).vaults);
      setError(null);
    } catch (failure) {
      setError(failure);
    }
  }, [api]);

  const loadAudit = useCallback(
    async (asked: AuditFilter, before?: number) => {
      try {
        const page = await api.audit({ ...asked, before, limit: PAGE });
        setEntries((now) =>
          before && now ? [...now, ...page.entries] : page.entries,
        );
        setNextBefore(page.next_before);
        setAuditError(null);
      } catch (failure) {
        setAuditError(failure);
      }
    },
    [api],
  );

  useEffect(() => {
    void loadVaults();
    void loadAudit({});
  }, [loadVaults, loadAudit]);

  const act = async (work: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try {
      await work();
      enqueueSnackbar(done, { variant: 'success' });
      setConfirm(null);
      await Promise.all([loadVaults(), loadAudit(filter)]);
    } catch (failure) {
      if (confirm?.kind === 'reset' && codeOf(failure) === 'sole_keyholder') {
        // Shared vaults only this user can open would be lost: asked again, by name.
        setConfirm({ ...confirm, lost: true });
      } else {
        setConfirm(null);
        enqueueSnackbar(messageOf(t, failure), { variant: 'error' });
      }
    } finally {
      setBusy(false);
    }
  };

  const asked = () => {
    switch (confirm?.kind) {
      case 'remove':
        return {
          title: t('vault_member_remove_title'),
          message: t('vault_admin_remove_text', {
            name: nameOf(confirm.member),
          }),
          label: t('vault_member_remove'),
          run: () =>
            act(
              () => api.removeMember(confirm.vault.id, confirm.member.user_id),
              t('vault_admin_removed'),
            ),
        };
      case 'orphan':
        return {
          title: t('vault_admin_orphan_title'),
          message: t('vault_admin_orphan_text', { count: confirm.vault.items }),
          label: t('vault_delete'),
          run: () =>
            act(
              () => api.deleteOrphan(confirm.vault.id),
              t('vault_admin_deleted'),
            ),
        };
      case 'reset':
        return {
          title: t('vault_admin_reset_title', { name: confirm.name }),
          message: t(
            confirm.lost
              ? 'vault_admin_reset_lost_text'
              : 'vault_admin_reset_text',
          ),
          label: t('vault_admin_reset'),
          run: () =>
            act(
              () => api.resetUser(confirm.userId, confirm.lost),
              t('vault_admin_reset_done'),
            ),
        };
      case 'sessions':
        return {
          title: t('vault_admin_sessions_title', { name: confirm.name }),
          message: t('vault_admin_sessions_text'),
          label: t('vault_admin_sessions'),
          run: () =>
            act(
              () => api.revokeSessions(confirm.userId),
              t('vault_admin_sessions_done'),
            ),
        };
      default:
        return null;
    }
  };
  const dialog = asked();

  const search = (event: FormEvent) => {
    event.preventDefault();
    setEntries(null);
    void loadAudit(filter);
  };

  const verify = async () => {
    setVerifying(true);
    try {
      setVerification(await api.verifyAudit());
    } catch (failure) {
      enqueueSnackbar(messageOf(t, failure), { variant: 'error' });
    } finally {
      setVerifying(false);
    }
  };

  const typedUser = /^\d+$/.test(userId.trim()) ? Number(userId.trim()) : null;

  return (
    <div className="staff-insights vault-page" data-testid="page-vault-admin">
      <PanelCard
        title={t('vault_admin_title')}
        testId="vault-admin-header"
        foldable={false}
      >
        <div className="staff-insights-subtitle">
          {t('vault_admin_subtitle')}
        </div>
      </PanelCard>

      <PanelCard title={t('vault_admin_vaults')} testId="vault-admin-vaults">
        <ErrorNote error={error} />
        {vaults === null ? (
          !error && <Spinner size="sm" />
        ) : vaults.length === 0 ? (
          <div className="progeo-table-empty">{t('vault_admin_no_vaults')}</div>
        ) : (
          vaults.map((vault) => (
            <div
              key={vault.id}
              className="vault-admin-vault"
              {...repeatedTestId('vault-admin-vault', vault.id)}
            >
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
                  <Badge
                    bg="danger"
                    data-testid="vault-admin-orphaned"
                    data-test-key={vault.id}
                  >
                    {t('vault_admin_orphaned')}
                  </Badge>
                )}
                {vault.single_keyholder && (
                  <Badge
                    bg="warning"
                    text="dark"
                    title={t('vault_admin_single_hint')}
                  >
                    {t('vault_admin_single')}
                  </Badge>
                )}
                {vault.rotation_required && (
                  <Badge
                    bg="warning"
                    text="dark"
                    title={t('vault_rotation_required')}
                  >
                    {t('vault_admin_rotation')}
                  </Badge>
                )}
                {vault.orphaned && (
                  <Button
                    size="sm"
                    variant="outline-danger"
                    disabled={busy}
                    onClick={() => setConfirm({ kind: 'orphan', vault })}
                    {...repeatedTestId('vault-admin-delete', vault.id)}
                  >
                    {t('vault_delete_vault')}
                  </Button>
                )}
              </div>
              <Table size="sm" responsive className="vault-members">
                <tbody>
                  {vault.member_list.map((member) => (
                    <tr
                      key={member.user_id}
                      data-testid="vault-admin-member"
                      data-test-key={`${vault.id}:${member.user_id}`}
                    >
                      <td>
                        <span className="fw-bold">{nameOf(member)}</span>{' '}
                        <span className="vault-hint">#{member.user_id}</span>{' '}
                        {!member.active && (
                          <Badge bg="secondary">
                            {t('vault_admin_inactive')}
                          </Badge>
                        )}
                      </td>
                      <td>
                        <Form.Select
                          size="sm"
                          value={member.role}
                          disabled={busy}
                          aria-label={t('vault_member_role')}
                          onChange={(event) =>
                            void act(
                              () =>
                                api.setRole(
                                  vault.id,
                                  member.user_id,
                                  event.target.value as Role,
                                ),
                              t('vault_admin_role_set'),
                            )
                          }
                          data-testid="vault-admin-role"
                          data-test-key={`${vault.id}:${member.user_id}`}
                        >
                          {ROLES.map((role) => (
                            <option key={role} value={role}>
                              {t(`vault_role_${role}`)}
                            </option>
                          ))}
                        </Form.Select>
                      </td>
                      <td>
                        <Badge
                          bg={member.has_key ? 'success' : 'warning'}
                          text={member.has_key ? undefined : 'dark'}
                        >
                          {t(
                            member.has_key
                              ? 'vault_key_held'
                              : member.enrolled
                                ? 'vault_key_pending'
                                : 'vault_key_not_enrolled',
                          )}
                        </Badge>
                      </td>
                      <td className="text-end">
                        <Button
                          size="sm"
                          variant="outline-secondary"
                          disabled={busy}
                          onClick={() =>
                            setConfirm({ kind: 'remove', vault, member })
                          }
                          data-testid="vault-admin-remove"
                          data-test-key={`${vault.id}:${member.user_id}`}
                        >
                          {t('vault_member_remove')}
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </div>
          ))
        )}
      </PanelCard>

      <PanelCard
        title={t('vault_admin_user')}
        testId="vault-admin-user"
        foldable={false}
      >
        <p className="vault-text">{t('vault_admin_user_text')}</p>
        <div className="vault-inline">
          <LabeledInput
            label={t('vault_admin_user_id')}
            value={userId}
            onChange={setUserId}
            testId="vault-admin-user-id"
          />
          <Button
            size="sm"
            variant="outline-secondary"
            disabled={busy || typedUser === null}
            onClick={() =>
              typedUser !== null &&
              setConfirm({
                kind: 'sessions',
                userId: typedUser,
                name: `#${typedUser}`,
              })
            }
            data-testid="vault-admin-sessions"
          >
            {t('vault_admin_sessions')}
          </Button>
          <Button
            size="sm"
            variant="outline-danger"
            disabled={busy || typedUser === null}
            onClick={() =>
              typedUser !== null &&
              setConfirm({
                kind: 'reset',
                userId: typedUser,
                name: `#${typedUser}`,
                lost: false,
              })
            }
            data-testid="vault-admin-reset"
          >
            {t('vault_admin_reset')}
          </Button>
        </div>
      </PanelCard>

      <PanelCard
        title={t('vault_admin_audit')}
        testId="vault-admin-audit"
        foldable={false}
        actions={
          <PillButton
            label={t('vault_admin_verify')}
            disabled={verifying}
            onClick={() => void verify()}
            testId="vault-admin-verify"
          />
        }
      >
        {verification && (
          <Alert
            variant={verification.ok ? 'success' : 'danger'}
            className="vault-note"
            data-testid="vault-admin-verification"
            data-ok={verification.ok}
          >
            {verification.ok
              ? t('vault_admin_verify_ok', { count: verification.entries })
              : t('vault_admin_verify_broken', {
                  id: verification.broken_at ?? '?',
                  reason: verification.reason,
                })}
          </Alert>
        )}
        <Form className="vault-inline" onSubmit={search}>
          <div className="progeo-field">
            <label className="progeo-field-label" htmlFor="vault-admin-action">
              {t('vault_audit_action')}
            </label>
            <Form.Select
              id="vault-admin-action"
              size="sm"
              value={filter.action ?? ''}
              onChange={(event) =>
                setFilter({
                  ...filter,
                  action: event.target.value || undefined,
                })
              }
              data-testid="vault-admin-filter-action"
            >
              <option value="">{t('vault_audit_all')}</option>
              {AUDIT_ACTIONS.map((action) => (
                <option key={action} value={action}>
                  {t(`vault_audit_action_${action}`, { defaultValue: action })}
                </option>
              ))}
            </Form.Select>
          </div>
          <LabeledInput
            label={t('vault_admin_user_id')}
            value={filter.user ?? ''}
            onChange={(value) =>
              setFilter({ ...filter, user: value.trim() || undefined })
            }
            testId="vault-admin-filter-user"
          />
          <LabeledInput
            label={t('vault_audit_vault')}
            value={filter.vault ?? ''}
            onChange={(value) =>
              setFilter({ ...filter, vault: value.trim() || undefined })
            }
            testId="vault-admin-filter-vault"
          />
          <Button
            type="submit"
            size="sm"
            variant="primary"
            data-testid="vault-admin-filter-submit"
          >
            {t('vault_audit_filter')}
          </Button>
        </Form>
        <ErrorNote error={auditError} testId="vault-admin-audit-error" />
        {entries === null ? (
          !auditError && <Spinner size="sm" />
        ) : (
          <VaultAuditTable entries={entries} withVault />
        )}
        {nextBefore !== null && (
          <PillButton
            label={t('vault_audit_older')}
            onClick={() => void loadAudit(filter, nextBefore)}
            testId="vault-admin-audit-older"
          />
        )}
      </PanelCard>

      {dialog && (
        <ConfirmDialog
          show
          title={dialog.title}
          message={dialog.message}
          confirmLabel={dialog.label}
          cancelLabel={t('vault_cancel')}
          confirming={busy}
          onConfirm={() => void dialog.run()}
          onCancel={() => setConfirm(null)}
          testId="vault-admin-confirm"
        />
      )}
    </div>
  );
};

export default VaultAdminView;
