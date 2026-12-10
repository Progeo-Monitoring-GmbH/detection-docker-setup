import { Modal } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';

import { Clip, InstallStep, ScanStep, StepNav, TestStep } from './MatrixSetupSteps';
import { type MatrixSetupOptions, useMatrixSetup } from './useMatrixSetup';
import './MatrixSetupModal.css';

export type { MatrixAccount } from './useMatrixSetup';

/**
 * "ProGeo Chat einrichten": the user's way to the Matrix notifications in
 * three animated steps - install Element X, scan the one-time login QR code
 * (no password: helper/matrix_accounts.create_qr_login), receive a test
 * message - and finally Matrix as the primary notification channel. The
 * dialog notices the app login by itself (polls /v1/user/matrix/).
 */
const MatrixSetupModal = ({
  onHide,
  ...options
}: MatrixSetupOptions & { onHide: () => void }) => {
  const { t } = useTranslation();
  const setup = useMatrixSetup(options);
  const { show, account } = options;
  const { step, setStep } = setup;

  return (
    <Modal show={show} onHide={onHide} size="lg" centered className="matrix-setup" data-testid="matrix-setup">
      <Modal.Header closeButton>
        <Modal.Title className="matrix-setup-title">{t('matrix_setup_title')}</Modal.Title>
      </Modal.Header>
      <Modal.Body>
        <StepNav step={step} onStep={setStep} />

        <div className="matrix-setup-body">
          <Clip step={step} />

          <div className="matrix-setup-content" data-testid={`matrix-setup-content-${step}`}>
            {step === 1 && <InstallStep account={account} onNext={() => setStep(2)} />}

            {step === 2 && (
              <ScanStep
                qr={setup.qr}
                expired={setup.expired}
                remaining={setup.remaining}
                connected={setup.connected}
                userId={account.user_id}
                homeserver={account.homeserver}
                onNewCode={setup.fetchQr}
              />
            )}

            {step === 3 && (
              <TestStep
                userId={account.user_id}
                testSent={setup.testSent}
                primary={setup.primary}
                busy={setup.busy}
                onTest={setup.sendTest}
                onPrimary={setup.makePrimary}
                onDone={onHide}
              />
            )}
          </div>
        </div>
      </Modal.Body>
    </Modal>
  );
};

export default MatrixSetupModal;
