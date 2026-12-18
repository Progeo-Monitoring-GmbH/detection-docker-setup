import { useEffect, useRef, useState } from 'react';
import { Spinner } from 'react-bootstrap';
import { Link, useLocation, useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../../hooks/CoreAuthProvider';
import axiosConfig from '../../axiosConfig';
import { useLatestRef } from '../ui/useLatestRef';
import AuthPage, { AuthLinks } from './AuthPage';

type LoginAnswer = { access: string; refresh: string };

/**
 * A login QR code (<page>#<token>, QrLogin and ModuleQrLogin): the token is in
 * the fragment, which the browser never sends - the reusable code stays out
 * of the server's logs. Redeemed on load at `url`, then logged in and on to
 * `target(answer)`. Test ids: page-<testId>, <testId>-busy, <testId>-invalid.
 */
const QrTokenLogin = <T extends LoginAnswer>({
  url,
  target,
  titleKey,
  busyKey,
  invalidKey,
  testId,
}: {
  url: string;
  target: (answer: T) => string;
  titleKey: string;
  busyKey: string;
  invalidKey: string;
  testId: string;
}) => {
  const token = useLocation().hash.replace(/^#/, '');
  const auth = useAuth();
  const navigate = useNavigate();
  const { t } = useTranslation();
  const [problem, setProblem] = useState<'invalid' | 'throttled' | null>(token ? null : 'invalid');
  // Once per page - StrictMode runs effects twice.
  const sent = useRef(false);
  // The newest auth / navigate / target for the answer.
  const latest = useLatestRef({ auth, navigate, target });

  useEffect(() => {
    if (!token || sent.current) {
      return;
    }
    sent.current = true;
    void axiosConfig.perform_post(
      undefined,
      url,
      { token },
      (response: { data: T }) => {
        latest.current.auth.loginWithTokens(response.data.access, response.data.refresh);
        latest.current.navigate(latest.current.target(response.data), { replace: true });
      },
      (error: { response?: { status?: number } }) =>
        setProblem(error?.response?.status === 429 ? 'throttled' : 'invalid'),
    );
  }, [latest, token, url]);

  if (problem) {
    return (
      <AuthPage title={t(titleKey)} testId={`page-${testId}`}>
        <p className="auth-muted" data-testid={`${testId}-invalid`}>
          {t(problem === 'throttled' ? 'auth_too_many_requests' : invalidKey)}
        </p>
        <AuthLinks>
          <Link to="/login" data-testid="auth-back-to-login">
            {t('auth_back_to_login')}
          </Link>
        </AuthLinks>
      </AuthPage>
    );
  }

  return (
    <AuthPage title={t(titleKey)} testId={`page-${testId}`}>
      <p className="auth-muted" data-testid={`${testId}-busy`}>
        <Spinner as="span" size="sm" className="me-2" />
        {t(busyKey)}
      </p>
    </AuthPage>
  );
};

export default QrTokenLogin;
