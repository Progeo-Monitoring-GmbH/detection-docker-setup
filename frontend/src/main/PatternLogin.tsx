import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../hooks/CoreAuthProvider';
import axiosConfig from '../axiosConfig';
import { internalPath, isLoginPath } from '../internalPath';
import AuthPage, { AuthLinks } from '../components/auth/AuthPage';
import PatternPad from '../components/auth/PatternPad';
import { MIN_POINTS } from '../components/auth/patternLogic';
import { useLoginOptions } from './loginOptions';
import { loginRetryAfter } from './loginThrottle';

type Note = 'hint' | 'short' | 'wrong' | 'busy' | 'too_many' | 'error';

/** How long a refused pattern stays on the pad before it is cleared. */
const CLEAR_AFTER_MS = 900;

/**
 * Login by drawing a pattern (/login/pattern) - only where the installation
 * switched it on (PATTERN_LOGIN_ENABLED): the pattern alone signs its user
 * in, no e-mail address is asked. Wrong patterns make the backend refuse
 * further ones for a growing wait (429, loginThrottle.ts) - counted down here.
 */
const PatternLogin = () => {
  const auth = useAuth();
  const navigate = useNavigate();
  const { search } = useLocation();
  const [searchParams] = useSearchParams();
  const { t } = useTranslation();
  const options = useLoginOptions();
  const [points, setPoints] = useState<number[]>([]);
  const [note, setNote] = useState<Note>('hint');
  const [retryAfter, setRetryAfter] = useState(0);
  // The backend answered that it has no pattern login (404).
  const [switchedOff, setSwitchedOff] = useState(false);

  useEffect(() => {
    if (retryAfter <= 0) {
      return undefined;
    }
    const timer = window.setTimeout(() => setRetryAfter((left) => left - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [retryAfter]);

  // A refused pattern is shown briefly, then the pad is free again.
  const refused = note === 'short' || note === 'wrong';
  useEffect(() => {
    if (!refused) {
      return undefined;
    }
    const timer = window.setTimeout(() => setPoints([]), CLEAR_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [refused, points]);

  const throttled = retryAfter > 0;
  // The pad works while the options still load - with the usual minimum.
  const minPoints = options?.patternMinPoints ?? MIN_POINTS;

  const onComplete = (drawn: number[]) => {
    if (drawn.length < minPoints) {
      // Not sent: it can't be anybody's pattern (and would count as a failure).
      setNote('short');
      return;
    }
    setNote('busy');
    void axiosConfig.perform_post(
      undefined,
      '/api/auth-support/pattern-login/',
      { pattern: drawn },
      (response) => {
        auth.loginWithTokens(response.data.access, response.data.refresh);
        // Only paths inside the app - never another origin, never a login page.
        const requested = internalPath(searchParams.get('forward'));
        navigate(
          (requested && !isLoginPath(requested) ? requested : null) ??
            internalPath(response.data.forward) ??
            '/',
          { replace: true },
        );
      },
      (error) => {
        const wait = loginRetryAfter(error);
        if (wait) {
          setRetryAfter(wait);
          setPoints([]);
          setNote('hint');
        } else if (error?.response?.status === 429) {
          setPoints([]);
          setNote('too_many');
        } else if (error?.response?.status === 404) {
          setSwitchedOff(true);
        } else if (error?.response?.status === 400) {
          setNote('wrong');
        } else {
          // No answer, or the server failed: not the pattern's fault.
          setPoints([]);
          setNote('error');
        }
      },
    );
  };

  const back = (
    <AuthLinks>
      <Link to={`/login${search}`} data-testid="pattern-login-back">{t('pattern_login_with_password')}</Link>
    </AuthLinks>
  );

  if (switchedOff || (options && !options.patternLogin)) {
    return (
      <AuthPage title={t('pattern_login_title')} testId="page-pattern-login">
        <p className="auth-muted" data-testid="pattern-login-unavailable">{t('pattern_login_unavailable')}</p>
        {back}
      </AuthPage>
    );
  }

  const noteText = () => {
    if (throttled) {
      return t('login_throttled', { seconds: retryAfter });
    }
    switch (note) {
      case 'short':
        return t('pattern_too_short', { min: minPoints });
      case 'wrong':
        return t('pattern_login_failed');
      case 'too_many':
        return t('auth_too_many_requests');
      case 'error':
        return t('pattern_login_error');
      case 'busy':
        return t('pattern_login_checking');
      default:
        return t('pattern_login_hint', { min: minPoints });
    }
  };
  const alert = throttled || refused || note === 'too_many' || note === 'error';

  return (
    <AuthPage title={t('pattern_login_title')} intro={t('pattern_login_intro')} testId="page-pattern-login">
      <div className="pattern-pad-block">
        <PatternPad
          points={points}
          onChange={(next) => {
            setPoints(next);
            setNote('hint');
          }}
          onComplete={onComplete}
          disabled={throttled || note === 'busy'}
          tone={refused ? 'error' : 'idle'}
          testId="pattern-login-pad"
        />
        <p
          className={alert ? 'pattern-pad-note pattern-pad-note--error' : 'pattern-pad-note'}
          role={alert ? 'alert' : undefined}
          data-testid="pattern-login-note"
          data-note={throttled ? 'throttled' : note}
          data-retry-after={throttled ? retryAfter : undefined}
        >
          {noteText()}
        </p>
      </div>
      {back}
    </AuthPage>
  );
};

export default PatternLogin;
