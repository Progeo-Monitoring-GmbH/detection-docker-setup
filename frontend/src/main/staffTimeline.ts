/**
 * The "Zeitstrahl" view of the staff notifications (/staff/?tab=notifications&view=timeline):
 * the data side - pure functions, no React. The open cases with their sent
 * and planned stages come from GET /v1/notification-case/timeline/ (FlowAnswer,
 * alarmFlow.ts), the protocol of the last days and the load per 6 hours from
 * GET /v1/notification-case/activity/ (backend helper/notification_activity.py).
 */
import type { FlowCase, FlowPlanned, FlowSent } from './alarmFlow';

export const ACTIVITY_URL = '/v1/notification-case/activity/';

const HOUR = 3600000;

export type ActivityEventKind =
  | 'opened'
  | 'reopened'
  | 'stage'
  | 'escalated'
  | 'unreachable'
  | 'bounce'
  | 'acknowledged'
  | 'unsubscribed'
  | 'muted'
  | 'unmuted'
  | 'online_mail'
  | 'resolved'
  | 'switched';

export type ActivityEvent = {
  id: number;
  kind: ActivityEventKind;
  at: string;
  text: string;
  case_id: number;
  case_kind: 'alarm' | 'offline';
  case_open: boolean;
  location_id: number;
  project_id: number | null;
  location_name: string;
  stage: number | null;
  recipients: number;
  withheld: boolean;
  /** The staff member who muted / closed / switched - null for the sender's own entries. */
  author: string | null;
};

/** One bar of the load plot: the cases open at any time in [start, start + bucket_hours). */
export type LoadBucket = {
  start: string;
  offline: number;
  alarm: number;
  escalations: number;
};

export type ActivityAnswer = {
  now: string;
  days: number;
  bucket_hours: number;
  /** Newest first, at most the newest few hundred - `events_total` counts all. */
  events: ActivityEvent[];
  events_total: number;
  load: LoadBucket[];
  /** Offline stages go out only between these hours (Berlin time) - alarms at any hour. */
  window: { start_hour: number; end_hour: number };
};

export type CaseKindFilter = '' | 'alarm' | 'offline';

const ms = (iso: string | null | undefined) => (iso ? Date.parse(iso) : Number.NaN);

/* ---------------------------------------------------------------- Gantt */

/** How far the Gantt looks back - and ahead, for the planned stages. */
export const GANTT_RANGES = {
  '24h': { past: 24, ahead: 12 },
  '3d': { past: 72, ahead: 24 },
  '7d': { past: 168, ahead: 48 },
} as const;
export type GanttRange = keyof typeof GANTT_RANGES;

export const rangeOf = (range: GanttRange, now: number) => ({
  start: now - GANTT_RANGES[range].past * HOUR,
  end: now + GANTT_RANGES[range].ahead * HOUR,
});

export type GanttPhase = 'detected' | 'notified' | 'reminder' | 'escalated' | 'recovering' | 'muted';
export type Segment = { phase: GanttPhase; start: number; end: number };

const isSent = (point: FlowCase['points'][number]): point is FlowSent => point.type === 'sent';
const isPlanned = (point: FlowCase['points'][number]): point is FlowPlanned => point.type === 'planned';

/** When the case was muted last - its newest "muted" entry in the protocol (newest first), null: not in it. */
export const muteStartOf = (caseId: number, events: ActivityEvent[]): number | null => {
  const entry = events.find((event) => event.case_id === caseId && event.kind === 'muted');
  return entry ? ms(entry.at) : null;
};

/**
 * The phases of a case one after another: detected until the first stage
 * went out, notified with it, reminder with every further one, escalated
 * from the first escalation on, recovering from back_since; muted from the
 * mute (`muteStart`, else now) until muted_until - into the future, the only
 * phase that does. The last phase ends now.
 */
export const caseSegments = (flow: FlowCase, now: number, muteStart: number | null): Segment[] => {
  const changes: Array<[number, GanttPhase]> = [[ms(flow.opened_at), 'detected']];
  let escalated = false;
  flow.points.filter(isSent).forEach((point, index) => {
    escalated ||= point.escalation;
    changes.push([ms(point.at), escalated ? 'escalated' : index === 0 ? 'notified' : 'reminder']);
  });
  if (flow.back_since) {
    changes.push([ms(flow.back_since), 'recovering']);
  }
  const muteEnd = flow.muted_forever ? Number.POSITIVE_INFINITY : ms(flow.muted_until);
  if (muteEnd > now) {
    changes.push([Math.min(muteStart ?? now, now), 'muted']);
  }
  const ordered = changes.filter(([at]) => Number.isFinite(at)).sort((a, b) => a[0] - b[0]);
  return ordered
    .map(([start, phase], index) => {
      const next = ordered[index + 1];
      const end = next ? next[0] : phase === 'muted' ? muteEnd : now;
      return { phase, start, end };
    })
    .filter((segment) => segment.end > segment.start);
};

/** A segment / point inside [start, end] as left and width in percent - null: outside. */
export const placeSpan = (from: number, to: number, start: number, end: number) => {
  const left = Math.max(from, start);
  const right = Math.min(to, end);
  if (right <= left) {
    return null;
  }
  return {
    left: ((left - start) / (end - start)) * 100,
    width: ((right - left) / (end - start)) * 100,
  };
};

