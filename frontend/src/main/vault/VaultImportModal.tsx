import { Button, Modal } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';
import type { Item, VaultEntry } from './vaultClient';
import type { VaultSession } from './vaultSession';
import { useVaultImport } from './useVaultImport';
import {
  ImportChoose,
  ImportDone,
  ImportReview,
  ImportRunning,
} from './VaultImportSteps';

/**
 * Bring the passwords a browser has saved into a vault: the user exports
 * them from the browser's password manager (a CSV file) and picks the file
 * here. It is read in this page only; every login is encrypted like an item
 * typed in by hand. The list shows what was found - never a password.
 */

type Props = {
  session: VaultSession;
  vault: VaultEntry;
  vaultName: string;
  /** The items the vault has - what is in it already is not offered again. */
  items: readonly Item[];
  /** The most items a vault holds (the policy's limit). */
  limit: number;
  onHide: () => void;
  /** Items were added. */
  onImported: () => void;
};

const VaultImportModal = ({
  session,
  vault,
  vaultName,
  items,
  limit,
  onHide,
  onImported,
}: Props) => {
  const { t } = useTranslation();
  const { step, setStep, selected, setSelected, rows, chosen, room, choose, run } =
    useVaultImport({ session, vault, items, limit, onImported });
  const running = step.at === 'running';

  return (
    <Modal
      show
      onHide={running ? undefined : onHide}
      backdrop="static"
      dialogClassName="vault-modal vault-modal--wide"
      data-testid="vault-import"
    >
      <Modal.Header closeButton={!running}>
        <Modal.Title>{t('vault_import_title')}</Modal.Title>
      </Modal.Header>
      <Modal.Body className="vault-form">
        {step.at === 'choose' && (
          <ImportChoose
            vaultName={vaultName}
            problem={step.problem}
            onFile={(event) => void choose(event)}
          />
        )}
        {step.at === 'review' && (
          <ImportReview
            step={step}
            rows={rows}
            selected={selected}
            onSelect={setSelected}
            chosen={chosen.length}
            room={room}
          />
        )}
        {step.at === 'running' && <ImportRunning done={step.done} total={step.total} />}
        {step.at === 'done' && <ImportDone outcome={step.outcome} vaultName={vaultName} />}
      </Modal.Body>
      <Modal.Footer>
        {step.at === 'review' && (
          <>
            <Button
              variant="outline-secondary"
              onClick={() => setStep({ at: 'choose', problem: null })}
            >
              {t('vault_import_other_file')}
            </Button>
            <Button
              variant="primary"
              disabled={!chosen.length || chosen.length > room}
              onClick={() => void run()}
              data-testid="vault-import-submit"
            >
              {t('vault_import_submit', { count: chosen.length })}
            </Button>
          </>
        )}
        {step.at !== 'review' && (
          <Button
            variant="outline-secondary"
            onClick={onHide}
            disabled={running}
            data-testid="vault-import-close"
          >
            {t(step.at === 'done' ? 'vault_close' : 'vault_cancel')}
          </Button>
        )}
      </Modal.Footer>
    </Modal>
  );
};

export default VaultImportModal;
