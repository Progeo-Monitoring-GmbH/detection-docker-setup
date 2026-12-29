import { useEffect, useRef, useState } from 'react';
import { Spinner } from 'react-bootstrap';
import { Link, useLocation, useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import AuthPage, { AuthLinks } from '../components/auth/AuthPage';
import { createQrDecoder, qrLoginPath } from '../components/auth/qrScan';
import { useLatestRef } from '../components/ui/useLatestRef';

type Phase = 'starting' | 'scanning' | 'denied' | 'unavailable';

/** Pause between two frames read - enough for a steady hand, light on the battery. */
const SCAN_INTERVAL_MS = 250;

/**
 * Login by scanning a QR code with the phone's camera (/login/scan, linked
 * on the login page of touch devices): the rear camera reads frames until a
 * login code turns up - the personal one of Mein Konto (/login/qr/#<token>)
 * or a measuring module's (/manusensor/qr/#<token>) - then goes on to that
 * page, which redeems the token; the login page's ?forward= comes along.
 * Other codes are ignored with a note.
 */
const QrScanLogin = () => {
  const navigate = useNavigate();
  const { search } = useLocation();
  const { t } = useTranslation();
  const videoRef = useRef<HTMLVideoElement>(null);
  const [phase, setPhase] = useState<Phase>('starting');
  // The last code read was no login code.
  const [foreign, setForeign] = useState(false);
  const latest = useLatestRef({ navigate, search });

  useEffect(() => {
    // Per run - StrictMode starts, stops and starts again.
    let stopped = false;
    let stream: MediaStream | null = null;
    let timer: number | undefined;

    const stop = () => {
      stopped = true;
      window.clearTimeout(timer);
      stream?.getTracks().forEach((track) => track.stop());
    };

    const start = async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setPhase('unavailable');
        return;
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' } },
          audio: false,
        });
      } catch (error) {
        if (!stopped) {
          setPhase((error as { name?: string })?.name === 'NotAllowedError' ? 'denied' : 'unavailable');
        }
        return;
      }
      const video = videoRef.current;
      if (stopped || !video) {
        stop();
        return;
      }
      video.srcObject = stream;
      await video.play().catch(() => undefined);
      const decode = await createQrDecoder();
      if (stopped) {
        return;
      }
      setPhase('scanning');

      const scan = async () => {
        const text = await decode(video).catch(() => null);
        if (stopped) {
          return;
        }
        if (text) {
          const path = qrLoginPath(text);
          if (path) {
            stop();
            const [pathname, token] = path.split('#');
            latest.current.navigate({ pathname, search: latest.current.search, hash: `#${token}` }, { replace: true });
            return;
          }
          setForeign(true);
        }
        timer = window.setTimeout(() => void scan(), SCAN_INTERVAL_MS);
      };
      void scan();
    };

    void start();
    return stop;
  }, [latest]);

  const failed = phase === 'denied' || phase === 'unavailable';

  return (
    <AuthPage title={t('qr_scan_title')} intro={t('qr_scan_intro')} testId="page-qr-scan">
      {failed ? (
        <p className="auth-error" role="alert" data-testid={`qr-scan-${phase}`}>
          {t(phase === 'denied' ? 'qr_scan_denied' : 'qr_scan_unavailable')}
        </p>
      ) : (
        <div className="auth-qr-scan" data-testid="qr-scan-camera">
          {/* muted + playsInline: iPhones only play a video inline like that. */}
          <video ref={videoRef} className="auth-qr-scan-video" muted playsInline />
          <span className="auth-qr-scan-frame" aria-hidden="true" />
          {phase === 'starting' && (
            <span className="auth-qr-scan-starting" data-testid="qr-scan-starting">
              <Spinner as="span" size="sm" className="me-2" />
              {t('qr_scan_starting')}
            </span>
          )}
        </div>
      )}
      {foreign && !failed && (
        <p className="auth-muted auth-qr-scan-note" data-testid="qr-scan-foreign">
          {t('qr_scan_foreign')}
        </p>
      )}
      <AuthLinks>
        <Link to={`/login${search}`} data-testid="auth-back-to-login">
          {t('auth_back_to_login')}
        </Link>
      </AuthLinks>
    </AuthPage>
  );
};

export default QrScanLogin;
