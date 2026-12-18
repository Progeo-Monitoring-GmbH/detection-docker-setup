import QrTokenLogin from '../../components/auth/QrTokenLogin';
import { MODULE_LOGIN_URL, type ModuleLoginAnswer, modulePagePath } from './moduleAccess';

const moduleTarget = (answer: ModuleLoginAnswer) => modulePagePath(answer.modul);

/**
 * The QR code on a measuring module (/manusensor/qr/#<token>, backend
 * ModuleLoginView): logs its account in and goes on to /manusensor/ with the
 * module, reserved for them - the page connects to exactly that module.
 * Redeemed on load: the code is a sticker scanned by the phone's camera - no
 * mail scanner can use it up.
 */
const ModuleQrLogin = () => (
  <QrTokenLogin
    url={MODULE_LOGIN_URL}
    target={moduleTarget}
    titleKey="ms_qr_title"
    busyKey="ms_qr_busy"
    invalidKey="ms_qr_invalid"
    testId="module-qr-login"
  />
);

export default ModuleQrLogin;
