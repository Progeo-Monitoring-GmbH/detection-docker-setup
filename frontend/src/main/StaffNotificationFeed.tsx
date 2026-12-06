import { useState } from 'react';
import { Badge, Button, ButtonGroup } from 'react-bootstrap';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';

import { repeatedTestId } from '../testIds';
import { relativeDay, type FlowCase } from './alarmFlow';
import { formatDate, formatRelativeTime, formatTimeUntil } from './dateFormat';
import {
  FEED_FILTERS,
  dayGroups,
  dayStats,
  nextRuns,
  type ActivityAnswer,
  type ActivityEvent,
  type FeedFilter,
  type PlannedEntry,
} from './staffTimeline';

/** Entries shown at first and added with every "more". */
const PAGE = 60;
/** The planned stages listed on top at most. */
const PLANNED_SHOWN = 8;

const where = (row: { project_id: number | null; location_id: number; location_name: string }) =>
  `${row.project_id ?? row.location_id} · ${row.location_name}`;

/** "heute 15:00" / "morgen 07:00" / "Mo 07.12. 07:00". */
const whenText = (t: TFunction, at: number, now: number) => {
  const iso = new Date(at).toISOString();
  const day = relativeDay(iso, now);
  const time = formatDate(at, 'time');
  return day ? t(`flow_day_${day}`, { time }) : `${formatDate(at, 'weekdayDayMonth')} ${time}`;
};

/** The dot of an entry: what happened, in the colours of the Gantt's phases. */
const DOT_CLASS: Partial<Record<ActivityEvent['kind'], string>> = {
  opened: 'detected',
  reopened: 'detected',
  stage: 'notified',
  online_mail: 'recovering',
  escalated: 'escalated',
  muted: 'muted',
  unmuted: 'muted',
  bounce: 'problem',
  unreachable: 'problem',
  unsubscribed: 'problem',
  acknowledged: 'done',
  resolved: 'done',
};

const FeedEntry = ({
  time,
  kind,
  title,
  what,
  detail,
  relative,
  dot,
  planned,
  onClick,
  testId,
}: {
  time: string;
  kind: 'alarm' | 'offline';
  title: string;
  what: string;
  detail: string;
  relative: string;
  dot: string;
  planned?: boolean;
  onClick: () => void;
  testId: { 'data-testid': string };
}) => {
  const { t } = useTranslation();
  return (
    <li className={`staff-feed-entry${planned ? ' staff-feed-entry-planned' : ''}`}>
      <button type="button" className="staff-feed-button" onClick={onClick} {...testId}>
        <span className="staff-feed-time">{time}</span>
        <span className="staff-feed-rail" aria-hidden="true">
          <span className={`staff-feed-dot staff-feed-dot-${planned ? 'planned' : dot}`} />
        </span>
        <span className="staff-feed-body">
          <span className="staff-feed-line">
            <Badge bg={kind === 'alarm' ? 'danger' : 'secondary'}>{t(`notification_kind_${kind}`)}</Badge>
            <strong>{title}</strong>
            <span>{what}</span>
          </span>
          {detail && <span className="staff-feed-detail">{detail}</span>}
        </span>
        <span className="staff-feed-relative">{relative}</span>
      </button>
    </li>
  );
};

