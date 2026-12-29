import React, { useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { Eye, EyeSlash } from 'react-bootstrap-icons';
import { useAuth } from '../../../hooks/CoreAuthProvider';
import { oidcLoginHint } from '../../main/oidcForward';
import { useLoginOptions } from '../../main/loginOptions';
import { useRetryCountdown } from '../../main/loginThrottle';
import { isLoginPath } from '../../internalPath';
import AuthPage, { AuthLinks, authButtonClass } from './AuthPage';
import { useCanScanQr } from './qrScan';

/**
 * The portal's login: a card with the ProGeo logo and the sign-in form,
 * the company's address and contact below it - the portal is a ProGeo
 * product, the page is the first thing customers see of it.
 *
 * Users with 2FA get a second step: the password was right, now the code
 * from the authenticator app (or a recovery code) - email and password
 * are sent again with it (the form keeps their values meanwhile).
 *
 * Where the installation switched it on (PATTERN_LOGIN_ENABLED), a link
 * leads to the login by drawing a pattern (main/PatternLogin.tsx). On
 * phones and tablets another one scans a login QR code with the camera
 * (main/QrScanLogin.tsx).
 *
 * After too many failed attempts the backend refuses the next ones for a
 * growing wait (429, main/loginThrottle.ts): the form counts it down and
 * keeps the submit button disabled meanwhile.
 */
const LoginForm = () => {
  const [searchParams] = useSearchParams();
  // From the chat app's login link (QR code in Mein Konto).
  const { register, handleSubmit, formState, resetField } = useForm({
    defaultValues: { username: oidcLoginHint(searchParams.get('forward')) },
  });
  const [showPasswd, setShowPasswd] = useState(false);
  // null: credentials; 'otp_required'/'otp_invalid': the 2FA step.
  const [otpStep, setOtpStep] = useState(null);
  // Wrong email/password (or the login failed otherwise).
  const [failed, setFailed] = useState(false);
  // Too many failed attempts: seconds until the next may be sent.
  const [retryAfter, setRetryAfter] = useRetryCountdown();
  const auth = useAuth();
  const { t } = useTranslation();
  // Login by drawing a pattern: only where the installation offers it.
  const loginOptions = useLoginOptions();
  const { search } = useLocation();
  // Phones and tablets: scan a login QR code with the camera (/login/scan).
  const canScanQr = useCanScanQr();

  const throttled = retryAfter > 0;
  const busy = formState.isSubmitting || throttled;

  const onSubmit = async (data) => {
    setFailed(false);
    // Never back to a login page: that showed the empty form again after a
    // successful login (with 2FA it looked like the code had failed).
    const requested = searchParams.get('forward');
    const forward =
      requested && !isLoginPath(requested) ? requested : '/v1/0/overview';
    const outcome = await auth.loginAction(
      otpStep ? data : { username: data.username, password: data.password },
      forward,
    );
    if (outcome?.retryAfter) {
      // Refused unchecked - the step (credentials or code) stays.
      setRetryAfter(outcome.retryAfter);
    } else if (outcome === 'otp_required' || outcome === 'otp_invalid') {
      setOtpStep(outcome);
      resetField('otp');
    } else {
      setOtpStep(null);
      setFailed(outcome === 'failed');
    }
  };

  const throttledNotice = throttled && (
    <p
      className="auth-error"
      role="alert"
      data-testid="login-throttled"
      data-retry-after={retryAfter}
    >
      {t('login_throttled', { seconds: retryAfter })}
    </p>
  );

  const backToCredentials = () => {
    setOtpStep(null);
    resetField('otp');
  };

  if (otpStep) {
    return (
      <AuthPage
        title={t('login_otp_title')}
        intro={t('login_otp_intro')}
        testId="page-login"
      >
        <form
          onSubmit={handleSubmit(onSubmit)}
          className="auth-form"
          data-testid="login-otp-form"
        >
          <label className="auth-label">
            <span className="progeo-field-label">{t('login_otp_code')}</span>
            <input
              type="text"
              autoComplete="one-time-code"
              autoFocus
              required
              className="progeo-control auth-field"
              data-testid="login-otp"
              {...register('otp')}
            />
          </label>
          {otpStep === 'otp_invalid' && !throttled && (
            <p className="auth-error" data-testid="login-otp-error">
              {t('login_otp_invalid')}
            </p>
          )}
          {throttledNotice}
          <button
            type="submit"
            disabled={busy}
            className={authButtonClass(busy)}
            data-testid="login-otp-submit"
          >
            {t('login_otp_submit')}
          </button>
        </form>

        <AuthLinks>
          <button
            type="button"
            onClick={backToCredentials}
            className="btn btn-link p-0 auth-link-button"
            data-testid="login-otp-back"
          >
            {t('login_otp_back')}
          </button>
        </AuthLinks>
      </AuthPage>
    );
  }

  return (
    <AuthPage
      title={t('login_title')}
      intro={t('login_intro')}
      testId="page-login"
    >
      <form
        onSubmit={handleSubmit(onSubmit)}
        className="auth-form"
        data-testid="login-form"
      >
        <label className="auth-label">
          {/* Login with the email address only (backend CaseInsensitiveEmailBackend). */}
          <span className="progeo-field-label">{t('login_email')}</span>
          <input
            type="email"
            autoComplete="username"
            autoFocus
            required
            className="progeo-control auth-field"
            data-testid="login-username"
            {...register('username')}
          />
        </label>

        <label className="auth-label">
          <span className="progeo-field-label">{t('login_password')}</span>
          <span className="auth-password-wrap">
            <input
              type={showPasswd ? 'text' : 'password'}
              autoComplete="current-password"
              required
              className="progeo-control auth-field auth-field--password"
              data-testid="login-password"
              {...register('password')}
            />
            <button
              type="button"
              onClick={() => setShowPasswd((shown) => !shown)}
              aria-label={
                showPasswd ? t('login_hide_password') : t('login_show_password')
              }
              title={
                showPasswd ? t('login_hide_password') : t('login_show_password')
              }
              className="auth-password-toggle"
              data-testid="login-password-toggle"
            >
              {showPasswd ? <EyeSlash /> : <Eye />}
            </button>
          </span>
        </label>

        {failed && !throttled && (
          <p className="auth-error" role="alert" data-testid="login-error">
            {t('login_failed')}
          </p>
        )}
        {throttledNotice}

        <button
          type="submit"
          disabled={busy}
          className={authButtonClass(busy)}
          data-testid="login-submit"
        >
          {t('login_submit')}
        </button>
      </form>

      <AuthLinks>
        {canScanQr && (
          <Link to={`/login/scan${search}`} data-testid="login-qr-scan-link">
            {t('login_qr_scan')}
          </Link>
        )}
        {loginOptions?.patternLogin && (
          <Link to={`/login/pattern${search}`} data-testid="login-pattern-link">
            {t('login_pattern')}
          </Link>
        )}
        <Link to="/forgot-password" data-testid="login-forgot-password-link">
          {t('login_forgot_password')}
        </Link>
        <Link to={`/login/link${search}`} data-testid="login-magic-link-link">
          {t('login_magic_link')}
        </Link>
        <Link to="/access/request" data-testid="login-request-access-link">
          {t('login_request_access')}
        </Link>
      </AuthLinks>
    </AuthPage>
  );
};
export default LoginForm;
