import { useEffect, useRef, useState } from 'react';
import { Spinner } from 'react-bootstrap';
import { Link, useLocation, useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../../hooks/CoreAuthProvider';
import axiosConfig from '../../axiosConfig';
import AuthPage, { AuthLinks } from '../../components/auth/AuthPage';
import { useLatestRef } from '../../components/ui/useLatestRef';
import { MODULE_LOGIN_URL, type ModuleLoginAnswer, modulePagePath } from './moduleAccess';

/**
 * The QR code on a measuring module (/manusensor/qr/#<token>, backend
 * ModuleLoginView): logs its account in and goes on to /manusensor/ with the
 * module, reserved for them - the page connects to exactly that module.
 * The token is in the fragment, which the browser never sends: the reusable
 * code stays out of the server's logs. Redeemed on load: the code is a
 * sticker scanned by the phone's camera - no mail scanner can use it up.
 */
const ModuleQrLogin = () => {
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
      MODULE_LOGIN_URL,
      { token },
      (response: { data: ModuleLoginAnswer }) => {
        latest.current.auth.loginWithTokens(response.data.access, response.data.refresh);
        latest.current.navigate(modulePagePath(response.data.modul), { replace: true });
      },
      (error: { response?: { status?: number } }) =>
        setProblem(error?.response?.status === 429 ? 'throttled' : 'invalid'),
    );
  }, [latest, token]);

  if (problem) {
    return (
      <AuthPage title={t('ms_qr_title')} testId="page-module-qr-login">
        <p className="auth-muted" data-testid="module-qr-login-invalid">
          {t(problem === 'throttled' ? 'auth_too_many_requests' : 'ms_qr_invalid')}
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
    <AuthPage title={t('ms_qr_title')} testId="page-module-qr-login">
      <p className="auth-muted" data-testid="module-qr-login-busy">
        <Spinner size="sm" className="me-2" />
        {t('ms_qr_busy')}
      </p>
    </AuthPage>
  );
};

export default ModuleQrLogin;
