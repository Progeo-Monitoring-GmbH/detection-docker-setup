import type { ReactNode } from 'react';
import { Badge, Button, ButtonGroup, OverlayTrigger, Popover } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';

import { repeatedTestId } from '../testIds';
import { mailOutcome, type FlowCase, type FlowPlanned, type FlowSent } from './alarmFlow';
import { formatDate, formatRelativeTime, formatTimeUntil } from './dateFormat';
import {
  GANTT_RANGES,
  axisTicks,
  caseSegments,
  muteStartOf,
  placeAt,
  placeSpan,
  quietBands,
  rangeOf,
  type ActivityAnswer,
  type GanttPhase,
  type GanttRange,
} from './staffTimeline';

const PHASES: GanttPhase[] = ['detected', 'notified', 'reminder', 'escalated', 'recovering', 'muted'];

const caseLabel = (flow: Pick<FlowCase, 'project_id' | 'location_id' | 'location_name'>) =>
  `${flow.project_id ?? flow.location_id} · ${flow.location_name}`;

/** A point on a row with its popover - hover or focus shows when and to whom. */
const Mark = ({
  left,
  className,
  label,
  title,
  children,
  testId,
}: {
  left: number;
  className: string;
  label: string;
  title: string;
  children: ReactNode;
  testId: { 'data-testid': string };
}) => (
  <OverlayTrigger
    placement="top"
    trigger={['hover', 'focus']}
    overlay={
      <Popover className="staff-timeline-popover">
        <Popover.Header as="div" className="fw-semibold">
          {title}
        </Popover.Header>
        <Popover.Body>{children}</Popover.Body>
      </Popover>
    }
  >
    {/* The row opens the case - the point only explains itself. */}
    <span
      tabIndex={0}
      className={`staff-gantt-mark ${className}`}
      style={{ left: `${left}%` }}
      aria-label={title}
      {...testId}
    >
      {label}
    </span>
  </OverlayTrigger>
);

const SentDetail = ({ point }: { point: FlowSent }) => {
  const { t } = useTranslation();
  return (
    <>
      <div className="text-muted">{formatRelativeTime(point.at)}</div>
      {point.text && <div className="mt-1">{point.text}</div>}
      {point.withheld && <div className="mt-1 text-warning-emphasis">{t('flow_withheld_sent')}</div>}
      {point.mails.length > 0 && (
        <ul className="staff-timeline-recipients">
          {point.mails.map((mail) => (
            <li key={`${mail.address}-${mail.status}`}>
              <strong>{mail.name || mail.address}</strong>{' '}
              <span className={`staff-timeline-mail-${mailOutcome(mail.status)}`}>
                {t(`flow_mail_${mail.status}`, { defaultValue: mail.status })}
              </span>
            </li>
          ))}
        </ul>
      )}
      {(point.sms > 0 || point.messenger > 0) && (
        <div className="mt-1">
          {point.sms > 0 && `${t('flow_channel_sms')}: ${point.sms} `}
          {point.messenger > 0 && `${t('flow_channel_messenger')}: ${point.messenger}`}
        </div>
      )}
      {point.recipients === 0 && !point.withheld && <div className="mt-1 text-danger">{t('flow_reached_nobody')}</div>}
    </>
  );
};

const PlannedDetail = ({ point }: { point: FlowPlanned }) => {
  const { t } = useTranslation();
  const moved = point.at != null && point.at !== point.due_at;
  return (
    <>
      <div>
        {point.at == null ? (
          t('flow_muted_forever')
        ) : (
          <>
            <strong>
              {formatDate(point.at, 'weekdayDayMonth')} {formatDate(point.at, 'time')}
            </strong>{' '}
            ({formatTimeUntil(point.at)})
          </>
        )}
      </div>
      {moved && (
        <div className="text-muted">
          {t('staff_timeline_due_moved', {
            due: `${formatDate(point.due_at, 'weekdayDayMonth')} ${formatDate(point.due_at, 'time')}`,
          })}
        </div>
      )}
      {point.overdue && <div className="text-muted">{t('flow_overdue')}</div>}
      {point.paused && <div className="text-muted">{t('flow_paused')}</div>}
      {point.withheld && <div className="text-warning-emphasis">{t('flow_withheld_planned')}</div>}
      {point.escalation && <div>{t('flow_escalation')}</div>}
      {!point.customer && <div className="text-muted">{t('flow_team_only')}</div>}
      {point.customer && (
        <ul className="staff-timeline-recipients">
          {point.recipients.length === 0 && <li>{t('flow_recipients_none')}</li>}
          {point.recipients.map((recipient) => (
            <li key={recipient.name}>
              <strong>{recipient.name}</strong> (
              {recipient.channels.map((channel) => t(`flow_channel_${channel}`)).join(', ')})
            </li>
          ))}
          {point.objektleitung && <li>{t('flow_objektleitung')}</li>}
        </ul>
      )}
    </>
  );
};

