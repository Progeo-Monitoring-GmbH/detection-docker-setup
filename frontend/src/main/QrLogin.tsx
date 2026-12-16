import { useEffect, useRef, useState } from 'react';
import { Spinner } from 'react-bootstrap';
import { Link, useLocation, useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../hooks/CoreAuthProvider';
import axiosConfig from '../axiosConfig';
import { internalPath } from '../internalPath';
import AuthPage, { AuthLinks } from '../components/auth/AuthPage';
import { useLatestRef } from '../components/ui/useLatestRef';

export const QR_LOGIN_URL = '/api/auth-support/qr-login/';

/**
 * The login QR code of Mein Konto and the staff export (/login/qr/#<token>,
 * backend QrLoginView): a phone's camera opens it and the user is logged in
 * at once. The token is in the fragment, which the browser never sends: the
 * reusable code stays out of the server's logs. Redeemed on load - the code
 * is scanned by a camera, no mail scanner can use it up, and it stays valid
 * until revoked anyway.
 */
const QrLogin = () => {
  const token = useLocation().hash.replace(/^#/, '');
  const auth = useAuth();
  const navigate = useNavigate();
  const { t } = useTranslation();
  const [problem, setProblem] = useState<'invalid' | 'throttled' | null>(token ? null : 'invalid');
  // Once per page - StrictMode runs effects twice.
  const sent = useRef(false);
  // The newest auth / navigate for the answer.
  const latest = useLatestRef({ auth, navigate });

  useEffect(() => {
    if (!token || sent.current) {
      return;
    }
    sent.current = true;
    void axiosConfig.perform_post(
      undefined,
      QR_LOGIN_URL,
      { token },
      (response: { data: { access: string; refresh: string; forward?: string } }) => {
        latest.current.auth.loginWithTokens(response.data.access, response.data.refresh);
        // Only paths inside the app - never another origin.
        latest.current.navigate(internalPath(response.data.forward) ?? '/', { replace: true });
      },
      (error: { response?: { status?: number } }) =>
        setProblem(error?.response?.status === 429 ? 'throttled' : 'invalid'),
    );
  }, [latest, token]);

  if (problem) {
    return (
      <AuthPage title={t('qr_login_title')} testId="page-qr-login">
        <p className="auth-muted" data-testid="qr-login-invalid">
          {t(problem === 'throttled' ? 'auth_too_many_requests' : 'qr_login_invalid')}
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
    <AuthPage title={t('qr_login_title')} testId="page-qr-login">
      <p className="auth-muted" data-testid="qr-login-busy">
        <Spinner as="span" size="sm" className="me-2" />
        {t('qr_login_busy')}
      </p>
    </AuthPage>
  );
};

export default QrLogin;
