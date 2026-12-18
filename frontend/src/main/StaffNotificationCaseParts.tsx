import { useMemo, type ReactNode } from 'react';
import { Badge, Button, ButtonGroup, Modal, Table } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';

import ConfirmDialog from '../components/ui/kit/ConfirmDialog';
import ScrollShadow from '../components/ui/kit/ScrollShadow';
import SearchableDataTable, { type SearchableColumn } from '../components/ui/kit/SearchableDataTable';
import useIsMobile from '../components/ui/useIsMobile';
import { repeatedTestId } from '../testIds';

/* Types, the summary and the case dialog of the staff notification cases (StaffNotificationCases.tsx). */

export type Kind = 'offline' | 'alarm';
type Phase = 'detected' | 'notified' | 'reminder' | 'escalated' | 'recovering' | 'muted' | 'resolved';

type CaseEvent = {
  id: number;
  kind: string;
  created: string | null;
  text: string;
  data: Record<string, unknown>;
};

export type NotificationCase = {
  id: number;
  kind: Kind;
  state: 'open' | 'resolved';
  phase: Phase;
  stage: number;
  stages: number;
  location_id: number;
  project_id: number | null;
  location_name: string;
  opened_at: string | null;
  last_contact_at: string | null;
  next_contact_at: string | null;
  muted: boolean;
  muted_until: string | null;
  unreachable_since: string | null;
  acknowledged_at: string | null;
  escalation_id: number | null;
  resolved_at: string | null;
  resolution: string;
  back_since: string | null;
  devices: { id: string; label: string; last_seen: string | null; back_since: string | null }[];
  alarm_count: number;
  notified: string[];
  /** The location's switch (ProgeoLocation.notifications_disabled); null = location unknown. */
  notifications_disabled: boolean | null;
  events?: CaseEvent[];
};

export type Summary = {
  counts: Record<Kind, Record<string, number>>;
  /** Locations by their notification switch (ProgeoLocation.notifications_disabled). */
  locations?: { disabled: number; enabled: number };
  /** Messages logged but not sent in the last 24 h (disabled locations). */
  withheld_last_day?: number;
  resolved_last_day: Partial<Record<Kind, number>>;
  in_window: boolean;
  baseline_done: boolean;
  unsubscribed_last_week: number;
  no_recipients_left: number;
};

export const PHASE_VARIANT: Record<Phase, string> = {
  detected: 'secondary',
  notified: 'primary',
  reminder: 'warning',
  escalated: 'danger',
  recovering: 'info',
  muted: 'dark',
  resolved: 'success',
};

const SUMMARY_PHASES = ['open', 'detected', 'notified', 'reminder', 'escalated', 'recovering', 'muted', 'unreachable'];

/** "1234 Musterhaus" - the project number (else the location id) and the name. */
const caseLocation = (row: Pick<NotificationCase, 'project_id' | 'location_id' | 'location_name'>) =>
  `${row.project_id ?? row.location_id} ${row.location_name}`;

/** Sending window, baseline and cases without recipients. */
const SummaryModes = ({ summary }: { summary: Summary }) => {
  const { t } = useTranslation();
  return (
    <div className="d-flex flex-wrap gap-2 mb-2" data-testid="staff-notifications-modes">
      <Badge bg={summary.in_window ? 'success' : 'secondary'}>
        {summary.in_window ? t('staff_notifications_in_window') : t('staff_notifications_quiet_hours')}
      </Badge>
      {!summary.baseline_done && <Badge bg="info" text="dark">{t('staff_notifications_no_baseline')}</Badge>}
      {summary.no_recipients_left > 0 && (
        <Badge bg="danger">{t('staff_notifications_no_recipients_left', { count: summary.no_recipients_left })}</Badge>
      )}
    </div>
  );
};

/** How many locations are switched on - only those get their messages sent. */
const SummarySwitch = ({
  locations,
  withheld,
}: {
  locations: NonNullable<Summary['locations']>;
  withheld: number | undefined;
}) => {
  const { t } = useTranslation();
  return (
    <div className="staff-notifications-switch small mb-3" data-testid="staff-notifications-switch">
      <div className="d-flex flex-wrap align-items-center gap-2 mb-1">
        <Badge
          bg={locations.enabled ? 'success' : 'secondary'}
          data-testid="staff-notifications-switch-enabled"
        >
          {t('staff_notifications_switch_enabled', {
            enabled: locations.enabled,
            total: locations.enabled + locations.disabled,
          })}
        </Badge>
        {(withheld ?? 0) > 0 && (
          <Badge bg="warning" text="dark" data-testid="staff-notifications-switch-withheld">
            {t('staff_notifications_switch_withheld', { count: withheld })}
          </Badge>
        )}
        <Link to="/device/statistics/" data-testid="staff-notifications-switch-link">
          {t('staff_notifications_switch_link')}
        </Link>
      </div>
      <ul className="staff-notifications-switch-logic mb-0">
        <li>{t('staff_notifications_switch_logic_created')}</li>
        <li>{t('staff_notifications_switch_logic_sent')}</li>
        <li>{t('staff_notifications_switch_logic_system')}</li>
        <li>{t('staff_notifications_switch_logic_test')}</li>
      </ul>
    </div>
  );
};

