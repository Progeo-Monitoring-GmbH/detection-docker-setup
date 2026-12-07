import { useMemo } from 'react';
import { Alert, Badge, Button, Card, Spinner, Table } from 'react-bootstrap';
import { ArrowRepeat, Envelope, Trash } from 'react-bootstrap-icons';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';

import ConfirmDialog from '../components/ui/kit/ConfirmDialog';
import SearchableDataTable, { type SearchableColumn } from '../components/ui/kit/SearchableDataTable';
import { repeatedTestId } from '../testIds';
import {
  CHANNEL_BADGES,
  COUNT_ROWS,
  STATUS_VARIANT,
  type MessagingAsk,
  type MessagingState,
  type OutboundMessage,
  type Suppression,
} from './staffMessagingTypes';

type Column = SearchableColumn<OutboundMessage>;

const channelColumn = (t: TFunction): Column => ({
  id: 'channel',
  name: t('staff_messaging_col_channel'),
  selector: (row) => CHANNEL_BADGES[row.channel]?.label || row.channel,
  sortable: true,
  width: '100px',
  cell: (row) => (
    <Badge bg={CHANNEL_BADGES[row.channel]?.bg || 'secondary'} {...repeatedTestId('staff-messaging-message-channel', row.id)}>
      {CHANNEL_BADGES[row.channel]?.label || row.channel}
    </Badge>
  ),
});

const statusColumn = (t: TFunction): Column => ({
  id: 'status',
  name: t('staff_messaging_col_status'),
  selector: (row) => t(`staff_messaging_status_${row.status}`),
  sortable: true,
  width: '130px',
  cell: (row) => (
    <Badge bg={STATUS_VARIANT[row.status] || 'secondary'} {...repeatedTestId('staff-messaging-message-status', row.id)}>
      {t(`staff_messaging_status_${row.status}`)}
    </Badge>
  ),
});

const recipientColumn = (t: TFunction): Column => ({
  id: 'recipient',
  name: t('staff_messaging_col_recipient'),
  selector: (row) => row.recipient,
  searchText: (row) => `${row.recipient} ${row.actual_recipient || ''}`,
  sortable: true,
  cell: (row) => (
    <span className="small">
      {row.recipient}
      {row.actual_recipient && row.actual_recipient !== row.recipient && (
        <>
          <br />
          <span className="text-muted">→ {row.actual_recipient}</span>
        </>
      )}
    </span>
  ),
});

const subjectColumn = (t: TFunction): Column => ({
  id: 'subject',
  name: t('staff_messaging_col_subject'),
  selector: (row) => row.subject || '',
  searchText: (row) => `${row.subject || ''} ${row.bounce_reason || row.error || ''}`,
  sortable: true,
  cell: (row) => {
    const problem = row.bounce_reason || row.error;
    return (
      <span className="small">
        {row.subject || '-'}
        {problem && (
          <>
            <br />
            <span className="text-danger">{problem}</span>
          </>
        )}
      </span>
    );
  },
});

/** Columns of the recent sends table. */
const useMessageColumns = () => {
  const { t } = useTranslation();
  return useMemo<Column[]>(
    () => [
      {
        id: 'created',
        name: t('staff_messaging_col_created'),
        selector: (row) => row.created || '',
        sortable: true,
        width: '140px',
      },
      channelColumn(t),
      statusColumn(t),
      {
        id: 'category',
        name: t('staff_messaging_col_category'),
        selector: (row) => row.category,
        sortable: true,
        width: '130px',
      },
      recipientColumn(t),
      subjectColumn(t),
    ],
    [t],
  );
};

/** The first load's spinner. */
export const MessagingLoading = () => {
  const { t } = useTranslation();
  return (
    <Card className="border-0 shadow-sm my-4 p-3" data-testid="staff-messaging-loading">
      <Card.Body className="d-flex align-items-center gap-2 text-muted">
        <Spinner size="sm" animation="border" />
        {t('staff_loading')}
      </Card.Body>
    </Card>
  );
};

/** Title and refresh button. */
export const MessagingHeader = ({ onRefresh }: { onRefresh: () => void }) => {
  const { t } = useTranslation();
  return (
    <div className="d-flex flex-wrap justify-content-between align-items-center mb-3 gap-2">
      <h5 className="mb-0">
        <Envelope className="me-2 text-warning" />
        {t('staff_messaging_title')}
      </h5>
      <Button variant="outline-secondary" size="sm" onClick={onRefresh} data-testid="staff-messaging-refresh">
        <ArrowRepeat className="me-1" />
        {t('staff_refresh')}
      </Button>
    </div>
  );
};

