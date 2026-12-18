// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The daily alarm reports (staff): the most recent day shown, stepping
 * through the days, two days compared, a report generated on request.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Ok = (response: unknown) => void;
type Fail = (error: unknown) => void;

const world = vi.hoisted(() => ({
  calls: [] as string[],
  get: (_url: string): unknown => ({}),
  post: (_url: string, _body: unknown, _ok: Ok, _fail: Fail): void => undefined,
  snack: [] as string[],
  plotClick: [] as ((event: unknown) => void)[],
}));

vi.mock('../axiosConfig', () => ({
  default: {
    perform_get: (_auth: unknown, url: string, ok: Ok, fail: Fail) => {
      world.calls.push(`GET ${url}`);
      const answer = world.get(url);
      if (answer === 'pending') {
        return Promise.resolve();
      }
      if (answer instanceof Error) {
        fail(answer);
      } else {
        ok({ data: answer });
      }
      return Promise.resolve();
    },
    perform_post: (_auth: unknown, url: string, body: unknown, ok: Ok, fail: Fail) => {
      world.calls.push(`POST ${url} ${JSON.stringify(body)}`);
      world.post(url, body, ok, fail);
      return Promise.resolve();
    },
  },
}));
vi.mock('../../hooks/CoreAuthProvider', () => ({ useAuth: () => ({}) }));
vi.mock('notistack', () => ({
  useSnackbar: () => ({
    enqueueSnackbar: (message: unknown, options: unknown) => world.snack.push(JSON.stringify([String(message), options])),
  }),
}));
vi.mock('react-plotly.js', () => ({
  default: (props: { data: unknown; layout: unknown; onClick?: (event: unknown) => void }) => {
    if (props.onClick) {
      world.plotClick.push(props.onClick);
    }
    return <div data-plot={JSON.stringify({ data: props.data, layout: props.layout })} />;
  },
}));

const { default: AlarmReportView } = await import('./AlarmReportView');

const report = (date: string, total: number, extra: Record<string, unknown> = {}) => ({
  id: total,
  date,
  total_count: total,
  active_count: 2,
  normalized_count: 3,
  acknowledged_count: 1,
  stoppage_count: 0,
  avg_duration_seconds: 30,
  max_value: total * 10,
  peak_sensor_id: 4,
  max_value_at: `${date}T10:11:12Z`,
  online_count: 2,
  disconnected_count: 1,
  dead_count: 1,
  projects: {
    11: { status: 'online', name: 'Halle Nord', device_count: 3, start_of_day_measurements: 5, end_of_day_measurements: 9 },
    12: { status: 'online', name: null, emailed_disconnect: true },
    13: { status: 'disconnected', name: 'Halle Sued', device_count: 1, end_of_day_measurements: 2, emailed_disconnect: true },
    14: { status: 'dead', name: 'Neubau' },
  },
  locations: { 1: { name: 'A' }, 2: { name: 'B' } },
  sensors: { 5: { count: 1 } },
  hourly: [
    { hour: 3, count: 2 },
    { hour: 14, count: total },
  ],
  top_alarms: [
    { id: 7, location_id: 1, location_name: 'Halle Nord', sensor_ids: [3, 4], max_value: 99, status: 1, active: true },
    { id: 7, location_id: null, location_name: 'Neubau', sensor_ids: [], max_value: null },
    { id: 8, location_name: null },
  ],
  ...extra,
});
const REPORTS = [report('2026-12-15', 9), report('2026-12-13', 4), report('2026-12-14', 0, { max_value_at: null })];

let container: HTMLDivElement;
let root: Root;

const answers = (url: string): unknown => {
  if (url === '/v1/alarm-report/') {
    return { reports: REPORTS };
  }
  const day = /date=([\d-]+)$/.exec(url);
  if (url.startsWith('/v1/alarm-report/?date=') && day) {
    const found = REPORTS.find((r) => r.date === day[1]);
    return { reports: found ? [found] : [] };
  }
  const compare = /date_a=([\d-]+)&date_b=([\d-]+)/.exec(url);
  if (compare) {
    return {
      report_a: REPORTS.find((r) => r.date === compare[1]) ?? null,
      report_b: compare[2] === '2026-12-14' ? { ...REPORTS[2], top_alarms: [] } : (REPORTS.find((r) => r.date === compare[2]) ?? null),
    };
  }
  return {};
};

