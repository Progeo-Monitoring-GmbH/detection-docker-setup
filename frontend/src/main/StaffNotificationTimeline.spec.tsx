// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const api = vi.hoisted(() => ({
  answers: {} as Record<string, unknown>,
  urls: [] as string[],
  plots: [] as unknown[],
  t: (key: string) => key,
  // Stable like the real ones - a new value each render would load again.
  auth: {},
  snackbar: { enqueueSnackbar: () => undefined },
}));

vi.mock('../axiosConfig', () => ({
  default: {
    perform_get: (_auth: unknown, url: string, ok: (response: unknown) => void) => {
      api.urls.push(url);
      ok({ data: api.answers[url] });
    },
  },
}));
vi.mock('../../hooks/CoreAuthProvider', () => ({ useAuth: () => api.auth }));
vi.mock('notistack', () => ({ useSnackbar: () => api.snackbar }));
vi.mock('react-plotly.js', () => ({
  default: (props: { data: unknown[] }) => {
    api.plots.push(props.data);
    return <div data-testid="plot" />;
  },
}));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  // One t for every render, as i18next's: the data hook loads again only when it changes.
  useTranslation: () => ({ t: api.t }),
}));

const { default: StaffNotificationTimeline } = await import('./StaffNotificationTimeline');

const HOUR = 3600000;
const NOW = Date.parse('2026-12-06T14:20:00+01:00');
const iso = (ms: number) => new Date(ms).toISOString();

const FLOW_CASE = (id: number, kind: 'alarm' | 'offline', name: string) => ({
  id,
  kind,
  phase: 'notified',
  location_id: 100 + id,
  project_id: 4800 + id,
  location_name: name,
  location_missing: false,
  stage: 1,
  stages: 4,
  opened_at: iso(NOW - 20 * HOUR),
  alarm_count: 0,
  device_count: 1,
  muted_until: null,
  muted_forever: false,
  acknowledged_at: null,
  back_since: null,
  unreachable_since: null,
  escalation_id: null,
  next_at: iso(NOW + 3 * HOUR),
  points: [
    { type: 'detected', at: iso(NOW - 20 * HOUR) },
    {
      type: 'sent',
      stage: 1,
      at: iso(NOW - 19 * HOUR),
      text: 'Stufe 1',
      mails: [{ name: 'Erika Beispiel', address: 'erika.beispiel@progeo.com', status: 'sent' }],
      sms: 0,
      messenger: 0,
      recipients: 1,
      withheld: false,
      escalation: false,
      objektleitung: false,
    },
    {
      type: 'planned',
      stage: 2,
      due_at: iso(NOW + 3 * HOUR),
      at: iso(NOW + 3 * HOUR),
      overdue: false,
      paused: false,
      withheld: false,
      objektleitung: false,
      escalation: false,
      customer: true,
      recipients: [{ name: 'Erika Beispiel', channels: ['mail'], objektleitung: false }],
    },
  ],
  end: { kind: 'back_online', stable_hours: 24 },
});

