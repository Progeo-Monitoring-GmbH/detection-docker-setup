import { useState } from 'react';
import { Button, Form } from 'react-bootstrap';
import { CheckCircle, ChatLeftText } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import { useSnackbar } from 'notistack';
import { Link } from 'react-router';
import { useAuth } from '../../hooks/CoreAuthProvider';
import axiosConfig from '../axiosConfig';
import BoldTrans from '../components/ui/kit/BoldTrans';
import ConfirmDialog from '../components/ui/kit/ConfirmDialog';
import PanelCard from '../components/ui/kit/PanelCard';
import { showRequestError } from '../components/ui/Snackbar.jsx';
import { formatDate } from './dateFormat';
import EscalationStatusBadge from './EscalationStatusBadge';
import {
  ESCALATION_URL,
  SETTABLE_STATUSES,
  statusKey,
  type Escalation,
  type EscalationStatus,
  type StaffUser,
} from './escalations';
import StatusViewSummary from './StatusViewSummary';
import { statusViewPath } from './statusViewState';
import { locationPagePath } from './portalNav';
import EscalationProtocol from './EscalationDetailProtocol';

type Act = (action: string, data?: Record<string, unknown>) => void;

/** An action with the message as its protocol text: comment, status, assign, close. */
const useEscalationAct = (
  escalation: Escalation,
  onChanged: (escalation: Escalation) => void,
) => {
  const { t } = useTranslation();
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const act: Act = (action, data = {}) => {
    setBusy(true);
    void axiosConfig.perform_post(
      auth,
      `${ESCALATION_URL}${escalation.id}/${action}/`,
      { text: message, ...data },
      (response) => {
        setBusy(false);
        setMessage('');
        onChanged(response.data.escalation as Escalation);
      },
      (error) => {
        setBusy(false);
        showRequestError(enqueueSnackbar, t('escalation_action_failed'), error);
      },
    );
  };
  return { message, setMessage, busy, act };
};

/**
 * The selected escalation: its protocol and - while open - the actions.
 * Comment, change the status, assign it to a staff user and close it - each
 * with the optional message as its protocol text.
 */
const EscalationDetail = ({
  escalation,
  staff,
  onChanged,
}: {
  escalation: Escalation;
  staff: StaffUser[];
  onChanged: (escalation: Escalation) => void;
}) => {
  const { message, setMessage, busy, act } = useEscalationAct(
    escalation,
    onChanged,
  );
  const [askClose, setAskClose] = useState(false);
  const isOpen = escalation.status !== 'closed';
  const customer = Boolean(escalation.customer);

  const close = () => {
    setAskClose(false);
    act('close');
  };

  return (
    <PanelCard
      testId="escalation-detail"
      title={<EscalationDetailTitle escalation={escalation} />}
    >
      <EscalationDetailMeta escalation={escalation} />
      {escalation.view_state && (
        <EscalationViewBox
          escalation={escalation}
          viewState={escalation.view_state}
        />
      )}

      <EscalationProtocol entries={escalation.entries ?? []} />

      {isOpen ? (
        <EscalationActions
          escalation={escalation}
          staff={staff}
          message={message}
          onMessage={setMessage}
          busy={busy}
          act={act}
          onAskClose={() => setAskClose(true)}
        />
      ) : (
        <EscalationClosedHint />
      )}

      <EscalationCloseDialog
        show={askClose}
        escalation={escalation}
        closingText={
          customer ? { value: message, onChange: setMessage } : null
        }
        onConfirm={close}
        onCancel={() => setAskClose(false)}
      />
    </PanelCard>
  );
};

/**
 * Three groups, each control next to its own button: the message and
 * "Comment", the changes (status, assignee) as labelled rows, closing
 * apart at the bottom. The message goes with whichever action is used.
 */
const EscalationActions = ({
  escalation,
  staff,
  message,
  onMessage,
  busy,
  act,
  onAskClose,
}: {
  escalation: Escalation;
  staff: StaffUser[];
  message: string;
  onMessage: (message: string) => void;
  busy: boolean;
  act: Act;
  onAskClose: () => void;
}) => {
  const { t } = useTranslation();
  return (
    <div className="escalation-actions" data-testid="escalation-detail-actions">
      <EscalationCompose
        message={message}
        onMessage={onMessage}
        busy={busy}
        act={act}
        customer={Boolean(escalation.customer)}
      />
      <div className="escalation-actions-grid">
        <EscalationStatusRow escalation={escalation} busy={busy} act={act} />
        <EscalationAssigneeRow
          escalation={escalation}
          staff={staff}
          busy={busy}
          act={act}
        />
      </div>
      <div className="escalation-actions-close">
        <Button
          size="sm"
          variant="outline-danger"
          onClick={onAskClose}
          disabled={busy}
          data-testid="escalation-close"
        >
          <CheckCircle className="me-1" />
          {t('escalation_close')}
        </Button>
      </div>
    </div>
  );
};

