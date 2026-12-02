import type { ReactNode } from 'react';
import { Alert, Button, Modal, Spinner } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';

type FooterProps = {
  onHide: () => void;
  onSubmit: () => void;
  disabled: boolean;
  saving: boolean;
  label: string;
  testId: string;
};

/** The footer of the factory sensor dialogs: cancel, and submit (spinning while saving). */
export const FactorySensorModalFooter = ({
  onHide,
  onSubmit,
  disabled,
  saving,
  label,
  testId,
}: FooterProps) => {
  const { t } = useTranslation();
  return (
    <Modal.Footer>
      <Button variant="outline-secondary" onClick={onHide}>
        {t('fs_cancel')}
      </Button>
      <Button
        variant="primary"
        disabled={disabled}
        onClick={onSubmit}
        data-testid={testId}
      >
        {saving && <Spinner size="sm" className="me-2" />}
        {label}
      </Button>
    </Modal.Footer>
  );
};

type FrameProps = {
  title: ReactNode;
  testId: string;
  onHide: () => void;
  children: ReactNode;
  /** The footer below the body, if the dialog has one. */
  footer?: ReactNode;
};

/** The frame of the factory sensor dialogs: the wide modal with its title. */
export const FactorySensorModal = ({
  title,
  testId,
  onHide,
  children,
  footer,
}: FrameProps) => (
  <Modal show onHide={onHide} dialogClassName="fs-modal" data-testid={testId}>
    <Modal.Header closeButton>
      <Modal.Title>{title}</Modal.Title>
    </Modal.Header>
    <Modal.Body>{children}</Modal.Body>
    {footer}
  </Modal>
);

/** A dialog's error below its content. */
export const FactorySensorModalError = ({
  testId,
  children,
}: {
  testId: string;
  children: ReactNode;
}) => (
  <Alert variant="danger" className="mt-3 mb-0" data-testid={testId}>
    {children}
  </Alert>
);
