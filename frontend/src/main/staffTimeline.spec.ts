import { describe, expect, it } from 'vitest';

import type { FlowCase, FlowPlanned, FlowSent } from './alarmFlow';
import {
  FEED_FILTERS,
  axisTicks,
  caseSegments,
  dayGroups,
  dayStats,
  filterByKind,
  muteStartOf,
  nextRuns,
  placeAt,
  placeSpan,
  plannedEntries,
  quietBands,
  rangeOf,
  type ActivityEvent,
} from './staffTimeline';

const HOUR = 3600000;
const NOW = Date.parse('2026-12-06T14:20:00+01:00');
const iso = (ms: number) => new Date(ms).toISOString();
const last = <T>(rows: T[]) => rows[rows.length - 1];

const sent = (at: number, extra: Partial<FlowSent> = {}): FlowSent => ({
  type: 'sent',
  stage: 1,
  at: iso(at),
  text: '',
  mails: [],
  sms: 0,
  messenger: 0,
  recipients: 1,
  withheld: false,
  escalation: false,
  objektleitung: false,
  ...extra,
});

const planned = (at: number | null, extra: Partial<FlowPlanned> = {}): FlowPlanned => ({
  type: 'planned',
  stage: 2,
  due_at: iso(at ?? NOW),
  at: at == null ? null : iso(at),
  overdue: false,
  paused: false,
  withheld: false,
  objektleitung: false,
  escalation: false,
  customer: true,
  recipients: [],
  ...extra,
});

const flowCase = (extra: Partial<FlowCase> = {}): FlowCase => ({
  id: 1,
  kind: 'offline',
  phase: 'notified',
  location_id: 101,
  project_id: 4801,
  location_name: 'Halle Nord',
  location_missing: false,
  stage: 1,
  stages: 4,
  opened_at: iso(NOW - 10 * HOUR),
  alarm_count: 0,
  device_count: 2,
  muted_until: null,
  muted_forever: false,
  acknowledged_at: null,
  back_since: null,
  unreachable_since: null,
  escalation_id: null,
  next_at: null,
  points: [],
  end: { kind: 'back_online', stable_hours: 24 },
  ...extra,
});

const event = (
  id: number,
  kind: ActivityEvent['kind'],
  at: number,
  extra: Partial<ActivityEvent> = {},
): ActivityEvent => ({
  id,
  kind,
  at: iso(at),
  text: '',
  case_id: 1,
  case_kind: 'offline',
  case_open: true,
  location_id: 101,
  project_id: 4801,
  location_name: 'Halle Nord',
  stage: null,
  recipients: 0,
  withheld: false,
  author: null,
  ...extra,
});

describe('caseSegments', () => {
  it('runs detected -> notified -> reminder -> escalated until now', () => {
    const flow = flowCase({
      points: [
        { type: 'detected', at: iso(NOW - 10 * HOUR) },
        sent(NOW - 9 * HOUR),
        sent(NOW - 6 * HOUR, { stage: 2 }),
        sent(NOW - 3 * HOUR, { stage: 3, escalation: true }),
        planned(NOW + 5 * HOUR, { stage: 4 }),
      ],
    });
    expect(caseSegments(flow, NOW, null)).toEqual([
      { phase: 'detected', start: NOW - 10 * HOUR, end: NOW - 9 * HOUR },
      { phase: 'notified', start: NOW - 9 * HOUR, end: NOW - 6 * HOUR },
      { phase: 'reminder', start: NOW - 6 * HOUR, end: NOW - 3 * HOUR },
      { phase: 'escalated', start: NOW - 3 * HOUR, end: NOW },
    ]);
  });

  it('stays escalated after the escalation and turns to recovering when the devices are back', () => {
    const flow = flowCase({
      back_since: iso(NOW - HOUR),
      points: [sent(NOW - 9 * HOUR, { escalation: true }), sent(NOW - 6 * HOUR, { stage: 2 })],
    });
    expect(caseSegments(flow, NOW, null).map((segment) => segment.phase)).toEqual([
      'detected',
      'escalated',
      'escalated',
      'recovering',
    ]);
  });

  it('draws a mute from its protocol entry into the future, else from now', () => {
    const muted = flowCase({ muted_until: iso(NOW + 4 * HOUR), points: [sent(NOW - 9 * HOUR)] });
    expect(last(caseSegments(muted, NOW, NOW - 2 * HOUR))).toEqual({
      phase: 'muted',
      start: NOW - 2 * HOUR,
      end: NOW + 4 * HOUR,
    });
    expect(last(caseSegments(muted, NOW, null))).toEqual({ phase: 'muted', start: NOW, end: NOW + 4 * HOUR });
    const forever = flowCase({ muted_forever: true });
    expect(last(caseSegments(forever, NOW, NOW - HOUR))?.end).toBe(Number.POSITIVE_INFINITY);
    // A mute that already ran out is no phase.
    const over = flowCase({ muted_until: iso(NOW - HOUR) });
    expect(caseSegments(over, NOW, NOW - 3 * HOUR).map((segment) => segment.phase)).toEqual(['detected']);
  });
});