/** The side panel: the next send runs and what the last 24 hours brought. */
const FeedAside = ({ planned, activity, now }: { planned: PlannedEntry[]; activity: ActivityAnswer; now: number }) => {
  const { t } = useTranslation();
  const runs = nextRuns(planned);
  const stats = dayStats(activity.events, now);
  return (
    <aside className="staff-feed-aside">
      <div className="staff-feed-panel" data-testid="staff-feed-runs">
        <h6>{t('staff_timeline_runs_title')}</h6>
        {runs.length === 0 && <div className="text-muted small">{t('flow_next_none')}</div>}
        {runs.map((run) => (
          <div key={run.at} className="staff-feed-panel-row">
            <div className="staff-feed-panel-text">
              <div className="fw-semibold">{whenText(t, run.at, now)}</div>
              <div className="staff-feed-detail text-truncate">
                {[...new Set(run.entries.map((entry) => entry.flow.location_name))].join(', ')}
              </div>
            </div>
            <strong className="text-nowrap">{t('staff_timeline_stage_count', { count: run.entries.length })}</strong>
          </div>
        ))}
      </div>
      <div className="staff-feed-panel" data-testid="staff-feed-stats">
        <h6>{t('staff_timeline_stats_title')}</h6>
        {(Object.keys(stats) as Array<keyof typeof stats>).map((key) => (
          <div key={key} className="staff-feed-panel-stat">
            <span>{t(`staff_timeline_stat_${key}`)}</span>
            <strong {...repeatedTestId('staff-feed-stat', key)}>{stats[key]}</strong>
          </div>
        ))}
      </div>
    </aside>
  );
};

/**
 * The protocol of every case by day, newest on top - above it what the
 * sender does next ("Geplant"). Filters: everything, what was sent,
 * escalations, delivery problems, what staff did. A click on an entry opens
 * its case.
 */
const StaffNotificationFeed = ({
  events,
  planned,
  activity,
  now,
  onOpenCase,
}: {
  /** The protocol, already filtered to the kind of case. */
  events: ActivityEvent[];
  planned: PlannedEntry[];
  activity: ActivityAnswer;
  now: number;
  onOpenCase: (id: number) => void;
}) => {
  const { t } = useTranslation();
  const [filter, setFilter] = useState<FeedFilter>('all');
  const [shown, setShown] = useState(PAGE);
  const matching = events.filter(FEED_FILTERS[filter]);
  const groups = dayGroups(matching.slice(0, shown));
  const upcoming = filter === 'all' || filter === 'sent' ? planned.slice(0, PLANNED_SHOWN) : [];

  return (
    <section className="staff-timeline-section" data-testid="staff-feed">
      <div className="staff-timeline-toolbar">
        <h6 className="staff-timeline-heading mb-0">{t('staff_timeline_feed_title')}</h6>
        <ButtonGroup size="sm" className="flex-wrap" aria-label={t('staff_timeline_feed_title')}>
          {(Object.keys(FEED_FILTERS) as FeedFilter[]).map((key) => (
            <Button
              key={key}
              variant="outline-secondary"
              active={key === filter}
              onClick={() => {
                setFilter(key);
                setShown(PAGE);
              }}
              {...repeatedTestId('staff-feed-filter', key)}
            >
              {t(`staff_timeline_filter_${key}`)}
            </Button>
          ))}
        </ButtonGroup>
      </div>

      <div className="staff-feed-layout">
        <div className="staff-feed-main">
          {upcoming.length > 0 && (
            <div className="staff-feed-group" data-testid="staff-feed-planned-group">
              <div className="staff-feed-group-head">
                <span className="staff-feed-group-title">{t('staff_timeline_planned_title')}</span>
                <span className="staff-timeline-note">
                  {t('staff_timeline_planned_hint', { count: planned.length })}
                </span>
              </div>
              <ul className="staff-feed-list">
                {upcoming.map(({ flow, point, at }) => (
                  <FeedEntry
                    key={`${flow.id}-${point.stage}`}
                    time={at == null ? '–' : whenText(t, at, now)}
                    kind={flow.kind}
                    title={where(flow)}
                    what={`${t('flow_planned', { stage: point.stage })} · ${t(point.escalation ? 'flow_escalation' : point.stage === 1 ? 'flow_planned_first' : 'flow_planned_reminder')}`}
                    detail={plannedDetail(t, flow, point)}
                    relative={at == null ? t('flow_muted_forever') : formatTimeUntil(at, now)}
                    dot="planned"
                    planned
                    onClick={() => onOpenCase(flow.id)}
                    testId={repeatedTestId('staff-feed-planned', `${flow.id}-${point.stage}`)}
                  />
                ))}
              </ul>
            </div>
          )}

          {groups.map((group) => {
            const day = relativeDay(new Date(group.day).toISOString(), now);
            return (
              <div key={group.day} className="staff-feed-group">
                <div className="staff-feed-group-head">
                  <span className="staff-feed-group-title">
                    {day === 'today' || day === 'yesterday' ? `${t(`staff_timeline_day_${day}`)}, ` : ''}
                    {formatDate(group.day, 'weekdayDayMonth')}
                  </span>
                  <span className="staff-timeline-note">
                    {t('staff_timeline_event_count', {
                      count: group.events.length,
                    })}
                  </span>
                </div>
                <ul className="staff-feed-list">
                  {group.events.map((event) => (
                    <FeedEntry
                      key={event.id}
                      time={formatDate(event.at, 'time')}
                      kind={event.case_kind}
                      title={where(event)}
                      what={eventWhat(t, event)}
                      detail={[event.text, event.author ? t('staff_timeline_by', { name: event.author }) : '']
                        .filter(Boolean)
                        .join(' · ')}
                      relative={formatRelativeTime(event.at, now)}
                      dot={DOT_CLASS[event.kind] ?? 'detected'}
                      onClick={() => onOpenCase(event.case_id)}
                      testId={repeatedTestId('staff-feed-event', event.id)}
                    />
                  ))}
                </ul>
              </div>
            );
          })}

          {matching.length === 0 && upcoming.length === 0 && (
            <div className="text-muted py-3" data-testid="staff-feed-empty">
              {t('staff_timeline_feed_empty', { days: activity.days })}
            </div>
          )}
          {matching.length > shown && (
            <Button
              variant="link"
              className="staff-feed-more"
              onClick={() => setShown(shown + PAGE)}
              data-testid="staff-feed-more"
            >
              {t('staff_timeline_more', {
                count: Math.min(PAGE, matching.length - shown),
              })}
            </Button>
          )}
          {activity.events_total > activity.events.length && matching.length <= shown && (
            <div className="staff-timeline-note" data-testid="staff-feed-truncated">
              {t('staff_timeline_truncated', {
                shown: activity.events.length,
                total: activity.events_total,
              })}
            </div>
          )}
        </div>
        <FeedAside planned={planned} activity={activity} now={now} />
      </div>
    </section>
  );
};