type SummaryKinds = readonly (readonly [Kind, Record<string, number> | undefined])[];

/** The phase counts' table: an empty corner, then `head`; `children` are the rows. */
const SummaryTableFrame = ({ head, children }: { head: ReactNode; children: ReactNode }) => (
  <Table size="sm" bordered className="small staff-notifications-summary" data-testid="staff-notifications-summary">
    <thead>
      <tr>
        <th />
        {head}
      </tr>
    </thead>
    <tbody>{children}</tbody>
  </Table>
);

/** The phase counts on phones: a phase per row, offline / alarm as the two columns. */
const PhoneSummaryTable = ({ summary, kinds }: { summary: Summary; kinds: SummaryKinds }) => {
  const { t } = useTranslation();
  return (
    <SummaryTableFrame
      head={kinds.map(([name]) => (
        <th key={name} {...repeatedTestId('staff-notifications-summary-row', name)}>
          {t(`notification_kind_${name}`)}
        </th>
      ))}
    >
      {SUMMARY_PHASES.map((phase) => (
        <tr key={phase}>
          <th>{t(`staff_notifications_phase_${phase}`)}</th>
          {kinds.map(([name, counts]) => (
            <td key={name}>{counts?.[phase] ?? 0}</td>
          ))}
        </tr>
      ))}
      <tr>
        <th>{t('staff_notifications_resolved_day')}</th>
        {kinds.map(([name]) => (
          <td key={name}>{summary.resolved_last_day[name] ?? 0}</td>
        ))}
      </tr>
    </SummaryTableFrame>
  );
};

/** The phase counts on wider screens: a kind per row, a phase per column. */
const WideSummaryTable = ({ summary, kinds }: { summary: Summary; kinds: SummaryKinds }) => {
  const { t } = useTranslation();
  return (
    <SummaryTableFrame
      head={
        <>
          {SUMMARY_PHASES.map((phase) => (
            <th key={phase}>{t(`staff_notifications_phase_${phase}`)}</th>
          ))}
          <th>{t('staff_notifications_resolved_day')}</th>
        </>
      }
    >
      {kinds.map(([name, counts]) => (
        <tr key={name} {...repeatedTestId('staff-notifications-summary-row', name)}>
          <th>{t(`notification_kind_${name}`)}</th>
          {SUMMARY_PHASES.map((phase) => (
            <td key={phase}>{counts?.[phase] ?? 0}</td>
          ))}
          <td>{summary.resolved_last_day[name] ?? 0}</td>
        </tr>
      ))}
    </SummaryTableFrame>
  );
};

/** Above the cases: the modes, the location switch and the counts per phase. */
export const NotificationSummary = ({ summary }: { summary: Summary }) => {
  const isPhone = useIsMobile();
  const kinds = [['offline', summary.counts.offline], ['alarm', summary.counts.alarm]] as const;
  return (
    <>
      <SummaryModes summary={summary} />
      {summary.locations && (
        <SummarySwitch locations={summary.locations} withheld={summary.withheld_last_day} />
      )}
      {/* Ten phase columns: on phones turned on its side (a phase per
          row, offline / alarm as the two columns) so it fits; wider
          screens that still cut it off show the scroll cue. */}
      <ScrollShadow className="mb-3" testId="staff-notifications-summary-scroll">
        {isPhone ? (
          <PhoneSummaryTable summary={summary} kinds={kinds} />
        ) : (
          <WideSummaryTable summary={summary} kinds={kinds} />
        )}
      </ScrollShadow>
    </>
  );
};

/** The facts of a case: phase and stage, times, who was told, its devices or alarms. */
const CaseFacts = ({ selected }: { selected: NotificationCase }) => {
  const { t } = useTranslation();
  return (
    <dl className="row small mb-3 staff-notifications-facts">
      <dt className="col-4">{t('staff_notifications_col_phase')}</dt>
      <dd className="col-8">
        <Badge bg={PHASE_VARIANT[selected.phase] || 'secondary'}>{t(`staff_notifications_phase_${selected.phase}`)}</Badge>{' '}
        {t('staff_notifications_stage_of', { stage: selected.stage, stages: selected.stages })}
      </dd>
      <dt className="col-4">{t('staff_notifications_col_opened')}</dt>
      <dd className="col-8">{selected.opened_at || '-'}</dd>
      <dt className="col-4">{t('staff_notifications_col_next')}</dt>
      <dd className="col-8">{selected.next_contact_at || '-'}</dd>
      {selected.muted && (
        <>
          <dt className="col-4">{t('staff_notifications_muted_until')}</dt>
          <dd className="col-8">{selected.muted_until}</dd>
        </>
      )}
      {selected.escalation_id && (
        <>
          <dt className="col-4">{t('staff_notifications_escalation')}</dt>
          <dd className="col-8">#{selected.escalation_id}</dd>
        </>
      )}
      <dt className="col-4">{t('staff_notifications_notified')}</dt>
      <dd className="col-8">{selected.notified.join(', ') || '-'}</dd>
      {selected.kind === 'offline' && (
        <>
          <dt className="col-4">{t('staff_notifications_devices')}</dt>
          <dd className="col-8">
            {selected.devices.map((device) => (
              <div key={device.id}>
                {device.label} - {t('staff_notifications_last_seen', { at: device.last_seen || '-' })}
                {device.back_since && <Badge bg="success" className="ms-1">{t('staff_notifications_back')}</Badge>}
              </div>
            ))}
          </dd>
        </>
      )}
      {selected.kind === 'alarm' && (
        <>
          <dt className="col-4">{t('staff_notifications_alarms')}</dt>
          <dd className="col-8">{selected.alarm_count}</dd>
        </>
      )}
    </dl>
  );
};

