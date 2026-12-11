// @vitest-environment jsdom
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  MeasureEventDetail,
  MeasureEventRow,
  MeasureEventSensorSeries,
} from './measureEvents';

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// DataTable follows the colour scheme. Always our own stub: jsdom 31 has a
// matchMedia whose methods sit on the prototype - the phone test spreads it.
window.matchMedia = (query: string) =>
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

type PlotProps = {
  data: any[];
  layout: any;
  className?: string;
  onHover?: (event: unknown) => void;
  onClick?: (event: unknown) => void;
  onRelayout?: (event: unknown) => void;
  onSelected?: (event: unknown) => void;
  onSelecting?: (event: unknown) => void;
  onDeselect?: () => void;
  onInitialized?: (figure: unknown, div: HTMLElement) => void;
};

const api = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  graphDiv: null as HTMLElement | null,
  touchScroll: [] as (HTMLElement | null)[],
  // The props of each Plotly figure, by its class name (the last render).
  plots: {} as Record<string, PlotProps>,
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
vi.mock('react-plotly.js', async () => {
  const { useEffect } = await import('react');
  return {
    default: (props: PlotProps) => {
      api.plots[props.className ?? 'plot'] = props;
      // Like Plotly: the graph div once the figure is drawn.
      useEffect(() => {
        api.graphDiv ??= document.createElement('div');
        props.onInitialized?.({}, api.graphDiv);
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, []);
      return <div data-testid="plot" data-test-key={props.className} />;
    },
  };
});
// Which element the combined chart lets one finger scroll the page over (null: none).
vi.mock('../../components/ui/wheelZoom', async (importOriginal) => {
  const real =
    await importOriginal<typeof import('../../components/ui/wheelZoom')>();
  return {
    ...real,
    usePlotlyTouchScroll: (element: HTMLElement | null) => {
      api.touchScroll.push(element);
      real.usePlotlyTouchScroll(element);
    },
  };
});
// The dialog's bold message (tested in BoldTrans.spec) as the mocked t's text.
vi.mock('../../components/ui/kit/BoldTrans', () => ({
  default: ({
    i18nKey,
    values,
  }: {
    i18nKey: string;
    values?: Record<string, unknown>;
  }) => api.translation.t(i18nKey, values),
}));

const { default: MeasureEventsView } = await import('./MeasureEventsView');
const { CATEGORICAL, DATA_FAULT, OTHER } = await import(
  '../../styles/chartTheme'
);

/** The user of the session: staff by default, superuser where a test says so. */
const setUser = (user: Record<string, boolean>) => {
  (auth as { user?: unknown }).user = user;
};

const SUMMARY = {
  total: 6,
  reviewed: 2,
  by_class: { leak: 3, step: 0, box: 2, spike: 0, overlay: 0, none: 1 },
};
const isSummary = (url: string) => url.includes('/summary/');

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
  origin: 'detected',
  review_count: 0,
  mean_ratings: {},
  reviewed_by_me: false,
  ...changes,
});

const TIMES = Array.from({ length: 480 }, (_, i) =>
  new Date(Date.UTC(2026, 10, 17) + i * 1800000).toISOString().slice(0, 19),
);
/** A sensor's series: flat at its number, sensor 2 rises by 10 after the onset (cell 150). */
const sensorSeries = (
  order: number,
  changes: Partial<MeasureEventSensorSeries> = {},
): MeasureEventSensorSeries => ({
  sensor_order: order,
  d: TIMES.map((_, i) => order + (order === 2 && i >= 150 ? 10 : 0)),
  ep: TIMES.map(() => order),
  wp: TIMES.map((_, i) => order * 2 + (order === 2 && i >= 150 ? 10 : 0)),
  ...changes,
});

/** Features of a leak: even decay, soft return edge, only WP jumps, 11 % left after 5 days. */
const LEAK_FEATURES = {
  n_sensors: 2,
  sensor_fraction: 0.25,
  onset_spread_h: 1,
  rise_height: 42.4,
  rise_time_h: 3,
  retain_1d: 0.6,
  retain_3d: 0.3,
  retain_5d: 0.11,
  decay_r2: 0.86,
  decay_tau_h: 40,
  fall_sharpness: 0.2,
  returned: true,
  duration_h: 100,
  ep_share: 0.05,
  rain_48h: false,
  saturated: false,
};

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
    features: LEAK_FEATURES,
    scores: { leak: 0.8 },
    predicted: null,
    magnitude: 0.4,
    detector_version: 'v1',
    review_count: 0,
    origin: 'detected',
    created_by: null,
  },
  my_reviews: [],
  reviews: [],
  series: {
    times: TIMES,
    sensors: [1, 2].map((order) => sensorSeries(order)),
    mean: TIMES.map(() => 1.5),
    available_sensors: [1, 2, 3, 4, 5, 6, 7, 8],
    // Like the leak controllers: no climate sensor.
    temperature: TIMES.map(() => null),
    humidity: TIMES.map(() => null),
    dew_point: TIMES.map(() => null),
    device_dew_point: TIMES.map(() => null),
    climate_source: null,
  },
  ...changes,
});

/**
 * The outdoor climate (Open-Meteo): a day/night swing of the dew point
 * (8 ± 3 °C); the device's own dew point a little higher (11 ± 1 °C).
 */
const withClimate = (d: MeasureEventDetail): MeasureEventDetail => ({
  ...d,
  event: {
    ...d.event,
    detector_version: 'rules-3',
    features: {
      ...LEAK_FEATURES,
      dew_point_mean: 8.2,
      dew_point_range_24h: 5.6,
      dew_corr: 0.81,
      diurnal_strength: 0.63,
      device_dew_point_mean: 11.1,
      device_dew_corr: 0.52,
    },
  },
  series: {
    ...d.series,
    temperature: TIMES.map((_, i) => 15 + 5 * Math.sin((2 * Math.PI * i) / 48)),
    humidity: TIMES.map(() => 70),
    dew_point: TIMES.map((_, i) => 8 + 3 * Math.sin((2 * Math.PI * i) / 48)),
    device_dew_point: TIMES.map(
      (_, i) => 11 + Math.sin((2 * Math.PI * i) / 48),
    ),
    climate_source: 'open-meteo',
  },
});

/** Only the device's own dew point: no coordinates, no outdoor climate. */
const withDeviceClimateOnly = (d: MeasureEventDetail): MeasureEventDetail => {
  const climate = withClimate(d);
  return {
    ...climate,
    event: {
      ...climate.event,
      features: {
        ...LEAK_FEATURES,
        diurnal_strength: 0.2,
        device_dew_point_mean: 11.1,
        device_dew_corr: 0.52,
      },
    },
    series: {
      ...climate.series,
      temperature: TIMES.map(() => null),
      humidity: TIMES.map(() => null),
      dew_point: TIMES.map(() => null),
      climate_source: null,
    },
  };
};

let container: HTMLDivElement;
let root: Root;
let location = '';

