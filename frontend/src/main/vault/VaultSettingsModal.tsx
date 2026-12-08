import { type FormEvent, useState } from 'react';
import { Button, Form, Modal } from 'react-bootstrap';
import { Clipboard } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import { useSnackbar } from 'notistack';
import { masterPasswordProblem } from './passwords';
import { NewMasterPassword, ResetDialog } from './VaultGate';
import { useCopy } from './VaultItemModal';
import {
  DerivationProgress,
  ErrorNote,
  Fingerprint,
  SecretField,
  useDerivation,
} from './VaultParts';
import type { VaultSession } from './vaultSession';

/**
 * The user's own keys: the fingerprint colleagues compare, a new master
 * password, locking every device, and starting over.
 */
const VaultSettingsModal = ({
  session,
  onHide,
}: {
  session: VaultSession;
  onHide: () => void;
}) => {
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();
  const copy = useCopy();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [resetting, setResetting] = useState(false);
  const derivation = useDerivation();
  const fingerprint = session.client.fingerprint;
  const ready =
    current !== '' &&
    !masterPasswordProblem(next) &&
    next === repeat &&
    next !== current &&
    !derivation.busy;

  const change = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready) {
      return;
    }
    const changed = await derivation.run(async (onProgress) => {
      const answer = await session.run((client) =>
        client.changePassword(current, next, onProgress),
      );
      enqueueSnackbar(
        t('vault_master_changed', { count: answer.sessions_ended }),
        { variant: 'success' },
      );
    });
    setCurrent('');
    if (changed) {
      setNext('');
      setRepeat('');
    }
  };

  if (resetting) {
    return <ResetDialog session={session} onHide={onHide} />;
  }

  return (
    <Modal
      show
      onHide={derivation.busy ? undefined : onHide}
      dialogClassName="vault-modal"
      data-testid="vault-settings"
    >
      <Modal.Header closeButton>
        <Modal.Title>{t('vault_settings')}</Modal.Title>
      </Modal.Header>
      <Modal.Body className="vault-form">
        <div className="vault-section">
          <div className="progeo-field-label">{t('vault_fingerprint')}</div>
          <div className="vault-inline">
            <Fingerprint value={fingerprint} testId="vault-own-fingerprint" />
            <button
              type="button"
              className="progeo-icon-button"
              title={t('vault_copy')}
              aria-label={t('vault_copy')}
              onClick={() => void copy(fingerprint ?? '', false)}
            >
              <Clipboard size={15} />
            </button>
          </div>
          <span className="vault-hint">{t('vault_fingerprint_hint')}</span>
        </div>

        <Form
          className="vault-section vault-form"
          onSubmit={(event) => void change(event)}
        >
          <div className="vault-section-title">{t('vault_master_change')}</div>
          <SecretField
            label={t('vault_master_current')}
            value={current}
            onChange={setCurrent}
            testId="vault-master-current"
          />
          <NewMasterPassword
            password={next}
            repeat={repeat}
            onPassword={setNext}
            onRepeat={setRepeat}
            testId="vault-master-next"
          />
          <ErrorNote error={derivation.error} testId="vault-settings-error" />
          <DerivationProgress progress={derivation.progress} />
          <div>
            <Button
              type="submit"
              size="sm"
              variant="primary"
              disabled={!ready}
              data-testid="vault-master-change-submit"
            >
              {t('vault_master_change_submit')}
            </Button>
          </div>
          <span className="vault-hint">{t('vault_master_change_hint')}</span>
        </Form>

        <div className="vault-section">
          <div className="vault-section-title">{t('vault_devices')}</div>
          <div className="vault-actions">
            <Button
              size="sm"
              variant="outline-secondary"
              disabled={derivation.busy}
              onClick={() => void session.lock(true)}
              data-testid="vault-lock-everywhere"
            >
              {t('vault_lock_everywhere')}
            </Button>
            <Button
              size="sm"
              variant="outline-danger"
              disabled={derivation.busy}
              onClick={() => setResetting(true)}
              data-testid="vault-reset-open"
            >
              {t('vault_reset_title')}
            </Button>
          </div>
          <span className="vault-hint">{t('vault_lock_everywhere_hint')}</span>
        </div>
      </Modal.Body>
    </Modal>
  );
};

export default VaultSettingsModal;