/** One open case: its phases as bars, its stages as points - a click opens the case. */
const GanttRow = ({
  flow,
  activity,
  now,
  start,
  end,
  onOpenCase,
}: {
  flow: FlowCase;
  activity: ActivityAnswer;
  now: number;
  start: number;
  end: number;
  onOpenCase: (id: number) => void;
}) => {
  const { t } = useTranslation();
  const segments = caseSegments(flow, now, muteStartOf(flow.id, activity.events));
  // The number of each sent point (1, 2, ...) - shown when it has no stage.
  const sentNumbers = new Map<number, number>();
  flow.points.forEach((point, index) => {
    if (point.type === 'sent') {
      sentNumbers.set(index, sentNumbers.size + 1);
    }
  });
  return (
    <div
      role="button"
      tabIndex={0}
      className="staff-gantt-row"
      onClick={() => onOpenCase(flow.id)}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onOpenCase(flow.id);
        }
      }}
      {...repeatedTestId('staff-gantt-row', flow.id)}
    >
      <div className="staff-gantt-label">
        <Badge bg={flow.kind === 'alarm' ? 'danger' : 'secondary'}>{t(`notification_kind_${flow.kind}`)}</Badge>
        <div className="staff-gantt-name">
          <div className="staff-gantt-title">{caseLabel(flow)}</div>
          <div className="staff-gantt-meta">
            {/* Phones: the kind here instead of the badge. */}
            <span className="staff-gantt-kind-text">{t(`notification_kind_${flow.kind}`)} · </span>
            {t('flow_stage_of', { stage: flow.stage, stages: flow.stages })} ·{' '}
            {t(`staff_notifications_phase_${flow.phase}`)}
          </div>
        </div>
      </div>
      <div className="staff-gantt-track">
        {segments.map((segment) => {
          const place = placeSpan(segment.start, segment.end, start, end);
          return (
            place && (
              <div
                key={`${segment.phase}-${segment.start}`}
                className={`staff-gantt-segment staff-gantt-phase-${segment.phase}`}
                style={{ left: `${place.left}%`, width: `${place.width}%` }}
                title={t(`staff_notifications_phase_${segment.phase}`)}
              />
            )
          );
        })}
        {flow.points.map((point, index) => {
          if (point.type === 'sent') {
            const sentIndex = sentNumbers.get(index) ?? 0;
            const left = placeAt(Date.parse(point.at), start, end);
            return (
              left != null && (
                <Mark
                  key={`sent-${index}`}
                  left={left}
                  className={point.escalation ? 'staff-gantt-mark-escalation' : 'staff-gantt-mark-sent'}
                  label={String(point.stage ?? sentIndex)}
                  title={`${point.escalation ? t('flow_sent_escalation', { stage: point.stage ?? sentIndex }) : t('flow_sent', { stage: point.stage ?? sentIndex })} · ${formatDate(point.at, 'dayMonthTime')}`}
                  testId={repeatedTestId('staff-gantt-sent', `${flow.id}-${index}`)}
                >
                  <SentDetail point={point} />
                </Mark>
              )
            );
          }
          if (point.type === 'planned') {
            const left = placeAt(Date.parse(point.at ?? point.due_at), start, end);
            return (
              left != null && (
                <Mark
                  key={`planned-${index}`}
                  left={left}
                  className={`staff-gantt-mark-planned${point.at == null ? ' staff-gantt-mark-paused' : ''}`}
                  label={String(point.stage)}
                  title={`${t('flow_planned', { stage: point.stage })} · ${t(point.stage === 1 ? 'flow_planned_first' : 'flow_planned_reminder')}`}
                  testId={repeatedTestId('staff-gantt-planned', `${flow.id}-${index}`)}
                >
                  <PlannedDetail point={point} />
                </Mark>
              )
            );
          }
          return null;
        })}
        {flow.acknowledged_at && placeAt(Date.parse(flow.acknowledged_at), start, end) != null && (
          <span
            className="staff-gantt-mark staff-gantt-mark-done"
            style={{
              left: `${placeAt(Date.parse(flow.acknowledged_at), start, end)}%`,
            }}
            title={t('flow_acknowledged', {
              when: formatDate(flow.acknowledged_at, 'dayMonthTime'),
            })}
          >
            ✓
          </span>
        )}
      </div>
    </div>
  );
};

