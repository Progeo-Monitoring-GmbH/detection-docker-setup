import { useCallback, useEffect, useMemo, useState } from 'react';
import { Badge, Button, ButtonGroup, Card, Form, Modal, Spinner } from 'react-bootstrap';
import { ArrowRepeat, BellFill, BellSlashFill, Trash3Fill } from 'react-bootstrap-icons';
import DataTable from 'react-data-table-component';
import type { TableColumn } from 'react-data-table-component';
import { useSnackbar } from 'notistack';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';

import { useAuth } from '../../hooks/CoreAuthProvider';
import axiosConfig from '../axiosConfig';
import { showRequestError, showSuccessBar } from '../components/ui/Snackbar.jsx';
import { useMobileColumns } from '../components/ui/kit/mobileTable';
import { repeatedTestId } from '../testIds';
import {
  LocationFlagIcons,
  LOCATION_OFF_CLASS,
  isLocationOff,
  locationOffRowStyle,
  useLocationFlags,
  type LocationFlags,
} from '../components/location/locationFlags';
import {
  CaseDetail,
  NotificationSummary,
  PHASE_VARIANT,
  type CaseAction,
  type Kind,
  type NotificationCase,
  type Summary,
} from './StaffNotificationCaseParts';
import './StaffNotificationCases.css';
import StaffNotificationTimeline from './StaffNotificationTimeline';
import { locationPagePath } from './portalNav';

type CaseState = 'open' | 'resolved' | 'all';
type CaseView = 'list' | 'timeline';

/** List or "Zeitstrahl" - kept in the URL (?view=timeline), the other params stay. */
const useCaseView = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const view: CaseView = searchParams.get('view') === 'timeline' ? 'timeline' : 'list';
  const setView = (next: CaseView) => {
    const params = new URLSearchParams(searchParams);
    if (next === 'timeline') {
      params.set('view', 'timeline');
    } else {
      params.delete('view');
    }
    setSearchParams(params, { replace: true });
  };
  return { view, setView };
};

/** The cases of a state and kind, and the summary - loaded again with every filter change. */
const useNotificationCases = (state: CaseState, kind: '' | Kind) => {
  const { t } = useTranslation();
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const [summary, setSummary] = useState<Summary | null>(null);
  const [cases, setCases] = useState<NotificationCase[]>([]);
  const [loading, setLoading] = useState(true);

  const fetchCases = useCallback(() => {
    const query = new URLSearchParams({ state });
    if (kind) {
      query.set('kind', kind);
    }
    void axiosConfig.perform_get(
      auth,
      `/v1/notification-case/?${query.toString()}`,
      (result) => {
        setCases((result?.data?.cases || []) as NotificationCase[]);
        setLoading(false);
      },
      (error) => {
        showRequestError(enqueueSnackbar, t('staff_notifications_load_error'), error);
        setLoading(false);
      },
    );
    void axiosConfig.perform_get(
      auth,
      '/v1/notification-case/summary/',
      (result) => setSummary(result?.data as Summary),
      () => undefined,
    );
  }, [auth, enqueueSnackbar, kind, state, t]);

  useEffect(() => {
    fetchCases();
  }, [fetchCases]);

  return { summary, cases, loading, fetchCases };
};

/** The opened case and the staff actions on it (mute / release / close). */
const useCaseDetail = (onChanged: () => void) => {
  const { t } = useTranslation();
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const [selected, setSelected] = useState<NotificationCase | null>(null);
  const [busy, setBusy] = useState(false);
  // "Close case" asks first (a ConfirmDialog inside the case's modal).
  const [askClose, setAskClose] = useState(false);

  const openCase = (row: Pick<NotificationCase, 'id'>) => {
    void axiosConfig.perform_get(
      auth,
      `/v1/notification-case/${row.id}/`,
      (result) => setSelected(result?.data?.case as NotificationCase),
      (error) => showRequestError(enqueueSnackbar, t('staff_notifications_load_error'), error),
    );
  };

  const act: CaseAction = (path, body, message) => {
    if (!selected) {
      return;
    }
    setBusy(true);
    void axiosConfig.perform_post(
      auth,
      `/v1/notification-case/${selected.id}/${path}/`,
      body,
      (result) => {
        setBusy(false);
        setSelected(result?.data?.case as NotificationCase);
        showSuccessBar(enqueueSnackbar, message);
        onChanged();
      },
      (error) => {
        setBusy(false);
        showRequestError(enqueueSnackbar, t('staff_notifications_action_error'), error);
      },
    );
  };

  const close = () => {
    setSelected(null);
    setAskClose(false);
  };

  return { selected, busy, askClose, setAskClose, openCase, act, close };
};

