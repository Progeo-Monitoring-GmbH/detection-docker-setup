import { useEffect, useRef, useState } from 'react';
import { Alert, Button, Form, Modal, Spinner } from 'react-bootstrap';
import { useSnackbar } from 'notistack';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../hooks/CoreAuthProvider.tsx';
import axiosConfig from '../axiosConfig';
import {
  showRequestError,
  showSuccessBar,
} from '../components/ui/Snackbar.jsx';
import { currentStatusView } from './statusViewState';
import './HelpRequestModal.css';

/** As the backend's help_requests.MESSAGE_MAX. */
export const HELP_MESSAGE_MAX = 2000;

export const helpRequestUrl = (locationId: number) =>
  `/v1/location/${locationId}/help-request/`;

/**
 * Whether ProGeo already works on the location's project (an open
 * escalation - nothing else of it reaches the customer): asked while
 * `enabled`; `markOpen` after a request went through. Answers of an older
 * location are dropped.
 */
export const useHelpRequestOpen = (locationId: number, enabled: boolean) => {
  const auth = useAuth();
  const [open, setOpen] = useState(false);
  const request = useRef(0);

  useEffect(() => {
    const current = ++request.current;
    if (!enabled) {
      return;
    }
    void axiosConfig.perform_get(
      auth,
      helpRequestUrl(locationId),
      (response) => {
        if (current === request.current) {
          setOpen(Boolean(response?.data?.open));
        }
      },
      // Unknown: the button offers a new request - the backend adds it to an
      // open escalation anyway.
      () => undefined,
    );
    // Once per location - auth changes with the path.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, locationId]);

  return { open, markOpen: () => setOpen(true) };
};

/** The message and its submit (with the status page's view, as the staff
 * escalation dialog keeps it - statusViewState.ts). */
const useHelpRequestForm = (locationId: number, onSent: () => void) => {
  const { t } = useTranslation();
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = () => {
    const message = text.trim();
    if (!message || busy) {
      return;
    }
    setBusy(true);
    void axiosConfig.perform_post(
      auth,
      helpRequestUrl(locationId),
      { text: message, view_state: currentStatusView(locationId) },
      (response) => {
        // Added to the project's open escalation: a message, no new request.
        showSuccessBar(
          enqueueSnackbar,
          t(response?.data?.created === false ? 'status_help_added' : 'status_help_sent'),
        );
        setBusy(false);
        onSent();
      },
      (error) => {
        setBusy(false);
        showRequestError(enqueueSnackbar, t('status_help_failed'), error);
      },
    );
  };

  return { text, setText, busy, submit };
};

/**
 * "Analyse durch ProGeo anfordern": the customer's message to the ProGeo
 * team about the open Verdachtsstellen - an escalation of the project
 * (backend helper/help_requests.py; added to the open one if there is one,
 * `alreadyOpen`), with the status page's current view.
 */
const HelpRequestModal = ({
  locationId,
  objectLabel,
  alreadyOpen,
  onClose,
  onSent,
}: {
  locationId: number;
  /** "#7011 Hospitalquartier Neustadt". */
  objectLabel: string;
  alreadyOpen: boolean;
  onClose: () => void;
  onSent: () => void;
}) => {
  const { t } = useTranslation();
  const form = useHelpRequestForm(locationId, onSent);

  return (
    <Modal
      show
      onHide={form.busy ? undefined : onClose}
      centered
      dialogClassName="help-request-dialog"
      data-testid="help-request-dialog"
    >
      <Modal.Header closeButton={!form.busy}>
        <Modal.Title>{t('status_help_request')}</Modal.Title>
      </Modal.Header>
      <Modal.Body className="help-request-body">
        <div className="help-request-object" data-testid="help-request-object">
          <span className="help-request-object-label">{t('status_help_object')}</span>
          <strong>{objectLabel}</strong>
        </div>
        <p className="help-request-intro">{t('status_help_intro')}</p>
        {alreadyOpen && (
          <Alert variant="info" className="help-request-open" data-testid="help-request-open">
            {t('status_help_open_note')}
          </Alert>
        )}
        <Form.Group controlId="help-request-message">
          <Form.Label className="fw-bold">{t('status_help_message_label')}</Form.Label>
          <Form.Control
            as="textarea"
            rows={5}
            required
            autoFocus
            value={form.text}
            maxLength={HELP_MESSAGE_MAX}
            placeholder={t('status_help_message_placeholder')}
            onChange={(event) => form.setText(event.target.value)}
            data-testid="help-request-message"
          />
        </Form.Group>
        <div className="help-request-note">{t('status_help_view_note')}</div>
      </Modal.Body>
      <Modal.Footer>
        <Button
          variant="outline-secondary"
          onClick={onClose}
          disabled={form.busy}
          data-testid="help-request-cancel"
        >
          {t('status_help_cancel')}
        </Button>
        <Button
          variant="primary"
          onClick={form.submit}
          disabled={form.busy || !form.text.trim()}
          data-testid="help-request-submit"
        >
          {form.busy && <Spinner size="sm" animation="border" className="me-1" />}
          {t('status_help_send')}
        </Button>
      </Modal.Footer>
    </Modal>
  );
};

export default HelpRequestModal;
