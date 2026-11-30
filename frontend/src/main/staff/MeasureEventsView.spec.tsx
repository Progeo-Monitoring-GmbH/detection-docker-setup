// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MeasureEventRow } from './measureEvents';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// DataTable follows the colour scheme; jsdom has no matchMedia.
window.matchMedia ??= (query: string) =>
  ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }) as MediaQueryList;

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

type Ok = (response: unknown) => void;
type Fail = (error: unknown) => void;

const api = vi.hoisted(() => ({
  get: vi.fn(),
  snackbar: vi.fn(),
  translation: {
    t: (key: string, options?: Record<string, unknown>) => (options ? `${key} ${JSON.stringify(options)}` : key),
    i18n: { language: 'de' },
  },
}));

vi.mock('../../axiosConfig', () => ({
  default: {
    perform_get: (_auth: unknown, url: string, ok: Ok, fail: Fail) => {
      const data = api.get(url);
      return data && 'fail' in data ? fail(data.fail) : ok({ data });
    },
  },
}));
// Stable like the real context value.
const auth = vi.hoisted(() => ({}));
vi.mock('../../../hooks/CoreAuthProvider', () => ({ useAuth: () => auth }));
vi.mock('notistack', () => ({
  useSnackbar: () => ({ enqueueSnackbar: api.snackbar }),
}));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTranslation: () => api.translation,
}));
vi.mock('react-plotly.js', () => ({ default: () => <div data-testid="plot" /> }));

const { default: MeasureEventsView } = await import('./MeasureEventsView');

const row = (changes: Partial<MeasureEventRow>): MeasureEventRow => ({
  id: 7,
  project_id: 4711,
  event_id: 70,
  location_id: 3,
  location_name: 'Flachdach Musterhalle',
  device_id: 12,
  device_label: 'smartex dm 0042',
  onset_at: '2026-11-20T08:30:00Z',
  sensor_count: 4,
  predicted: null,
  predicted_score: null,
  magnitude: 0.4,
  complete: true,
  review_count: 0,
  mean_ratings: {},
  reviewed_by_me: false,
  ...changes,
});

let container: HTMLDivElement;
let root: Root;
let location = '';

const LocationProbe = () => {
  const current = useLocation();
  location = `${current.pathname}${current.search}`;
  return null;
};

beforeEach(() => {
  api.get.mockReset();
  api.snackbar.mockReset();
  api.get.mockImplementation(() => ({ elements: [row({ id: 9, predicted: 'leak', predicted_score: 0.82 }), row({ id: 7 })] }));
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

const render = async (entry = '/staff/measure-events/') => {
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={[entry]}>
        <MeasureEventsView />
        <LocationProbe />
      </MemoryRouter>,
    );
  });
};

const byTestId = (id: string) => document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const renderedRowIds = () =>
  [...document.body.querySelectorAll<HTMLElement>('[data-testid="measure-events-row"]')].map((element) =>
    Number(element.dataset.testKey),
  );
const text = () => document.body.textContent ?? '';
const urls = () => api.get.mock.calls.map(([url]) => url as string);
const lastUrl = () => urls()[urls().length - 1];

describe('MeasureEventsView', () => {
  it('loads my unreviewed events in server order by default', async () => {
    await render();

    expect(api.get).toHaveBeenCalledWith(expect.stringContaining('mine=unreviewed'));
    expect(urls().every((url) => !url.includes('ordering='))).toBe(true);
    // Kept as served, not re-sorted client-side.
    expect(renderedRowIds()).toEqual([9, 7]);
    expect(text()).toContain('82 %');
    expect(text()).toContain('me_uncalibrated');
  });

  it('column click requests server ordering, "random" removes it', async () => {
    await render();

    await act(async () => {
      document.body.querySelector<HTMLElement>('[data-column-id="onset"] .rdt_TableCol_Sortable')!.click();
    });
    expect(lastUrl()).toContain('ordering=onset_at');
    await act(async () => {
      document.body.querySelector<HTMLElement>('[data-column-id="onset"] .rdt_TableCol_Sortable')!.click();
    });
    expect(lastUrl()).toContain('ordering=-onset_at');

    await act(async () => {
      byTestId('measure-events-random')!.click();
    });
    expect(lastUrl()).not.toContain('ordering=');
    expect(location).not.toContain('ordering');
  });

  it('passes the search term to the server after debounce', async () => {
    await render();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const input = byTestId('measure-events-server-search') as HTMLInputElement;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;

    await act(async () => {
      setValue.call(input, 'halle');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(299);
    });
    expect(lastUrl()).not.toContain('search=');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(lastUrl()).toContain('search=halle');
    expect(location).toContain('q=halle');
  });

  it('filters by class, mine and completeness through the server', async () => {
    await render('/staff/measure-events/?predicted=leak&mine=all&complete=0');

    expect(lastUrl()).toContain('predicted=leak');
    expect(lastUrl()).toContain('mine=all');
    expect(lastUrl()).toContain('complete=0');
  });

  it('shows the review count and the strongest mean class', async () => {
    api.get.mockImplementation(() => ({
      elements: [row({ review_count: 3, mean_ratings: { step: 25, leak: 75 }, reviewed_by_me: true })],
    }));
    await render();

    expect(text()).toContain('me_class_leak');
    expect(text()).toContain('75');
  });

  it('opens the detail when a row is clicked', async () => {
    await render();

    await act(async () => {
      document.body.querySelectorAll<HTMLElement>('[data-testid="measure-events-row"]')[1].click();
    });

    expect(location).toContain('event=7');
    expect(byTestId('measure-events-detail')).not.toBeNull();
  });
});