const LocationProbe = () => {
  const current = useLocation();
  // After the render (act() flushes it before the checks).
  useEffect(() => {
    location = `${current.pathname}${current.search}`;
  });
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
  api.plots = {};
  setUser({ is_staff: true });
  api.get.mockImplementation((url: string) => {
    const single = /\/measure-events\/(\d+)\/$/.exec(url);
    if (single) {
      return detail({}, Number(single[1]));
    }
    return isSummary(url)
      ? SUMMARY
      : {
          count: 2,
          pages: 1,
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
      <MemoryRouter key={entry} initialEntries={[entry]}>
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
/** The requests of the page - the training figures aside (MeasureEventsTraining, their own tests). */
const urls = () =>
  api.get.mock.calls
    .map(([url]) => url as string)
    .filter((url) => !url.includes('/training/'));
/** The last request of the list or an event (the pie's summary aside). */
const lastUrl = () => urls().filter((url) => !isSummary(url)).slice(-1)[0];
/** The page's own query (after the router's replace). */
const locationParams = () => new URLSearchParams(location.split('?')[1] ?? '');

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

  it('a project number typed in searches all projects: it replaces the project filter of the link', async () => {
    await render('/staff/measure-events/?project=4161');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const input = byTestId('measure-events-server-search') as HTMLInputElement;
    const setValue = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value',
    )!.set!;

    await act(async () => {
      setValue.call(input, '2449');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(lastUrl()).toContain('search=2449');
    expect(lastUrl()).not.toContain('project=');
    expect(locationParams().get('q')).toBe('2449');
    expect(locationParams().has('project')).toBe(false);
    expect(byTestId('measure-events-project-chip')).toBeNull();

    // A name stays within the project of the link.
    await act(async () => {
      setValue.call(input, 'halle');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(locationParams().get('q')).toBe('halle');
  });

  it('shows the project filter of the link as a chip; removing it drops ?project', async () => {
    await render('/staff/measure-events/?project=5968&page=2');

    expect(lastUrl()).toContain('project=5968');
    expect(byTestId('measure-events-project-chip')!.textContent).toContain(
      'me_chip_project',
    );
    await act(async () => {
      byTestId('measure-events-project-remove')!.click();
    });
    expect(locationParams().has('project')).toBe(false);
    expect(locationParams().has('page')).toBe(false);
    expect(lastUrl()).not.toContain('project=');
    expect(byTestId('measure-events-project-chip')).toBeNull();
  });

  it('empty list with filters: names them, "reset" clears all but seed/page_size', async () => {
    api.get.mockImplementation((url: string) =>
      isSummary(url) ? SUMMARY : { count: 0, pages: 1, elements: [] },
    );
    await render(
      '/staff/measure-events/?project=5968&predicted=leak&complete=0&seed=5&page_size=100',
    );

    const empty = byTestId('measure-events-empty')!;
    expect(empty.textContent).toContain('me_none_filtered');
    expect(empty.textContent).toContain('me_class_leak');
    await act(async () => {
      byTestId('measure-events-reset')!.click();
    });
    const params = locationParams();
    expect(params.has('project')).toBe(false);
    expect(params.has('predicted')).toBe(false);
    expect(params.has('complete')).toBe(false);
    expect(params.get('mine')).toBe('all');
    expect(params.get('seed')).toBe('5');
    expect(params.get('page_size')).toBe('100');
  });

  it('a numeric search next to another project filter shows a hint to remove it', async () => {
    await render('/staff/measure-events/?project=5968&q=4091');

    expect(byTestId('measure-events-project-hint')).not.toBeNull();
    await act(async () => {
      byTestId('measure-events-hint-remove')!.click();
    });
    expect(locationParams().has('project')).toBe(false);
    expect(locationParams().get('q')).toBe('4091');
    expect(byTestId('measure-events-project-hint')).toBeNull();
  });

  it('no hint when the search is the project itself or not a number', async () => {
    await render('/staff/measure-events/?project=5968&q=5968');
    expect(byTestId('measure-events-project-hint')).toBeNull();
    await render('/staff/measure-events/?project=5968&q=halle');
    expect(byTestId('measure-events-project-hint')).toBeNull();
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

  /** A list long enough for the pages the URLs ask for. */
  const manyPages = (url: string) =>
    isSummary(url)
      ? SUMMARY
      : { count: 1000, pages: 10, elements: [row({ id: 9 }), row({ id: 7 })] };

  it('asks the server for the page and page size of the URL', async () => {
    api.get.mockImplementation(manyPages);
    await render('/staff/measure-events/?page=3&page_size=100');
    expect(lastUrl()).toContain('page=3');
    expect(lastUrl()).toContain('page_size=100');
    // Defaults stay out of the request.
    await render('/staff/measure-events/?page_size=7');
    expect(lastUrl()).not.toContain('page');
  });

  it('the pager sets ?page; rows per page set ?page_size and go back to page 1', async () => {
    api.get.mockImplementation((url: string) =>
      isSummary(url)
        ? SUMMARY
        : { count: 120, pages: 3, elements: [row({ id: 9 }), row({ id: 7 })] },
    );
    await render();

    await act(async () => {
      document.body.querySelector<HTMLElement>('#pagination-next-page')!.click();
    });
    expect(locationParams().get('page')).toBe('2');
    expect(lastUrl()).toContain('page=2');

    const select = document.body.querySelector<HTMLSelectElement>(
      'select.rdt_selectControl',
    )!;
    expect([...select.options].map((option) => option.value)).toEqual([
      '25',
      '50',
      '100',
      '200',
    ]);
    await act(async () => {
      select.value = '100';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(locationParams().get('page_size')).toBe('100');
    expect(locationParams().get('page')).toBeNull();
    expect(lastUrl()).toContain('page_size=100');
  });

  it('a filter change goes back to page 1', async () => {
    await render('/staff/measure-events/?page=4');
    act(() => api.plots['me-pie-plot'].onClick!({ points: [{ customdata: 'box' }] }));
    expect(locationParams().get('page')).toBeNull();
  });

  it('"random" draws a new seed each time; paging keeps it', async () => {
    const random = vi.spyOn(Math, 'random').mockReturnValue(0.25);
    await render('/staff/measure-events/?ordering=-onset_at');
    await act(async () => byTestId('measure-events-random')!.click());
    expect(locationParams().get('seed')).toBe('250000000');
    expect(lastUrl()).toContain('seed=250000000');
    expect(lastUrl()).not.toContain('ordering=');

    random.mockReturnValue(0.5);
    await act(async () => byTestId('measure-events-random')!.click());
    expect(lastUrl()).toContain('seed=500000000');
    random.mockRestore();

    api.get.mockImplementation(manyPages);
    await render('/staff/measure-events/?seed=42&page=2');
    expect(lastUrl()).toContain('seed=42');
    expect(lastUrl()).toContain('page=2');
  });

  it('pie: the events of the filters by class, the class filter left out, in fixed colours', async () => {
    await render('/staff/measure-events/?predicted=leak&complete=1&mine=all');
    const summaryUrl = urls().find(isSummary)!;
    expect(summaryUrl).toContain('complete=1');
    expect(summaryUrl).toContain('mine=all');
    expect(summaryUrl).not.toContain('predicted');

    const { data, layout, config } = api.plots['me-pie-plot'] as PlotProps & {
      config: any;
    };
    expect(data[0].type).toBe('pie');
    expect(data[0].hole).toBeGreaterThan(0);
    // Classes without events have no slice; the order stays the classes' one.
    expect(data[0].customdata).toEqual(['leak', 'box', 'none']);
    expect(data[0].values).toEqual([3, 2, 1]);
    expect(data[0].marker.colors).toEqual([
      CATEGORICAL[0],
      CATEGORICAL[2],
      OTHER,
    ]);
    // The filtered class is pulled out.
    expect(data[0].pull).toEqual([0.08, 0, 0]);
    expect(data[0].texttemplate).toContain('%{value}');
    expect(data[0].texttemplate).toContain('%{percent}');
    expect(layout.showlegend).toBe(true);
    expect(layout.annotations[0].text).toContain('6');
    expect(config.displayModeBar).toBe(false);
    expect(config.scrollZoom).toBe(false);
  });

  it('pie: corrupt data has its own colour, after "none"', async () => {
    api.get.mockImplementation((url: string) =>
      isSummary(url)
        ? { total: 4, reviewed: 0, by_class: { leak: 1, none: 1, corrupt: 2 } }
        : { count: 0, pages: 1, elements: [] },
    );
    await render();
    const { data } = api.plots['me-pie-plot'] as PlotProps;
    expect(data[0].customdata).toEqual(['leak', 'none', 'corrupt']);
    expect(data[0].marker.colors).toEqual([CATEGORICAL[0], OTHER, DATA_FAULT]);
    expect(data[0].labels).toContain('me_class_corrupt');
    expect(new Set([...CATEGORICAL, OTHER]).has(DATA_FAULT)).toBe(false);
  });

  it('a click on a slice filters the list to its class, a second click clears it', async () => {
    await render();
    act(() =>
      api.plots['me-pie-plot'].onClick!({
        points: [{ customdata: 'box', pointNumber: 1 }],
      }),
    );
    expect(locationParams().get('predicted')).toBe('box');
    expect(lastUrl()).toContain('predicted=box');
    // The pie itself keeps all classes.
    expect(urls().filter(isSummary).every((url) => !url.includes('predicted'))).toBe(
      true,
    );

    act(() =>
      api.plots['me-pie-plot'].onClick!({ points: [{ customdata: 'box' }] }),
    );
    expect(locationParams().get('predicted')).toBeNull();
  });

  it('pie on phones: no legend, the slices name their class', async () => {
    const original = window.matchMedia;
    window.matchMedia = (query: string) =>
      ({
        ...original(query),
        matches: query.includes('max-width: 640px'),
      }) as MediaQueryList;
    try {
      await render();
      const pie = api.plots['me-pie-plot'];
      expect(pie.layout.showlegend).toBe(false);
      expect(pie.data[0].texttemplate).toContain('%{label}');
    } finally {
      window.matchMedia = original;
    }
  });

  it('no pie slices without events: a hint instead', async () => {
    api.get.mockImplementation((url: string) =>
      isSummary(url)
        ? { total: 0, reviewed: 0, by_class: {} }
        : { count: 0, pages: 1, elements: [] },
    );
    await render();
    expect(byTestId('measure-events-pie-empty')).not.toBeNull();
    expect(api.plots['me-pie-plot']).toBeUndefined();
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

const press = (
  key: string,
  target: EventTarget = document.body,
  code?: string,
) =>
  act(() => {
    target.dispatchEvent(
      new KeyboardEvent('keydown', { key, code, bubbles: true }),
    );
  });

/** A key of the numeric keypad: `key` as it reports it (Num Lock off: arrows, End, ...). */
const pressKeypad = (digit: string, key = digit) =>
  press(key, document.body, `Numpad${digit}`);

const singleId = (url: string) => /\/measure-events\/(\d+)\/$/.exec(url)?.[1];

/** The events a review was posted for (the server drops them from "not rated by me"). */
const reviewedIds = () =>
  new Set(
    api.post.mock.calls.map(([url]) =>
      Number(/\/(\d+)\/review\/$/.exec(url as string)?.[1]),
    ),
  );

/**
 * The server's list: `rows` in their order, under "not rated by me"
 * without the reviewed ones, `size` per page (?page).
 */
const serveRows = (rows: MeasureEventRow[], size = 50) => (url: string) => {
  const id = singleId(url);
  if (id) {
    return detail({}, Number(id));
  }
  if (isSummary(url)) {
    return SUMMARY;
  }
  const reviewed = reviewedIds();
  const visible = url.includes('mine=unreviewed')
    ? rows.filter((candidate) => !reviewed.has(candidate.id))
    : rows;
  const page = Number(/[?&]page=(\d+)/.exec(url)?.[1] ?? 1);
  return {
    count: visible.length,
    pages: Math.max(1, Math.ceil(visible.length / size)),
    elements: visible.slice((page - 1) * size, page * size),
  };
};

const renderWithRows = async (rows: MeasureEventRow[], entry: string) => {
  api.get.mockImplementation(serveRows(rows));
  await render(`/staff/measure-events/${entry}`);
};

const chart = () => api.plots['me-chart-plot'];
const minis = () => api.plots['me-minis-plot'];
const sleep = (ms: number) =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });

const paneSensor = () =>
  chart().data.find((trace) => trace.yaxis === 'y3').name as string;
const kpi = (id: string) =>
  document.body.querySelector(
    `[data-testid="measure-events-kpi"][data-test-key="${id}"]`,
  )!.textContent;

const saveButton = () => byTestId('measure-events-save') as HTMLButtonElement;
const levelButton = (cls: string, level: number) =>
  document.body.querySelector<HTMLElement>(
    `[data-testid="measure-events-level"][data-test-key="${cls}-${level}"]`,
  )!;
const saved = (changes: Partial<MeasureEventRow> = {}) => ({
  ...row({ id: 7, reviewed_by_me: true, review_count: 1, ...changes }),
  reviews: [],
});

/** Rates every sensor of the event (two in the fixture: the strongest, 2, then 1) with `keys`. */
const rateAllSensors = async (keys = ['1', '4']) => {
  for (let sensor = 0; sensor < 2; sensor += 1) {
    for (const key of [...keys, 'Enter']) {
      await press(key);
    }
  }
};
const rateTarget = () => byTestId('measure-events-rate-target')!.textContent;
/** The posted sensors of each review request. */
const postedSensors = () =>
  api.post.mock.calls
    .filter(([url]) => /\/review\/$/.test(url as string))
    .map(([, body]) => (body as { sensor_orders: number[] }).sensor_orders);

const hoverHeat = (row: number, cell = 200) =>
  act(() =>
    chart().onHover!({
      points: [{ curveNumber: 1, pointNumber: [row, cell] }],
    }),
  );

describe('MeasureEventDetail', () => {
  it('keys 1+3 rate leak 75 %, 5+1 rate overlay 25 %, Enter posts for the selected sensor; the last one advances', async () => {
    await renderWithRows([row({ id: 7 }), row({ id: 8 })], '?event=7');
    // The strongest sensor is selected first.
    expect(rateTarget()).toContain('me_rate_target {"count":1,"sensors":"2"}');
    await press('1');
    await press('3');
    await press('5');
    await press('1');
    await press('Enter');

    expect(api.post).toHaveBeenCalledWith(
      expect.stringContaining('/7/review/'),
      expect.objectContaining({
        ratings: { leak: 75, overlay: 25 },
        sensor_orders: [2],
      }),
      expect.anything(),
      expect.anything(),
    );
    // Sensor 1 is not rated yet: it is selected next, the form empty, the event stays.
    expect(location).toContain('event=7');
    expect(rateTarget()).toContain('"sensors":"1"');
    expect(byTestId('measure-events-rate-progress')!.textContent).toContain(
      '"rated":1,"total":2',
    );
    expect(saveButton().disabled).toBe(true);
    // A check mark on the rated row.
    expect(
      chart().data.find((trace) => trace.type === 'heatmap').y[1],
    ).toContain('✓');

    await press('1');
    await press('3');
    await press('Enter');
    expect(postedSensors()).toEqual([[2], [1]]);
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

  it('a 7th row "corrupt data": key 7 picks it, 4 rates it 100 %', async () => {
    await renderWithRows([row({ id: 7 })], '?event=7');
    const rows = document.body.querySelectorAll('.me-rating-row');
    expect(rows).toHaveLength(7);
    expect(rows[6].getAttribute('data-test-key')).toBe('corrupt');
    expect(rows[6].classList.contains('me-class--corrupt')).toBe(true);
    expect(rows[6].textContent).toContain('7');
    expect(rows[6].textContent).toContain('me_class_corrupt');
    expect(byTestId('measure-events-keys-hint')!.textContent).toContain('1–7');

    await press('7');
    expect(
      document.body
        .querySelector('.me-rating-row--active')!
        .getAttribute('data-test-key'),
    ).toBe('corrupt');
    await press('4');
    expect(
      levelButton('corrupt', 100).classList.contains('me-level--set'),
    ).toBe(true);
    await press('Enter');
    expect(api.post).toHaveBeenCalledWith(
      expect.stringContaining('/7/review/'),
      expect.objectContaining({ ratings: { corrupt: 100 } }),
      expect.anything(),
      expect.anything(),
    );
  });

  it('8 picks no row (there are seven classes)', async () => {
    await renderWithRows([row({ id: 7 })], '?event=7');
    await press('8');
    expect(document.body.querySelector('.me-rating-row--active')).toBeNull();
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

  it('the numeric keypad rates like the row of digits, with Num Lock on and off', async () => {
    await renderWithRows([row({ id: 7 })], '?event=7');
    // Num Lock on: the keypad reports digits
    await pressKeypad('1');
    await pressKeypad('4');
    // Num Lock off: keypad 2 reports ArrowDown, 6 ArrowRight - still digits here, no sensor step
    await pressKeypad('2', 'ArrowDown');
    await pressKeypad('0', 'Insert');
    await press('Enter', document.body, 'NumpadEnter');
    expect(api.post).toHaveBeenCalledWith(
      expect.stringContaining('/7/review/'),
      expect.objectContaining({ ratings: { leak: 100, step: 0 } }),
      expect.anything(),
      expect.anything(),
    );
  });

  it('keypad 6 with Num Lock off picks no sensor but row 6', async () => {
    await renderWithRows([row({ id: 7 })], '?event=7');
    await pressKeypad('6', 'ArrowRight');
    expect(
      document.body
        .querySelector('.me-rating-row--active')!
        .getAttribute('data-test-key'),
    ).toBe('none');
  });

  it('names the levels 0 and 100 in words, the others in percent', async () => {
    await renderWithRows([row({ id: 7 })], '?event=7');
    expect(levelButton('leak', 0).textContent).toContain('me_level_excluded');
    expect(levelButton('leak', 100).textContent).toContain('me_level_definite');
    expect(levelButton('leak', 25).textContent).toContain('25 %');
    expect(levelButton('leak', 0).textContent).not.toContain('%');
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
    await rateAllSensors();

    expect(renderedRowIds()).toEqual([8]);
    expect(location).toContain('event=8');
  });

  it('keeps and updates the row with mine=all', async () => {
    api.post.mockImplementation(() => saved({ mean_ratings: { leak: 100 } }));
    await renderWithRows([row({ id: 7 }), row({ id: 8 })], '?event=7&mine=all');
    await rateAllSensors();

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
    await rateAllSensors();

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
      sensor_order: 2,
      ratings: { leak: 50 },
      comment: 'sieht nach Leck aus',
      updated_at: null,
    } as const;
    api.get.mockImplementation((url: string) =>
      singleId(url)
        ? detail({
            index: row({ id: 7, review_count: 2, reviewed_by_me: true }),
            my_reviews: [mine],
            reviews: [
              mine,
              {
                user: 'anna@progeo.com',
                sensor_order: null,
                ratings: { step: 25 },
                comment: '',
                updated_at: null,
              },
            ],
          })
        : { elements: [row({ id: 7, review_count: 2 })] },
    );
    await render('/staff/measure-events/?event=7&mine=all');
    const reviews = byTestId('measure-events-other-reviews')!.textContent;
    expect(reviews).toContain('anna@progeo.com');
    // Each with its sensor - a review from before the rating per sensor is of the whole event.
    expect(reviews).toContain('me_chart_sensor {"order":2}');
    expect(reviews).toContain('me_review_whole_event');
    expect(reviews).toContain('50 %');
  });

  it('shows the 0 and 100 of a review in words', async () => {
    const mine = {
      user: 'ich@progeo.com',
      sensor_order: 2,
      ratings: { leak: 0, box: 100 },
      comment: '',
      updated_at: null,
    } as const;
    api.get.mockImplementation((url: string) =>
      singleId(url)
        ? detail({
            index: row({ id: 7, review_count: 1, reviewed_by_me: true }),
            my_reviews: [mine],
            reviews: [mine],
          })
        : { elements: [row({ id: 7, review_count: 1 })] },
    );
    await render('/staff/measure-events/?event=7&mine=all');
    const reviews = byTestId('measure-events-other-reviews')!.textContent;
    expect(reviews).toContain('me_level_excluded');
    expect(reviews).toContain('me_level_definite');
  });

  it('prefills my existing review', async () => {
    const mine = {
      user: 'ich@progeo.com',
      sensor_order: 2,
      ratings: { box: 25 },
      comment: 'Kasten',
      updated_at: null,
    } as const;
    api.get.mockImplementation((url: string) =>
      singleId(url)
        ? detail({ my_reviews: [mine], reviews: [mine] })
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

  it('draws the event span with thin onset and end lines, the peak as a triangle on top', async () => {
    await renderWithRows([row({ id: 7 })], '?event=7');

    const { annotations } = chart().layout;
    const shapes = chart().layout.shapes.filter(
      (shape: any) => shape.yref === 'paper',
    );
    expect(shapes.map((shape: any) => shape.type)).toEqual([
      'rect',
      'line',
      'line',
    ]);
    expect(shapes[1].line).toMatchObject({ dash: 'dash', width: 1 });
    expect(shapes[2].line).toMatchObject({ dash: 'dot', width: 1 });
    // The span's fill is light - the data below stays readable.
    expect(shapes[0].fillcolor).toBe('rgba(9, 75, 129, 0.05)');
    expect(annotations).toEqual([
      expect.objectContaining({
        text: '▼',
        x: '2026-11-20 12:00:00',
        y: 1,
        yanchor: 'bottom',
      }),
    ]);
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
    // Still running: at least the span seen so far, no end.
    expect(kpi('duration')).toContain('≥');
    expect(kpi('duration')).toContain('me_kpi_duration_running');
    // span + onset, no end line (the peak is a triangle on top)
    expect(
      chart().layout.shapes.filter((shape: any) => shape.yref === 'paper'),
    ).toHaveLength(2);
  });
  it('chart: mean, heat strip (one row per sensor, baseline taken off) and EP/WP of the strongest sensor', async () => {
    await renderWithRows([row({ id: 7 })], '?event=7');
    const { data, layout } = chart();

    expect(layout.yaxis.domain).toEqual([0.8, 1]);
    expect(layout.yaxis2.domain).toEqual([0.36, 0.76]);
    expect(layout.yaxis3.domain).toEqual([0, 0.3]);
    expect(data[0].yaxis).toBe('y');
    const heat = data.find((trace) => trace.type === 'heatmap');
    expect(heat.yaxis).toBe('y2');
    expect(heat.y).toEqual([
      'me_chart_sensor_short {"order":1}',
      'me_chart_sensor_short {"order":2}',
    ]);
    // Sensor 2: its baseline (2) taken off - 0 before the rise, 10 after.
    expect(heat.z[1][100]).toBe(0);
    expect(heat.z[1][200]).toBe(10);
    // |WP-EP|, EP and WP of the cell for its tooltip.
    expect(heat.customdata[1][200].slice(0, 3)).toEqual(['12', '2', '14']);
    expect(heat.hovertemplate).toContain('%{customdata[2]}');
    const pair = data.filter((trace) => trace.yaxis === 'y3');
    expect(pair.map((trace) => trace.name)).toEqual([
      'EP · me_chart_sensor_short {"order":2}',
      'WP · me_chart_sensor_short {"order":2}',
    ]);
    expect(pair[0].line.color).not.toBe(pair[1].line.color);
  });

  it('feature cards read a leak: even decay, soft edge, only WP, 11 % left', async () => {
    await renderWithRows([row({ id: 7 })], '?event=7');

    const cards = document.body.querySelectorAll<HTMLElement>(
      '[data-testid="measure-events-kpi"]',
    );
    expect(cards).toHaveLength(8);
    // The duration first and large: onset 08:30 to end 06:00 the next day, the peak 3.5 h in.
    expect(cards[0].dataset.testKey).toBe('duration');
    expect(cards[0].className).toContain('me-kpi--hero');
    expect(kpi('duration')).toContain('22 h');
    expect(kpi('duration')).not.toContain('≥');
    expect(kpi('duration')).toContain('me_kpi_duration_peak {"time":"4 h"}');
    expect(kpi('duration')).not.toContain('me_kpi_duration_running');
    expect(kpi('rise')).toContain('me_kpi_jump_wp');
    expect(kpi('retain')).toContain('11 %');
    expect(kpi('retain')).toContain('me_kpi_edge_named {"edge":"me_kpi_edge_soft"}');
    expect(kpi('retain')).toContain('me_kpi_retain_fades');
    // No funnel features (a detector before rules-7) and no measuring lines: not judged.
    expect(kpi('funnel')).toContain('me_kpi_funnel_unknown');
    expect(kpi('sensors')).not.toContain('me_kpi_lines');
    expect(kpi('context')).toContain('me_kpi_no_rain');
    // No corrupt features (a detector before rules-6): not checked.
    expect(kpi('quality')).toContain('me_kpi_quality_unknown');
    expect(byTestId('measure-events-features')).toBeNull();
    expect(byTestId('measure-events-mode')).toBeNull();
  });

  it('the potential funnel and the measuring lines of the sensors', async () => {
    api.get.mockImplementation((url: string) => {
      if (singleId(url)) {
        const d = detail();
        return {
          ...d,
          event: {
            ...d.event,
            features: {
              ...LEAK_FEATURES,
              funnel_score: 0.83,
              funnel_ring1: 0.42,
              funnel_outer: 0.03,
            },
          },
          series: {
            ...d.series,
            sensors: [
              sensorSeries(1, { name: '149-7', line: 149 }),
              sensorSeries(2, { name: '149-8', line: 149 }),
            ],
          },
        };
      }
      return { elements: [row({ id: 7 })] };
    });
    await render('/staff/measure-events/?event=7');

    expect(kpi('funnel')).toContain('me_kpi_funnel_funnel');
    expect(kpi('funnel')).toContain('me_kpi_funnel_sub {"near":"42 %","far":"3 %"}');
    expect(kpi('funnel')).toContain('me_kpi_leak_typical');
    expect(kpi('sensors')).toContain('me_kpi_lines {"count":1,"lines":"149"}');
  });

  it('without climate data: no dew-point pane, the day/night card says so', async () => {
    await renderWithRows([row({ id: 7 })], '?event=7');
    const { data, layout } = chart();

    expect(data.some((trace) => trace.yaxis === 'y4')).toBe(false);
    expect(layout.yaxis4).toBeUndefined();
    expect(layout.xaxis.anchor).toBe('y3');
    expect(kpi('diurnal')).toContain('me_kpi_no_climate');
    expect(kpi('diurnal')).not.toContain('%');
    expect(kpi('diurnal')).not.toContain('me_kpi_diurnal_none');
    expect(byTestId('measure-events-weather-attribution')).toBeNull();
  });

  it('only the device dew point: dashed alone in the pane, no Open-Meteo attribution', async () => {
    api.get.mockImplementation((url: string) =>
      singleId(url)
        ? withDeviceClimateOnly(detail())
        : { elements: [row({ id: 7 })] },
    );
    await render('/staff/measure-events/?event=7');
    const climate = chart().data.filter((trace) => trace.yaxis === 'y4');

    expect(climate.map((trace) => trace.name)).toEqual([
      'me_chart_device_dew_point',
    ]);
    expect(climate[0].line.dash).toBe('dash');
    expect(byTestId('measure-events-weather-attribution')).toBeNull();
    const card = kpi('diurnal');
    expect(card).toContain('20 %');
    expect(card).toContain('"corr":"0,52"');
    expect(card).toContain('"range":"–"');
    expect(card).toContain('me_kpi_source_device');
  });

  it('a short window without day/night share reads a neutral dash', async () => {
    api.get.mockImplementation((url: string) => {
      if (singleId(url)) {
        const d = withClimate(detail());
        return {
          ...d,
          event: {
            ...d.event,
            features: { ...d.event.features, diurnal_strength: null },
          },
        };
      }
      return { elements: [row({ id: 7 })] };
    });
    await render('/staff/measure-events/?event=7');
    expect(kpi('diurnal')).toContain('–');
    expect(kpi('diurnal')).not.toContain('me_kpi_diurnal_none');
    expect(kpi('diurnal')).not.toContain('me_kpi_no_climate');
  });

  it('the data quality card names the share and the kinds of corrupt data', async () => {
    api.get.mockImplementation((url: string) => {
      if (singleId(url)) {
        const d = detail();
        const features = {
          ...d.event.features,
          corrupt_share: 1,
          corrupt_rise: 1,
          corrupt_frozen: 1,
          corrupt_glitch: 0,
          corrupt_range: 0,
          corrupt_identical: 0.5,
          corrupt_length: 0,
          gap_share: 0.1,
        };
        return { ...d, event: { ...d.event, features } };
      }
      return { elements: [row({ id: 7 })] };
    });
    await render('/staff/measure-events/?event=7');
    const card = kpi('quality');
    expect(card).toContain('me_kpi_quality_faulty {"share":"100 %"}');
    expect(card).toContain('me_kpi_corrupt_frozen');
    expect(card).toContain('me_kpi_corrupt_identical');
    expect(card).not.toContain('me_kpi_corrupt_glitch');
    expect(card).toContain('me_kpi_quality_gaps {"share":"10 %"}');
    expect(card).toContain('me_kpi_corrupt_typical');
  });

  it('events of the first detector ask for a new scan', async () => {
    api.get.mockImplementation((url: string) => {
      if (singleId(url)) {
        const d = detail();
        return { ...d, event: { ...d.event, detector_version: 'rules-1' } };
      }
      return { elements: [row({ id: 7 })] };
    });
    await render('/staff/measure-events/?event=7');
    expect(kpi('diurnal')).toContain('me_kpi_rescan');
    expect(kpi('diurnal')).not.toContain('me_kpi_no_climate');
  });

  it('with climate data: a thin dew-point pane at the bottom, temperature in the legend', async () => {
    api.get.mockImplementation((url: string) =>
      singleId(url) ? withClimate(detail()) : { elements: [row({ id: 7 })] },
    );
    await render('/staff/measure-events/?event=7');
    const { data, layout } = chart();

    const climate = data.filter((trace) => trace.yaxis === 'y4');
    expect(climate.map((trace) => trace.name)).toEqual([
      'me_chart_dew_point',
      'me_chart_device_dew_point',
      'me_chart_temperature',
    ]);
    // Outdoors solid, the device dashed, the outdoor temperature waits in the legend.
    expect(climate.map((trace) => trace.visible)).toEqual([
      true,
      true,
      'legendonly',
    ]);
    expect(climate[0].line.dash).toBe('solid');
    expect(climate[1].line.dash).toBe('dash');
    expect(climate[0].y[12]).toBeCloseTo(11);
    expect(climate[1].y[12]).toBeCloseTo(12);
    expect(climate[0].line.color).not.toBe(climate[2].line.color);
    const attribution = byTestId('measure-events-weather-attribution');
    expect(attribution?.textContent).toContain('me_chart_weather_data');
    expect(attribution?.querySelector('a')?.getAttribute('href')).toBe(
      'https://open-meteo.com/',
    );
    // Shared time axis below the new pane; the other panes keep their order.
    expect(layout.xaxis.anchor).toBe('y4');
    expect(layout.yaxis4.domain[0]).toBe(0);
    expect(layout.yaxis4.domain[1]).toBeLessThan(layout.yaxis3.domain[0]);
    expect(layout.yaxis3.domain[1]).toBeLessThan(layout.yaxis2.domain[0]);
    // The markers over all panes; only the selected row's outline lies on the heat strip.
    expect(
      layout.shapes
        .filter((shape: any) => shape.yref !== 'paper')
        .map((shape: any) => shape.yref),
    ).toEqual(['y2']);
    // The heat strip stays curve 1 (hover and pinning read it).
    expect(data[1].type).toBe('heatmap');

    const card = kpi('diurnal');
    expect(card).toContain('63 %');
    expect(card).toContain('me_kpi_diurnal_follows');
    expect(card).toContain('"range":"5,6 °C"');
    expect(card).toContain('"corr":"0,81"');
    expect(card).toContain('me_kpi_source_outdoor');
  });

  it('a weak day/night share reads "no daily cycle"', async () => {
    api.get.mockImplementation((url: string) => {
      if (singleId(url)) {
        const d = withClimate(detail());
        return {
          ...d,
          event: {
            ...d.event,
            features: { ...d.event.features, diurnal_strength: 0.12 },
          },
        };
      }
      return { elements: [row({ id: 7 })] };
    });
    await render('/staff/measure-events/?event=7');
    expect(kpi('diurnal')).toContain('12 %');
    expect(kpi('diurnal')).toContain('me_kpi_diurnal_none');
  });

  it('feature cards clamp ratios outside 0..1', async () => {
    api.get.mockImplementation((url: string) => {
      if (singleId(url)) {
        const d = detail();
        return {
          ...d,
          event: {
            ...d.event,
            features: {
              ...LEAK_FEATURES,
              retain_5d: -7.35,
              funnel_score: 0.2,
              funnel_ring1: 1.7,
              funnel_outer: -0.2,
            },
          },
        };
      }
      return { elements: [row({ id: 7 })] };
    });
    await render('/staff/measure-events/?event=7');

    expect(kpi('retain')).toContain('0 %');
    expect(kpi('retain')).not.toContain('-');
    expect(kpi('funnel')).toContain('me_kpi_funnel_sub {"near":"100 %","far":"0 %"}');
  });

  it('the rise carries its own sign', async () => {
    const withRise = (rise_height: number) => (url: string) => {
      if (singleId(url)) {
        const d = detail();
        return {
          ...d,
          event: { ...d.event, features: { ...LEAK_FEATURES, rise_height } },
        };
      }
      return { elements: [row({ id: 7 })] };
    };
    api.get.mockImplementation(withRise(-3));
    await render('/staff/measure-events/?event=7');
    expect(kpi('rise')).toContain('-3');
    expect(kpi('rise')).not.toContain('+');
  });

  it('a rise above the baseline shows a plus', async () => {
    await renderWithRows([row({ id: 7 })], '?event=7');
    expect(kpi('rise')).toContain('+42,4');
  });

  it('no "further sensors" any more: no picker, no ?sensors=, only the event\'s rows', async () => {
    await renderWithRows([row({ id: 7 })], '?event=7');
    expect(byTestId('measure-events-extra-sensors-input')).toBeNull();
    expect(urls().some((url) => url.includes('sensors='))).toBe(false);
    expect(urls().filter((url) => singleId(url))).toEqual(
      urls().filter((url) => url === '/v1/measure-events/7/'),
    );
    expect(chart().data.find((trace) => trace.type === 'heatmap').y).toHaveLength(2);
  });

  it('hovering a heat row shows that sensor in the EP/WP pane, a click pins it', async () => {
    await renderWithRows([row({ id: 7 })], '?event=7');
    expect(paneSensor()).toContain('"order":2');

    act(() =>
      chart().onHover!({
        points: [{ curveNumber: 1, pointNumber: [0, 200] }],
      }),
    );
    // Debounced: not at once.
    expect(paneSensor()).toContain('"order":2');
    await sleep(120);
    expect(paneSensor()).toContain('"order":1');

    // Leaving the chart: back to the strongest.
    await act(async () => {
      document.body.querySelector('.me-chart-body')!.dispatchEvent(
        new MouseEvent('mouseout', {
          bubbles: true,
          relatedTarget: document.body,
        }),
      );
    });
    expect(paneSensor()).toContain('"order":2');

    act(() =>
      chart().onClick!({ points: [{ curveNumber: 1, pointNumber: [0, 10] }] }),
    );
    expect(paneSensor()).toContain('"order":1');
    expect(chart().layout.yaxis3.title.text).toContain('me_chart_pinned');
    // The sensor's label nested in the hint's options.
    expect(byTestId('measure-events-pinned')!.textContent).toContain(
      '{\\"order\\":1}',
    );

    // The click selected the sensor for the rating as well.
    expect(rateTarget()).toContain('"sensors":"1"');

    await act(async () => byTestId('measure-events-unpin')!.click());
    expect(byTestId('measure-events-pinned')).toBeNull();
    // Released: the pane shows the selected sensor until a row is hovered again.
    expect(paneSensor()).toContain('"order":1');
    hoverHeat(1);
    await sleep(120);
    expect(paneSensor()).toContain('"order":2');
  });

  it('a pinned sensor stays in the EP/WP pane while other rows are hovered', async () => {
    await renderWithRows([row({ id: 7 })], '?event=7');
    act(() =>
      chart().onClick!({ points: [{ curveNumber: 1, pointNumber: [0, 10] }] }),
    );
    expect(paneSensor()).toContain('"order":1');

    hoverHeat(1);
    await sleep(120);
    expect(paneSensor()).toContain('"order":1');
    expect(chart().layout.yaxis3.title.text).toContain('me_chart_pinned');
  });

  it('a row only crossed on the way to another pane does not switch the EP/WP pane', async () => {
    await renderWithRows([row({ id: 7 })], '?event=7');
    hoverHeat(0);
    // Within the 80 ms: the pointer reaches the mean pane.
    act(() =>
      chart().onHover!({ points: [{ curveNumber: 0, pointNumber: 200 }] }),
    );
    await sleep(120);
    expect(paneSensor()).toContain('"order":2');
  });

  it('moving along one row keeps its timer: the pane switches 80 ms after entering it', async () => {
    await renderWithRows([row({ id: 7 })], '?event=7');
    hoverHeat(0, 200);
    await sleep(50);
    hoverHeat(0, 210);
    await sleep(50);
    expect(paneSensor()).toContain('"order":1');
  });

  it('mini charts: one per sensor up to 25, "+ N more" shows all and fewer again; they fold and a click selects', async () => {
    api.get.mockImplementation((url: string) => {
      if (singleId(url)) {
        const d = detail();
        const sensors = Array.from({ length: 30 }, (_, i) => sensorSeries(i + 1));
        return {
          ...d,
          event: { ...d.event, sensor_orders: sensors.map((x) => x.sensor_order) },
          series: { ...d.series, sensors },
        };
      }
      return { elements: [row({ id: 7 })] };
    });
    await render('/staff/measure-events/?event=7');

    expect(minis().data).toHaveLength(50);
    expect(chart().data.find((trace) => trace.type === 'heatmap').y).toHaveLength(25);
    // Per mini its peak triangle and its name.
    const names = () =>
      minis().layout.annotations.filter((note: any) => note.text !== '▼');
    expect(minis().layout.annotations).toHaveLength(50);
    expect(names()[0].text).toBe('<b>me_chart_sensor_short {"order":1}</b>');
    // No zoom or drag: the page scrolls over the minis.
    expect(minis().layout.dragmode).toBe(false);
    expect(minis().layout.xaxis.fixedrange).toBe(true);
    const all = () => byTestId('measure-events-sensor-grid-all')!;
    expect(all().textContent).toContain('me_sensors_more {"count":5}');
    await act(async () => all().click());
    expect(minis().data).toHaveLength(60);
    expect(chart().data.find((trace) => trace.type === 'heatmap').y).toHaveLength(30);
    expect(all().textContent).toContain('me_sensors_less');
    // The same toggle under the heat strip: back to 25.
    await act(async () => byTestId('measure-events-sensors-more')!.click());
    expect(minis().data).toHaveLength(50);

    const fold = document.body.querySelector<HTMLElement>(
      '[data-testid="fold-toggle"][data-test-key="measure-events-sensor-grid"]',
    )!;
    expect(fold.getAttribute('aria-expanded')).toBe('true');
    await act(async () => fold.click());
    expect(fold.getAttribute('aria-expanded')).toBe('false');

    // The fifth trace: EP of the third sensor - selected and outlined.
    act(() => minis().onClick!({ points: [{ curveNumber: 4 }] }));
    // The sensor's label nested in the hint's options.
    expect(byTestId('measure-events-pinned')!.textContent).toContain(
      '{\\"order\\":3}',
    );
    expect(paneSensor()).toContain('"order":3');
    expect(rateTarget()).toContain('"sensors":"3"');
    expect(
      minis().layout.shapes.filter((shape: any) => shape.xref === 'x3 domain' && shape.type === 'rect'
        && shape.line.width === 2),
    ).toHaveLength(1);
  });

  it('minimap: the event on the plan in colour, the others grey, a click picks a sensor', async () => {
    api.get.mockImplementation((url: string) => {
      if (singleId(url)) {
        const d = detail();
        return {
          ...d,
          series: {
            ...d.series,
            sensors: [
              sensorSeries(1, { role: 'founder', name: '149-1' }),
              sensorSeries(2, { role: 'recruit' }),
            ],
            plan: {
              scaled: true,
              meters_per_pixel: 0.05,
              points: [
                { sensor_order: 1, x: 100, y: 100, x_end: null, y_end: null },
                { sensor_order: 2, x: 160, y: 100, x_end: null, y_end: null },
                // A dm band of another sensor: a grey line.
                { sensor_order: 5, x: 100, y: 300, x_end: 500, y_end: 300 },
              ],
            },
          },
        };
      }
      return { elements: [row({ id: 7 })] };
    });
    await render('/staff/measure-events/?event=7');

    const sensor = (order: number) =>
      document.body.querySelector<SVGGElement>(
        `[data-testid="measure-events-minimap-sensor"][data-test-key="${order}"]`,
      )!;
    expect(sensor(1).getAttribute('class')).toContain('me-minimap-sensor--founder');
    expect(sensor(1).textContent).toContain('149-1');
    expect(sensor(2).getAttribute('class')).toContain('me-minimap-sensor--recruit');
    expect(sensor(5).getAttribute('class')).toContain('me-minimap-sensor--other');
    expect(sensor(5).querySelector('line')).not.toBeNull();
    expect(sensor(5).getAttribute('role')).toBeNull();
    // The strongest sensor (2) is picked first - framed.
    expect(sensor(2).getAttribute('class')).toContain('is-picked');
    // True to scale: 400 px wide (+ room) at 0.05 m/px - about 21 m, a bar of 5 m.
    const svg = byTestId('measure-events-minimap')!.querySelector('svg')!;
    expect(svg.getAttribute('preserveAspectRatio')).toBe('xMidYMid meet');
    expect(byTestId('measure-events-minimap-scale-label')!.textContent).toBe(
      'me_minimap_scale {"meters":5}',
    );

    act(() => {
      sensor(1).dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(sensor(1).getAttribute('class')).toContain('is-picked');
    expect(sensor(2).getAttribute('class')).not.toContain('is-picked');
    expect(rateTarget()).toContain('"sensors":"1"');
  });

  it('no minimap without measure points', async () => {
    await renderWithRows([row({ id: 7 })], '?event=7');
    expect(byTestId('measure-events-minimap')).toBeNull();
  });

  it('a click selects a row, Ctrl+click adds another; both are outlined and rated at once', async () => {
    await renderWithRows([row({ id: 7 }), row({ id: 8 })], '?event=7');
    const outlined = () =>
      chart()
        .layout.shapes.filter((shape: any) => shape.yref === 'y2')
        .map((shape: any) => shape.y0 + 0.5);
    expect(outlined()).toEqual([1]); // the strongest, sensor 2
    act(() =>
      chart().onClick!({ points: [{ curveNumber: 1, pointNumber: [0, 10] }] }),
    );
    expect(outlined()).toEqual([0]);
    act(() =>
      chart().onClick!({
        points: [{ curveNumber: 1, pointNumber: [1, 10] }],
        event: { ctrlKey: true },
      }),
    );
    expect(outlined()).toEqual([0, 1]);
    expect(rateTarget()).toContain('me_rate_target {"count":2,"sensors":"1, 2"}');
    // ⌘ + click takes one out again, the last one stays.
    act(() =>
      chart().onClick!({
        points: [{ curveNumber: 1, pointNumber: [0, 10] }],
        event: { metaKey: true },
      }),
    );
    expect(rateTarget()).toContain('"sensors":"2"');
    act(() =>
      chart().onClick!({
        points: [{ curveNumber: 1, pointNumber: [1, 10] }],
        event: { metaKey: true },
      }),
    );
    expect(rateTarget()).toContain('"sensors":"2"');
    act(() =>
      minis().onClick!({ points: [{ curveNumber: 0 }], event: { ctrlKey: true } }),
    );
    expect(rateTarget()).toContain('"sensors":"2, 1"');

    await press('1');
    await press('4');
    await press('Enter');
    // One request for both - all sensors rated: on to the next event.
    expect(postedSensors()).toEqual([[2, 1]]);
    expect(location).toContain('event=8');
  });

  it('[ ] and ← → step the selected sensor through the event (AltGr too); a rated one comes into the form', async () => {
    api.get.mockImplementation((url: string) =>
      singleId(url)
        ? detail({
            my_reviews: [
              {
                user: 'ich@progeo.com',
                sensor_order: 1,
                ratings: { box: 25 },
                comment: 'Kasten',
                updated_at: null,
              },
            ],
          })
        : { elements: [row({ id: 7 })] },
    );
    await render('/staff/measure-events/?event=7');
    // Sensor 2 (the strongest) is not rated by me: an empty form.
    expect(rateTarget()).toContain('"sensors":"2"');
    expect(saveButton().disabled).toBe(true);

    await press(']');
    expect(rateTarget()).toContain('"sensors":"1"');
    expect(levelButton('box', 25).classList.contains('me-level--set')).toBe(true);
    expect(paneSensor()).toContain('"order":1');
    await press('ArrowRight');
    expect(rateTarget()).toContain('"sensors":"2"');
    // Sensor 2 has no rating of mine: the form is empty again, not sensor 1's.
    expect(levelButton('box', 25).classList.contains('me-level--set')).toBe(false);
    expect((byTestId('measure-events-comment') as HTMLTextAreaElement).value).toBe('');
    expect(saveButton().disabled).toBe(true);
    await press('ArrowLeft');
    expect(rateTarget()).toContain('"sensors":"1"');
    // [ with AltGr (Ctrl + Alt on Windows) - a German keyboard; Ctrl alone is no step.
    await act(() => {
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', { key: '[', ctrlKey: true, altKey: true, bubbles: true }),
      );
    });
    expect(rateTarget()).toContain('"sensors":"2"');
    await act(() => {
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', { key: ']', ctrlKey: true, bubbles: true }),
      );
    });
    expect(rateTarget()).toContain('"sensors":"2"');
    expect(text()).toContain('me_key_sensor');
    expect(text()).toContain('me_key_next');
  });

  it('a key some widget took already (defaultPrevented) is left alone', async () => {
    await renderWithRows([row({ id: 7 })], '?event=7');
    await act(() => {
      const taken = new KeyboardEvent('keydown', { key: '1', bubbles: true, cancelable: true });
      taken.preventDefault();
      document.body.dispatchEvent(taken);
    });
    expect(document.body.querySelector('.me-rating-row--active')).toBeNull();
    await press('1');
    expect(document.body.querySelector('.me-rating-row--active')).not.toBeNull();
  });

  it('Ctrl+click adds at most 50 sensors to one rating, then says so', async () => {
    const { toggleSensor, MAX_REVIEW_SENSORS } = await import('./measureEvents');
    const full = Array.from({ length: MAX_REVIEW_SENSORS }, (_, i) => i + 1);
    expect(toggleSensor(full, 99)).toBe(full);
    expect(toggleSensor(full, 3)).not.toContain(3);
    expect(toggleSensor([7], 7)).toEqual([7]);

    api.get.mockImplementation((url: string) => {
      if (!singleId(url)) {
        return { elements: [row({ id: 7 })] };
      }
      const d = detail();
      const sensors = Array.from({ length: 52 }, (_, i) => sensorSeries(i + 1));
      return {
        ...d,
        event: { ...d.event, sensor_orders: sensors.map((x) => x.sensor_order) },
        series: { ...d.series, sensors },
      };
    });
    await render('/staff/measure-events/?event=7');
    await act(async () => byTestId('measure-events-sensors-more')!.click());
    for (let row = 0; row < 52; row += 1) {
      act(() =>
        chart().onClick!({
          points: [{ curveNumber: 1, pointNumber: [row, 10] }],
          event: { ctrlKey: true },
        }),
      );
    }
    expect(rateTarget()).toContain(`"count":${MAX_REVIEW_SENSORS}`);
    expect(byTestId('measure-events-rate-max')!.textContent).toContain(
      `"max":${MAX_REVIEW_SENSORS}`,
    );
  });

  it('N or "next event" goes on without a rating; the skipped event stays in the list', async () => {
    await renderWithRows([row({ id: 7 }), row({ id: 8 })], '?event=7');
    await press('n');
    expect(api.post).not.toHaveBeenCalled();
    expect(location).toContain('event=8');
    expect(renderedRowIds()).toEqual([7, 8]);
  });

  it('"next event" after rating one sensor: the rated event leaves "not rated by me"', async () => {
    api.post.mockImplementation(() => saved());
    await renderWithRows([row({ id: 7 }), row({ id: 8 })], '?event=7');
    await press('1');
    await press('4');
    await press('Enter');
    // One of two sensors: the event stays open and in the list.
    expect(location).toContain('event=7');
    expect(renderedRowIds()).toEqual([7, 8]);
    await act(async () => byTestId('measure-events-next')!.click());
    expect(location).toContain('event=8');
    expect(renderedRowIds()).toEqual([8]);
  });

  it('a whole-event review from before counts every sensor as rated', async () => {
    api.get.mockImplementation((url: string) =>
      singleId(url)
        ? detail({
            my_reviews: [
              {
                user: 'ich@progeo.com',
                sensor_order: null,
                ratings: { leak: 75 },
                comment: '',
                updated_at: null,
              },
            ],
          })
        : { elements: [row({ id: 7 })] },
    );
    await render('/staff/measure-events/?event=7');
    expect(levelButton('leak', 75).classList.contains('me-level--set')).toBe(true);
    expect(byTestId('measure-events-rate-progress')!.textContent).toContain(
      '"rated":2,"total":2',
    );
  });
});

describe('MeasureEventsView: why a sensor is in the event, the cap', () => {
  /** 30 sensors: 28-30 founders (rises 50, 60, 40), the others recruits rising by their number; 29 the strongest. */
  const thirty = () => {
    const d = detail();
    const sensors = Array.from({ length: 30 }, (_, i) => {
      const order = i + 1;
      const founder = order >= 28;
      return sensorSeries(order, {
        role: founder ? 'founder' : 'recruit',
        rise: founder ? { 28: 50, 29: 60, 30: 40 }[order] : order,
        noise: 1.5,
        threshold: founder ? 9 : 4.5,
        ...(order === 29
          ? { d: TIMES.map((_, cell) => 29 + (cell >= 150 ? 20 : 0)) }
          : {}),
      });
    });
    return {
      ...d,
      event: { ...d.event, sensor_orders: sensors.map((x) => x.sensor_order) },
      series: { ...d.series, sensors },
    };
  };
  const heat = () => chart().data.find((trace) => trace.type === 'heatmap');

  beforeEach(() => {
    api.get.mockImplementation((url: string) =>
      singleId(url) ? thirty() : { elements: [row({ id: 7 })] },
    );
  });

  it('founders ● first, then recruits ○, each by their rise; 25 rows, "+ 5 more"; a legend', async () => {
    await render('/staff/measure-events/?event=7');
    const labels: string[] = heat().y;
    expect(labels).toHaveLength(25);
    expect(labels.slice(0, 4)).toEqual([
      'me_chart_sensor_short {"order":29} ●',
      'me_chart_sensor_short {"order":28} ●',
      'me_chart_sensor_short {"order":30} ●',
      'me_chart_sensor_short {"order":27} ○',
    ]);
    // The recruits rising least are hidden.
    expect(labels[24]).toBe('me_chart_sensor_short {"order":6} ○');
    expect(byTestId('measure-events-sensors-more')!.textContent).toContain(
      'me_sensors_more {"count":5}',
    );
    expect(byTestId('measure-events-roles-legend')!.textContent).toBe(
      'me_roles_legend',
    );
    // The minis follow the same order.
    expect(
      minis().layout.annotations.find((note: any) => note.text !== '▼').text,
    ).toBe('<b>me_chart_sensor_short {"order":29} ●</b>');
  });

  it('the tooltip of a row tells the role, rise, noise and threshold', async () => {
    await render('/staff/measure-events/?event=7');
    expect(heat().hovertemplate).toContain('%{customdata[3]}');
    expect(heat().customdata[0][100][3]).toBe(
      'me_role_founder · me_sensor_evidence {"rise":"60","noise":"1,5","threshold":"9"}',
    );
    expect(heat().customdata[3][100][3]).toContain('me_role_recruit');
  });

  it('no role known (an older event): no marks, no legend, the rise without threshold', async () => {
    api.get.mockImplementation((url: string) => {
      if (!singleId(url)) {
        return { elements: [row({ id: 7 })] };
      }
      const d = detail();
      return {
        ...d,
        series: {
          ...d.series,
          sensors: d.series.sensors.map((x) => ({ ...x, role: null, rise: 3, noise: 1, threshold: null })),
        },
      };
    });
    await render('/staff/measure-events/?event=7');
    expect(heat().y).toEqual([
      'me_chart_sensor_short {"order":1}',
      'me_chart_sensor_short {"order":2}',
    ]);
    expect(byTestId('measure-events-roles-legend')).toBeNull();
    expect(byTestId('measure-events-sensors-more')).toBeNull();
    expect(heat().customdata[0][0][3]).toMatch(
      /^me_sensor_evidence_no_threshold \{"rise":"3","noise":"1"/,
    );
  });

  it('stepping onto a hidden sensor shows all rows; fewer rows again select the first one shown', async () => {
    await render('/staff/measure-events/?event=7');
    expect(rateTarget()).toContain('"sensors":"29"');
    // [ from the first row wraps to the last one: sensor 1, hidden.
    await press('[');
    expect(rateTarget()).toContain('"sensors":"1"');
    expect(heat().y).toHaveLength(30);
    expect(paneSensor()).toContain('"order":1');
    expect(byTestId('measure-events-sensors-more')!.textContent).toContain(
      'me_sensors_less',
    );

    await act(async () => byTestId('measure-events-sensors-more')!.click());
    expect(heat().y).toHaveLength(25);
    // Sensor 1 is hidden now: the first row shown takes its place.
    expect(rateTarget()).toContain('"sensors":"29"');
    expect(paneSensor()).toContain('"order":29');
  });

  it('a strongest sensor beyond the cap opens with all rows, and they can be folded', async () => {
    api.get.mockImplementation((url: string) => {
      if (!singleId(url)) {
        return { elements: [row({ id: 7 })] };
      }
      const d = thirty();
      // Sensor 1 (the recruit rising least) has the widest swing.
      const sensors = d.series.sensors.map((x) =>
        x.sensor_order === 1
          ? { ...x, d: TIMES.map((_, cell) => 1 + (cell >= 150 ? 40 : 0)) }
          : x,
      );
      return { ...d, series: { ...d.series, sensors } };
    });
    await render('/staff/measure-events/?event=7');
    expect(rateTarget()).toContain('"sensors":"1"');
    expect(heat().y).toHaveLength(30);
    await act(async () => byTestId('measure-events-sensors-more')!.click());
    expect(heat().y).toHaveLength(25);
    expect(rateTarget()).toContain('"sensors":"29"');
  });
});

describe('MeasureEventsView: the next event across pages', () => {
  const four = [7, 8, 9, 10].map((id) => row({ id }));

  it('all events: saving the last row of a page opens the first row of the next page', async () => {
    api.get.mockImplementation(serveRows(four, 2));
    api.post.mockImplementation(() => saved({ id: 8 }));
    await render('/staff/measure-events/?event=8&mine=all');
    await rateAllSensors();

    expect(locationParams().get('page')).toBe('2');
    expect(locationParams().get('event')).toBe('9');
    expect(renderedRowIds()).toEqual([9, 10]);
  });

  it('all events: rated events move back, the ones that moved up open - none skipped', async () => {
    // Like the server: fewer ratings first, so the rated events go to the end.
    api.get.mockImplementation((url: string) => {
      const rated = reviewedIds();
      const order = [
        ...four.filter((candidate) => !rated.has(candidate.id)),
        ...four.filter((candidate) => rated.has(candidate.id)),
      ];
      return serveRows(order, 2)(url);
    });
    api.post.mockImplementation((url: string) =>
      saved({ id: Number(/\/(\d+)\/review\/$/.exec(url)?.[1]) }),
    );
    await render('/staff/measure-events/?event=7&mine=all');
    await rateAllSensors();
    expect(locationParams().get('event')).toBe('8');
    await rateAllSensors();

    // 9 and 10 moved up onto page 1: they open, page 2 (7 and 8 now) is not where they are.
    expect(locationParams().get('page')).toBeNull();
    expect(locationParams().get('event')).toBe('9');
    expect(renderedRowIds()).toEqual([9, 10]);
  });

  it('a page past the end: the URL takes the page the server answered with', async () => {
    api.get.mockImplementation((url: string) =>
      isSummary(url)
        ? SUMMARY
        : { count: 3, pages: 2, elements: [row({ id: 5 })] },
    );
    await render('/staff/measure-events/?page=9');
    expect(locationParams().get('page')).toBe('2');
    expect(lastUrl()).toContain('page=2');
  });

  it('not rated by me: the page is read again, the row that moved up opens - none skipped', async () => {
    api.get.mockImplementation(serveRows(four, 2));
    api.post.mockImplementation(() => saved({ id: 8 }));
    await render('/staff/measure-events/?event=8');
    await rateAllSensors();

    // Event 9 moved from page 2 onto page 1 - the page stays.
    expect(locationParams().get('page')).toBeNull();
    expect(locationParams().get('event')).toBe('9');
    expect(renderedRowIds()).toEqual([7, 9]);
  });

  it('not rated by me: after a save in the middle the page is read again as well', async () => {
    api.get.mockImplementation(serveRows(four, 2));
    api.post.mockImplementation(() => saved({ id: 7 }));
    await render('/staff/measure-events/?event=7');
    await rateAllSensors();

    expect(locationParams().get('event')).toBe('8');
    // The page's last row is the one of page 2 now; paging on skips nothing.
    expect(renderedRowIds()).toEqual([8, 9]);
  });
});

describe('MeasureEventsView: delete (superusers)', () => {
  const dialogText = () => byTestId('measure-events-delete-dialog')?.textContent ?? '';
  const confirm = () =>
    act(async () => byTestId('measure-events-delete-dialog-confirm')!.click());
  const rowCheckboxes = () => [
    ...document.body.querySelectorAll<HTMLInputElement>(
      '.rdt_TableBody .progeo-table-check',
    ),
  ];
  const deleteCalls = () =>
    api.post.mock.calls.filter(([url]) => !/\/review\/$/.test(url as string));

  it('staff without superuser: no checkboxes and no delete buttons', async () => {
    await render('/staff/measure-events/?event=7');
    expect(byTestId('measure-events-delete-selected')).toBeNull();
    expect(byTestId('measure-events-delete-all')).toBeNull();
    expect(byTestId('measure-events-delete-one')).toBeNull();
    expect(document.body.querySelector('.progeo-table-check')).toBeNull();
  });

  it('deletes the ticked rows after a dialog with the count and the rated ones', async () => {
    setUser({ is_superuser: true });
    await renderWithRows(
      [row({ id: 9, review_count: 2 }), row({ id: 7 }), row({ id: 5 })],
      '?event=9',
    );
    api.post.mockImplementation(() => ({ deleted: 2, deleted_reviewed: 1 }));
    const selectedButton = byTestId(
      'measure-events-delete-selected',
    ) as HTMLButtonElement;
    expect(selectedButton.disabled).toBe(true);

    await act(async () => rowCheckboxes()[0].click());
    await act(async () => rowCheckboxes()[1].click());
    // Ticking does not open the row.
    expect(locationParams().get('event')).toBe('9');
    expect(selectedButton.textContent).toContain('"count":2');

    await act(async () => selectedButton.click());
    expect(dialogText()).toContain('me_delete_message {"count":2}');
    const warning = byTestId('measure-events-delete-reviewed')!;
    expect(warning.textContent).toBe('me_delete_reviewed {"reviewed":1}');
    expect(warning.classList.contains('me-delete-warning')).toBe(true);
    expect(deleteCalls()).toHaveLength(0);

    const loadsBefore = urls().length;
    await confirm();
    expect(deleteCalls()).toEqual([
      [
        '/v1/measure-events/bulk-delete/',
        { ids: [9, 7] },
        expect.anything(),
        expect.anything(),
      ],
    ]);
    // The opened event was deleted: its detail closes; list and pie load again.
    expect(locationParams().get('event')).toBeNull();
    expect(byTestId('measure-events-delete-dialog')).toBeNull();
    expect(urls().length).toBeGreaterThan(loadsBefore);
    expect(urls().slice(loadsBefore).some(isSummary)).toBe(true);
    expect(api.snackbar).toHaveBeenCalledWith(
      'me_deleted {"count":2,"reviewed":1}',
      { variant: 'success' },
    );
  });

  it('cancel deletes nothing', async () => {
    setUser({ is_superuser: true });
    await render();
    await act(async () => rowCheckboxes()[1].click());
    await act(async () => byTestId('measure-events-delete-selected')!.click());
    expect(dialogText()).toContain('me_delete_none_reviewed');
    await act(async () =>
      byTestId('measure-events-delete-dialog-cancel')!.click(),
    );
    expect(byTestId('measure-events-delete-dialog')).toBeNull();
    expect(deleteCalls()).toHaveLength(0);
  });

  it('the opened event from the detail header', async () => {
    setUser({ is_superuser: true });
    await render('/staff/measure-events/?event=7');
    api.post.mockImplementation(() => ({ deleted: 1, deleted_reviewed: 0 }));
    await act(async () => byTestId('measure-events-delete-one')!.click());
    expect(dialogText()).toContain('me_delete_message {"count":1}');
    expect(byTestId('measure-events-delete-reviewed')).toBeNull();
    await confirm();
    expect(deleteCalls()[0].slice(0, 2)).toEqual([
      '/v1/measure-events/bulk-delete/',
      { ids: [7] },
    ]);
    expect(locationParams().get('event')).toBeNull();
  });

  it('all of the filters: the count read right before the dialog is sent as confirm_count', async () => {
    setUser({ is_superuser: true });
    api.get.mockImplementation((url: string) => {
      if (isSummary(url)) {
        return url.includes('predicted=box')
          ? { total: 5, reviewed: 3, by_class: { box: 5 } }
          : SUMMARY;
      }
      return { count: 5, pages: 1, elements: [row({ id: 7, predicted: 'box' })] };
    });
    api.post.mockImplementation(() => ({ deleted: 5, deleted_reviewed: 3 }));
    await render('/staff/measure-events/?predicted=box&mine=all&q=halle');
    expect(byTestId('measure-events-delete-all')!.textContent).toContain(
      '"count":5',
    );

    await act(async () => byTestId('measure-events-delete-all')!.click());
    expect(lastSummary()).toContain('predicted=box');
    expect(dialogText()).toContain('me_delete_all_message {"count":5}');
    expect(byTestId('measure-events-delete-reviewed')!.textContent).toContain(
      '"reviewed":3',
    );

    await confirm();
    const [url, body] = deleteCalls()[0];
    expect(url).toMatch(/^\/v1\/measure-events\/delete-matching\/\?/);
    const query = new URLSearchParams((url as string).split('?')[1]);
    expect(Object.fromEntries(query)).toEqual({
      predicted: 'box',
      mine: 'all',
      search: 'halle',
    });
    expect(body).toEqual({ confirm_count: 5 });
  });

  it('a changed count (409) deletes nothing and asks again with the server numbers', async () => {
    setUser({ is_superuser: true });
    await render();
    api.post.mockImplementation(() => ({
      fail: { response: { status: 409, data: { count: 9, reviewed: 4 } } },
    }));
    await act(async () => byTestId('measure-events-delete-all')!.click());
    expect(dialogText()).toContain('me_delete_all_message {"count":6}');
    await confirm();
    expect(api.snackbar).toHaveBeenCalledWith('me_delete_stale', {
      variant: 'error',
    });
    expect(dialogText()).toContain('me_delete_all_message {"count":9}');
    expect(byTestId('measure-events-delete-reviewed')!.textContent).toContain(
      '"reviewed":4',
    );

    api.post.mockImplementation(() => ({ deleted: 9, deleted_reviewed: 4 }));
    await confirm();
    expect(api.post.mock.calls.slice(-1)[0][1]).toEqual({ confirm_count: 9 });
    expect(byTestId('measure-events-delete-dialog')).toBeNull();
  });

  it('more than the server allows at once: no dialog, a hint to narrow the filters', async () => {
    setUser({ is_superuser: true });
    await render();
    api.get.mockImplementation((url: string) =>
      isSummary(url)
        ? { total: 5001, reviewed: 0, by_class: { leak: 5001 } }
        : { count: 2, pages: 1, elements: [row({ id: 7 })] },
    );
    await act(async () => byTestId('measure-events-delete-all')!.click());
    expect(byTestId('measure-events-delete-dialog')).toBeNull();
    expect(api.snackbar).toHaveBeenCalledWith(
      'me_delete_too_many {"count":5001,"max":5000}',
      { variant: 'info' },
    );
  });
});

const lastSummary = () => urls().filter(isSummary).slice(-1)[0];

// ---------------------------------------------------------------------------- zoom and manual marking

/** The detail of a short event: 3 h from 08:30 (peak 09:30), or `hours` long. */
const shortEvent = (hours = 3, changes: Partial<MeasureEventDetail['event']> = {}) => {
  const d = detail();
  const end = new Date(Date.UTC(2026, 10, 20, 8, 30) + hours * 3_600_000)
    .toISOString()
    .slice(0, 19);
  return {
    ...d,
    event: {
      ...d.event,
      onset_at: '2026-11-20T08:30:00',
      peak_at: '2026-11-20T09:30:00',
      end_at: end,
      ...changes,
    },
  };
};

const serveDetail = (make: () => MeasureEventDetail, rows = [row({ id: 7 })]) =>
  api.get.mockImplementation((url: string) => {
    if (singleId(url)) {
      return make();
    }
    return isSummary(url) ? SUMMARY : { count: rows.length, pages: 1, elements: rows };
  });

const click = (id: string) =>
  act(async () => {
    byTestId(id)!.click();
  });

describe('MeasureEventsView: the chart opens on the event', () => {
  it('a 3 h event opens zoomed (6 h before, 12 h after) with points; "whole window" shows the 10 days with lines', async () => {
    serveDetail(() => shortEvent(3));
    await render('/staff/measure-events/?event=7');

    expect(chart().layout.xaxis.range).toEqual([
      '2026-11-20 02:30:00',
      '2026-11-20 23:30:00',
    ]);
    expect(chart().data[0].mode).toBe('lines+markers');
    // The minis follow the view.
    expect(minis().layout.xaxis.range).toEqual(chart().layout.xaxis.range);
    expect(minis().data[0].mode).toBe('lines+markers');
    // The nearest point only - no unified box over the event.
    expect(chart().layout.hovermode).toBe('closest');
    expect(minis().layout.hovermode).toBe('closest');

    await click('measure-events-view-full');
    expect(chart().layout.xaxis.range).toEqual([
      '2026-11-17 00:00:00',
      '2026-11-26 23:30:00',
    ]);
    expect(chart().data[0].mode).toBe('lines');
    expect(minis().data[0].mode).toBe('lines');

    await click('measure-events-view-event');
    expect(chart().layout.xaxis.range[0]).toBe('2026-11-20 02:30:00');
  });

  it('a long event: twice / four times its duration around it, clamped to the window', async () => {
    serveDetail(() => shortEvent(48));
    await render('/staff/measure-events/?event=7');

    // 2 x 48 h before the onset (Nov 16) is before the window: its first cell.
    expect(chart().layout.xaxis.range).toEqual([
      '2026-11-17 00:00:00',
      '2026-11-26 23:30:00',
    ]);
    expect(chart().data[0].mode).toBe('lines');
  });

  it('points follow a Ctrl+wheel zoom: 2 days or less with points, back to the window without', async () => {
    serveDetail(() => shortEvent(3));
    await render('/staff/measure-events/?event=7');
    await click('measure-events-view-full');
    expect(chart().data[0].mode).toBe('lines');

    act(() =>
      chart().onRelayout!({
        'xaxis.range[0]': '2026-11-20 00:00:00',
        'xaxis.range[1]': '2026-11-21 12:00:00',
      }),
    );
    expect(chart().data[0].mode).toBe('lines+markers');
    expect(chart().data.find((trace) => trace.yaxis === 'y3').mode).toBe(
      'lines+markers',
    );
    act(() => chart().onRelayout!({ 'xaxis.autorange': true }));
    expect(chart().data[0].mode).toBe('lines');
    // A relayout not about x changes nothing.
    act(() => chart().onRelayout!({ 'yaxis.range[0]': 0 }));
    expect(chart().data[0].mode).toBe('lines');
  });

  it('a short event in the whole window: an outline 1 % of the view wide instead of a fill', async () => {
    serveDetail(() => shortEvent(1));
    await render('/staff/measure-events/?event=7');
    // Zoomed: 1 h of 19 h is wide enough - the light fill.
    expect(chart().layout.shapes[0].fillcolor).toBe('rgba(9, 75, 129, 0.05)');

    await click('measure-events-view-full');
    const span = chart().layout.shapes[0];
    expect(span.fillcolor).toBe('rgba(0, 0, 0, 0)');
    expect(span.line.width).toBe(1);
    // 1 % of the 239.5 h window around the event's middle (09:00).
    const ms = (value: string) => new Date(value.replace(' ', 'T')).getTime();
    expect((ms(span.x1) - ms(span.x0)) / 3_600_000).toBeCloseTo(2.395, 1);
    expect((ms(span.x0) + ms(span.x1)) / 2).toBeCloseTo(
      ms('2026-11-20 09:00:00'),
      -5,
    );
  });
});

describe('MeasureEventsView: marking a region', () => {
  const select = (from: string, to: string) =>
    act(() => chart().onSelected!({ range: { x: [to, from], y: [0, 1] } }));

  it('"mark region": a drag selects the region; the panel shows from, to and sensors; the new event opens', async () => {
    await renderWithRows([row({ id: 7 })], '?event=7');
    // A drag always selects a span (it measures outside marking) - never Plotly's zoom.
    expect(chart().layout.dragmode).toBe('select');

    await click('measure-events-mark');
    expect(chart().layout.dragmode).toBe('select');
    expect(chart().layout.selectdirection).toBe('h');
    expect(byTestId('measure-events-mark-hint')).not.toBeNull();
    expect(byTestId('measure-events-mark-panel')).toBeNull();

    // Dragged right to left: sorted.
    select('2026-11-20 06:00:00', '2026-11-20 10:00:00');
    expect(byTestId('measure-events-mark-hint')).toBeNull();
    const panel = byTestId('measure-events-mark-panel')!;
    expect(panel.querySelector('[data-testid="measure-events-mark-from"] b')).not.toBeNull();
    expect(byTestId('measure-events-mark-to')!.querySelector('b')).not.toBeNull();
    // The draft: a dashed outline on top.
    const { shapes } = chart().layout;
    const draft = shapes[shapes.length - 1];
    expect(draft).toMatchObject({
      type: 'rect',
      x0: '2026-11-20 06:00:00',
      x1: '2026-11-20 10:00:00',
      layer: 'above',
    });
    expect(draft.line.dash).toBe('dash');
    // Hover and pin keep working while marking.
    act(() => chart().onClick!({ points: [{ curveNumber: 1, pointNumber: [0, 3] }] }));
    expect(byTestId('measure-events-pinned')).not.toBeNull();

    api.post.mockImplementation(() =>
      row({ id: 31, event_id: 310, origin: 'manual', sensor_count: 2 }),
    );
    await click('measure-events-mark-confirm');
    expect(api.post).toHaveBeenCalledWith(
      '/v1/measure-events/manual/',
      {
        project_id: 4711,
        device_id: 12,
        from: '2026-11-20T06:00:00',
        to: '2026-11-20T10:00:00',
        sensor_orders: [1, 2],
      },
      expect.any(Function),
      expect.any(Function),
    );
    expect(locationParams().get('event')).toBe('31');
    expect(api.snackbar).toHaveBeenCalledWith('me_mark_saved', {
      variant: 'success',
    });
    expect(urls()).toContain('/v1/measure-events/31/');
  });

  it('a span under 1 hour cannot be created; Esc ends marking', async () => {
    await renderWithRows([row({ id: 7 })], '?event=7');
    await click('measure-events-mark');
    select('2026-11-20 06:00:00', '2026-11-20 06:30:00');

    expect(byTestId('measure-events-mark-problem')!.textContent).toBe(
      'me_mark_too_short {"max":50}',
    );
    expect(
      (byTestId('measure-events-mark-confirm') as HTMLButtonElement).disabled,
    ).toBe(true);

    await press('Escape');
    expect(byTestId('measure-events-mark-panel')).toBeNull();
    expect(chart().layout.dragmode).toBe('select');
    expect(chart().layout.shapes.slice(-1)[0].layer).not.toBe('above');
  });

  it('a drag while not marking measures its duration - live, then in the chart until Esc, ✕ or a click', async () => {
    await renderWithRows([row({ id: 7 })], '?event=7');
    const badge = () => byTestId('measure-events-span');
    const measuredLabel = () =>
      chart().layout.annotations.find((note: { text: string }) =>
        note.text.includes(' hour'),
      );
    expect(badge()).toBeNull();

    // While dragging: the duration above the chart, the figure untouched.
    const layout = chart().layout;
    act(() =>
      chart().onSelecting!({
        range: { x: ['2026-11-20 06:00:00', '2026-11-20 07:45:00'], y: [0, 1] },
      }),
    );
    expect(badge()!.textContent).toBe('me_chart_duration 1 hour and 45 minutes');
    expect(chart().layout).toBe(layout);

    select('2026-11-20 06:00:00', '2026-11-20 10:00:00');
    expect(byTestId('measure-events-mark-panel')).toBeNull();
    expect(badge()!.textContent).toContain('4 hours');
    expect(measuredLabel()).toMatchObject({ x: '2026-11-20 08:00:00', text: '<b>4 hours</b>' });
    const shape = chart().layout.shapes.find(
      (entry: { x0: string; x1: string }) =>
        entry.x0 === '2026-11-20 06:00:00' && entry.x1 === '2026-11-20 10:00:00',
    );
    expect(shape).toMatchObject({ type: 'rect', layer: 'above' });

    await press('Escape');
    expect(badge()).toBeNull();
    expect(measuredLabel()).toBeUndefined();

    select('2026-11-20 06:00:00', '2026-11-20 06:40:00');
    expect(badge()!.textContent).toContain('40 minutes');
    act(() => (badge()!.querySelector('button') as HTMLButtonElement).click());
    expect(badge()).toBeNull();

    select('2026-11-20 06:00:00', '2026-11-22 09:05:00');
    // Two units: the 5 minutes are dropped.
    expect(badge()!.textContent).toContain('2 days and 3 hours');
    act(() => chart().onClick!({ points: [{ curveNumber: 1, pointNumber: [0, 3] }] }));
    expect(badge()).toBeNull();
  });

  it('a refused region keeps the panel and shows the reason', async () => {
    await renderWithRows([row({ id: 7 })], '?event=7');
    await click('measure-events-mark');
    select('2026-11-20 06:00:00', '2026-11-20 10:00:00');
    api.post.mockImplementation(() => ({
      fail: { response: { data: { reason: 'no measurements in the region' } } },
    }));
    await click('measure-events-mark-confirm');

    expect(api.snackbar).toHaveBeenCalledWith(
      'me_mark_failed {"reason":"no measurements in the region"}',
      { variant: 'error' },
    );
    expect(byTestId('measure-events-mark-panel')).not.toBeNull();
    expect(locationParams().get('event')).toBe('7');
  });
});

describe('MeasureEventsView: manual events', () => {
  it('the list marks manual events with a badge', async () => {
    api.get.mockImplementation((url: string) =>
      isSummary(url)
        ? SUMMARY
        : {
            count: 2,
            pages: 1,
            elements: [row({ id: 9, origin: 'manual' }), row({ id: 7 })],
          },
    );
    await render();

    const badges = document.body.querySelectorAll<HTMLElement>(
      '[data-testid="measure-events-manual"]',
    );
    expect([...badges].map((badge) => badge.dataset.testKey)).toEqual(['9']);
    expect(badges[0].textContent).toBe('me_manual');
  });

  it('the detail header names a manual event and who marked it', async () => {
    serveDetail(() => {
      const d = detail();
      return {
        ...d,
        event: { ...d.event, origin: 'manual', created_by: 'ida-reviewer' },
      };
    });
    await render('/staff/measure-events/?event=7');

    const badge = byTestId('measure-events-detail-manual')!;
    expect(badge.textContent).toBe('me_manual');
    expect(badge.title).toBe('me_manual_by {"user":"ida-reviewer"}');
  });

  it('a detected event has no badge', async () => {
    await renderWithRows([row({ id: 7 })], '?event=7');
    expect(byTestId('measure-events-detail-manual')).toBeNull();
    expect(byTestId('measure-events-manual')).toBeNull();
  });

  it('?origin= filters through the server and shows as an active filter', async () => {
    api.get.mockImplementation((url: string) =>
      isSummary(url) ? SUMMARY : { count: 0, pages: 1, elements: [] },
    );
    await render('/staff/measure-events/?origin=manual');

    expect(lastUrl()).toContain('origin=manual');
    expect(urls().some((url) => isSummary(url) && url.includes('origin=manual'))).toBe(true);
    expect(byTestId('measure-events-empty')!.textContent).toContain(
      'me_origin_manual',
    );
  });
});

describe('MeasureEventsView: marking, review fixes', () => {
  const select = (from: string, to: string) =>
    act(() => chart().onSelected!({ range: { x: [from, to], y: [0, 1] } }));
  const lastTouchScroll = () => api.touchScroll[api.touchScroll.length - 1];

  it('phones: one finger scrolls the page - while marking it drags the region', async () => {
    await renderWithRows([row({ id: 7 })], '?event=7');
    expect(lastTouchScroll()).toBe(api.graphDiv);
    expect(api.graphDiv).not.toBeNull();

    await click('measure-events-mark');
    expect(lastTouchScroll()).toBeNull();

    await press('Escape');
    expect(lastTouchScroll()).toBe(api.graphDiv);
  });

  it('Enter with the mark panel open creates the event, not the rating', async () => {
    await renderWithRows([row({ id: 7 })], '?event=7');
    await press('1');
    await press('3');
    await click('measure-events-mark');
    select('2026-11-20 06:00:00', '2026-11-20 10:00:00');
    api.post.mockImplementation(() => row({ id: 31, origin: 'manual' }));

    await press('Enter');
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(api.post.mock.calls[0][0]).toBe('/v1/measure-events/manual/');
    expect(locationParams().get('event')).toBe('31');
  });

  it('N does not leave the event while the mark panel is open', async () => {
    await renderWithRows([row({ id: 7 }), row({ id: 8 })], '?event=7');
    await click('measure-events-mark');
    select('2026-11-20 06:00:00', '2026-11-20 10:00:00');
    await press('n');
    expect(locationParams().get('event')).toBe('7');
    expect(byTestId('measure-events-mark-panel')).not.toBeNull();
  });

  it('Enter does nothing while the region cannot be created', async () => {
    await renderWithRows([row({ id: 7 })], '?event=7');
    await click('measure-events-mark');
    select('2026-11-20 06:00:00', '2026-11-20 06:20:00');
    await press('Enter');
    expect(api.post).not.toHaveBeenCalled();
  });

  it("Plotly's selection box is dropped after a selection and when marking ends", async () => {
    await renderWithRows([row({ id: 7 })], '?event=7');
    expect(chart().layout.selections).toEqual([]);
    const revisions = [chart().layout.selectionrevision];
    await click('measure-events-mark');
    select('2026-11-20 06:00:00', '2026-11-20 10:00:00');
    revisions.push(chart().layout.selectionrevision);
    await click('measure-events-mark-cancel');
    revisions.push(chart().layout.selectionrevision);
    expect(new Set(revisions).size).toBe(3);
    expect(chart().layout.selections).toEqual([]);
  });

  it('each click on the view toggle drops a user zoom (new uirevision)', async () => {
    await renderWithRows([row({ id: 7 })], '?event=7');
    const first = chart().layout.uirevision;
    await click('measure-events-view-event');
    const second = chart().layout.uirevision;
    expect(second).not.toBe(first);
    act(() =>
      chart().onRelayout!({
        'xaxis.range[0]': '2026-11-20 08:00:00',
        'xaxis.range[1]': '2026-11-20 09:00:00',
      }),
    );
    await click('measure-events-view-event');
    expect(chart().layout.uirevision).not.toBe(second);
  });

  it('a manual event is complete: no "ongoing" hint', async () => {
    serveDetail(() => {
      const d = detail();
      return {
        ...d,
        event: { ...d.event, origin: 'manual', complete: false, created_by: 'ida-reviewer' },
      };
    });
    await render('/staff/measure-events/?event=7');
    expect(byTestId('measure-events-incomplete')).toBeNull();
  });
});
