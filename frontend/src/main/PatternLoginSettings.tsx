import React from 'react';
import { Spinner } from 'react-bootstrap';
import { useSnackbar } from 'notistack';
import { useTranslation } from 'react-i18next';

import { useAuth } from '../../hooks/CoreAuthProvider.tsx';
import axiosConfig from '../axiosConfig';
import { showRequestError, showSuccessBar } from '../components/ui/Snackbar.jsx';
import PatternPad from '../components/auth/PatternPad';
import LabeledInput from '../components/ui/kit/LabeledInput';
import PillButton from '../components/ui/kit/PillButton';
import './TwoFactorSettings.css';

export type PatternLoginStatus = {
  /** This server offers the pattern login and this account may use it. */
  available: boolean;
  set: boolean;
  min_points: number;
};

/** idle: status and buttons; draw / repeat: the pad; confirm: password and save. */
type Step = 'idle' | 'draw' | 'repeat' | 'confirm';

/** The backend's `code` of a refused pattern -> i18n key. */
const ERROR_KEYS: Record<string, string> = {
  wrong_password: 'tfa_password_wrong',
  pattern_taken: 'pattern_taken',
  invalid_pattern: 'pattern_too_short',
  too_many_changes: 'pattern_too_many_changes',
  try_later: 'pattern_try_later',
  pattern_unavailable: 'pattern_unavailable',
};

const samePattern = (a: number[], b: number[]) =>
  a.length === b.length && a.every((point, index) => point === b[index]);