const EscalationClosedHint = () => {
  const { t } = useTranslation();
  return (
    <div className="small text-muted mt-3" data-testid="escalation-closed-hint">
      {t('escalation_closed_hint')}
    </div>
  );
};

/**
 * "Close escalation?" - for a customer's escalation with the closing text
 * (`closingText`, the message field's): required, it goes to the customer.
 */
const EscalationCloseDialog = ({
  show,
  escalation,
  closingText,
  onConfirm,
  onCancel,
}: {
  show: boolean;
  escalation: Escalation;
  closingText: { value: string; onChange: (text: string) => void } | null;
  onConfirm: () => void;
  onCancel: () => void;
}) => {
  const { t } = useTranslation();
  return (
    <ConfirmDialog
      show={show}
      title={t('escalation_close_confirm_title')}
      message={
        <>
          <BoldTrans
            i18nKey="escalation_close_confirm"
            values={{
              title: escalation.title,
              location:
                `${escalation.project_id ?? '-'} ${escalation.location_name ?? ''}`.trim(),
            }}
          />
          {closingText && (
            <Form.Group
              className="escalation-close-text"
              controlId="escalation-close-text"
            >
              <Form.Label className="fw-bold">
                {t('escalation_close_text_label')}
              </Form.Label>
              <Form.Control
                as="textarea"
                rows={4}
                required
                value={closingText.value}
                maxLength={5000}
                onChange={(event) => closingText.onChange(event.target.value)}
                data-testid="escalation-close-text"
              />
              <Form.Text>{t('escalation_close_text_hint')}</Form.Text>
            </Form.Group>
          )}
        </>
      }
      confirmLabel={t('escalation_close')}
      cancelLabel={t('staff_cancel')}
      confirmDisabled={Boolean(closingText && !closingText.value.trim())}
      onConfirm={onConfirm}
      onCancel={onCancel}
      testId="escalation-close-dialog"
    />
  );
};

const EscalationDetailTitle = ({ escalation }: { escalation: Escalation }) => (
  <span className="d-flex align-items-center gap-2 flex-wrap">
    {escalation.title}
    <EscalationStatusBadge
      status={escalation.status}
      testId="escalation-detail-status"
    />
  </span>
);

/** Where it is (link to the object), who opened and who closed it. */
const EscalationDetailMeta = ({ escalation }: { escalation: Escalation }) => {
  const { t } = useTranslation();
  return (
    <div className="small text-muted mb-3 d-flex flex-wrap gap-2">
      <Link
        to={locationPagePath({
          id: escalation.location,
          project_id: escalation.project_id,
        })}
        data-testid="escalation-detail-location"
      >
        {t('escalation_project')} {escalation.project_id ?? '–'} ·{' '}
        {escalation.location_name ?? '–'}
      </Link>
      <span>
        ·{' '}
        {t('escalation_opened_by', {
          name: escalation.created_by_name ?? '–',
        })}{' '}
        {formatDate(escalation.created, 'dateTime')}
      </span>
      {escalation.closed_at && (
        <span>
          ·{' '}
          {t('escalation_closed_by', {
            name: escalation.closed_by_name ?? '–',
          })}{' '}
          {formatDate(escalation.closed_at, 'dateTime')}
        </span>
      )}
    </div>
  );
};

/** The status view the escalation was opened from, with a link to open it. */
const EscalationViewBox = ({
  escalation,
  viewState,
}: {
  escalation: Escalation;
  viewState: NonNullable<Escalation['view_state']>;
}) => {
  const { t } = useTranslation();
  return (
    <div
      className="escalation-view-box mb-3"
      data-testid="escalation-detail-view"
    >
      <div className="d-flex flex-wrap align-items-center gap-2">
        <span className="escalation-view-title">
          {t('escalation_view_title')}
        </span>
        <Link
          className="ms-auto btn btn-sm btn-primary"
          to={statusViewPath(
            { id: escalation.location, project_id: escalation.project_id },
            viewState,
          )}
          data-testid="escalation-detail-view-open"
        >
          {t('escalation_view_open')}
        </Link>
      </div>
      <StatusViewSummary
        state={viewState}
        testId="escalation-detail-view-summary"
      />
    </div>
  );
};

