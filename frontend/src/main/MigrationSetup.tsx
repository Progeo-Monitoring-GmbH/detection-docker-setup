import { Link, useParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import AuthPage from '../components/auth/AuthPage';
import {
  NewPasswordForm,
  OtpField,
  TokenStatePage,
  usePasswordSetupLogin,
} from '../components/auth/TokenPasswordPage';

/**
 * Target of the migration info mail (/account/setup/<token>, backend
 * helper/migration_invites.py): users of the old platform choose their
 * password on the new one and are signed in right away. Loading the page
 * only checks the token (mail scanners open every link); the button sets
 * the password. Users with 2FA enter their code as a second step.
 */
const MigrationSetup = () => {
  const { token } = useParams();
  const { t } = useTranslation();
  const { state, identity, firstName, fieldProps, otpStep, otp, setOtp, onSubmit } =
    usePasswordSetupLogin(
      token,
      '/api/auth-support/migration/check/',
      '/api/auth-support/migration/confirm/',
      'migration_setup_error',
    );

  if (state !== 'ready') {
    return (
      <TokenStatePage
        state={state}
        title={t('migration_setup_title')}
        pageTestId="page-migration-setup"
        testId="migration-setup"
        invalidMessage={t('migration_setup_invalid')}
      >
        <Link to="/login/link" data-testid="migration-setup-request-link">
          {t('login_magic_link')}
        </Link>
        <Link to="/login" data-testid="auth-back-to-login">
          {t('auth_back_to_login')}
        </Link>
      </TokenStatePage>
    );
  }

  return (
    <AuthPage
      title={t('migration_setup_title')}
      intro={t('migration_setup_intro', { name: firstName || identity })}
      testId="page-migration-setup"
    >
      <NewPasswordForm
        testId="migration-setup"
        identityLabel={t('login_email')}
        identityKind="username"
        identity={identity}
        passwordLabel={t('migration_setup_password')}
        {...fieldProps}
        submitLabel={t('migration_setup_submit')}
        onSubmit={onSubmit}
      >
        {otpStep && <OtpField value={otp} onChange={setOtp} testId="migration-setup-otp" />}
      </NewPasswordForm>
    </AuthPage>
  );
};

export default MigrationSetup;
