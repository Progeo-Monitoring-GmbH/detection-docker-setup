import { Alert, Button, Form, Spinner } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';
import LabeledInput from '../../components/ui/kit/LabeledInput';
import PanelCard from '../../components/ui/kit/PanelCard';
import PillButton from '../../components/ui/kit/PillButton';
import type { AuditVerification } from './vaultApi';
import VaultAuditTable from './VaultAuditTable';
import { ErrorNote } from './VaultParts';
import type { AdminAudit } from './useVaultAdmin';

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

/** Whether the chain of the log is whole - or where it breaks. */
const VerificationNote = ({ verification }: { verification: AuditVerification }) => {
  const { t } = useTranslation();
  return (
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
  );
};

/** The audit log of all vaults (VaultAdminView): filtered, page by page, its chain checked. */
const VaultAdminAudit = ({ audit }: { audit: AdminAudit }) => {
  const { t } = useTranslation();
  const { filter, setFilter, entries, nextBefore, error, verification } = audit;
  return (
    <PanelCard
      title={t('vault_admin_audit')}
      testId="vault-admin-audit"
      foldable={false}
      actions={
        <PillButton
          label={t('vault_admin_verify')}
          disabled={audit.verifying}
          onClick={() => void audit.verify()}
          testId="vault-admin-verify"
        />
      }
    >
      {verification && <VerificationNote verification={verification} />}
      <Form className="vault-inline" onSubmit={audit.search}>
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
          onChange={(value) => setFilter({ ...filter, user: value.trim() || undefined })}
          testId="vault-admin-filter-user"
        />
        <LabeledInput
          label={t('vault_audit_vault')}
          value={filter.vault ?? ''}
          onChange={(value) => setFilter({ ...filter, vault: value.trim() || undefined })}
          testId="vault-admin-filter-vault"
        />
        <Button type="submit" size="sm" variant="primary" data-testid="vault-admin-filter-submit">
          {t('vault_audit_filter')}
        </Button>
      </Form>
      <ErrorNote error={error} testId="vault-admin-audit-error" />
      {entries === null ? !error && <Spinner size="sm" /> : <VaultAuditTable entries={entries} withVault />}
      {nextBefore !== null && (
        <PillButton
          label={t('vault_audit_older')}
          onClick={() => void audit.load(filter, nextBefore)}
          testId="vault-admin-audit-older"
        />
      )}
    </PanelCard>
  );
};

export default VaultAdminAudit;
