import { useState } from 'react';
import { Button, Form, Modal, Spinner } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';
import { MAX_COMMENT } from './reportBug';
import './BugReportDialog.css';

type BugReportDialogProps = {
  /** Object URL of the screenshot taken. */
  preview: string;
  /** The page it shows (its address). */
  page: string;
  sending: boolean;
  onSend: (comment: string) => void;
  onCancel: () => void;
};

/**
 * "Report a bug" for those without the screen review
 * (module_bugreport_enabled): the screenshot just taken and what is wrong -
 * nothing is sent before "Send".
 */
const BugReportDialog = ({ preview, page, sending, onSend, onCancel }: BugReportDialogProps) => {
  const { t } = useTranslation();
  const [comment, setComment] = useState('');
  const ready = comment.trim().length > 0 && !sending;

  return (
    <Modal
      show
      centered
      onHide={onCancel}
      backdrop={sending ? 'static' : true}
      keyboard={!sending}
      data-testid="report-bug-dialog"
    >
      <Modal.Header closeButton={!sending}>
        <Modal.Title>{t('topbar_report_bug')}</Modal.Title>
      </Modal.Header>
      <Form
        onSubmit={(event) => {
          event.preventDefault();
          if (ready) {
            onSend(comment);
          }
        }}
      >
        <Modal.Body>
          <p className="bug-report-page">
            {t('topbar_report_bug_page')} <strong>{page}</strong>
          </p>
          <Form.Group controlId="report-bug-comment" className="mb-3">
            <Form.Label className="fw-bold">{t('topbar_report_bug_comment_label')}</Form.Label>
            <Form.Control
              as="textarea"
              rows={4}
              autoFocus
              required
              maxLength={MAX_COMMENT}
              value={comment}
              disabled={sending}
              placeholder={t('topbar_report_bug_comment_placeholder')}
              onChange={(event) => setComment(event.target.value)}
              data-testid="report-bug-comment"
            />
          </Form.Group>
          <img
            src={preview}
            alt={t('topbar_report_bug_preview')}
            className="bug-report-preview"
            data-testid="report-bug-preview"
          />
          <p className="bug-report-hint">{t('topbar_report_bug_hint')}</p>
        </Modal.Body>
        <Modal.Footer>
          <Button
            variant="secondary"
            onClick={onCancel}
            disabled={sending}
            data-testid="report-bug-cancel"
          >
            {t('topbar_report_bug_cancel')}
          </Button>
          <Button type="submit" variant="primary" disabled={!ready} data-testid="report-bug-send">
            {sending && <Spinner animation="border" size="sm" className="me-2" />}
            {t('topbar_report_bug_send')}
          </Button>
        </Modal.Footer>
      </Form>
    </Modal>
  );
};

export default BugReportDialog;
