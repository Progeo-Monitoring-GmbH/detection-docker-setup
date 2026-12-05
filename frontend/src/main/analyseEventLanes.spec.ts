import type { TFunction } from 'i18next';
import { describe, expect, it } from 'vitest';
import {
  eventLanesOf,
  type MeasureEventTimeline,
  type TimelineEvent,
  timelineUrl,
} from './analyseEventLanes';
import { CLASS_COLORS } from './staff/measureEvents';

const t = ((key: string, options?: { count?: number }) =>
  options?.count != null ? `${key}:${options.count}` : key) as unknown as TFunction;

const event = (fields: Partial<TimelineEvent> = {}): TimelineEvent => ({
  id: 41,
  event_id: 7,
  device_id: 3,
  onset_at: '2026-01-08T00:00:00',
  peak_at: '2026-01-08T02:00:00',
  end_at: '2026-01-08T06:00:00',
  complete: true,
  predicted: 'leak',
  predicted_score: 0.82,
  sensor_orders: [3, 4],
  origin: 'detected',
  review_count: 2,
  ...fields,
});

const timeline = (events: TimelineEvent[], truncated = false): MeasureEventTimeline => ({
  project_id: 12,
  truncated,
  events,
});

const ms = (iso: string) => new Date(iso).getTime();

describe('timelineUrl', () => {
  it('asks for the location and the period, the last minute included', () => {
    const url = timelineUrl(5, ms('2026-01-08T00:00:00'), ms('2026-01-09T12:30:00'));
    const query = new URLSearchParams(url.split('?')[1]);
    expect(url.startsWith('/v1/measure-events/timeline/?')).toBe(true);
    expect(query.get('location')).toBe('5');
    expect(query.get('from')).toBe('2026-01-08T00:00:00');
    expect(query.get('to')).toBe('2026-01-09T12:31:00');
  });
});

describe('eventLanesOf', () => {
  it('is null without events', () => {
    expect(eventLanesOf(t, null, new Map())).toBeNull();
    expect(eventLanesOf(t, timeline([]), new Map())).toBeNull();
  });

  it('spans an event from its onset to its end, named by class and score, opened by its index id', () => {
    const lanes = eventLanesOf(t, timeline([event()]), new Map([[3, 'smartex mx 3']]))!;
    expect(lanes.title).toBe('analyse_events_title');
    const [span] = lanes.spans;
    expect(span).toMatchObject({
      key: 'event-7',
      from: ms('2026-01-08T00:00:00'),
      to: ms('2026-01-08T06:00:00'),
      label: 'me_class_leak · 82 %',
      kind: 'leak',
      openId: 41,
      // Pointed out on the plan while hovered.
      sensors: [3, 4],
    });
    // One device: not named.
    expect(span.details).toEqual([
      { label: 'me_col_sensors', value: '3, 4' },
      { label: 'me_col_reviews', value: '2' },
    ]);
    expect(lanes.kinds.find((kind) => kind.key === 'leak')!.color).toBe(CLASS_COLORS.leak);
  });

  it('ends an event without end at its peak, names the device among several, marks manual ones', () => {
    const devices = new Map([
      [3, 'smartex mx 3'],
      [4, 'smartex mx 4'],
    ]);
    const lanes = eventLanesOf(
      t,
      timeline([event({ end_at: null, origin: 'manual', predicted: null, predicted_score: null, id: null })], true),
      devices,
    )!;
    const [span] = lanes.spans;
    expect(span.to).toBe(ms('2026-01-08T02:00:00'));
    expect(span.label).toBe('me_class_none · me_manual');
    expect(span.kind).toBe('none');
    expect(span.openId).toBeNull();
    expect(span.details![0]).toEqual({ label: 'me_col_device', value: 'smartex mx 3' });
    expect(lanes.title).toBe('analyse_events_title_truncated:1');
  });

  it('shortens a long sensor list', () => {
    const orders = Array.from({ length: 15 }, (_, index) => index + 1);
    const [span] = eventLanesOf(t, timeline([event({ sensor_orders: orders })]), new Map())!.spans;
    expect(span.details![0].value).toBe('1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12 …');
  });
});