describe('muteStartOf', () => {
  it('takes the newest mute of the case', () => {
    const events = [
      event(3, 'muted', NOW - HOUR, { case_id: 2 }),
      event(2, 'muted', NOW - 2 * HOUR),
      event(1, 'muted', NOW - 5 * HOUR),
    ];
    expect(muteStartOf(1, events)).toBe(NOW - 2 * HOUR);
    expect(muteStartOf(9, events)).toBeNull();
  });
});

describe('placing on the axis', () => {
  it('clips spans to the range and leaves out what lies outside', () => {
    const { start, end } = rangeOf('3d', NOW);
    expect(end - start).toBe(96 * HOUR);
    expect(placeSpan(start - HOUR, start + 24 * HOUR, start, end)).toEqual({ left: 0, width: 25 });
    expect(placeSpan(end + HOUR, end + 2 * HOUR, start, end)).toBeNull();
    expect(placeAt(start + 48 * HOUR, start, end)).toBe(50);
    expect(placeAt(end + 1, start, end)).toBeNull();
  });

  it('puts the ticks of a day every 3 hours and of longer ranges at midnight', () => {
    const day = rangeOf('24h', NOW);
    const ticks = axisTicks('24h', day.start, day.end);
    expect(ticks.length).toBeGreaterThanOrEqual(11);
    ticks.forEach((tick) => expect(new Date(tick).getHours() % 3).toBe(0));
    const week = rangeOf('7d', NOW);
    const midnights = axisTicks('7d', week.start, week.end);
    expect(midnights.length).toBeGreaterThanOrEqual(8);
    midnights.forEach((tick) => expect(new Date(tick).getHours()).toBe(0));
  });
});

describe('quietBands', () => {
  it('covers the hours outside the send window in Berlin time', () => {
    const start = Date.parse('2026-12-06T00:00:00+01:00');
    const end = Date.parse('2026-12-07T00:00:00+01:00');
    expect(quietBands(start, end, { start_hour: 9, end_hour: 22 })).toEqual([
      [start, start + 9 * HOUR],
      [start + 22 * HOUR, end],
    ]);
  });
});

describe('the feed', () => {
  const events = [
    event(6, 'resolved', NOW - HOUR, { author: 'Erika Beispiel' }),
    event(5, 'resolved', NOW - 2 * HOUR),
    event(4, 'bounce', NOW - 3 * HOUR, { case_kind: 'alarm' }),
    event(3, 'escalated', NOW - 4 * HOUR),
    event(2, 'stage', NOW - 30 * HOUR, { stage: 1 }),
    event(1, 'opened', NOW - 31 * HOUR),
  ];

  it('filters by what happened', () => {
    const ids = (filter: keyof typeof FEED_FILTERS) => events.filter(FEED_FILTERS[filter]).map((entry) => entry.id);
    expect(ids('all')).toEqual([6, 5, 4, 3, 2, 1]);
    expect(ids('sent')).toEqual([2]);
    expect(ids('escalations')).toEqual([3]);
    expect(ids('delivery')).toEqual([4]);
    // A case closed by hand carries its author - closed by the sender it doesn't.
    expect(ids('staff')).toEqual([6]);
  });

  it('filters by the kind of case', () => {
    expect(filterByKind(events, 'alarm').map((entry) => entry.id)).toEqual([4]);
    expect(filterByKind(events, '')).toHaveLength(6);
    expect(filterByKind([flowCase(), flowCase({ id: 2, kind: 'alarm' })], 'alarm').map((row) => row.id)).toEqual([2]);
  });

  it('groups by day, newest first', () => {
    const noon = new Date(2026, 11, 6, 12).getTime();
    const groups = dayGroups([
      event(3, 'stage', noon + HOUR),
      event(2, 'stage', noon),
      event(1, 'opened', noon - 24 * HOUR),
    ]);
    expect(groups.map((group) => group.events.map((entry) => entry.id))).toEqual([[3, 2], [1]]);
    expect(groups[0].day).toBe(new Date(2026, 11, 6).getTime());
  });

  it('counts the last 24 hours', () => {
    expect(dayStats(events, NOW)).toEqual({ detected: 0, sent: 0, escalated: 1, bounced: 1, resolved: 2 });
  });
});

describe('planned stages', () => {
  it('lists them soonest first, the muted ones last, and bundles a send run', () => {
    const cases = [
      flowCase({ id: 1, points: [planned(NOW + 2 * HOUR)] }),
      flowCase({ id: 2, points: [planned(null)] }),
      flowCase({ id: 3, points: [planned(NOW + HOUR), planned(NOW + 2 * HOUR + 20000, { stage: 3 })] }),
    ];
    const entries = plannedEntries(cases);
    expect(entries.map((entry) => [entry.flow.id, entry.point.stage])).toEqual([
      [3, 2],
      [1, 2],
      [3, 3],
      [2, 2],
    ]);
    const runs = nextRuns(entries);
    expect(runs.map((run) => run.entries.length)).toEqual([1, 2]);
    expect(runs[1].at).toBe(NOW + 2 * HOUR);
  });
});
