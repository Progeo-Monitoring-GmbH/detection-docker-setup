// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MeasureEventDetail, MeasureEventRow } from './measureEvents';

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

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
  post: vi.fn(),
  plot: { props: null as null | { data: any[]; layout: any } },
  snackbar: vi.fn(),
  translation: {
    t: (key: string, options?: Record<string, unknown>) =>
      options ? `${key} ${JSON.stringify(options)}` : key,
    i18n: { language: 'de' },
  },
}));

vi.mock('../../axiosConfig', () => ({
  default: {
    perform_get: (_auth: unknown, url: string, ok: Ok, fail: Fail) => {
      const data = api.get(url);
      if (data && 'pending' in data) {
        return undefined;
      }
      return data && 'fail' in data ? fail(data.fail) : ok({ data });
    },
    perform_post: (
      _auth: unknown,
      url: string,
      body: unknown,
      ok: Ok,
      fail: Fail,
    ) => {
      const data = api.post(url, body, ok, fail);
      return data && 'fail' in data
        ? fail(data.fail)
        : data
          ? ok({ data })
          : undefined;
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
vi.mock('react-plotly.js', () => ({
  default: (props: { data: any[]; layout: any }) => {
    api.plot.props = props;
    return <div data-testid="plot" />;
  },
}));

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

const TIMES = Array.from({ length: 480 }, (_, i) =>
  new Date(Date.UTC(2026, 10, 17) + i * 1800000).toISOString().slice(0, 19),
);
const detail = (
  changes: Partial<MeasureEventDetail> = {},
  id = 7,
): MeasureEventDetail => ({
  index: row({ id }),
  event: {
    id: id * 10,
    device_id: 12,
    onset_at: '2026-11-20T08:30:00',
    peak_at: '2026-11-20T12:00:00',
    end_at: '2026-11-21T06:00:00',
    complete: true,
    sensor_orders: [1, 2],
    pair_indices: [0, 1],
    features: { rise: 1.5 },
    scores: { leak: 0.8 },
    predicted: null,
    magnitude: 0.4,
    detector_version: 'v1',
    review_count: 0,
  },
  my_review: null,
  reviews: [],
  series: {
    times: TIMES,
    sensors: [1, 2].map((order) => ({
      sensor_order: order,
      d: TIMES.map(() => order),
      ep: TIMES.map(() => order),
      wp: TIMES.map(() => order),
    })),
    mean: TIMES.map(() => 1.5),
  },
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
  api.post.mockReset();
  // The server answers with the updated list row (and the reviews).
  api.post.mockImplementation((url: string) => ({
    ...row({
      id: Number(/\/(\d+)\/review\/$/.exec(url)?.[1]),
      reviewed_by_me: true,
      review_count: 1,
    }),
    reviews: [],
  }));
  api.snackbar.mockReset();
  api.plot.props = null;
  api.get.mockImplementation((url: string) => {
    const single = /\/measure-events\/(\d+)\/$/.exec(url);
    return single
      ? detail({}, Number(single[1]))
      : {
          elements: [
            row({ id: 9, predicted: 'leak', predicted_score: 0.82 }),
            row({ id: 7 }),
          ],
        };
  });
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

const byTestId = (id: string) =>
  document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const renderedRowIds = () =>
  [
    ...document.body.querySelectorAll<HTMLElement>(
      '[data-testid="measure-events-row"]',
    ),
  ].map((element) => Number(element.dataset.testKey));
const text = () => document.body.textContent ?? '';
const urls = () => api.get.mock.calls.map(([url]) => url as string);
const lastUrl = () => urls()[urls().length - 1];

describe('MeasureEventsView', () => {
  it('loads my unreviewed events in server order by default', async () => {
    await render();

    expect(api.get).toHaveBeenCalledWith(
      expect.stringContaining('mine=unreviewed'),
    );
    expect(urls().every((url) => !url.includes('ordering='))).toBe(true);
    // Kept as served, not re-sorted client-side.
    expect(renderedRowIds()).toEqual([9, 7]);
    expect(text()).toContain('82 %');
    expect(text()).toContain('me_uncalibrated');
  });

  it('column click requests server ordering, "random" removes it', async () => {
    await render();

    await act(async () => {
      document.body
        .querySelector<HTMLElement>(
          '[data-column-id="onset"] .rdt_TableCol_Sortable',
        )!
        .click();
    });
    expect(lastUrl()).toContain('ordering=onset_at');
    await act(async () => {
      document.body
        .querySelector<HTMLElement>(
          '[data-column-id="onset"] .rdt_TableCol_Sortable',
        )!
        .click();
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
    const setValue = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value',
    )!.set!;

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
      elements: [
        row({
          review_count: 3,
          mean_ratings: { step: 25, leak: 75 },
          reviewed_by_me: true,
        }),
      ],
    }));
    await render();

    expect(text()).toContain('me_class_leak');
    expect(text()).toContain('75');
  });

  it('opens the detail when a row is clicked', async () => {
    await render();

    await act(async () => {
      document.body
        .querySelectorAll<HTMLElement>('[data-testid="measure-events-row"]')[1]
        .click();
    });

    expect(location).toContain('event=7');
    expect(byTestId('measure-events-detail')).not.toBeNull();
  });

  it('hides the built-in client filter, only the server search stays', async () => {
    await render();

    expect(byTestId('measure-events-search')).toBeNull();
    expect(byTestId('measure-events-server-search')).not.toBeNull();
  });

  it('hints at the cap when 200 rows came back', async () => {
    api.get.mockImplementation(() => ({
      elements: Array.from({ length: 200 }, (_, i) => row({ id: i + 1 })),
    }));
    await render();
    expect(text()).toContain('me_truncated');
  });

  it('no cap hint below 200 rows', async () => {
    await render();
    expect(text()).not.toContain('me_truncated');
  });

  it('shows a busy indicator while a reload runs behind the old rows', async () => {
    await render();
    expect(byTestId('measure-events-busy')).toBeNull();

    api.get.mockImplementation(() => ({ pending: true }));
    await act(async () => {
      document.body
        .querySelector<HTMLElement>(
          '[data-column-id="onset"] .rdt_TableCol_Sortable',
        )!
        .click();
    });

    expect(byTestId('measure-events-busy')).not.toBeNull();
    expect(renderedRowIds()).toEqual([9, 7]);
  });
});

const press = (key: string, target: EventTarget = document.body) =>
  act(() => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
  });

const singleId = (url: string) => /\/measure-events\/(\d+)\/$/.exec(url)?.[1];

const renderWithRows = async (rows: MeasureEventRow[], entry: string) => {
  api.get.mockImplementation((url: string) => {
    const id = singleId(url);
    return id ? detail({}, Number(id)) : { elements: rows };
  });
  await render(`/staff/measure-events/${entry}`);
};

const saveButton = () => byTestId('measure-events-save') as HTMLButtonElement;
const levelButton = (cls: string, level: number) =>
  document.body.querySelector<HTMLElement>(
    `[data-testid="measure-events-level"][data-test-key="${cls}-${level}"]`,
  )!;
const saved = (changes: Partial<MeasureEventRow> = {}) => ({
  ...row({ id: 7, reviewed_by_me: true, review_count: 1, ...changes }),
  reviews: [],
});

describe('MeasureEventDetail', () => {
  it('keys 1+3 rate leak 75 %, 5+1 rate overlay 25 %, Enter posts and advances', async () => {
    await renderWithRows([row({ id: 7 }), row({ id: 8 })], '?event=7');
    await press('1');
    await press('3');
    await press('5');
    await press('1');
    await press('Enter');

    expect(api.post).toHaveBeenCalledWith(
      expect.stringContaining('/7/review/'),
      expect.objectContaining({ ratings: { leak: 75, overlay: 25 } }),
      expect.anything(),
      expect.anything(),
    );
    expect(location).toContain('event=8');
  });

  it('clicking the same level again removes the rating; save is disabled without ratings', async () => {
    await renderWithRows([row({ id: 7 })], '?event=7');
    expect(saveButton().disabled).toBe(true);

    await act(async () => levelButton('step', 50).click());
    expect(levelButton('step', 50).classList.contains('me-level--set')).toBe(
      true,
    );
    expect(saveButton().disabled).toBe(false);

    await act(async () => levelButton('step', 50).click());
    expect(levelButton('step', 50).classList.contains('me-level--set')).toBe(
      false,
    );
    expect(saveButton().disabled).toBe(true);
  });

  it('Esc clears the row selection: the next digit picks a row again, not a level', async () => {
    await renderWithRows([row({ id: 7 })], '?event=7');
    await press('2');
    await press('Escape');
    await press('3');
    // 3 picked the row "box" (no level set), so nothing is rated yet.
    expect(saveButton().disabled).toBe(true);
    expect(
      document.body
        .querySelector('.me-rating-row--active')!
        .getAttribute('data-test-key'),
    ).toBe('box');
  });

  it('0 without a selected row does nothing', async () => {
    await renderWithRows([row({ id: 7 })], '?event=7');
    await press('0');
    expect(saveButton().disabled).toBe(true);
    expect(document.body.querySelector('.me-rating-row--active')).toBeNull();
  });

  it('keys 1 3 2 2 rate leak 75 % and step 50 % (a level releases the row)', async () => {
    await renderWithRows([row({ id: 7 })], '?event=7');
    for (const key of ['1', '3', '2', '2', 'Enter']) {
      await press(key);
    }
    expect(api.post).toHaveBeenCalledWith(
      expect.stringContaining('/7/review/'),
      expect.objectContaining({ ratings: { leak: 75, step: 50 } }),
      expect.anything(),
      expect.anything(),
    );
  });

  it('Enter on a focused control outside the detail keeps its own action', async () => {
    await renderWithRows([row({ id: 7 })], '?event=7');
    await press('1');
    await press('3');
    const outside = byTestId('measure-events-random')!;
    await press('Enter', outside);
    expect(api.post).not.toHaveBeenCalled();
    await press('Enter', byTestId('measure-events-comment')!.parentElement!);
    expect(api.post).toHaveBeenCalledTimes(1);
  });

  it('removes the saved row from the list while "not rated by me" is active', async () => {
    api.post.mockImplementation(() => saved());
    await renderWithRows([row({ id: 7 }), row({ id: 8 })], '?event=7');
    await press('1');
    await press('4');
    await press('Enter');

    expect(renderedRowIds()).toEqual([8]);
    expect(location).toContain('event=8');
  });

  it('keeps and updates the row with mine=all', async () => {
    api.post.mockImplementation(() => saved({ mean_ratings: { leak: 100 } }));
    await renderWithRows([row({ id: 7 }), row({ id: 8 })], '?event=7&mine=all');
    await press('1');
    await press('4');
    await press('Enter');

    expect(renderedRowIds()).toEqual([7, 8]);
    // The updated row shows the new strongest class in its list cell.
    expect(document.body.querySelector('.me-strongest')!.textContent).toContain(
      'me_class_leak',
    );
  });

  it('clears ?event and reloads when no row is left', async () => {
    api.post.mockImplementation(() => saved());
    await renderWithRows([row({ id: 7 })], '?event=7');
    const listLoads = () =>
      urls().filter((url) => url.includes('mine=')).length;
    const before = listLoads();
    await press('1');
    await press('4');
    await press('Enter');

    expect(location).not.toContain('event=');
    expect(listLoads()).toBeGreaterThan(before);
  });

  it('shows the review count always, other reviews only after my own review', async () => {
    api.get.mockImplementation((url: string) =>
      singleId(url)
        ? detail({ index: row({ id: 7, review_count: 2 }), reviews: [] })
        : { elements: [row({ id: 7, review_count: 2 })] },
    );
    await render('/staff/measure-events/?event=7');
    expect(byTestId('measure-events-review-count')!.textContent).toContain(
      '"count":2',
    );
    expect(byTestId('measure-events-other-reviews')).toBeNull();
  });

  it('lists the reviews once I reviewed', async () => {
    const mine = {
      user: 'ich@progeo.com',
      ratings: { leak: 50 },
      comment: 'sieht nach Leck aus',
      updated_at: null,
    } as const;
    api.get.mockImplementation((url: string) =>
      singleId(url)
        ? detail({
            index: row({ id: 7, review_count: 2, reviewed_by_me: true }),
            my_review: mine,
            reviews: [
              mine,
              {
                user: 'anna@progeo.com',
                ratings: { step: 25 },
                comment: '',
                updated_at: null,
              },
            ],
          })
        : { elements: [row({ id: 7, review_count: 2 })] },
    );
    await render('/staff/measure-events/?event=7&mine=all');
    expect(byTestId('measure-events-other-reviews')!.textContent).toContain(
      'anna@progeo.com',
    );
  });

  it('prefills my existing review', async () => {
    const mine = {
      user: 'ich@progeo.com',
      ratings: { box: 25 },
      comment: 'Kasten',
      updated_at: null,
    } as const;
    api.get.mockImplementation((url: string) =>
      singleId(url)
        ? detail({ my_review: mine, reviews: [mine] })
        : { elements: [row({ id: 7 })] },
    );
    await render('/staff/measure-events/?event=7');

    expect(levelButton('box', 25).classList.contains('me-level--set')).toBe(
      true,
    );
    expect(
      (byTestId('measure-events-comment') as HTMLTextAreaElement).value,
    ).toBe('Kasten');
    expect(saveButton().disabled).toBe(false);
  });

  it('ignores hotkeys while typing in the comment', async () => {
    await renderWithRows([row({ id: 7 })], '?event=7');
    const comment = byTestId('measure-events-comment') as HTMLTextAreaElement;
    await press('1', comment);
    await press('3', comment);
    expect(saveButton().disabled).toBe(true);
    await press('Enter', comment);
    expect(api.post).not.toHaveBeenCalled();
  });

  it('draws onset, peak and end markers', async () => {
    await renderWithRows([row({ id: 7 })], '?event=7');

    expect(api.plot.props!.layout.shapes).toHaveLength(3);
    // two sensors + the dashed device mean
    expect(api.plot.props!.data).toHaveLength(3);
  });

  it('shows the incomplete hint', async () => {
    api.get.mockImplementation((url: string) => {
      if (singleId(url)) {
        const d = detail();
        return { ...d, event: { ...d.event, complete: false, end_at: null } };
      }
      return { elements: [row({ id: 7 })] };
    });
    await render('/staff/measure-events/?event=7');

    expect(text()).toContain('me_incomplete_hint');
    expect(api.plot.props!.layout.shapes).toHaveLength(2);
  });
});