/** The recent sends. */
export const RecentMessages = ({ messages }: { messages: OutboundMessage[] }) => {
  const { t } = useTranslation();
  const columns = useMessageColumns();
  return (
    <>
      <h6>{t('staff_messaging_recent')}</h6>
      <SearchableDataTable
        columns={columns}
        data={messages}
        keyField="id"
        pagination
        paginationPerPage={15}
        noDataComponent={
          <div className="text-muted py-4" data-testid="staff-messaging-messages-empty">
            {t('staff_messaging_no_messages')}
          </div>
        }
        dense
        highlightOnHover
        mobileColumns={['created', 'status', 'recipient']}
        testId="staff-messaging-messages"
      />
    </>
  );
};

/** Badges for the safety switches: mailing off, SMS / messenger dry run. */
export const MessagingModes = ({ state }: { state: MessagingState }) => {
  const { t } = useTranslation();
  return (
    <div className="d-flex flex-wrap gap-2 mb-3 staff-messaging-modes" data-testid="staff-messaging-modes">
      {!state.mailing_enabled && (
        <Badge bg="secondary" data-testid="staff-messaging-mailing-disabled">
          {t('staff_messaging_mailing_disabled')}
        </Badge>
      )}
      <Badge bg="success" data-testid="staff-messaging-mail-mode">{t('staff_messaging_live_mode')}</Badge>
      {state.sms_dry_run ? (
        <Badge bg="info" text="dark" data-testid="staff-messaging-sms-mode">
          {t('staff_messaging_sms_dry_run')}
        </Badge>
      ) : (
        <Badge bg="success" data-testid="staff-messaging-sms-mode">{t('staff_messaging_sms_live')}</Badge>
      )}
      {state.messenger_dry_run ? (
        <Badge bg="info" text="dark" data-testid="staff-messaging-messenger-mode">
          {t('staff_messaging_messenger_dry_run')}
        </Badge>
      ) : (
        <Badge bg="success" data-testid="staff-messaging-messenger-mode">{t('staff_messaging_messenger_live')}</Badge>
      )}
    </div>
  );
};

/** The tripped emergency brake with its release button. */
export const BreakerAlert = ({
  breaker,
  busy,
  onReset,
}: {
  breaker: MessagingState['breaker'];
  busy: boolean;
  onReset: () => void;
}) => {
  const { t } = useTranslation();
  return (
    <Alert
      variant="danger"
      className="d-flex flex-wrap justify-content-between align-items-center gap-2"
      data-testid="staff-messaging-breaker"
    >
      <span>
        <strong>{t('staff_messaging_breaker_tripped')}</strong>{' '}
        {breaker.tripped_at || ''}
        {breaker.reason && <> - {breaker.reason}</>}
      </span>
      <Button
        variant="danger"
        size="sm"
        disabled={busy}
        onClick={onReset}
        data-testid="staff-messaging-breaker-reset"
      >
        {t('staff_messaging_breaker_reset')}
      </Button>
    </Alert>
  );
};

