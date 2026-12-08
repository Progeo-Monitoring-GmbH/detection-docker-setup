import { type FormEvent, useState } from 'react';
import { Alert, Button, Form, Modal, Spinner } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';
import PanelCard from '../../components/ui/kit/PanelCard';
import PillButton from '../../components/ui/kit/PillButton';
import { MASTER_MIN_LENGTH, masterPasswordProblem } from './passwords';
import { codeOf } from './vaultMessages';
import {
  DerivationProgress,
  ErrorNote,
  SecretField,
  StrengthMeter,
  useDerivation,
} from './VaultParts';
import type { SessionState, VaultSession } from './vaultSession';

/**
 * What stands before the open vault: setting it up (a master password),
 * unlocking it, and starting over when the master password is forgotten.
 */

export const TwoFactorNeeded = ({ session }: { session: VaultSession }) => {
  const { t } = useTranslation();
  return (
    <PanelCard title={t('vault_two_factor_title')} testId="vault-two-factor">
      <p className="vault-text">{t('vault_two_factor_text')}</p>
      <PillButton
        label={t('vault_check_again')}
        onClick={() => void session.refresh()}
        testId="vault-two-factor-check"
      />
    </PanelCard>
  );
};

/** A new master password, typed twice - with what it must be told why. */
export const NewMasterPassword = ({
  password,
  repeat,
  onPassword,
  onRepeat,
  testId,
}: {
  password: string;
  repeat: string;
  onPassword: (value: string) => void;
  onRepeat: (value: string) => void;
  testId: string;
}) => {
  const { t } = useTranslation();
  const problem = password ? masterPasswordProblem(password) : null;
  return (
    <>
      <SecretField
        label={t('vault_master_new')}
        value={password}
        onChange={onPassword}
        testId={testId}
      />
      <StrengthMeter password={password} />
      {problem && (
        <div
          className="vault-hint vault-hint--warn"
          data-testid="vault-master-problem"
        >
          {t(`vault_master_${problem}`, { count: MASTER_MIN_LENGTH })}
        </div>
      )}
      <SecretField
        label={t('vault_master_repeat')}
        value={repeat}
        onChange={onRepeat}
        testId={`${testId}-repeat`}
      />
      {repeat !== '' && repeat !== password && (
        <div
          className="vault-hint vault-hint--warn"
          data-testid="vault-master-mismatch"
        >
          {t('vault_master_mismatch')}
        </div>
      )}
    </>
  );
};

export const SetupForm = ({ session }: { session: VaultSession }) => {
  const { t } = useTranslation();
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [understood, setUnderstood] = useState(false);
  const derivation = useDerivation();
  const ready =
    !masterPasswordProblem(password) &&
    repeat === password &&
    understood &&
    !derivation.busy;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (ready) {
      void derivation.run((onProgress) => session.enroll(password, onProgress));
    }
  };

  return (
    <PanelCard title={t('vault_setup_title')} testId="vault-setup">
      <Form className="vault-form" onSubmit={submit}>
        <p className="vault-text">{t('vault_setup_text')}</p>
        <Alert variant="warning" className="vault-note">
          {t('vault_setup_warning')}
        </Alert>
        <NewMasterPassword
          password={password}
          repeat={repeat}
          onPassword={setPassword}
          onRepeat={setRepeat}
          testId="vault-setup-password"
        />
        <Form.Check
          type="checkbox"
          id="vault-setup-understood"
          className="vault-check"
          label={t('vault_setup_understood')}
          checked={understood}
          onChange={(event) => setUnderstood(event.target.checked)}
          data-testid="vault-setup-understood"
        />
        <ErrorNote error={derivation.error} />
        <DerivationProgress progress={derivation.progress} />
        <div>
          <Button
            type="submit"
            variant="primary"
            disabled={!ready}
            data-testid="vault-setup-submit"
          >
            {t('vault_setup_submit')}
          </Button>
        </div>
      </Form>
    </PanelCard>
  );
};