export type CaseAction = (
  path: 'mute' | 'unmute' | 'close',
  body: Record<string, unknown>,
  message: string,
) => void;

/** An open case: mute (a week or until released) or release, and close. */
const CaseActions = ({
  selected,
  busy,
  act,
  onAskClose,
}: {
  selected: NotificationCase;
  busy: boolean;
  act: CaseAction;
  onAskClose: () => void;
}) => {
  const { t } = useTranslation();
  return (
    <Modal.Footer>
      <ButtonGroup size="sm">
        {selected.muted ? (
          <Button
            variant="outline-primary"
            disabled={busy}
            onClick={() => act('unmute', {}, t('staff_notifications_unmuted'))}
            data-testid="staff-notifications-unmute"
          >
            {t('staff_notifications_unmute')}
          </Button>
        ) : (
          <>
            <Button
              variant="outline-secondary"
              disabled={busy}
              onClick={() => act('mute', { days: 7 }, t('staff_notifications_muted'))}
              data-testid="staff-notifications-mute-week"
            >
              {t('staff_notifications_mute_week')}
            </Button>
            <Button
              variant="outline-secondary"
              disabled={busy}
              onClick={() => act('mute', { days: null }, t('staff_notifications_muted'))}
              data-testid="staff-notifications-mute"
            >
              {t('staff_notifications_mute')}
            </Button>
          </>
        )}
      </ButtonGroup>
      <Button
        variant="outline-danger"
        size="sm"
        disabled={busy}
        onClick={onAskClose}
        data-testid="staff-notifications-close"
      >
        {t('staff_notifications_close')}
      </Button>
    </Modal.Footer>
  );
};

/** The case's protocol: what happened when, in the order the server gives. */
const CaseEvents = ({ events }: { events: CaseEvent[] }) => {
  const { t } = useTranslation();
  const columns = useMemo<SearchableColumn<CaseEvent>[]>(
    () => [
      {
        id: 'time',
        name: t('staff_notifications_col_time'),
        selector: (row) => row.created || '',
        sortable: true,
        width: '160px',
        cell: (row) => (
          <span className="text-muted" {...repeatedTestId('staff-notifications-event', row.id)}>
            {row.created}
          </span>
        ),
      },
      {
        id: 'kind',
        name: t('staff_notifications_col_kind'),
        selector: (row) => t(`staff_notifications_event_${row.kind}`),
        sortable: true,
        width: '180px',
      },
      {
        id: 'entry',
        name: t('staff_notifications_col_entry'),
        selector: (row) => row.text,
        sortable: true,
        wrap: true,
        grow: 3,
      },
    ],
    [t],
  );
  return (
    <SearchableDataTable
      columns={columns}
      data={events}
      keyField="id"
      hideSearch
      dense
      mobileColumns={['time', 'kind']}
      testId="staff-notifications-events"
    />
  );
};

/** The content of the case dialog: facts, protocol, the actions ("close" asks first). */
export const CaseDetail = ({
  selected,
  busy,
  act,
  askClose,
  onAskClose,
}: {
  selected: NotificationCase;
  busy: boolean;
  act: CaseAction;
  askClose: boolean;
  onAskClose: (ask: boolean) => void;
}) => {
  const { t } = useTranslation();
  return (
    <>
      <Modal.Header closeButton>
        <Modal.Title className="fs-6">
          {t(`notification_kind_${selected.kind}`)} · {caseLocation(selected)}
        </Modal.Title>
      </Modal.Header>
      <Modal.Body>
        <CaseFacts selected={selected} />
        <h6>{t('staff_notifications_protocol')}</h6>
        <CaseEvents events={selected.events || []} />
      </Modal.Body>
      {selected.state === 'open' && (
        <CaseActions selected={selected} busy={busy} act={act} onAskClose={() => onAskClose(true)} />
      )}
      <ConfirmDialog
        show={askClose}
        title={t('staff_notifications_close_confirm_title')}
        message={t('staff_notifications_close_confirm', {
          kind: t(`notification_kind_${selected.kind}`),
          location: caseLocation(selected),
        })}
        confirmLabel={t('staff_notifications_close')}
        cancelLabel={t('staff_cancel')}
        onConfirm={() => {
          onAskClose(false);
          act('close', {}, t('staff_notifications_closed'));
        }}
        onCancel={() => onAskClose(false)}
        testId="staff-notifications-close-dialog"
      />
    </>
  );
};