beforeEach(() => {
  world.calls.length = 0;
  world.snack.length = 0;
  world.plotClick.length = 0;
  world.get = answers;
  world.post = () => undefined;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const render = () =>
  act(async () => {
    root.render(<AlarmReportView />);
  });
const byTestId = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = (id: string) =>
  act(async () => {
    byTestId(id)!.click();
  });
const choose = (id: string, value: string) =>
  act(async () => {
    const select = byTestId(id) as HTMLSelectElement;
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
const text = (id: string) => byTestId(id)?.textContent ?? null;
const last = <T,>(list: T[]) => list[list.length - 1];

describe('AlarmReportView', () => {
  it('shows the most recent report - with the connectivity of its projects', async () => {
    await render();
    expect(world.calls).toEqual(['GET /v1/alarm-report/', 'GET /v1/alarm-report/?date=2026-12-15']);
    expect((byTestId('alarm-report-date') as HTMLSelectElement).value).toBe('2026-12-15');
    expect(text('alarm-report-summary-total')).toBe('9');
    expect(text('alarm-report-summary-max-value')).toBe('90');
    expect(text('alarm-report-online-count')).toBe('2 online');
    expect(byTestId('alarm-report-projects-online')!.textContent).toContain('Location 12');
    expect(text('alarm-report-projects-disconnected')).toContain('Halle Sued');
    expect(text('alarm-report-projects-dead')).toContain('Neubau');
  });

  it('picks a day by a bar of the graph or the arrows - a day without a report says so', async () => {
    await render();
    await act(async () => last(world.plotClick)({ points: [{ x: '2026-12-13' }] }));
    expect(last(world.calls)).toBe('GET /v1/alarm-report/?date=2026-12-13');
    expect(text('alarm-report-summary-total')).toBe('4');
    await act(async () => last(world.plotClick)({ points: [{ x: '2026-12-16' }] }));
    expect(byTestId('alarm-report-summary-empty')).not.toBeNull();
    // The arrows move exactly one day, in any time zone.
    const before = world.calls.length;
    await click('alarm-report-previous-day');
    expect(world.calls).toHaveLength(before + 1);
    expect(last(world.calls)).toBe('GET /v1/alarm-report/?date=2026-12-15');
    await click('alarm-report-next-day');
    expect(last(world.calls)).toBe('GET /v1/alarm-report/?date=2026-12-16');
  });

  it('compares two days - not one with itself', async () => {
    await render();
    await choose('alarm-report-compare-a', '2026-12-13');
    expect(byTestId('alarm-report-compare-empty')).not.toBeNull();
    await choose('alarm-report-compare-b', '2026-12-13');
    expect(byTestId('alarm-report-compare-same-day')).not.toBeNull();
    await choose('alarm-report-compare-b', '2026-12-14');
    expect(last(world.calls)).toBe('GET /v1/alarm-report/compare/?date_a=2026-12-13&date_b=2026-12-14');
    expect(text('alarm-report-summary-a-total')).toBe('4');
    expect(text('alarm-report-summary-b-total')).toBe('0');
    expect(text('alarm-report-top-report-a')).toContain('#7 · Halle Nord · sensors 3, 4');
    expect(byTestId('alarm-report-top-report-b-empty')).not.toBeNull();
  });

  it('generates the report of the selected day and reloads the list', async () => {
    world.post = (_url, _body, ok) => ok({ data: { report: { date: '2026-12-15' } } });
    await render();
    await click('alarm-report-generate');
    expect(world.calls.slice(-2)).toEqual([
      'POST /v1/alarm-report/generate/ {"date":"2026-12-15"}',
      'GET /v1/alarm-report/',
    ]);
    expect(last(world.snack)).toContain('Report generated for 2026-12-15.');
  });

  it('says so when there is no report yet', async () => {
    world.get = () => ({ reports: [] });
    await render();
    expect(byTestId('alarm-report-daily-empty')).not.toBeNull();
    expect(text('alarm-report-date')).toBe('No reports');
    expect(world.calls).toEqual(['GET /v1/alarm-report/']);
  });
});