/** Throw the own keys away, with the login password - the only way on without the master password. */
export const ResetDialog = ({
  session,
  onHide,
}: {
  session: VaultSession;
  onHide: () => void;
}) => {
  const { t } = useTranslation();
  const [password, setPassword] = useState('');
  const [understood, setUnderstood] = useState(false);
  // The server said: shared vaults would be lost too - only with a word on that.
  const [shared, setShared] = useState(false);
  const [sharedToo, setSharedToo] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const ready =
    password !== '' && understood && (!shared || sharedToo) && !busy;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await session.reset(password, shared && sharedToo);
      onHide();
    } catch (failure) {
      if (codeOf(failure) === 'sole_keyholder') {
        setShared(true);
      } else {
        setPassword('');
      }
      setError(failure);
      setBusy(false);
    }
  };

  return (
    <Modal show onHide={busy ? undefined : onHide} data-testid="vault-reset">
      <Form onSubmit={(event) => void submit(event)}>
        <Modal.Header closeButton>
          <Modal.Title>{t('vault_reset_title')}</Modal.Title>
        </Modal.Header>
        <Modal.Body className="vault-form">
          <p className="vault-text">{t('vault_reset_text')}</p>
          <SecretField
            label={t('vault_reset_login_password')}
            value={password}
            onChange={setPassword}
            autoComplete="current-password"
            testId="vault-reset-password"
          />
          <Form.Check
            type="checkbox"
            id="vault-reset-understood"
            className="vault-check"
            label={t('vault_reset_understood')}
            checked={understood}
            onChange={(event) => setUnderstood(event.target.checked)}
            data-testid="vault-reset-understood"
          />
          {shared && (
            <Form.Check
              type="checkbox"
              id="vault-reset-shared"
              className="vault-check"
              label={t('vault_reset_shared_too')}
              checked={sharedToo}
              onChange={(event) => setSharedToo(event.target.checked)}
              data-testid="vault-reset-shared"
            />
          )}
          <ErrorNote error={error} testId="vault-reset-error" />
        </Modal.Body>
        <Modal.Footer>
          <Button variant="outline-secondary" onClick={onHide} disabled={busy}>
            {t('vault_cancel')}
          </Button>
          <Button
            type="submit"
            variant="danger"
            disabled={!ready}
            data-testid="vault-reset-submit"
          >
            {busy && <Spinner size="sm" className="me-2" />}
            {t('vault_reset_submit')}
          </Button>
        </Modal.Footer>
      </Form>
    </Modal>
  );
};

export const UnlockForm = ({
  session,
  lockedBy,
}: {
  session: VaultSession;
  lockedBy: SessionState['lockedBy'];
}) => {
  const { t } = useTranslation();
  const [password, setPassword] = useState('');
  const [resetting, setResetting] = useState(false);
  const derivation = useDerivation();

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!password || derivation.busy) {
      return;
    }
    const opened = await derivation.run((onProgress) =>
      session.unlock(password, onProgress),
    );
    if (!opened) {
      setPassword('');
    }
  };

  return (
    <PanelCard title={t('vault_unlock_title')} testId="vault-unlock">
      <Form className="vault-form" onSubmit={(event) => void submit(event)}>
        {lockedBy && (
          <Alert
            variant="info"
            className="vault-note"
            data-testid="vault-locked-by"
          >
            {t(`vault_locked_by_${lockedBy}`)}
          </Alert>
        )}
        <p className="vault-text">{t('vault_unlock_text')}</p>
        <SecretField
          label={t('vault_master_password')}
          value={password}
          onChange={setPassword}
          autoFocus
          testId="vault-unlock-password"
        />
        <ErrorNote error={derivation.error} />
        <DerivationProgress progress={derivation.progress} />
        <div className="vault-actions">
          <Button
            type="submit"
            variant="primary"
            disabled={!password || derivation.busy}
            data-testid="vault-unlock-submit"
          >
            {t('vault_unlock_submit')}
          </Button>
          <Button
            variant="link"
            onClick={() => setResetting(true)}
            data-testid="vault-forgot"
          >
            {t('vault_forgot')}
          </Button>
        </div>
      </Form>
      {resetting && (
        <ResetDialog session={session} onHide={() => setResetting(false)} />
      )}
    </PanelCard>
  );
};