/** "an Erika Beispiel, Jonas Muster + Objektleitung" / "keine Kunden-Mail". */
const plannedDetail = (t: TFunction, flow: FlowCase, point: PlannedEntry['point']) => {
  if (!point.customer) {
    return t('flow_team_only');
  }
  const names = point.recipients.slice(0, 3).map((recipient) => recipient.name);
  const more = point.recipients.length - names.length;
  const recipients = [
    names.length ? names.join(', ') : t('flow_recipients_none'),
    more > 0 ? t('flow_more_recipients', { count: more }) : '',
    point.objektleitung ? t('flow_objektleitung') : '',
  ];
  const notes = [
    point.withheld ? t('flow_withheld_planned') : '',
    flow.muted_until && point.paused
      ? t('flow_muted_until', { when: formatDate(flow.muted_until, 'dayMonthTime') })
      : '',
  ];
  return [recipients.filter(Boolean).join(' '), ...notes].filter(Boolean).join(' · ');
};

/** "Stufe 2 versendet" / "Eskaliert · Stufe 3" / "Stumm geschaltet". */
const eventWhat = (t: TFunction, event: ActivityEvent) => {
  if (event.kind === 'stage' && event.stage != null) {
    return t('flow_sent', { stage: event.stage });
  }
  const what = t(`staff_notifications_event_${event.kind}`);
  return event.stage != null ? `${what} · ${t('flow_planned', { stage: event.stage })}` : what;
};

export default StaffNotificationFeed;
