import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { Button, Form, Modal, Spinner } from 'react-bootstrap';
import { BoxArrowUpRight, Clipboard, Dice5 } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import { useSnackbar } from 'notistack';
import ConfirmDialog from '../../components/ui/kit/ConfirmDialog';
import LabeledInput from '../../components/ui/kit/LabeledInput';
import { repeatedTestId } from '../../testIds';
import { CLIPBOARD_SECONDS, copySecret } from './clipboard';
import { isWebAddress, withScheme } from './hosts';
import {
  CHARACTER_SET_NAMES,
  GENERATOR_DEFAULT,
  GENERATOR_MAX_LENGTH,
  GENERATOR_MIN_LENGTH,
  generatePassword,
  type GeneratorOptions,
} from './passwords';
import { totpCode } from './totp';
import type { Item, VaultEntry } from './vaultClient';
import { codeOf } from './vaultMessages';
import { ErrorNote, SecretField } from './VaultParts';
import type { VaultSession } from './vaultSession';

/**
 * One item: its login with the secret (fetched only now - the server notes
 * that in the audit log), to read, copy, change or delete.
 */

type Fields = {
  name: string;
  username: string;
  urls: string;
  folder: string;
  password: string;
  totp: string;
  notes: string;
};

const EMPTY: Fields = {
  name: '',
  username: '',
  urls: '',
  folder: '',
  password: '',
  totp: '',
  notes: '',
};

const fieldsOf = (item: Item): Fields => ({
  name: item.meta?.name ?? '',
  username: item.meta?.username ?? '',
  urls: (item.meta?.urls ?? []).join('\n'),
  folder: item.meta?.folder ?? '',
  password: item.secret?.password ?? '',
  totp: item.secret?.totp ?? '',
  notes: item.secret?.notes ?? '',
});

const linesOf = (text: string) =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

/** Copy with a word on how long it stays in the clipboard. */
export const useCopy = () => {
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();
  return useCallback(
    async (text: string, secret = true) => {
      const copied = await copySecret(text);
      enqueueSnackbar(
        copied
          ? t(secret ? 'vault_copied_secret' : 'vault_copied', {
              seconds: CLIPBOARD_SECONDS,
            })
          : t('vault_copy_failed'),
        { variant: copied ? 'success' : 'error' },
      );
      return copied;
    },
    [enqueueSnackbar, t],
  );
};

/** The current one-time code of a stored secret - new every second. */
const OneTimeCode = ({ secret }: { secret: string }) => {
  const { t } = useTranslation();
  const copy = useCopy();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  if (!secret.trim()) {
    return null;
  }
  const current = totpCode(secret, now);
  if (!current) {
    return (
      <div
        className="vault-hint vault-hint--warn"
        data-testid="vault-item-totp-invalid"
      >
        {t('vault_totp_invalid')}
      </div>
    );
  }
  return (
    <div className="vault-totp" data-testid="vault-item-totp-code">
      <code>{current.code}</code>
      <span className="vault-hint">
        {t('vault_totp_remaining', { seconds: current.remaining })}
      </span>
      <button
        type="button"
        className="progeo-icon-button"
        title={t('vault_copy')}
        aria-label={t('vault_copy')}
        onClick={() => void copy(current.code)}
      >
        <Clipboard size={15} />
      </button>
    </div>
  );
};