/** The case table's columns - `flagsFor` gives a row's location flags (from `flagsOf`, the store). */
const useCaseColumns = (
  flagsFor: (row: NotificationCase) => LocationFlags,
  flagsOf: ReturnType<typeof useLocationFlags>['flagsOf'],
) => {
  const { t } = useTranslation();
  return useMemo<TableColumn<NotificationCase>[]>(
    () => [
      {
        id: 'kind',
        name: t('staff_notifications_col_kind'),
        width: '100px',
        cell: (row) => (
          <Badge bg={row.kind === 'alarm' ? 'danger' : 'secondary'} {...repeatedTestId('staff-notifications-kind', row.id)}>
            {t(`notification_kind_${row.kind}`)}
          </Badge>
        ),
      },
      {
        id: 'project',
        name: t('staff_notifications_col_project'),
        selector: (row) => `${row.project_id ?? row.location_id} ${row.location_name}`,
        sortable: true,
        cell: (row) => (
          <span className="small">
            <LocationFlagIcons flags={flagsFor(row)} testKey={`case-${row.id}`} />
            <Link to={locationPagePath({ id: row.location_id, project_id: row.project_id })} onClick={(event) => event.stopPropagation()}>
              {row.project_id ?? row.location_id}
            </Link>{' '}
            {row.location_name}
          </span>
        ),
      },
      {
        id: 'phase',
        name: t('staff_notifications_col_phase'),
        width: '190px',
        cell: (row) => (
          <span className="d-flex flex-wrap gap-1" {...repeatedTestId('staff-notifications-phase', row.id)}>
            <Badge bg={PHASE_VARIANT[row.phase] || 'secondary'}>{t(`staff_notifications_phase_${row.phase}`)}</Badge>
            {row.unreachable_since && <Badge bg="danger">{t('staff_notifications_unreachable')}</Badge>}
            {row.acknowledged_at && row.state === 'open' && <Badge bg="info" text="dark">{t('staff_notifications_acknowledged')}</Badge>}
          </span>
        ),
      },
      {
        id: 'stage',
        name: t('staff_notifications_col_stage'),
        width: '80px',
        selector: (row) => row.stage,
        sortable: true,
        format: (row) => `${row.stage}/${row.stages}`,
      },
      {
        id: 'opened',
        name: t('staff_notifications_col_opened'),
        width: '140px',
        selector: (row) => row.opened_at || '',
      },
      {
        id: 'next',
        name: t('staff_notifications_col_next'),
        width: '140px',
        selector: (row) => (row.state === 'open' ? row.next_contact_at || '-' : row.resolved_at || '-'),
      },
    ],
    // flagsFor reads the flags store - a new value re-renders this component.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [t, flagsOf],
  );
};

/** Which cases: open / resolved / all, and of which kind - with the legend of the striped rows. */
const CaseFilters = ({
  state,
  onState,
  kind,
  onKind,
}: {
  state: CaseState;
  onState: (state: CaseState) => void;
  kind: '' | Kind;
  onKind: (kind: '' | Kind) => void;
}) => {
  const { t } = useTranslation();
  return (
    <div className="d-flex flex-wrap gap-2 mb-2">
      <Form.Select
        size="sm"
        className="staff-notifications-filter"
        value={state}
        onChange={(event) => onState(event.target.value as CaseState)}
        data-testid="staff-notifications-state"
      >
        <option value="open">{t('staff_notifications_state_open')}</option>
        <option value="resolved">{t('staff_notifications_state_resolved')}</option>
        <option value="all">{t('staff_notifications_state_all')}</option>
      </Form.Select>
      <Form.Select
        size="sm"
        className="staff-notifications-filter"
        value={kind}
        onChange={(event) => onKind(event.target.value as '' | Kind)}
        data-testid="staff-notifications-kind-filter"
      >
        <option value="">{t('staff_notifications_kind_all')}</option>
        <option value="offline">{t('notification_kind_offline')}</option>
        <option value="alarm">{t('notification_kind_alarm')}</option>
      </Form.Select>
      <span className="small staff-notifications-legend" data-testid="staff-notifications-legend">
        <span className={`staff-notifications-legend-swatch ${LOCATION_OFF_CLASS}`} aria-hidden="true" />
        {t('location_flag_legend')}
        <BellSlashFill size={11} className="ms-2 me-1" />
        {t('location_flag_notifications_off')}
        <Trash3Fill size={11} className="ms-2 me-1" />
        {t('location_flag_purgeable')}
      </span>
    </div>
  );
};

/** "Liste" / "Zeitstrahl" - the two views of the cases. */
const ViewSwitch = ({ view, onView }: { view: CaseView; onView: (view: CaseView) => void }) => {
  const { t } = useTranslation();
  return (
    <ButtonGroup size="sm" aria-label={t('staff_timeline_view')}>
      {(['list', 'timeline'] as CaseView[]).map((key) => (
        <Button
          key={key}
          variant="outline-secondary"
          active={key === view}
          onClick={() => onView(key)}
          {...repeatedTestId('staff-notifications-view', key)}
        >
          {t(`staff_timeline_view_${key}`)}
        </Button>
      ))}
    </ButtonGroup>
  );
};

