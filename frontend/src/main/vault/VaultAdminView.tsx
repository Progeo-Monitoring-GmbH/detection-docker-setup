import { useState } from 'react';
import { Button } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';
import ConfirmDialog from '../../components/ui/kit/ConfirmDialog';
import LabeledInput from '../../components/ui/kit/LabeledInput';
import PanelCard from '../../components/ui/kit/PanelCard';
import VaultAdminAudit from './VaultAdminAudit';
import VaultAdminVaults from './VaultAdminVaults';
import { type AdminConfirm, askedFor, useVaultAdmin } from './useVaultAdmin';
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

/** A user by id: lock their vault everywhere, or throw their keys away. */
const AdminUserPanel = ({ busy, onConfirm }: { busy: boolean; onConfirm: (confirm: AdminConfirm) => void }) => {
  const { t } = useTranslation();
  const [userId, setUserId] = useState('');
  const typedUser = /^\d+$/.test(userId.trim()) ? Number(userId.trim()) : null;
  return (
    <PanelCard title={t('vault_admin_user')} testId="vault-admin-user" foldable={false}>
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
            onConfirm({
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
            onConfirm({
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
  );
};

const VaultAdminView = () => {
  const { t } = useTranslation();
  const { api, vaults, error, busy, confirm, setConfirm, act, audit } = useVaultAdmin();
  const dialog = confirm && askedFor(confirm, t, api);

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
        <VaultAdminVaults
          vaults={vaults}
          error={error}
          busy={busy}
          onConfirm={setConfirm}
          onRole={(vault, member, role) =>
            void act(
              () => api.setRole(vault.id, member.user_id, role),
              t('vault_admin_role_set'),
            )
          }
        />
      </PanelCard>

      <AdminUserPanel busy={busy} onConfirm={setConfirm} />

      <VaultAdminAudit audit={audit} />

      {dialog && (
        <ConfirmDialog
          show
          title={dialog.title}
          message={dialog.message}
          confirmLabel={dialog.label}
          cancelLabel={t('vault_cancel')}
          confirming={busy}
          onConfirm={() => void act(dialog.work, dialog.done)}
          onCancel={() => setConfirm(null)}
          testId="vault-admin-confirm"
        />
      )}
    </div>
  );
};

export default VaultAdminView;