export const placeAt = (at: number, start: number, end: number): number | null =>
  Number.isFinite(at) && at >= start && at <= end ? ((at - start) / (end - start)) * 100 : null;

const BERLIN_HOUR = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Berlin',
  hour: 'numeric',
  hourCycle: 'h23',
});

/** The hours of [start, end] outside the send window (Berlin time): no offline stage goes out then. */
export const quietBands = (start: number, end: number, window: ActivityAnswer['window']): Array<[number, number]> => {
  const bands: Array<[number, number]> = [];
  let open: number | null = null;
  // Berlin is a whole number of hours off UTC: full UTC hours are full Berlin hours.
  for (let at = Math.floor(start / HOUR) * HOUR; at < end; at += HOUR) {
    const hour = Number(BERLIN_HOUR.format(at));
    const quiet = hour < window.start_hour || hour >= window.end_hour;
    if (quiet && open == null) {
      open = at;
    } else if (!quiet && open != null) {
      bands.push([open, at]);
      open = null;
    }
  }
  if (open != null) {
    bands.push([open, end]);
  }
  return bands
    .map(([from, to]): [number, number] => [Math.max(from, start), Math.min(to, end)])
    .filter(([from, to]) => to > from);
};

/** The time axis: every 3 hours for a day, else every midnight (browser time). */
export const axisTicks = (range: GanttRange, start: number, end: number): number[] => {
  const ticks: number[] = [];
  const step = range === '24h' ? 3 : 24;
  const tick = new Date(start);
  tick.setMinutes(0, 0, 0);
  tick.setHours(step === 24 ? 24 : Math.ceil(tick.getHours() / step) * step);
  while (tick.getTime() <= end) {
    if (tick.getTime() >= start) {
      ticks.push(tick.getTime());
    }
    tick.setHours(tick.getHours() + step);
  }
  return ticks;
};

/* ----------------------------------------------------------------- Feed */

export type FeedFilter = 'all' | 'sent' | 'escalations' | 'delivery' | 'staff';

export const FEED_FILTERS: Record<FeedFilter, (event: ActivityEvent) => boolean> = {
  all: () => true,
  sent: (event) => event.kind === 'stage' || event.kind === 'online_mail',
  escalations: (event) => event.kind === 'escalated',
  delivery: (event) => event.kind === 'bounce' || event.kind === 'unreachable' || event.kind === 'unsubscribed',
  // Mutes, releases, switches - and the cases staff closed by hand (those carry their author).
  staff: (event) =>
    event.author != null || event.kind === 'muted' || event.kind === 'unmuted' || event.kind === 'switched',
};

export const filterByKind = <T extends { kind?: string; case_kind?: string }>(rows: T[], kind: CaseKindFilter) =>
  kind ? rows.filter((row) => (row.case_kind ?? row.kind) === kind) : rows;

/** The protocol by day (browser time), newest day first - `day` its midnight. */
export const dayGroups = (events: ActivityEvent[]) => {
  const groups: Array<{ day: number; events: ActivityEvent[] }> = [];
  events.forEach((event) => {
    const date = new Date(ms(event.at));
    date.setHours(0, 0, 0, 0);
    const day = date.getTime();
    const group = groups.find((entry) => entry.day === day);
    if (group) {
      group.events.push(event);
    } else {
      groups.push({ day, events: [event] });
    }
  });
  return groups.sort((a, b) => b.day - a.day);
};

/** A planned stage of an open case - `at` null: muted until released. */
export type PlannedEntry = {
  flow: FlowCase;
  point: FlowPlanned;
  at: number | null;
};

/** Every planned stage of the cases, soonest first, the muted ones last. */
export const plannedEntries = (cases: FlowCase[]): PlannedEntry[] =>
  cases
    .flatMap((flow) =>
      flow.points.filter(isPlanned).map((point) => ({ flow, point, at: point.at ? ms(point.at) : null })),
    )
    .sort((a, b) => (a.at ?? Number.POSITIVE_INFINITY) - (b.at ?? Number.POSITIVE_INFINITY));

/** The next send runs: the planned stages going out at the same minute, soonest first. */
export const nextRuns = (entries: PlannedEntry[], limit = 4) => {
  const runs: Array<{ at: number; entries: PlannedEntry[] }> = [];
  entries.forEach((entry) => {
    if (entry.at == null) {
      return;
    }
    const minute = Math.round(entry.at / 60000) * 60000;
    const run = runs.find((candidate) => candidate.at === minute);
    if (run) {
      run.entries.push(entry);
    } else {
      runs.push({ at: minute, entries: [entry] });
    }
  });
  return runs.slice(0, limit);
};

/** What the last 24 hours brought - counted from the protocol. */
export const dayStats = (events: ActivityEvent[], now: number) => {
  const recent = events.filter((event) => ms(event.at) >= now - 24 * HOUR);
  const count = (...kinds: ActivityEventKind[]) => recent.filter((event) => kinds.includes(event.kind)).length;
  return {
    detected: count('opened', 'reopened'),
    sent: count('stage'),
    escalated: count('escalated'),
    bounced: count('bounce'),
    resolved: count('resolved'),
  };
};
