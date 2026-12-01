import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Badge,
  Button,
  ButtonGroup,
  Card,
  Spinner,
} from 'react-bootstrap';
import { ArrowRepeat, CheckLg, PersonCheck, XLg } from 'react-bootstrap-icons';
import DataTable from 'react-data-table-component';
import type { TableColumn } from 'react-data-table-component';
import { useSnackbar } from 'notistack';
import { useTranslation } from 'react-i18next';

import { useAuth } from '../../hooks/CoreAuthProvider';
import axiosConfig from '../axiosConfig';
import { showRequestError } from '../components/ui/Snackbar.jsx';
import { useMobileColumns } from '../components/ui/kit/mobileTable';
import { repeatedTestId } from '../testIds';
import {
  DecisionModal,
  useDecision,
  type AccessRequest,
} from './StaffAccessDecision';

export { projectNumbersIn, type ProjectChoice } from './StaffAccessDecision';

const STATUS_VARIANT: Record<AccessRequest['status'], string> = {
  unverified: 'secondary',
  pending: 'warning',
  approved: 'success',
  rejected: 'danger',
};

// Pending first - those are the ones waiting for a decision.
const STATUS_ORDER: Record<AccessRequest['status'], number> = {
  pending: 0,
  unverified: 1,
  approved: 2,
  rejected: 3,
};

type Filter = 'pending' | 'all';

/** The requests of the filter, pending first. */
const useAccessRequests = (filter: Filter) => {
  const { t } = useTranslation();
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const [requests, setRequests] = useState<AccessRequest[]>([]);
  const [loading, setLoading] = useState(true);

  // `loading` is set by whoever asks for other data (filter switch, refresh).
  const fetchRequests = useCallback(() => {
    void axiosConfig.perform_get(
      auth,
      `/api/auth-support/staff/access-requests/?status=${filter}`,
      (result) => {
        setRequests((result?.data?.requests || []) as AccessRequest[]);
        setLoading(false);
      },
      (error) => {
        showRequestError(
          enqueueSnackbar,
          t('staff_requests_load_error'),
          error,
        );
        setLoading(false);
      },
    );
  }, [auth, enqueueSnackbar, filter, t]);

  useEffect(() => {
    fetchRequests();
  }, [fetchRequests]);

  const sorted = useMemo(
    () =>
      [...requests].sort(
        (a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status],
      ),
    [requests],
  );

  return { sorted, loading, setLoading, fetchRequests };
};

/** The requester and their company. */
const NameCell = ({ row }: { row: AccessRequest }) => (
  <span>
    <strong>
      {row.first_name} {row.last_name}
    </strong>
    <br />
    <small className="text-muted">{row.company}</small>
  </span>
);

/** Address and phone. */
const ContactCell = ({ row }: { row: AccessRequest }) => (
  <span className="small">
    <a href={`mailto:${row.email}`} {...repeatedTestId('staff-requests-email', row.id)}>{row.email}</a>
    {row.phone && (
      <>
        <br />
        {row.phone}
      </>
    )}
  </span>
);

/** The stated project and the start of the message. */
const ProjectCell = ({ row }: { row: AccessRequest }) => (
  <span className="small" title={row.message}>
    {row.project || '-'}
    {row.message && (
      <>
        <br />
        <span className="text-muted">
          {row.message.length > 80
            ? `${row.message.slice(0, 80)}…`
            : row.message}
        </span>
      </>
    )}
  </span>
);

/** When it came in - and who decided when. */
const CreatedCell = ({ row }: { row: AccessRequest }) => (
  <span className="small">
    {row.created || '-'}
    {row.reviewed_at && (
      <>
        <br />
        <span className="text-muted" title={row.review_note}>
          {row.reviewed_by || ''} {row.reviewed_at}
        </span>
      </>
    )}
  </span>
);

/** Approve / reject - for pending requests only. */
const DecisionButtons = ({
  row,
  onDecide,
}: {
  row: AccessRequest;
  onDecide: (row: AccessRequest, action: 'approve' | 'reject') => void;
}) => {
  const { t } = useTranslation();
  if (row.status !== 'pending') {
    return null;
  }
  return (
    <span className="d-flex gap-1">
      <Button
        size="sm"
        variant="outline-success"
        title={t('staff_requests_approve')}
        aria-label={t('staff_requests_approve')}
        onClick={() => onDecide(row, 'approve')}
        {...repeatedTestId('staff-requests-approve', row.id)}
      >
        <CheckLg size={14} />
      </Button>
      <Button
        size="sm"
        variant="outline-danger"
        title={t('staff_requests_reject')}
        aria-label={t('staff_requests_reject')}
        onClick={() => onDecide(row, 'reject')}
        {...repeatedTestId('staff-requests-reject', row.id)}
      >
        <XLg size={14} />
      </Button>
    </span>
  );
};

