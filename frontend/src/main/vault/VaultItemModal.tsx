import { Button, Form, Modal, Spinner } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';
import ConfirmDialog from '../../components/ui/kit/ConfirmDialog';
import { type VaultItemProps, type VaultItemState, useVaultItem } from './useVaultItem';
import VaultItemFields from './VaultItemFields';
import { codeOf } from './vaultMessages';
import { ErrorNote } from './VaultParts';

/**
 * One item: its login with the secret (fetched only now - the server notes
 * that in the audit log), to read, copy, change or delete.
 */

/** The dialog's body: a spinner while loading, else the error (with "reload" on a conflict) and the fields. */
const VaultItemBody = ({ state, isNew }: { state: VaultItemState; isNew: boolean }) => {
  const { t } = useTranslation();
  const { loading, error, unreadable, load } = state;
  if (loading) {
    return <Spinner size="sm" />;
  }
  return (
    <>
      <ErrorNote error={error} testId="vault-item-error" />
      {codeOf(error) === 'version_conflict' && (
        <div>
          <Button
            size="sm"
            variant="outline-secondary"
            onClick={() => void load()}
            data-testid="vault-item-reload"
          >
            {t('vault_item_reload')}
          </Button>
        </div>
      )}
      {!unreadable && <VaultItemFields state={state} isNew={isNew} />}
    </>
  );
};

/** Delete (a stored item), cancel or close, and save (editors). */
const VaultItemFooter = ({ state, onHide }: { state: VaultItemState; onHide: () => void }) => {
  const { t } = useTranslation();
  const { canEdit, item, busy, loading, unreadable, fields, setDeleting } = state;
  return (
    <Modal.Footer>
      {canEdit && item && (
        <Button
          variant="outline-danger"
          className="me-auto"
          disabled={busy}
          onClick={() => setDeleting(true)}
          data-testid="vault-item-delete"
        >
          {t('vault_delete')}
        </Button>
      )}
      <Button variant="outline-secondary" onClick={onHide} disabled={busy}>
        {canEdit ? t('vault_cancel') : t('vault_close')}
      </Button>
      {canEdit && (
        <Button
          type="submit"
          variant="primary"
          disabled={busy || loading || unreadable || !fields.name.trim()}
          data-testid="vault-item-save"
        >
          {busy && <Spinner size="sm" className="me-2" />}
          {t('vault_save')}
        </Button>
      )}
    </Modal.Footer>
  );
};

const VaultItemModal = (props: VaultItemProps) => {
  const { itemId, onHide } = props;
  const { t } = useTranslation();
  const state = useVaultItem(props);
  const { fields, busy, deleting, setDeleting, save, remove } = state;

  return (
    <Modal
      show
      onHide={busy ? undefined : onHide}
      dialogClassName="vault-modal"
      data-testid="vault-item-modal"
    >
      <Form onSubmit={(event) => void save(event)}>
        <Modal.Header closeButton>
          <Modal.Title>
            {itemId === null
              ? t('vault_item_new')
              : fields.name || t('vault_item')}
          </Modal.Title>
        </Modal.Header>
        <Modal.Body className="vault-form">
          <VaultItemBody state={state} isNew={itemId === null} />
        </Modal.Body>
        <VaultItemFooter state={state} onHide={onHide} />
      </Form>
      <ConfirmDialog
        show={deleting}
        title={t('vault_item_delete_title')}
        message={t('vault_item_delete_text', { name: fields.name })}
        confirmLabel={t('vault_delete')}
        cancelLabel={t('vault_cancel')}
        confirming={busy}
        onConfirm={() => void remove()}
        onCancel={() => setDeleting(false)}
        testId="vault-item-delete-dialog"
      />
    </Modal>
  );
};

export default VaultItemModal;
