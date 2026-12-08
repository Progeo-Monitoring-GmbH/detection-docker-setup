import { useState } from 'react';
import { Alert, Spinner } from 'react-bootstrap';
import { ClockHistory, Gear, Lock } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import PanelCard from '../../components/ui/kit/PanelCard';
import PillButton from '../../components/ui/kit/PillButton';
import { useVaultSession } from './useVaultSession';
import VaultActivityModal, { UnlockNotice } from './VaultActivityModal';
import { SetupForm, TwoFactorNeeded, UnlockForm } from './VaultGate';
import { messageOf } from './vaultMessages';
import VaultSettingsModal from './VaultSettingsModal';
import VaultWorkspace from './VaultWorkspace';
import '../staff/StaffInsights.css';
import './VaultView.css';

/**
 * /vault/ - the password manager (docs/specs/password_manager.md).
 *
 * Everything secret is encrypted and decrypted in this browser: the server
 * stores ciphertext only and never sees the master password or a key
 * (vaultClient.ts). The keys live in memory - the vault locks when idle, on
 * logout and with every reload of the page (vaultSession.ts).
 */
const VaultView = () => {
  const { t } = useTranslation();
  const { session, state } = useVaultSession();
  const [settings, setSettings] = useState(false);
  const [activity, setActivity] = useState(false);
  const unlocked = state.phase === 'unlocked';

  return (
    // Anything done in here counts as "not idle".
    <div
      className="staff-insights vault-page"
      data-testid="page-vault"
      data-phase={state.phase}
      onPointerDown={session.touch}
      onKeyDown={session.touch}
    >
      <PanelCard
        title={t('vault_title')}
        testId="vault-header"
        foldable={false}
        actions={
          unlocked && (
            <>
              <PillButton
                label={t('vault_activity')}
                icon={<ClockHistory size={12} />}
                onClick={() => setActivity(true)}
                testId="vault-activity-open"
              />
              <PillButton
                label={t('vault_settings')}
                icon={<Gear size={12} />}
                onClick={() => setSettings(true)}
                testId="vault-settings-open"
              />
              <PillButton
                label={t('vault_lock')}
                icon={<Lock size={12} />}
                variant="accent"
                onClick={() => void session.lock()}
                testId="vault-lock"
              />
            </>
          )
        }
      >
        <div className="staff-insights-subtitle">{t('vault_subtitle')}</div>
      </PanelCard>
      {unlocked && (
        <UnlockNotice
          activity={session.client.lastUnlock}
          onOpen={() => setActivity(true)}
        />
      )}

      {state.phase === 'loading' && <Spinner size="sm" />}
      {state.phase === 'unavailable' && (
        <Alert
          variant="danger"
          className="vault-note"
          data-testid="vault-unavailable"
        >
          {messageOf(t, state.error)}{' '}
          <PillButton
            label={t('vault_check_again')}
            onClick={() => void session.refresh()}
            testId="vault-retry"
          />
        </Alert>
      )}
      {state.phase === 'two_factor' && <TwoFactorNeeded session={session} />}
      {state.phase === 'new' && <SetupForm session={session} />}
      {state.phase === 'locked' && (
        <UnlockForm session={session} lockedBy={state.lockedBy} />
      )}
      {unlocked && state.status && (
        <VaultWorkspace session={session} status={state.status} />
      )}
      {unlocked && activity && (
        <VaultActivityModal
          session={session}
          onHide={() => setActivity(false)}
        />
      )}
      {unlocked && settings && (
        <VaultSettingsModal
          session={session}
          onHide={() => setSettings(false)}
        />
      )}
    </div>
  );
};

export default VaultView;
