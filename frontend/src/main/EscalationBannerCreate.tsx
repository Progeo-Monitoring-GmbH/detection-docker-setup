import { useState } from 'react';
import { Button, Col, Form, Modal, Row, Spinner } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';
import { useSnackbar } from 'notistack';
import { useNavigate } from 'react-router';
import { useAuth } from '../../hooks/CoreAuthProvider';
import axiosConfig from '../axiosConfig';
import {
  showRequestError,
  showSuccessBar,
} from '../components/ui/Snackbar.jsx';
import {
  ESCALATION_URL,
  escalationPath,
  type Escalation,
  type StaffUser,
} from './escalations';
import StatusViewSummary from './StatusViewSummary';
import { currentStatusView, type StatusViewState } from './statusViewState';
import { useEscalationStaff } from './escalationsViewData';

/** The form's state and its submit: create the escalation, then open it. */
const useCreateEscalationForm = (
  locationId: number,
  onCreated: (escalation: Escalation) => void,
) => {
  const { t } = useTranslation();
  const auth = useAuth();
  const navigate = useNavigate();
  const { enqueueSnackbar } = useSnackbar();
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const [assignee, setAssignee] = useState('');
  const [busy, setBusy] = useState(false);
  // What the status page shows as the dialog opens - kept with the
  // escalation unless unticked (statusViewState.ts).
  const [viewState] = useState(() => currentStatusView(locationId));
  const [withView, setWithView] = useState(true);

  const submit = () => {
    setBusy(true);
    void axiosConfig.perform_post(
      auth,
      ESCALATION_URL,
      {
        location: locationId,
        title,
        text,
        assigned_to: assignee ? Number(assignee) : null,
        view_state: withView ? viewState : null,
      },
      (response) => {
        const escalation = response.data.escalation as Escalation;
        showSuccessBar(enqueueSnackbar, t('escalation_created'));
        onCreated(escalation);
        navigate(escalationPath(escalation.id));
      },
      (error) => {
        setBusy(false);
        showRequestError(enqueueSnackbar, t('escalation_action_failed'), error);
      },
    );
  };

  return {
    fields: { title, setTitle, text, setText, assignee, setAssignee },
    view: { viewState, withView, setWithView },
    busy,
    submit,
  };
};

type FormFields = ReturnType<typeof useCreateEscalationForm>['fields'];

/** "Create Escalation": title, reason, assignee and the status view to keep. */
const CreateEscalationModal = ({
  locationId,
  onClose,
  onCreated,
}: {
  locationId: number;
  onClose: () => void;
  onCreated: (escalation: Escalation) => void;
}) => {
  const { t } = useTranslation();
  const staff = useEscalationStaff(true);
  const { fields, view, busy, submit } = useCreateEscalationForm(
    locationId,
    onCreated,
  );

  return (
    <Modal
      show
      onHide={onClose}
      centered
      size="lg"
      data-testid="escalation-create-dialog"
    >
      <Modal.Header closeButton>
        <Modal.Title>{t('escalation_create')}</Modal.Title>
      </Modal.Header>
      <Modal.Body>
        <Row className="g-4">
          <Col lg={7} className="d-flex flex-column gap-3">
            <CreateEscalationFields fields={fields} staff={staff} />
          </Col>
          <Col lg={5}>
            <CreateEscalationView {...view} />
          </Col>
        </Row>
      </Modal.Body>
      <Modal.Footer>
        <Button
          variant="outline-secondary"
          onClick={onClose}
          disabled={busy}
          data-testid="escalation-create-cancel"
        >
          {t('heat_limit_cancel')}
        </Button>
        <Button
          variant="danger"
          onClick={submit}
          disabled={busy || !fields.title.trim()}
          data-testid="escalation-create-submit"
        >
          {busy && <Spinner size="sm" animation="border" className="me-1" />}
          {t('escalation_create')}
        </Button>
      </Modal.Footer>
    </Modal>
  );
};

const CreateEscalationFields = ({
  fields,
  staff,
}: {
  fields: FormFields;
  staff: StaffUser[];
}) => {
  const { t } = useTranslation();
  return (
    <>
      <Form.Group>
        <Form.Label>{t('escalation_title_label')}</Form.Label>
        <Form.Control
          value={fields.title}
          maxLength={200}
          autoFocus
          onChange={(event) => fields.setTitle(event.target.value)}
          data-testid="escalation-create-title"
        />
      </Form.Group>
      <Form.Group>
        <Form.Label>{t('escalation_reason_label')}</Form.Label>
        <Form.Control
          as="textarea"
          rows={4}
          value={fields.text}
          maxLength={5000}
          onChange={(event) => fields.setText(event.target.value)}
          data-testid="escalation-create-reason"
        />
      </Form.Group>
      <Form.Group>
        <Form.Label>{t('escalation_assignee')}</Form.Label>
        <Form.Select
          value={fields.assignee}
          onChange={(event) => fields.setAssignee(event.target.value)}
          data-testid="escalation-create-assignee"
        >
          <option value="">{t('escalation_unassigned')}</option>
          {staff.map((user) => (
            <option key={user.id} value={user.id}>
              {user.name}
            </option>
          ))}
        </Form.Select>
      </Form.Group>
    </>
  );
};

/** The view the escalation's link will open. */
const CreateEscalationView = ({
  viewState,
  withView,
  setWithView,
}: {
  viewState: StatusViewState | null;
  withView: boolean;
  setWithView: (withView: boolean) => void;
}) => {
  const { t } = useTranslation();
  return (
    <div className="escalation-view-box" data-testid="escalation-create-view">
      <div className="escalation-view-title">{t('escalation_view_title')}</div>
      {viewState ? (
        <>
          <Form.Check
            type="switch"
            id="escalation-create-with-view"
            label={t('escalation_view_include')}
            checked={withView}
            onChange={(event) => setWithView(event.target.checked)}
            data-testid="escalation-create-with-view"
          />
          <div className={withView ? undefined : 'escalation-view-off'}>
            <StatusViewSummary
              state={viewState}
              testId="escalation-create-view-summary"
            />
          </div>
          <div className="small text-muted">{t('escalation_view_hint')}</div>
        </>
      ) : (
        <div
          className="small text-muted"
          data-testid="escalation-create-view-none"
        >
          {t('escalation_view_none')}
        </div>
      )}
    </div>
  );
};

export default CreateEscalationModal;