/** The user's pattern state (GET /v1/user/pattern/). */
const usePatternStatus = () => {
  const auth = useAuth();
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();
  const [status, setStatus] = React.useState<PatternLoginStatus | null>(null);

  React.useEffect(() => {
    void axiosConfig.perform_get(
      auth,
      '/v1/user/pattern/',
      (response) => setStatus(response.data as PatternLoginStatus),
      (err) => showRequestError(enqueueSnackbar, t('pattern_load_error'), err),
    );
    // Once per opening - not on every new auth object.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return { status, setStatus };
};

/**
 * "Anmeldung per Muster" in "Mein Konto": draw a pattern twice, confirm with
 * the password, or remove it. Only where the installation offers the pattern
 * login (PATTERN_LOGIN_ENABLED) - it is meant for displays on site, not as a
 * replacement of the password. A pattern exists once: the backend refuses
 * one that is somebody's already.
 */
const PatternLoginSettings = ({
  needsPassword,
  onSetChange,
}: {
  /** The user has a password: it is asked before a pattern is stored. */
  needsPassword: boolean;
  onSetChange?: (set: boolean) => void;
}) => {
  const auth = useAuth();
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();
  const { status, setStatus } = usePatternStatus();
  const [step, setStep] = React.useState<Step>('idle');
  const [points, setPoints] = React.useState<number[]>([]);
  const [first, setFirst] = React.useState<number[]>([]);
  const [password, setPassword] = React.useState('');
  const [error, setError] = React.useState('');
  const [busy, setBusy] = React.useState(false);

  if (!status) {
    return (
      <div className="d-flex align-items-center gap-2 text-muted" data-testid="pattern-settings-loading">
        <Spinner animation="border" size="sm" /> {t('profile_loading')}
      </div>
    );
  }

  const minPoints = status.min_points;

  const restart = (message = '') => {
    setStep(message ? 'draw' : 'idle');
    setPoints([]);
    setFirst([]);
    setPassword('');
    setError(message);
    setBusy(false);
  };

  const applied = (next: PatternLoginStatus, message: string) => {
    setStatus(next);
    onSetChange?.(next.set);
    showSuccessBar(enqueueSnackbar, message);
    restart();
  };

  const onComplete = (drawn: number[]) => {
    if (step === 'draw') {
      if (drawn.length < minPoints) {
        setError(t('pattern_too_short', { min: minPoints }));
        setPoints([]);
        return;
      }
      setFirst(drawn);
      setPoints([]);
      setError('');
      setStep('repeat');
    } else if (step === 'repeat') {
      if (!samePattern(first, drawn)) {
        restart(t('pattern_mismatch'));
        return;
      }
      setError('');
      setStep('confirm');
    }
  };

  const save = () => {
    setBusy(true);
    setError('');
    void axiosConfig.perform_post(
      auth,
      '/v1/user/pattern/set/',
      needsPassword ? { password, pattern: first } : { pattern: first },
      (response) => applied(response.data as PatternLoginStatus, t('pattern_saved')),
      (err) => {
        const code = String(err?.response?.data?.code || '');
        const text = ERROR_KEYS[code] ? t(ERROR_KEYS[code], { min: minPoints }) : t('pattern_save_error');
        if (code === 'wrong_password') {
          // The pattern stays - only the password is asked again.
          setPassword('');
          setError(text);
          setBusy(false);
        } else {
          restart(text);
        }
      },
    );
  };

  const remove = () => {
    setBusy(true);
    void axiosConfig.perform_post(
      auth,
      '/v1/user/pattern/delete/',
      {},
      (response) => applied(response.data as PatternLoginStatus, t('pattern_removed')),
      (err) => {
        showRequestError(enqueueSnackbar, t('pattern_save_error'), err);
        setBusy(false);
      },
    );
  };

  const drawing = step === 'draw' || step === 'repeat';

  return (
    <div className="tfa-settings" data-testid="pattern-settings">
      <div className="tfa-status-row">
        <span className={status.set ? 'tfa-status tfa-status--on' : 'tfa-status'} data-testid="pattern-settings-status">
          {status.set ? t('pattern_status_on') : t('pattern_status_off')}
        </span>
      </div>
      <p className="tfa-hint">{t('pattern_intro', { min: minPoints })}</p>
      {!status.available && (
        <p className="tfa-hint tfa-hint--alert" data-testid="pattern-settings-unavailable">{t('pattern_unavailable')}</p>
      )}

      {step === 'idle' && (
        <div className="tfa-options">
          {status.available && (
            <PillButton
              label={status.set ? t('pattern_change') : t('pattern_set')}
              onClick={() => setStep('draw')}
              disabled={busy}
              testId="pattern-settings-start"
            />
          )}
          {status.set && (
            <PillButton label={t('pattern_remove')} onClick={remove} disabled={busy} testId="pattern-settings-remove" />
          )}
        </div>
      )}

      {step !== 'idle' && (
        <div className="tfa-panel" data-testid="pattern-settings-panel" data-step={step}>
          <div className="tfa-title">
            {step === 'draw' && t('pattern_step_draw', { min: minPoints })}
            {step === 'repeat' && t('pattern_step_repeat')}
            {step === 'confirm' && t('pattern_step_confirm')}
          </div>
          <PatternPad
            points={step === 'confirm' ? first : points}
            onChange={(next) => {
              setPoints(next);
              setError('');
            }}
            onComplete={onComplete}
            disabled={!drawing}
            tone={step === 'confirm' ? 'ok' : 'idle'}
            testId="pattern-settings-pad"
          />
          {step === 'confirm' && needsPassword && (
            <LabeledInput
              label={t('profile_current_password')}
              value={password}
              onChange={setPassword}
              type="password"
              autoComplete="current-password"
              testId="pattern-settings-password"
            />
          )}
          {error && <p className="tfa-error" data-testid="pattern-settings-error">{error}</p>}
          <div className="tfa-buttons">
            {step === 'confirm' && (
              <PillButton
                label={t('pattern_save')}
                variant="accent"
                onClick={save}
                disabled={busy || (needsPassword && !password)}
                testId="pattern-settings-save"
              />
            )}
            <PillButton label={t('tfa_cancel')} onClick={() => restart()} disabled={busy} testId="pattern-settings-cancel" />
          </div>
        </div>
      )}
      {step === 'idle' && error && <p className="tfa-error" data-testid="pattern-settings-error">{error}</p>}
    </div>
  );
};

export default PatternLoginSettings;
