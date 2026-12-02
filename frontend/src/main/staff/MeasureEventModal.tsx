import { lazy, Suspense } from 'react';
import { Modal, Spinner } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import './MeasureEventModal.css';

// The detail with its charts: loaded with the first event opened.
const MeasureEventPeek = lazy(() => import('./MeasureEventPeek'));

/**
 * A measure event in a modal instead of a new tab (e.g. Ctrl/⌘ + click on
 * the frame slider's event lane): the whole detail - charts, scores, rating -
 * and a link to it on the measure events page. `id`: the event's index id;
 * null: closed.
 */
const MeasureEventModal = ({ id, onHide }: { id: number | null; onHide: () => void }) => {
  const { t } = useTranslation();
  return (
    <Modal
      show={id != null}
      onHide={onHide}
      dialogClassName="me-event-modal"
      // Escape belongs to the rating (it releases a class row), as on the page.
      keyboard={false}
      data-testid="measure-event-modal"
    >
      <Modal.Header closeButton>
        <Modal.Title>{t('me_event_modal_title')}</Modal.Title>
      </Modal.Header>
      <Modal.Body>
        {id != null && (
          <Suspense fallback={<Spinner size="sm" />}>
            <MeasureEventPeek id={id} />
          </Suspense>
        )}
      </Modal.Body>
      {id != null && (
        <Modal.Footer>
          <Link to={`/staff/measure-events/?event=${id}`} data-testid="measure-event-modal-page">
            {t('me_event_modal_page')}
          </Link>
        </Modal.Footer>
      )}
    </Modal>
  );
};

export default MeasureEventModal;
