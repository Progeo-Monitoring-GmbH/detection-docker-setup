import { type ReactNode, useCallback, useId, useState } from 'react';
import { Alert, ProgressBar } from 'react-bootstrap';
import { Eye, EyeSlash } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import { childTestId } from '../../testIds';
import { strengthOf } from './passwords';
import { groupedFingerprint, messageOf } from './vaultMessages';

/** The small pieces the pages of the password manager share. */

type SecretFieldProps = {
  label: string;
  value: string;
  onChange?: (value: string) => void;
  readOnly?: boolean;
  autoFocus?: boolean;
  /** "off" for everything of the vault: the browser's own password store is not to keep it. */
  autoComplete?: string;
  maxLength?: number;
  testId: string;
  /** Buttons after the field (copy, generate). */
  children?: ReactNode;
};

/** A password field that shows its content only when asked. */
export const SecretField = ({
  label,
  value,
  onChange,
  readOnly = false,
  autoFocus = false,
  autoComplete = 'off',
  maxLength,
  testId,
  children,
}: SecretFieldProps) => {
  const { t } = useTranslation();
  const id = useId();
  const [shown, setShown] = useState(false);
  return (
    <div className="progeo-field">
      <label className="progeo-field-label" htmlFor={id}>
        {label}
      </label>
      <div className="vault-secret">
        <input
          id={id}
          className="progeo-field-input"
          type={shown ? 'text' : 'password'}
          value={value}
          readOnly={readOnly}
          autoFocus={autoFocus}
          autoComplete={autoComplete}
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          maxLength={maxLength}
          onChange={(event) => onChange?.(event.target.value)}
          data-testid={testId}
        />
        <button
          type="button"
          className="progeo-icon-button"
          title={shown ? t('vault_hide') : t('vault_show')}
          aria-label={shown ? t('vault_hide') : t('vault_show')}
          aria-pressed={shown}
          onClick={() => setShown((value) => !value)}
          data-testid={childTestId(testId, 'reveal')}
        >
          {shown ? <EyeSlash size={16} /> : <Eye size={16} />}
        </button>
        {children}
      </div>
    </div>
  );
};

/** How much a master password holds - a rough hint, the form decides by masterPasswordProblem. */
export const StrengthMeter = ({ password }: { password: string }) => {
  const { t } = useTranslation();
  if (!password) {
    return null;
  }
  const { level } = strengthOf(password);
  return (
    <div
      className={`vault-strength vault-strength--${level}`}
      data-testid="vault-strength"
      data-level={level}
    >
      <div className="vault-strength-bars" aria-hidden>
        {[0, 1, 2, 3].map((step) => (
          <span key={step} className={step <= level ? 'is-on' : undefined} />
        ))}
      </div>
      <span>{t(`vault_strength_${level}`)}</span>
    </div>
  );
};

/** The key derivation runs (a second or more, on purpose). */
export const DerivationProgress = ({
  progress,
}: {
  progress: number | null;
}) => {
  const { t } = useTranslation();
  if (progress === null) {
    return null;
  }
  return (
    <div className="vault-progress" data-testid="vault-deriving">
      <ProgressBar now={Math.round(progress * 100)} />
      <span>{t('vault_deriving')}</span>
    </div>
  );
};

export const ErrorNote = ({
  error,
  testId = 'vault-error',
}: {
  error: unknown;
  testId?: string;
}) => {
  const { t } = useTranslation();
  if (!error) {
    return null;
  }
  return (
    <Alert variant="danger" className="vault-note" data-testid={testId}>
      {messageOf(t, error)}
    </Alert>
  );
};

export const Fingerprint = ({
  value,
  testId,
}: {
  value: string | null | undefined;
  testId?: string;
}) => (
  <code className="vault-fingerprint" data-testid={testId}>
    {groupedFingerprint(value) || '–'}
  </code>
);

/**
 * A key derivation started from a form: its progress, whether it runs, and
 * what it failed with.
 */
export const useDerivation = () => {
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<unknown>(null);
  const run = useCallback(
    async (
      work: (onProgress: (progress: number) => void) => Promise<unknown>,
    ): Promise<boolean> => {
      setError(null);
      setProgress(0);
      try {
        await work(setProgress);
        return true;
      } catch (failure) {
        setError(failure);
        return false;
      } finally {
        setProgress(null);
      }
    },
    [],
  );
  return { progress, busy: progress !== null, error, setError, run };
};
