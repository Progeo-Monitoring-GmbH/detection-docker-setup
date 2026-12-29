import { useSearchParams } from 'react-router';
import { internalPath } from '../internalPath';
import QrTokenLogin from '../components/auth/QrTokenLogin';

const QR_LOGIN_URL = '/api/auth-support/qr-login/';

// Only paths inside the app - never another origin.
const forwardOf = (answer: { access: string; refresh: string; forward?: string }) =>
  internalPath(answer.forward) ?? '/';

/**
 * The login QR code of Mein Konto and the staff export (/login/qr/#<token>,
 * backend QrLoginView): a phone's camera opens it and the user is logged in
 * at once. Redeemed on load - the code is scanned by a camera, no mail
 * scanner can use it up, and it stays valid until revoked anyway. Scanned
 * from the login page (QrScanLogin), its ?forward= comes along.
 */
const QrLogin = () => {
  const [searchParams] = useSearchParams();
  return (
    <QrTokenLogin
      url={QR_LOGIN_URL}
      target={forwardOf}
      requested={searchParams.get('forward')}
      titleKey="qr_login_title"
      busyKey="qr_login_busy"
      invalidKey="qr_login_invalid"
      testId="qr-login"
    />
  );
};

export default QrLogin;
