import { useTranslation } from 'react-i18next';
import { formatDate } from './dateFormat';
import {
  isFromCustomer,
  isToCustomer,
  statusKey,
  type EscalationEntry,
  type EscalationStatus,
} from './escalations';
import { repeatedTestId } from '../testIds';

/** "vom Kunden" on what a customer wrote, "an Kunden gesendet" on what
 * went to the customer - nothing on internal entries. */
const CustomerBadge = ({ entry }: { entry: EscalationEntry }) => {
  const { t } = useTranslation();
  if (isFromCustomer(entry)) {
    return (
      <span
        className="escalation-customer-badge escalation-customer-badge--from"
        {...repeatedTestId('escalation-entry-from-customer', entry.id)}
      >
        {t('escalation_badge_from_customer')}
      </span>
    );
  }
  if (isToCustomer(entry)) {
    return (
      <span
        className="escalation-customer-badge escalation-customer-badge--to"
        {...repeatedTestId('escalation-entry-to-customer', entry.id)}
      >
        {t('escalation_badge_to_customer')}
      </span>
    );
  }
  return null;
};

/** The protocol as a chat: comments as bubbles, changes as lines between them. */
const EscalationProtocol = ({ entries }: { entries: EscalationEntry[] }) => {
  const { t } = useTranslation();

  const change = (entry: EscalationEntry) => {
    const { data } = entry;
    switch (entry.kind) {
      case 'created':
        return t('escalation_entry_created');
      case 'status':
        return t('escalation_entry_status', {
          from: t(statusKey(data.from as EscalationStatus)),
          to: t(statusKey(data.to as EscalationStatus)),
        });
      case 'assigned':
        return data.to_name
          ? t('escalation_entry_assigned', { name: data.to_name as string })
          : t('escalation_entry_unassigned');
      case 'closed':
        return t('escalation_entry_closed');
      default:
        return null;
    }
  };

  return (
    <div className="d-flex flex-column gap-2" data-testid="escalation-protocol">
      {entries.map((entry) => {
        const line = change(entry);
        return (
          <div
            key={entry.id}
            {...repeatedTestId('escalation-protocol-entry', entry.id)}
          >
            <div className="small text-muted d-flex flex-wrap gap-1">
              <strong className="escalations-entry-author">
                {entry.author_name ?? '–'}
              </strong>
              <span>{formatDate(entry.created, 'dateTime')}</span>
              {line && <span>· {line}</span>}
              <CustomerBadge entry={entry} />
            </div>
            {entry.text && (
              <div
                className={
                  entry.kind === 'comment'
                    ? 'escalations-entry-text escalations-entry-text--comment'
                    : 'escalations-entry-text'
                }
              >
                {entry.text}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
};

export default EscalationProtocol;
