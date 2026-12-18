import React from 'react';
import { useSnackbar } from 'notistack';
import { useTranslation } from 'react-i18next';

import { useAuth } from '../../hooks/CoreAuthProvider.tsx';
import axiosConfig from '../axiosConfig';
import { showRequestError, showSuccessBar } from '../components/ui/Snackbar.jsx';

export type PatternLoginStatus = {
  /** This server offers the pattern login and this account may use it. */
  available: boolean;
  set: boolean;
  min_points: number;
};

/** idle: status and buttons; draw / repeat: the pad; confirm: password and save. */
export type PatternStep = 'idle' | 'draw' | 'repeat' | 'confirm';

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

/** The backend's `code` of a failed request (empty without one). */
const errorCode = (err: unknown) =>
  String((err as { response?: { data?: { code?: string } } })?.response?.data?.code || '');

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

/** The pattern login of "Mein Konto": its status, drawing it twice, saving with the password, removing it. */
export const usePatternLogin = (needsPassword: boolean, onSetChange?: (set: boolean) => void) => {
  const auth = useAuth();
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();
  const { status, setStatus } = usePatternStatus();
  const [step, setStep] = React.useState<PatternStep>('idle');
  const [points, setPoints] = React.useState<number[]>([]);
  const [first, setFirst] = React.useState<number[]>([]);
  const [password, setPassword] = React.useState('');
  const [error, setError] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const minPoints = status?.min_points ?? 0;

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

  const drawnFirst = (drawn: number[]) => {
    if (drawn.length < minPoints) {
      setError(t('pattern_too_short', { min: minPoints }));
      setPoints([]);
      return;
    }
    setFirst(drawn);
    setPoints([]);
    setError('');
    setStep('repeat');
  };

  const drawnAgain = (drawn: number[]) => {
    if (!samePattern(first, drawn)) {
      restart(t('pattern_mismatch'));
      return;
    }
    setError('');
    setStep('confirm');
  };

  const onComplete = (drawn: number[]) => {
    if (step === 'draw') {
      drawnFirst(drawn);
    } else if (step === 'repeat') {
      drawnAgain(drawn);
    }
  };

  const saveFailed = (err: unknown) => {
    const code = errorCode(err);
    const text = ERROR_KEYS[code] ? t(ERROR_KEYS[code], { min: minPoints }) : t('pattern_save_error');
    if (code === 'wrong_password') {
      // The pattern stays - only the password is asked again.
      setPassword('');
      setError(text);
      setBusy(false);
    } else {
      restart(text);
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
      saveFailed,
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

  /** A new stroke on the pad clears the last error. */
  const draw = (next: number[]) => {
    setPoints(next);
    setError('');
  };

  return {
    status,
    minPoints,
    step,
    setStep,
    points,
    first,
    password,
    setPassword,
    error,
    busy,
    restart,
    onComplete,
    draw,
    save,
    remove,
  };
};

export type PatternLogin = ReturnType<typeof usePatternLogin>;