const Generator = ({ onUse }: { onUse: (password: string) => void }) => {
  const { t } = useTranslation();
  const [options, setOptions] = useState<GeneratorOptions>(GENERATOR_DEFAULT);
  const some = CHARACTER_SET_NAMES.some((name) => options[name]);
  return (
    <div className="vault-generator" data-testid="vault-generator">
      <label className="vault-generator-length">
        {t('vault_generator_length', { count: options.length })}
        <Form.Range
          min={GENERATOR_MIN_LENGTH}
          max={64}
          value={Math.min(options.length, 64)}
          onChange={(event) =>
            setOptions({
              ...options,
              length: Math.min(
                GENERATOR_MAX_LENGTH,
                Number(event.target.value),
              ),
            })
          }
          data-testid="vault-generator-length"
        />
      </label>
      <div className="vault-generator-sets">
        {CHARACTER_SET_NAMES.map((name) => (
          <Form.Check
            key={name}
            type="checkbox"
            id={`vault-generator-${name}`}
            label={t(`vault_generator_${name}`)}
            checked={options[name]}
            onChange={(event) =>
              setOptions({ ...options, [name]: event.target.checked })
            }
            {...repeatedTestId('vault-generator-set', name)}
          />
        ))}
      </div>
      <Button
        size="sm"
        variant="outline-primary"
        disabled={!some}
        onClick={() => onUse(generatePassword(options))}
        data-testid="vault-generator-use"
      >
        {t('vault_generator_use')}
      </Button>
    </div>
  );
};

type Props = {
  session: VaultSession;
  vault: VaultEntry;
  /** null: a new item. */
  itemId: string | null;
  onHide: () => void;
  /** Saved or deleted: the list is no longer current. */
  onChanged: () => void;
};

