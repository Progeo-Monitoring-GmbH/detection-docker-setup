import { useEffect, useState } from 'react';
import { Button, Form } from 'react-bootstrap';
import { BoxArrowUpRight, Clipboard, Dice5 } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import LabeledInput from '../../components/ui/kit/LabeledInput';
import { repeatedTestId } from '../../testIds';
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
import { useCopy } from './useCopy';
import type { VaultItemState } from './useVaultItem';
import { SecretField } from './VaultParts';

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

/** A new random password from the chosen length and character sets. */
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

/** Copies a field's value - off while it is empty. */
const CopyButton = ({ value, secret, testId }: { value: string; secret: boolean; testId: string }) => {
  const { t } = useTranslation();
  const copy = useCopy();
  return (
    <button
      type="button"
      className="progeo-icon-button"
      title={t('vault_copy')}
      aria-label={t('vault_copy')}
      disabled={!value}
      onClick={() => void copy(value, secret)}
      data-testid={testId}
    >
      <Clipboard size={15} />
    </button>
  );
};

/** The password: hidden, copied, or (editors) made by the generator. */
const PasswordField = ({ state }: { state: VaultItemState }) => {
  const { t } = useTranslation();
  const { fields, set, canEdit, generating, setGenerating } = state;
  return (
    <>
      <SecretField
        label={t('vault_item_password')}
        value={fields.password}
        onChange={set('password')}
        readOnly={!canEdit}
        autoComplete="new-password"
        maxLength={1000}
        testId="vault-item-password"
      >
        <CopyButton value={fields.password} secret testId="vault-item-copy-password" />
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
    </>
  );
};

/** The item's addresses, one per line - the web ones as links. */
const UrlsField = ({ state }: { state: VaultItemState }) => {
  const { t } = useTranslation();
  const { fields, set, canEdit, urls } = state;
  return (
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
  );
};

/** A new item as a decoy - only when it is made: afterwards no client is told. */
const DecoyOption = ({ state }: { state: VaultItemState }) => {
  const { t } = useTranslation();
  const { decoy, setDecoy } = state;
  return (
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
  );
};

/** The readable item's fields: name, login, addresses, folder, one-time code and notes. */
const VaultItemFields = ({ state, isNew }: { state: VaultItemState; isNew: boolean }) => {
  const { t } = useTranslation();
  const { fields, set, canEdit } = state;
  return (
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
        <CopyButton value={fields.username} secret={false} testId="vault-item-copy-username" />
      </div>
      <PasswordField state={state} />
      <UrlsField state={state} />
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
      {canEdit && isNew && <DecoyOption state={state} />}
      {!canEdit && (
        <span
          className="vault-hint"
          data-testid="vault-item-read-only"
        >
          {t('vault_item_read_only')}
        </span>
      )}
    </>
  );
};

export default VaultItemFields;