/**
 * The open cases as a Gantt chart: one case per row on one time axis - its
 * phases as coloured bars (the colours of the phase badges), the stages sent
 * as filled points, the planned ones dashed; hatched the hours no offline
 * stage goes out, the orange line is now. A click on a row opens the case.
 */
const StaffNotificationGantt = ({
  cases,
  activity,
  now,
  range,
  onRange,
  onOpenCase,
}: {
  cases: FlowCase[];
  activity: ActivityAnswer;
  now: number;
  range: GanttRange;
  onRange: (range: GanttRange) => void;
  onOpenCase: (id: number) => void;
}) => {
  const { t } = useTranslation();
  const { start, end } = rangeOf(range, now);
  const nowLeft = placeAt(now, start, end) ?? 0;
  const { start_hour: startHour, end_hour: endHour } = activity.window;
  return (
    <section className="staff-timeline-section" data-testid="staff-gantt">
      <div className="staff-timeline-toolbar">
        <h6 className="staff-timeline-heading mb-0">{t('staff_timeline_gantt_title')}</h6>
        <ButtonGroup size="sm" aria-label={t('staff_timeline_range')}>
          {(Object.keys(GANTT_RANGES) as GanttRange[]).map((key) => (
            <Button
              key={key}
              variant="outline-secondary"
              active={key === range}
              onClick={() => onRange(key)}
              {...repeatedTestId('staff-gantt-range', key)}
            >
              {t(`staff_timeline_range_${key}`)}
            </Button>
          ))}
        </ButtonGroup>
      </div>

      <div className="staff-timeline-legend small">
        {PHASES.map((phase) => (
          <span key={phase} className="staff-timeline-legend-item">
            <span className={`staff-timeline-swatch staff-gantt-phase-${phase}`} aria-hidden="true" />
            {t(`staff_notifications_phase_${phase}`)}
          </span>
        ))}
        <span className="staff-timeline-legend-item">
          <span className="staff-gantt-mark staff-gantt-mark-sent staff-gantt-mark-legend" aria-hidden="true" />
          {t('staff_timeline_legend_sent')}
        </span>
        <span className="staff-timeline-legend-item">
          <span className="staff-gantt-mark staff-gantt-mark-planned staff-gantt-mark-legend" aria-hidden="true" />
          {t('staff_timeline_legend_planned')}
        </span>
        <span className="staff-timeline-legend-item">
          <span className="staff-timeline-swatch staff-gantt-quiet-swatch" aria-hidden="true" />
          {t('staff_timeline_legend_quiet', { from: endHour, to: startHour })}
        </span>
      </div>

      {cases.length === 0 ? (
        <div className="text-muted py-3" data-testid="staff-gantt-empty">
          {t('flow_empty')}
        </div>
      ) : (
        <div className="staff-gantt-scroll">
          <div className="staff-gantt">
            <div className="staff-gantt-axis">
              <div className="staff-gantt-label staff-gantt-axis-label">{t('staff_timeline_axis_label')}</div>
              <div className="staff-gantt-track">
                {axisTicks(range, start, end).map((tick) => (
                  <span key={tick} className="staff-gantt-tick" style={{ left: `${placeAt(tick, start, end)}%` }}>
                    {range === '24h' ? formatDate(tick, 'time') : formatDate(tick, 'weekdayDayMonth')}
                  </span>
                ))}
              </div>
            </div>
            <div className="staff-gantt-body">
              {cases.map((flow) => (
                <GanttRow
                  key={flow.id}
                  flow={flow}
                  activity={activity}
                  now={now}
                  start={start}
                  end={end}
                  onOpenCase={onOpenCase}
                />
              ))}
              <div className="staff-gantt-overlay" aria-hidden="true">
                {quietBands(start, end, activity.window).map(([from, to]) => {
                  const place = placeSpan(from, to, start, end);
                  return (
                    place && (
                      <div
                        key={from}
                        className="staff-gantt-quiet"
                        style={{
                          left: `${place.left}%`,
                          width: `${place.width}%`,
                        }}
                      />
                    )
                  );
                })}
                <div className="staff-gantt-now" style={{ left: `${nowLeft}%` }}>
                  <span className="staff-gantt-now-label">{t('flow_now', { time: formatDate(now, 'time') })}</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
      <p className="staff-timeline-note mt-2 mb-0">{t('staff_timeline_gantt_hint')}</p>
    </section>
  );
};

export default StaffNotificationGantt;