const EVENT = (id: number, kind: string, at: number, extra: Record<string, unknown> = {}) => ({
  id,
  kind,
  at: iso(at),
  text: `Eintrag ${id}`,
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

let container: HTMLDivElement;
let root: Root;
const byTestId = (id: string) => container.querySelector(`[data-testid="${id}"]`);
/** An element of repeatedTestId(id, key). */
const byKey = (id: string, key: string | number) =>
  container.querySelector<HTMLElement>(`[data-testid="${id}"][data-test-key="${key}"]`);
/** The keys of every repeatedTestId(id, ...). */
const keysOf = (id: string) =>
  [...container.querySelectorAll(`[data-testid="${id}"]`)].map((element) => element.getAttribute('data-test-key'));

beforeEach(() => {
  api.urls = [];
  api.plots = [];
  api.answers = {
    '/v1/notification-case/timeline/': {
      now: iso(NOW),
      run_minutes: 15,
      cases: [FLOW_CASE(1, 'offline', 'Halle Nord'), FLOW_CASE(2, 'alarm', 'Wohnanlage Lindenhof')],
      total: 2,
      limit: 50,
    },
    '/v1/notification-case/activity/': {
      now: iso(NOW),
      days: 7,
      bucket_hours: 6,
      events: [
        EVENT(3, 'resolved', NOW - HOUR, { author: 'Anna Muster', case_id: 9 }),
        EVENT(2, 'stage', NOW - 19 * HOUR, { stage: 1 }),
        EVENT(1, 'bounce', NOW - 18 * HOUR, { case_kind: 'alarm', case_id: 2 }),
      ],
      events_total: 3,
      load: [
        { start: iso(NOW - 26 * HOUR), offline: 1, alarm: 0, escalations: 0 },
        { start: iso(NOW - 20 * HOUR), offline: 1, alarm: 1, escalations: 1 },
      ],
      window: { start_hour: 9, end_hour: 22 },
    },
  };
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const render = async (onOpenCase = vi.fn()) => {
  await act(async () => {
    root.render(<StaffNotificationTimeline reload={0} onOpenCase={onOpenCase} />);
  });
  return onOpenCase;
};

describe('StaffNotificationTimeline', () => {
  it('loads the open cases and the protocol and shows plot, Gantt and feed', async () => {
    await render();

    expect(api.urls.sort()).toEqual(['/v1/notification-case/activity/', '/v1/notification-case/timeline/']);
    expect(byTestId('staff-timeline-load')).not.toBeNull();
    // Offline, alarm and the escalation markers - the escalation above the second bar.
    const [offline, alarm, escalations] = api.plots[0] as Array<{ y: number[] }>;
    expect(offline.y).toEqual([1, 1]);
    expect(alarm.y).toEqual([0, 1]);
    expect(escalations.y).toHaveLength(1);

    expect(keysOf('staff-gantt-row')).toEqual(['1', '2']);
    expect(byKey('staff-gantt-sent', '1-1')?.textContent).toBe('1');
    expect(byKey('staff-gantt-planned', '1-2')?.textContent).toBe('2');
    expect(container.querySelector('.staff-gantt-now')).not.toBeNull();
    expect(container.querySelectorAll('.staff-gantt-quiet').length).toBeGreaterThan(0);

    // "Geplant" on top: both cases' stage 2.
    expect(keysOf('staff-feed-planned')).toEqual(['1-2', '2-2']);
    expect(keysOf('staff-feed-event')).toEqual(['3', '2', '1']);
    expect(byKey('staff-feed-stat', 'resolved')?.textContent).toBe('1');
    expect(byTestId('staff-feed-runs')?.textContent).toContain('Halle Nord, Wohnanlage Lindenhof');
  });

  it('opens a case from its Gantt row and from a feed entry', async () => {
    const onOpenCase = await render();

    act(() => byKey('staff-gantt-row', '2')!.click());
    expect(onOpenCase).toHaveBeenLastCalledWith(2);
    act(() => byKey('staff-feed-event', '3')!.click());
    expect(onOpenCase).toHaveBeenLastCalledWith(9);
  });

  it('filters Gantt and feed by kind and the feed by what happened', async () => {
    await render();

    act(() => byKey('staff-timeline-kind', 'alarm')!.click());
    expect(keysOf('staff-gantt-row')).toEqual(['2']);
    expect(keysOf('staff-feed-event')).toEqual(['1']);

    act(() => byKey('staff-timeline-kind', 'all')!.click());
    act(() => byKey('staff-feed-filter', 'staff')!.click());
    expect(keysOf('staff-feed-event')).toEqual(['3']);
    // The planned stages belong to "all" and "sent" only.
    expect(byTestId('staff-feed-planned-group')).toBeNull();
  });

  it('widens the Gantt with the range', async () => {
    await render();
    const left = () => parseFloat((container.querySelector('.staff-gantt-now') as HTMLElement).style.left);

    // 3 days back, 1 ahead: now at 75 %.
    expect(left()).toBeCloseTo(75);
    act(() => byKey('staff-gantt-range', '24h')!.click());
    expect(left()).toBeCloseTo(66.67, 1);
    // Stage 1 went out 19 hours ago - inside a day as well.
    expect(byKey('staff-gantt-sent', '1-1')).not.toBeNull();
  });
});
