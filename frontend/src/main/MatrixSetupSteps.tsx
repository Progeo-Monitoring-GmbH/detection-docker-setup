import { useState } from 'react';
import { Apple, CheckCircleFill, Clipboard, ExclamationTriangleFill, GooglePlay, Phone } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';

import PillButton from '../components/ui/kit/PillButton';
import { repeatedTestId } from '../testIds';
import type { MatrixAccount, QrLogin, SetupStep } from './useMatrixSetup';

/** The low-poly clip of each step (scripts/tutorial/render_matrix_tutorial.py). */
const CLIPS: Record<SetupStep, string> = {
  1: '/assets/tutorial/matrix-step-1-install',
  2: '/assets/tutorial/matrix-step-2-scan',
  3: '/assets/tutorial/matrix-step-3-test',
};

export const Clip = ({ step }: { step: SetupStep }) => (
  <video
    key={step}
    className="matrix-setup-clip"
    autoPlay
    loop
    muted
    playsInline
    poster={`${CLIPS[step]}.png`}
    aria-hidden="true"
    data-testid="matrix-setup-clip"
  >
    <source src={`${CLIPS[step]}.webm`} type="video/webm" />
    <source src={`${CLIPS[step]}.mp4`} type="video/mp4" />
  </video>
);

/** The numbered stepper; done steps show a check mark. */
export const StepNav = ({ step, onStep }: { step: SetupStep; onStep: (step: SetupStep) => void }) => {
  const { t } = useTranslation();
  const steps: Array<{ id: SetupStep; label: string }> = [
    { id: 1, label: t('matrix_setup_step_install') },
    { id: 2, label: t('matrix_setup_step_scan') },
    { id: 3, label: t('matrix_setup_step_test') },
  ];
  return (
    <ol className="matrix-setup-steps" data-testid="matrix-setup-steps">
      {steps.map(({ id, label }) => (
        <li key={id} className={id === step ? 'is-active' : id < step ? 'is-done' : undefined}>
          <button type="button" onClick={() => onStep(id)} {...repeatedTestId('matrix-setup-step', id)}>
            <span className="matrix-setup-step-number">{id < step ? <CheckCircleFill size={14} /> : id}</span>
            {label}
          </button>
        </li>
      ))}
    </ol>
  );
};

/**
 * The user's real chat address and server - Element X opened by hand offers
 * matrix.org and "Create account" first; an account made there is not ours
 * and never gets a message.
 */
export const MatrixAddress = ({ userId, homeserver }: { userId: string; homeserver: string }) => {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void navigator.clipboard?.writeText(userId).then(() => setCopied(true));
  };
  return (
    <div className="matrix-setup-address" data-testid="matrix-setup-address">
      <span className="matrix-setup-address-label">{t('matrix_setup_address_label')}</span>
      <span className="matrix-setup-address-row">
        <code data-testid="matrix-setup-address-id">{userId}</code>
        <button type="button" className="matrix-setup-address-copy" onClick={copy} data-testid="matrix-setup-address-copy">
          <Clipboard size={12} /> {copied ? t('matrix_setup_copied') : t('matrix_setup_copy')}
        </button>
      </span>
      <span className="matrix-setup-muted">{t('matrix_setup_address_server', { server: homeserver })}</span>
    </div>
  );
};

/** Before the app is opened: no account of its own in the app, not matrix.org. */
const NoSignupWarning = ({ homeserver }: { homeserver: string }) => {
  const { t } = useTranslation();
  return (
    <p className="matrix-setup-warning" data-testid="matrix-setup-no-signup">
      <ExclamationTriangleFill size={14} /> {t('matrix_setup_no_signup', { server: homeserver })}
    </p>
  );
};

/** Step 1: store links and the download QR code of Element X. */
export const InstallStep = ({ account, onNext }: { account: MatrixAccount; onNext: () => void }) => {
  const { t } = useTranslation();
  const stores = account.download?.stores;
  return (
    <>
      <h3 className="matrix-setup-heading">{t('matrix_setup_install_title')}</h3>
      <p>{t('matrix_setup_install_text')}</p>
      <NoSignupWarning homeserver={account.homeserver} />
      <div className="matrix-setup-stores">
        {stores?.ios && (
          <a href={stores.ios} target="_blank" rel="noreferrer" className="matrix-setup-store" data-testid="matrix-setup-store-ios">
            <Apple size={18} /> App Store
          </a>
        )}
        {stores?.android && (
          <a href={stores.android} target="_blank" rel="noreferrer" className="matrix-setup-store" data-testid="matrix-setup-store-android">
            <GooglePlay size={16} /> Google Play
          </a>
        )}
      </div>
      {account.download && (
        <div className="matrix-setup-qr-row">
          <img src={account.download.qr} alt={t('matrix_setup_download_qr_alt')} width={112} height={112} className="matrix-setup-qr" data-testid="matrix-setup-download-qr" />
          <span className="matrix-setup-muted">{t('matrix_setup_download_qr_hint')}</span>
        </div>
      )}
      <div className="matrix-setup-actions">
        <PillButton label={t('matrix_setup_installed')} variant="accent" onClick={onNext} testId="matrix-setup-next-1" />
      </div>
    </>
  );
};