const VaultItemModal = ({
  session,
  vault,
  itemId,
  onHide,
  onChanged,
}: Props) => {
  const { t } = useTranslation();
  const copy = useCopy();
  const [item, setItem] = useState<Item | null>(null);
  const [fields, setFields] = useState<Fields>(EMPTY);
  const [loading, setLoading] = useState(itemId !== null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [generating, setGenerating] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [decoy, setDecoy] = useState(false);
  const canEdit = vault.role !== 'reader';
  const set = (name: keyof Fields) => (value: string) =>
    setFields((now) => ({ ...now, [name]: value }));

  const load = useCallback(async () => {
    if (itemId === null) {
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const loaded = await session.run((client) => client.item(itemId));
      setItem(loaded);
      setFields(fieldsOf(loaded));
      setError(loaded.problem);
    } catch (failure) {
      setError(failure);
    } finally {
      setLoading(false);
    }
  }, [session, itemId]);

  useEffect(() => {
    void load();
  }, [load]);

  const unreadable = itemId !== null && (item === null || item.meta === null);
  const urls = linesOf(fields.urls);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!canEdit || busy || unreadable || !fields.name.trim()) {
      return;
    }
    const meta = {
      name: fields.name,
      username: fields.username,
      urls,
      folder: fields.folder,
    };
    const secret = {
      password: fields.password,
      totp: fields.totp,
      notes: fields.notes,
    };
    setBusy(true);
    setError(null);
    try {
      await session.run((client) =>
        item
          ? client.updateItem(item, meta, secret)
          : client
              .createItem(vault.id, meta, secret, decoy)
              .then(() => undefined),
      );
      onChanged();
      onHide();
    } catch (failure) {
      setError(failure);
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!item) {
      return;
    }
    setBusy(true);
    try {
      await session.run((client) => client.deleteItem(item.id));
      onChanged();
      onHide();
    } catch (failure) {
      setDeleting(false);
      setError(failure);
      setBusy(false);
    }
  };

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
          {loading ? (
            <Spinner size="sm" />
          ) : (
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
              {!unreadable && (
                <>
                  <LabeledInput
                    label={t('vault_item_name')}
                    value={fields.name}
                    onChange={set('name')}
                    readOnly={!canEdit}
                    maxLength={200}
                    testId="vault-item-name"
                  />
                  <div className="vault-copy-row">
                    <LabeledInput
                      label={t('vault_item_username')}
                      value={fields.username}
                      onChange={set('username')}
                      readOnly={!canEdit}
                      maxLength={300}
                      testId="vault-item-username"
                    />
                    <button
                      type="button"
                      className="progeo-icon-button"
                      title={t('vault_copy')}
                      aria-label={t('vault_copy')}
                      disabled={!fields.username}
                      onClick={() => void copy(fields.username, false)}
                      data-testid="vault-item-copy-username"
                    >
                      <Clipboard size={15} />
                    </button>
                  </div>
                  <SecretField
                    label={t('vault_item_password')}
                    value={fields.password}
                    onChange={set('password')}
                    readOnly={!canEdit}
                    autoComplete="new-password"
                    maxLength={1000}
                    testId="vault-item-password"
                  >
                    <button
                      type="button"
                      className="progeo-icon-button"
                      title={t('vault_copy')}
                      aria-label={t('vault_copy')}
                      disabled={!fields.password}
                      onClick={() => void copy(fields.password)}
                      data-testid="vault-item-copy-password"
                    >
                      <Clipboard size={15} />
                    </button>
                    {canEdit && (
                      <button
                        type="button"
                        className="progeo-icon-button"
                        title={t('vault_generator')}
                        aria-label={t('vault_generator')}
                        aria-expanded={generating}
                        onClick={() => setGenerating((value) => !value)}
                        data-testid="vault-item-generate"
                      >
                        <Dice5 size={15} />
                      </button>
                    )}
                  </SecretField>
                  {generating && canEdit && (
                    <Generator onUse={set('password')} />
                  )}
                  <div className="progeo-field">
                    <label
                      className="progeo-field-label"
                      htmlFor="vault-item-urls"
                    >
                      {t('vault_item_urls')}
                    </label>
                    <textarea
                      id="vault-item-urls"
                      className="progeo-field-input vault-textarea"
                      rows={2}
                      value={fields.urls}
                      readOnly={!canEdit}
                      spellCheck={false}
                      onChange={(event) => set('urls')(event.target.value)}
                      data-testid="vault-item-urls"
                    />
                    <span className="vault-hint">
                      {t('vault_item_urls_hint')}
                    </span>
                    {urls.filter(isWebAddress).map((url) => (
                      // Only http(s): an address is data, never something to run.
                      <a
                        key={url}
                        href={withScheme(url)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="vault-link"
                        {...repeatedTestId('vault-item-open', url)}
                      >
                        <BoxArrowUpRight size={12} /> {url}
                      </a>
                    ))}
                  </div>
                  <LabeledInput
                    label={t('vault_item_folder')}
                    value={fields.folder}
                    onChange={set('folder')}
                    readOnly={!canEdit}
                    maxLength={100}
                    testId="vault-item-folder"
                  />
                  <SecretField
                    label={t('vault_item_totp')}
                    value={fields.totp}
                    onChange={set('totp')}
                    readOnly={!canEdit}
                    maxLength={500}
                    testId="vault-item-totp"
                  />
                  <OneTimeCode secret={fields.totp} />
                  <div className="progeo-field">
                    <label
                      className="progeo-field-label"
                      htmlFor="vault-item-notes"
                    >
                      {t('vault_item_notes')}
                    </label>
                    <textarea
                      id="vault-item-notes"
                      className="progeo-field-input vault-textarea"
                      rows={3}
                      value={fields.notes}
                      readOnly={!canEdit}
                      maxLength={5000}
                      onChange={(event) => set('notes')(event.target.value)}
                      data-testid="vault-item-notes"
                    />
                  </div>
                  {canEdit && itemId === null && (
                    // Only when the item is made: afterwards no client is told.
                    <div className="vault-decoy">
                      <Form.Check
                        type="checkbox"
                        id="vault-item-decoy"
                        className="vault-check"
                        label={t('vault_item_decoy')}
                        checked={decoy}
                        onChange={(event) => setDecoy(event.target.checked)}
                        data-testid="vault-item-decoy"
                      />
                      {decoy && (
                        <span
                          className="vault-hint vault-hint--warn"
                          data-testid="vault-item-decoy-hint"
                        >
                          {t('vault_item_decoy_hint')}
                        </span>
                      )}
                    </div>
                  )}
                  {!canEdit && (
                    <span
                      className="vault-hint"
                      data-testid="vault-item-read-only"
                    >
                      {t('vault_item_read_only')}
                    </span>
                  )}
                </>
              )}
            </>
          )}
        </Modal.Body>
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
