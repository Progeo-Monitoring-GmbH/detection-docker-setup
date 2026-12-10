import { useTranslation } from 'react-i18next';
import { formatDate } from './dateFormat';
import type { HelpRequestState } from './HelpRequestModal';
import './HelpRequestModal.css';

/** The i18n key of the request's state: "In Bearbeitung", "ProGeo wartet
 * auf Ihre Rückmeldung", "Abgeschlossen am ...". */
export const helpStatusKey = (status: HelpRequestState['status']) =>
  `status_help_status_${status}`;

/**
 * Beside "Analyse durch ProGeo anfordern": the customer's request -
 * "Analyse angefragt am 07.12.2026 · In Bearbeitung" (or "Abgeschlossen
 * am ...") and the latest text ProGeo sent them, with its date. Only what
 * went to the customer (backend help_requests.customer_status).
 */
const HelpRequestStatus = ({ request }: { request: HelpRequestState }) => {
  const { t } = useTranslation();
  const state =
    request.status === 'closed'
      ? t('status_help_status_closed', {
          date: formatDate(request.closed_at, 'date'),
        })
      : t(helpStatusKey(request.status));
  return (
    <div
      className={`help-request-status help-request-status--${request.status}`}
      data-testid="status-help-status"
      data-test-key={request.status}
    >
      <div className="help-request-status-line">
        {request.requested_at && (
          <span>
            {t('status_help_status_requested', {
              date: formatDate(request.requested_at, 'date'),
            })}
            {' · '}
          </span>
        )}
        <strong className="help-request-status-state">{state}</strong>
      </div>
      {request.last_reply && (
        <div
          className="help-request-status-reply"
          data-testid="status-help-reply"
        >
          <span className="help-request-status-reply-head">
            {t('status_help_status_reply', {
              date: formatDate(request.last_reply.at, 'date'),
            })}
          </span>
          <span className="help-request-status-reply-text">
            {request.last_reply.text}
          </span>
        </div>
      )}
    </div>
  );
};

export default HelpRequestStatus;