/** Step 2: the one-time login code (or a button for a new one once it expired) and the login state. */
export const ScanStep = ({
  qr,
  expired,
  remaining,
  connected,
  userId,
  homeserver,
  onNewCode,
}: {
  qr: QrLogin | null;
  expired: boolean;
  remaining: number;
  connected: boolean;
  /** The chat address the login gives - to check in the app. */
  userId: string;
  homeserver: string;
  onNewCode: () => void;
}) => {
  const { t } = useTranslation();
  const valid = qr && !expired;
  return (
    <>
      <h3 className="matrix-setup-heading">{t('matrix_setup_scan_title')}</h3>
      <p>{t('matrix_setup_scan_text')}</p>
      <MatrixAddress userId={userId} homeserver={homeserver} />
      <div className="matrix-setup-qr-row">
        {valid ? (
          <img src={qr.qr} alt={t('matrix_setup_login_qr_alt')} width={168} height={168} className="matrix-setup-qr" data-testid="matrix-setup-login-qr" />
        ) : (
          <div className="matrix-setup-qr matrix-setup-qr--empty" data-testid="matrix-setup-login-qr-empty">
            {expired && <PillButton label={t('matrix_setup_new_code')} onClick={onNewCode} testId="matrix-setup-new-code" />}
          </div>
        )}
        <div className="matrix-setup-qr-side">
          {valid && (
            <span className="matrix-setup-muted" data-testid="matrix-setup-countdown">
              {t('matrix_setup_valid_for', { minutes: Math.floor(remaining / 60), seconds: String(remaining % 60).padStart(2, '0') })}
            </span>
          )}
          {valid && (
            <a href={qr.link} className="matrix-setup-open-here" data-testid="matrix-setup-open-here">
              <Phone size={14} /> {t('matrix_setup_open_here')}
            </a>
          )}
          <span className="matrix-setup-waiting" data-testid="matrix-setup-waiting">
            {connected ? t('matrix_setup_connected', { id: userId }) : t('matrix_setup_waiting')}
          </span>
        </div>
      </div>
      <p className="matrix-setup-hint" data-testid="matrix-setup-check-address">
        {t('matrix_setup_check_address', { id: userId })}
      </p>
      <details className="matrix-setup-manual">
        <summary>{t('matrix_setup_manual_title')}</summary>
        {t('matrix_setup_manual_text', { server: homeserver, id: userId })}
      </details>
    </>
  );
};

/** Matrix as the primary channel: done, or the offer to switch. */
const PrimaryOffer = ({ primary, busy, onPrimary }: { primary: boolean; busy: boolean; onPrimary: () => void }) => {
  const { t } = useTranslation();
  return (
    <div className="matrix-setup-primary" data-testid="matrix-setup-primary">
      {primary ? (
        <span className="matrix-setup-ok"><CheckCircleFill size={15} /> {t('matrix_setup_is_primary')}</span>
      ) : (
        <>
          <p className="mb-2">{t('matrix_setup_primary_text')}</p>
          <PillButton
            label={t('matrix_setup_primary_button')}
            variant="accent"
            disabled={busy}
            onClick={onPrimary}
            testId="matrix-setup-make-primary"
          />
        </>
      )}
    </div>
  );
};

/** Step 3: a test message, then Matrix as the primary channel. */
export const TestStep = ({
  userId,
  testSent,
  primary,
  busy,
  onTest,
  onPrimary,
  onDone,
}: {
  userId: string;
  testSent: boolean;
  primary: boolean;
  busy: boolean;
  onTest: () => void;
  onPrimary: () => void;
  onDone: () => void;
}) => {
  const { t } = useTranslation();
  return (
    <>
      <h3 className="matrix-setup-heading">{t('matrix_setup_test_title')}</h3>
      <p>{t('matrix_setup_test_text', { id: userId })}</p>
      <div className="matrix-setup-actions">
        <PillButton
          label={testSent ? t('matrix_setup_test_again') : t('matrix_setup_test_send')}
          variant={testSent ? 'ghost' : 'accent'}
          disabled={busy}
          onClick={onTest}
          testId="matrix-setup-test"
        />
      </div>
      {testSent && (
        <p className="matrix-setup-hint" data-testid="matrix-setup-test-sent">{t('matrix_setup_test_sent')}</p>
      )}
      <PrimaryOffer primary={primary} busy={busy} onPrimary={onPrimary} />
      <div className="matrix-setup-actions">
        <PillButton label={t('matrix_setup_done')} onClick={onDone} testId="matrix-setup-done" />
      </div>
    </>
  );
};
