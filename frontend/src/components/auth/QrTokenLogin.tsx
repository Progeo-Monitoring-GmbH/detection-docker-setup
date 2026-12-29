import { useEffect, useRef, useState } from 'react';
import { Spinner } from 'react-bootstrap';
import { Link, useLocation } from 'react-router';
import { useTranslation } from 'react-i18next';
import axiosConfig from '../../axiosConfig';
import { useLatestRef } from '../ui/useLatestRef';
import AuthPage, { AuthLinks } from './AuthPage';
import { useForwardLogin } from './useForwardLogin';

type LoginAnswer = { access: string; refresh: string };

/**
 * A login QR code (<page>#<token>, QrLogin and ModuleQrLogin): the token is in
 * the fragment, which the browser never sends - the reusable code stays out
 * of the server's logs. Redeemed on load at `url`, then logged in and on to
 * `requested` (the login page's ?forward=, handed on by the scanner), else to
 * `target(answer)`. Test ids: page-<testId>, <testId>-busy, <testId>-invalid.
 */
const QrTokenLogin = <T extends LoginAnswer>({
  url,
  target,
  requested,
  titleKey,
  busyKey,
  invalidKey,
  testId,
}: {
  url: string;
  target: (answer: T) => string;
  requested?: string | null;
  titleKey: string;
  busyKey: string;
  invalidKey: string;
  testId: string;
}) => {
  const { hash, search } = useLocation();
  const token = hash.replace(/^#/, '');
  const login = useForwardLogin();
  const { t } = useTranslation();
  const [problem, setProblem] = useState<'invalid' | 'throttled' | null>(token ? null : 'invalid');
  // Once per page - StrictMode runs effects twice.
  const sent = useRef(false);
  // The newest login / target for the answer.
  const latest = useLatestRef({ login, target, requested });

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
        const { data } = response;
        latest.current.login({ ...data, forward: latest.current.target(data) }, latest.current.requested);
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
          <Link to={`/login${search}`} data-testid="auth-back-to-login">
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