/** The message field and "Comment" - on a customer's escalation with "An
 * Kunden senden" (unticked: internal, as every comment before). */
const EscalationCompose = ({
  message,
  onMessage,
  busy,
  act,
  customer,
}: {
  message: string;
  onMessage: (message: string) => void;
  busy: boolean;
  act: Act;
  customer: boolean;
}) => {
  const { t } = useTranslation();
  const [toCustomer, setToCustomer] = useState(false);
  const comment = () => {
    act('comment', customer && toCustomer ? { to_customer: true } : {});
    setToCustomer(false);
  };
  return (
    <div className="escalation-actions-compose">
      <Form.Control
        as="textarea"
        rows={3}
        value={message}
        maxLength={5000}
        placeholder={t('escalation_message_placeholder')}
        aria-label={t('escalation_message_placeholder')}
        onChange={(event) => onMessage(event.target.value)}
        data-testid="escalation-message"
      />
      {customer && (
        <Form.Check
          type="checkbox"
          id="escalation-to-customer"
          className="escalation-to-customer"
          checked={toCustomer}
          onChange={(event) => setToCustomer(event.target.checked)}
          label={
            <>
              <strong>{t('escalation_to_customer')}</strong>{' '}
              <span className="small text-muted">
                {t('escalation_to_customer_hint')}
              </span>
            </>
          }
          data-testid="escalation-to-customer"
        />
      )}
      <div className="escalation-actions-compose-foot">
        <span className="small text-muted">{t('escalation_message_hint')}</span>
        <Button
          size="sm"
          onClick={comment}
          disabled={busy || !message.trim()}
          data-testid="escalation-comment"
        >
          <ChatLeftText className="me-1" />
          {t('escalation_comment')}
        </Button>
      </div>
    </div>
  );
};

/** A row of the changes grid: the status select and its button. */
const EscalationStatusRow = ({
  escalation,
  busy,
  act,
}: {
  escalation: Escalation;
  busy: boolean;
  act: Act;
}) => {
  const { t } = useTranslation();
  const [status, setStatus] = useState<EscalationStatus>(escalation.status);
  return (
    <>
      <label
        className="escalation-actions-label"
        htmlFor="escalation-status-select"
      >
        {t('escalation_status')}
      </label>
      <Form.Select
        id="escalation-status-select"
        size="sm"
        value={status}
        onChange={(event) => setStatus(event.target.value as EscalationStatus)}
        data-testid="escalation-status-select"
      >
        {SETTABLE_STATUSES.map((value) => (
          <option key={value} value={value}>
            {t(statusKey(value))}
          </option>
        ))}
      </Form.Select>
      <Button
        size="sm"
        variant="outline-primary"
        onClick={() => act('status', { status })}
        disabled={busy || status === escalation.status}
        data-testid="escalation-set-status"
      >
        {t('escalation_set_status')}
      </Button>
    </>
  );
};

/** A row of the changes grid: the assignee select (staff users) and its button. */
const EscalationAssigneeRow = ({
  escalation,
  staff,
  busy,
  act,
}: {
  escalation: Escalation;
  staff: StaffUser[];
  busy: boolean;
  act: Act;
}) => {
  const { t } = useTranslation();
  const savedAssignee = escalation.assigned_to?.toString() ?? '';
  const [assignee, setAssignee] = useState<string>(savedAssignee);
  return (
    <>
      <label
        className="escalation-actions-label"
        htmlFor="escalation-assignee-select"
      >
        {t('escalation_assignee')}
      </label>
      <Form.Select
        id="escalation-assignee-select"
        size="sm"
        value={assignee}
        onChange={(event) => setAssignee(event.target.value)}
        data-testid="escalation-assignee-select"
      >
        <option value="">{t('escalation_unassigned')}</option>
        {staff.map((user) => (
          <option key={user.id} value={user.id}>
            {user.name}
          </option>
        ))}
      </Form.Select>
      <Button
        size="sm"
        variant="outline-primary"
        onClick={() =>
          act('assign', { assigned_to: assignee ? Number(assignee) : null })
        }
        disabled={busy || assignee === savedAssignee}
        data-testid="escalation-assign"
      >
        {t('escalation_assign')}
      </Button>
    </>
  );
};

export default EscalationDetail;