/**
 * "Benachrichtigungen" in the staff admin: in which phase every location's
 * notification case is (offline / alarm, helper/notification_cases.py) -
 * detected, notified, reminders, escalated, recovering, muted - with its
 * protocol, and the staff actions mute / release / close. On top: how many
 * locations are switched on - only those get their messages sent.
 * `onOpenCount` hears the open cases of every kind with each summary (the
 * number on the tab of /staff/, kept current after a case was closed).
 * Two views: the list, and the "Zeitstrahl" (?view=timeline,
 * StaffNotificationTimeline) - both open a case in the same modal.
 */
const StaffNotificationCases = ({
  onOpenCount,
}: {
  onOpenCount?: (count: number) => void;
} = {}) => {
  const { t } = useTranslation();
  const [state, setState] = useState<CaseState>('open');
  const [kind, setKind] = useState<'' | Kind>('');
  const { summary, cases, loading, fetchCases } = useNotificationCases(state, kind);
  const { view, setView } = useCaseView();
  // Bumped by "Aktualisieren" and after a staff action: the Zeitstrahl loads again.
  const [timelineReload, setTimelineReload] = useState(0);
  const refresh = useCallback(() => {
    fetchCases();
    setTimelineReload((count) => count + 1);
  }, [fetchCases]);
  const detail = useCaseDetail(refresh);
  useEffect(() => {
    if (summary?.counts) {
      onOpenCount?.(Object.values(summary.counts).reduce((sum, counts) => sum + (counts?.open ?? 0), 0));
    }
  }, [summary, onOpenCount]);
  // Cases of a switched-off location (notifications off, marked purgeable):
  // the striped rows of every location table - the store, until it answers
  // the case's own notification switch.
  const { flagsOf } = useLocationFlags(cases.map((row) => row.location_id));
  const flagsFor = (row: NotificationCase): LocationFlags => ({
    notifications_disabled: row.notifications_disabled,
    purgeable: null,
    ...flagsOf(row.location_id),
  });

  // /staff/?case=<id> (e.g. from the Alarmablauf of /escalations/): that
  // case's detail right away, the list in view behind it.
  const [searchParams] = useSearchParams();
  const linkedCase = Number(searchParams.get('case'));
  useEffect(() => {
    if (!Number.isInteger(linkedCase) || linkedCase <= 0) {
      return;
    }
    detail.openCase({ id: linkedCase });
    document.querySelector('[data-testid="staff-notifications"]')?.scrollIntoView({ block: 'start' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linkedCase]);

  const allColumns = useCaseColumns(flagsFor, flagsOf);
  // Phones: kind, project in the row, the rest in the row's expander.
  const { columns, expandable } = useMobileColumns(allColumns, ['kind', 'project']);

  return (
    <Card className="border-0 shadow-sm my-4 p-3" data-testid="staff-notifications">
      <Card.Body>
        <div className="d-flex flex-wrap justify-content-between align-items-center mb-3 gap-2">
          <h5 className="mb-0">
            <BellFill className="me-2 text-warning" />
            {t('staff_notifications_title')}
          </h5>
          <div className="d-flex flex-wrap gap-2">
            <ViewSwitch view={view} onView={setView} />
            <Button variant="outline-secondary" size="sm" onClick={refresh} data-testid="staff-notifications-refresh">
              <ArrowRepeat className="me-1" />
              {t('staff_refresh')}
            </Button>
          </div>
        </div>

        {summary && <NotificationSummary summary={summary} />}

        {view === 'timeline' ? (
          <StaffNotificationTimeline reload={timelineReload} onOpenCase={(id) => detail.openCase({ id })} />
        ) : (
          <>
            <CaseFilters state={state} onState={setState} kind={kind} onKind={setKind} />

            <DataTable
              columns={columns}
              data={cases}
              {...expandable}
              pagination
              paginationPerPage={15}
              progressPending={loading}
              progressComponent={
                <div className="d-flex align-items-center gap-2 text-muted py-4">
                  <Spinner size="sm" animation="border" />
                  {t('staff_loading')}
                </div>
              }
              noDataComponent={<div className="text-muted py-3">{t('staff_notifications_empty')}</div>}
              onRowClicked={detail.openCase}
              conditionalRowStyles={[locationOffRowStyle((row: NotificationCase) => isLocationOff(flagsFor(row)))]}
              highlightOnHover
              pointerOnHover
              dense
            />
          </>
        )}
      </Card.Body>

      <Modal
        show={detail.selected != null}
        onHide={detail.close}
        size="lg"
        data-testid="staff-notifications-detail"
      >
        {detail.selected && (
          <CaseDetail
            selected={detail.selected}
            busy={detail.busy}
            act={detail.act}
            askClose={detail.askClose}
            onAskClose={detail.setAskClose}
          />
        )}
      </Modal>
    </Card>
  );
};

export default StaffNotificationCases;