/** Sends in the last hour / today and the configured global limits. */
export const MessagingCountsTable = ({ state }: { state: MessagingState }) => {
  const { t } = useTranslation();
  return (
    <Table
      size="sm"
      bordered
      className="mb-4 small staff-messaging-counts"
      data-testid="staff-messaging-counts"
    >
      <tbody>
        {COUNT_ROWS.map(({ key, label }) => (
          <tr key={key}>
            <th>{t(label)}</th>
            <td {...repeatedTestId('staff-messaging-count', key)}>{state.counts[key]}</td>
          </tr>
        ))}
        {Object.entries(state.limits).map(([name, value]) => (
          <tr key={name}>
            <th className="fw-normal text-muted">{name}</th>
            <td {...repeatedTestId('staff-messaging-limit', name)}>{value}</td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
};

/** Columns of the suppressions: the address in bold, the delete button last. */
const useSuppressionColumns = (busy: boolean, onDelete: (suppression: Suppression) => void) => {
  const { t } = useTranslation();
  return useMemo<SearchableColumn<Suppression>[]>(
    () => [
      {
        id: 'address',
        name: t('staff_messaging_col_address'),
        selector: (row) => row.address,
        sortable: true,
        grow: 2,
        cell: (row) => (
          <strong {...repeatedTestId('staff-messaging-suppression', row.id)}>{row.address}</strong>
        ),
      },
      {
        id: 'reason',
        name: t('staff_messaging_col_reason'),
        selector: (row) => row.reason || '',
        sortable: true,
        grow: 2,
        wrap: true,
      },
      {
        id: 'bounces',
        name: t('staff_messaging_col_bounces'),
        selector: (row) => row.bounce_count,
        sortable: true,
        width: '110px',
      },
      {
        id: 'last_bounce',
        name: t('staff_messaging_col_last_bounce'),
        selector: (row) => row.last_bounce_at || '',
        format: (row) => row.last_bounce_at || '-',
        sortable: true,
        width: '170px',
      },
      {
        id: 'actions',
        name: '',
        width: '64px',
        right: true,
        cell: (row) => (
          <Button
            size="sm"
            variant="outline-danger"
            title={t('staff_messaging_suppression_delete')}
            aria-label={t('staff_messaging_suppression_delete')}
            disabled={busy}
            onClick={() => onDelete(row)}
            {...repeatedTestId('staff-messaging-suppression-delete', row.id)}
          >
            <Trash size={14} />
          </Button>
        ),
      },
    ],
    [t, busy, onDelete],
  );
};

/** Addresses that bounced and get no more mail. */
const SuppressionsTable = ({
  suppressions,
  busy,
  onDelete,
}: {
  suppressions: Suppression[];
  busy: boolean;
  onDelete: (suppression: Suppression) => void;
}) => {
  const { t } = useTranslation();
  const columns = useSuppressionColumns(busy, onDelete);
  if (suppressions.length === 0) {
    return (
      <p className="text-muted small" data-testid="staff-messaging-suppressions-empty">
        {t('staff_messaging_no_suppressions')}
      </p>
    );
  }
  return (
    <SearchableDataTable
      columns={columns}
      data={suppressions}
      keyField="id"
      hideSearch
      dense
      highlightOnHover
      mobileColumns={['address', 'actions']}
      testId="staff-messaging-suppressions"
    />
  );
};

/** The suppressions with their heading and hint. */
export const SuppressionsSection = (props: {
  suppressions: Suppression[];
  busy: boolean;
  onDelete: (suppression: Suppression) => void;
}) => {
  const { t } = useTranslation();
  return (
    <>
      <h6 className="mt-4">{t('staff_messaging_suppressions')}</h6>
      <p className="text-muted small">
        {t('staff_messaging_suppressions_hint')}
      </p>
      <SuppressionsTable {...props} />
    </>
  );
};

/** Texts of the confirm dialog for the asked action. */
const confirmTexts = (t: TFunction, ask: MessagingAsk | null, breakerReason: string | null) =>
  ask?.kind === 'suppression'
    ? {
        title: t('staff_messaging_suppression_delete_confirm_title'),
        message: t('staff_messaging_suppression_delete_confirm', {
          address: ask.suppression.address,
          reason: ask.suppression.reason || '-',
          bounces: ask.suppression.bounce_count,
        }),
        confirmLabel: t('staff_messaging_suppression_delete'),
        testId: 'staff-messaging-suppression-delete-dialog',
      }
    : {
        title: t('staff_messaging_breaker_reset_confirm_title'),
        message: t('staff_messaging_breaker_reset_confirm', {
          reason: breakerReason || '-',
        }),
        confirmLabel: t('staff_messaging_breaker_reset'),
        testId: 'staff-messaging-breaker-reset-dialog',
      };

/** Confirms releasing the brake or lifting a suppression. */
export const MessagingConfirm = ({
  ask,
  breakerReason,
  onConfirm,
  onCancel,
}: {
  ask: MessagingAsk | null;
  breakerReason: string | null;
  onConfirm: () => void;
  onCancel: () => void;
}) => {
  const { t } = useTranslation();
  const texts = confirmTexts(t, ask, breakerReason);
  return (
    <ConfirmDialog
      show={ask !== null}
      title={texts.title}
      message={texts.message}
      confirmLabel={texts.confirmLabel}
      cancelLabel={t('staff_cancel')}
      onConfirm={onConfirm}
      onCancel={onCancel}
      testId={texts.testId}
    />
  );
};