/** "Pending" / "all" and refresh. */
const RequestsToolbar = ({
  filter,
  onFilter,
  onRefresh,
}: {
  filter: Filter;
  onFilter: (filter: Filter) => void;
  onRefresh: () => void;
}) => {
  const { t } = useTranslation();
  return (
    <div className="d-flex gap-2">
      <ButtonGroup size="sm" data-testid="staff-requests-filter">
        <Button
          variant={filter === 'pending' ? 'primary' : 'outline-primary'}
          onClick={() => onFilter('pending')}
          {...repeatedTestId('staff-requests-filter-option', 'pending')}
        >
          {t('staff_requests_filter_pending')}
        </Button>
        <Button
          variant={filter === 'all' ? 'primary' : 'outline-primary'}
          onClick={() => onFilter('all')}
          {...repeatedTestId('staff-requests-filter-option', 'all')}
        >
          {t('staff_requests_filter_all')}
        </Button>
      </ButtonGroup>
      <Button variant="outline-secondary" size="sm" onClick={onRefresh} data-testid="staff-requests-refresh">
        <ArrowRepeat className="me-1" />
        {t('staff_refresh')}
      </Button>
    </div>
  );
};

/**
 * "Zugangsanfragen" in the staff admin: confirmed requests wait here for a
 * decision. Approving unlocks the account and grants access to the given
 * project numbers (without any it sees no project until one is shared with
 * it), rejecting deactivates it; both mail the requester. Unknown project
 * numbers refuse the approval - most likely a typo, the dialog stays open.
 */
const StaffAccessRequests = ({ onChanged }: { onChanged?: () => void }) => {
  const { t } = useTranslation();
  const [filter, setFilter] = useState<Filter>('pending');
  const { sorted, loading, setLoading, fetchRequests } = useAccessRequests(filter);
  const form = useDecision(() => {
    fetchRequests();
    onChanged?.();
  });

  const changeFilter = (value: Filter) => {
    if (value !== filter) {
      setLoading(true);
      setFilter(value);
    }
  };

  const refresh = () => {
    setLoading(true);
    fetchRequests();
  };

  const allColumns = useMemo<TableColumn<AccessRequest>[]>(
    () => [
      {
        id: 'status',
        name: t('staff_requests_col_status'),
        width: '120px',
        cell: (row) => (
          <Badge bg={STATUS_VARIANT[row.status]} {...repeatedTestId('staff-requests-status', row.id)}>
            {t(`staff_requests_status_${row.status}`)}
          </Badge>
        ),
      },
      {
        id: 'name',
        name: t('staff_requests_col_name'),
        selector: (row) => `${row.last_name}, ${row.first_name}`,
        sortable: true,
        cell: (row) => <NameCell row={row} />,
      },
      {
        id: 'contact',
        name: t('staff_requests_col_contact'),
        cell: (row) => <ContactCell row={row} />,
      },
      {
        id: 'project',
        name: t('staff_requests_col_project'),
        cell: (row) => <ProjectCell row={row} />,
      },
      {
        id: 'created',
        name: t('staff_requests_col_created'),
        width: '150px',
        selector: (row) => row.created || '',
        sortable: true,
        cell: (row) => <CreatedCell row={row} />,
      },
      {
        id: 'actions',
        name: t('staff_col_actions'),
        width: '110px',
        cell: (row) => <DecisionButtons row={row} onDecide={form.openDecision} />,
      },
    ],
    // openDecision only runs on a click - it reads the state of that moment.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [t],
  );
  // Phones: name, actions in the row, the rest in the row's expander.
  const { columns, expandable } = useMobileColumns(allColumns, ['name', 'actions']);

  return (
    <Card className="border-0 shadow-sm my-4 p-3" data-testid="staff-requests">
      <Card.Body>
        <div className="d-flex flex-wrap justify-content-between align-items-center mb-3 gap-2">
          <h5 className="mb-0">
            <PersonCheck className="me-2 text-warning" />
            {t('staff_requests_title')}
          </h5>
          <RequestsToolbar filter={filter} onFilter={changeFilter} onRefresh={refresh} />
        </div>

        <DataTable
          columns={columns}
          data={sorted}
          {...expandable}
          pagination
          paginationPerPage={10}
          progressPending={loading}
          progressComponent={
            <div className="d-flex align-items-center gap-2 text-muted py-4" data-testid="staff-requests-loading">
              <Spinner size="sm" animation="border" />
              {t('staff_loading')}
            </div>
          }
          noDataComponent={
            <div className="text-muted py-4" data-testid="staff-requests-empty">{t('staff_requests_empty')}</div>
          }
          highlightOnHover
          dense
        />
      </Card.Body>

      <DecisionModal form={form} />
    </Card>
  );
};

export default StaffAccessRequests;
