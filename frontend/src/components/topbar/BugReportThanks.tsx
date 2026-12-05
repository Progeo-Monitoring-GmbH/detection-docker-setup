import { Button, Modal } from 'react-bootstrap';
import { CheckCircleFill } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import './BugReportDialog.css';

/**
 * After a report was sent (those without the screen review): thanks - it
 * was sent and is being looked into.
 */
const BugReportThanks = ({ onClose }: { onClose: () => void }) => {
  const { t } = useTranslation();
  return (
    <Modal show centered onHide={onClose} data-testid="report-bug-thanks">
      <Modal.Header closeButton>
        <Modal.Title>{t('topbar_report_bug_thanks_title')}</Modal.Title>
      </Modal.Header>
      <Modal.Body className="bug-report-thanks">
        <CheckCircleFill size={28} className="bug-report-thanks-icon" aria-hidden />
        <p className="mb-0">{t('topbar_report_bug_thanks')}</p>
      </Modal.Body>
      <Modal.Footer>
        <Button variant="primary" onClick={onClose} autoFocus data-testid="report-bug-thanks-close">
          {t('topbar_report_bug_thanks_close')}
        </Button>
      </Modal.Footer>
    </Modal>
  );
};

export default BugReportThanks;
