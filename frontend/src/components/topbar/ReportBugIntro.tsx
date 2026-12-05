import { Button, Modal } from 'react-bootstrap';
import { Bug } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import { SKIP_ATTRIBUTE } from './reportBug';

type ReportBugIntroProps = {
  /** Staff with the screen review: the screenshot goes there at once. */
  reviews: boolean;
  onReport: () => void;
  onCancel: () => void;
};

/**
 * The first click on "Report a bug" only unlocks it: this says what the
 * next click does. The next click - on the floating button, which stays
 * above this dialog, or on "Take screenshot" - closes it and reports; the
 * dialog itself is never in the screenshot. No animation, so it is gone
 * at once.
 */
const ReportBugIntro = ({ reviews, onReport, onCancel }: ReportBugIntroProps) => {
  const { t } = useTranslation();
  return (
    <Modal
      show
      centered
      animation={false}
      onHide={onCancel}
      data-testid="report-bug-intro"
      {...{ [SKIP_ATTRIBUTE]: '' }}
    >
      <Modal.Header closeButton>
        <Modal.Title>{t('topbar_report_bug')}</Modal.Title>
      </Modal.Header>
      <Modal.Body>
        <p>{t(reviews ? 'topbar_report_bug_intro_staff' : 'topbar_report_bug_intro_user')}</p>
        <p className="mb-0 text-muted">{t('topbar_report_bug_intro_hint')}</p>
      </Modal.Body>
      <Modal.Footer>
        <Button variant="secondary" onClick={onCancel} data-testid="report-bug-intro-cancel">
          {t('topbar_report_bug_cancel')}
        </Button>
        <Button variant="primary" onClick={onReport} data-testid="report-bug-intro-report">
          <Bug className="me-2" />
          {t('topbar_report_bug_intro_report')}
        </Button>
      </Modal.Footer>
    </Modal>
  );
};

export default ReportBugIntro;
