// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  canRegister,
  emptyForm,
  registerBody,
  signalText,
  swapPairs,
  type DraginoSensor,
  type SensorListResult,
  type SensorListRow,
  type UnassignedSensor,
} from './draginoSensors';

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

// The resizable columns watch their widths; jsdom has no ResizeObserver.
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
  // Stable like i18next's - effects depend on `t`.
  translation: {
    t: (key: string, options?: Record<string, unknown>) =>
      options ? `${key} ${JSON.stringify(options)}` : key,
    i18n: { language: 'de' },
  },
}));

vi.mock('../../axiosConfig', () => ({
  default: {
    perform_get: (_auth: unknown, url: string, ok: Ok) =>
      ok({ data: api.get(url) }),
    perform_post: (
      _auth: unknown,
      url: string,
      body: unknown,
      ok: Ok,
      fail: Fail,
    ) => api.post(url, body, ok, fail),
  },
}));
const auth = vi.hoisted(() => ({}));
vi.mock('../../../hooks/CoreAuthProvider', () => ({ useAuth: () => auth }));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTranslation: () => api.translation,
}));
const query = vi.hoisted(() => ({ search: '' }));
vi.mock('react-router', () => ({
  useSearchParams: () => [new URLSearchParams(query.search)],
}));

const { default: DraginoSensorsView } = await import('./DraginoSensorsView');

// Invented IMEIs (no real devices).
const REGISTERED: DraginoSensor = {
  imei: '861234500000017',
  iccid: null,
  label: 'smartex io 1',
  sensor_type: 'io_point',
  location_id: 900,
  location_name: 'Musterhalle',
  project_id: 9000,
  measure_point: 1,
  divider_ohm: 10000,
  divider_real_ohm: 9950,
  supply_v: 12,
  firmware: 'v1.2.5',
  device: '861234500000017',
  valid_from: null,
  valid_until: null,
  active: true,
  device_id: 5,
  last_seen: '2026-12-01T10:00:00Z',
  battery_v: 3.381,
  signal: 20,
  warnings: ['battery_low'],
};

const UNASSIGNED: UnassignedSensor = {
  imei: '861234500000025',
  database: 'default',
  device_id: 6,
  location_id: null,
  packets: 14,
  last_seen: '2026-12-02T08:00:00Z',
  battery_v: 3.6,
  signal: 99,
};

const getResponse = (url: string) => {
  if (url.endsWith('sensors/'))
    return {
      sensors: [REGISTERED],
      limits: { wet_threshold_ma: 1, battery_low_v: 3.4, silent_hint_hours: 48, silent_alarm_hours: 72 },
    };
  if (url.endsWith('unassigned/')) return { sensors: [UNASSIGNED] };
  return {
    enabled: true,
    last_run: '2026-12-11T09:06:00Z',
    last_report: { packets: 3, stored: 12, errors: [] },
  };
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  api.get.mockReset();
  api.post.mockReset();
  api.get.mockImplementation(getResponse);
  api.post.mockImplementation((_url: string, _body: unknown, ok: Ok) =>
    ok({ data: {} }),
  );
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const listRow = (changes: Partial<SensorListRow>): SensorListRow => ({
  row: 2,
  imei: '861234500000041',
  label: 'smartex io 1',
  iccid: null,
  firmware: 'v1.2.5',
  divider_ohm: 10000,
  divider_real_ohm: null,
  measure_point: 1,
  status: 'new',
  changes: [],
  reason: null,
  note: null,
  unassigned_packets: 0,
  swap_with: null,
  sensor_type: 'io_point',
  ...changes,
});

const LIST: SensorListResult = {
  location: { id: 900, name: 'Musterhalle', project_id: 9000 },
  sensor_type: 'io_point',
  rows: [
    listRow({ unassigned_packets: 3 }),
    listRow({
      row: 3,
      imei: '861234500000058',
      label: 'smartex io 9 (neu)',
      measure_point: 9,
      status: 'conflict',
      reason: 'measuring point 9 also in row 4 - register the swap',
      swap_with: '861234500000066',
    }),
    listRow({
      row: 4,
      imei: '861234500000066',
      label: 'smartex io 9 (alt)',
      measure_point: 9,
      status: 'conflict',
      reason: 'measuring point 9 also in row 3 - register the swap',
      swap_with: '861234500000058',
    }),
  ],
  counts: { new: 1, conflict: 2 },
};

const render = async () => {
  await act(async () => {
    root.render(<DraginoSensorsView />);
  });
};

const byTestId = (id: string, key?: string) =>
  document.body.querySelector<HTMLElement>(
    `[data-testid="${id}"]${key ? `[data-test-key="${key}"]` : ''}`,
  );
const type = (id: string, value: string) =>
  act(async () => {
    const field = byTestId(id) as HTMLInputElement;
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value',
    )!.set!.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });

describe('draginoSensors helpers', () => {
  it('sends numbers and nulls, never empty strings', () => {
    expect(
      registerBody({
        ...emptyForm(' 861234500000017 '),
        location_id: '900',
        divider_real_ohm: '9950,5',
      }),
    ).toEqual({
      imei: '861234500000017',
      location_id: 900,
      label: null,
      sensor_type: 'io_point',
      divider_ohm: 10000,
      divider_real_ohm: 9950.5,
      wet_threshold_ma: null,
      firmware: null,
      iccid: null,
      measure_point: null,
    });
  });

  it('needs a 15-digit IMEI and a location', () => {
    expect(canRegister({ ...emptyForm('861234500000017'), location_id: '900' })).toBe(true);
    expect(canRegister(emptyForm('861234500000017'))).toBe(false);
    expect(canRegister({ ...emptyForm('8612345'), location_id: '900' })).toBe(false);
  });

  it('shows CSQ as dBm, 99 as no signal', () => {
    expect(signalText(20)).toBe('CSQ 20 (-73 dBm)');
    expect(signalText(99)).toBe('–');
    expect(signalText(null)).toBe('–');
  });
});

describe('DraginoSensorsView', () => {
  it('lists the registered and the unassigned sensors', async () => {
    await render();

    expect(api.get).toHaveBeenCalledWith('/v1/dragino/sensors/');
    expect(api.get).toHaveBeenCalledWith('/v1/dragino/unassigned/');
    expect(api.get).toHaveBeenCalledWith('/v1/dragino/import/');
    expect(byTestId('dragino-import-state')!.textContent).toContain(
      'dragino_import_on',
    );
    expect(byTestId('dragino-registered-table')!.textContent).toContain(
      'smartex io 1',
    );
    expect(byTestId('dragino-unassigned-table')!.textContent).toContain(
      '861234500000025',
    );
  });

  it('shows the warnings of a sensor and the limits', async () => {
    await render();

    expect(byTestId('dragino-warning-battery_low', '861234500000017')!.textContent).toBe(
      'dragino_warning_battery_low',
    );
    expect(byTestId('dragino-limits')!.textContent).toBe(
      'dragino_limits {"wet":1,"battery":"3.40","hint":48,"alarm":72}',
    );
  });

  it('sends the wetness threshold of a sensor, the default as placeholder', async () => {
    await render();
    await act(async () => {
      byTestId('dragino-new')!.click();
    });
    expect((byTestId('dragino-form-wet_threshold_ma') as HTMLInputElement).placeholder).toBe(
      'dragino_form_wet_default {"value":1}',
    );
    await type('dragino-form-imei', '861234500000033');
    await type('dragino-form-location_id', '900');
    await type('dragino-form-wet_threshold_ma', '2.5');

    await act(async () => {
      byTestId('dragino-assign-save')!.click();
    });

    expect(api.post.mock.calls[0][1]).toMatchObject({ wet_threshold_ma: 2.5 });
  });

  it('assigns an unassigned IMEI and reloads', async () => {
    await render();

    await act(async () => {
      byTestId('dragino-assign', '861234500000025')!.click();
    });
    const save = byTestId('dragino-assign-save') as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    await type('dragino-form-location_id', '900');
    await type('dragino-form-measure_point', '2');
    api.get.mockClear();

    await act(async () => {
      byTestId('dragino-assign-save')!.click();
    });

    expect(api.post.mock.calls[0][0]).toBe('/v1/dragino/sensors/');
    expect(api.post.mock.calls[0][1]).toMatchObject({
      imei: '861234500000025',
      location_id: 900,
      measure_point: 2,
      sensor_type: 'io_point',
    });
    expect(api.get).toHaveBeenCalledWith('/v1/dragino/sensors/');
    expect(byTestId('dragino-assign-modal')).toBeNull();
  });

  it('keeps the form open with the server reason', async () => {
    api.post.mockImplementation(
      (_url: string, _body: unknown, _ok: Ok, fail: Fail) =>
        fail({ response: { data: { reason: 'unknown location 900' } } }),
    );
    await render();
    await act(async () => {
      byTestId('dragino-new')!.click();
    });
    await type('dragino-form-imei', '861234500000033');
    await type('dragino-form-location_id', '900');

    await act(async () => {
      byTestId('dragino-assign-save')!.click();
    });

    expect(byTestId('dragino-assign-error')!.textContent).toBe(
      'unknown location 900',
    );
  });
});

describe('DraginoSensorsView production list', () => {
  const pickFile = () =>
    act(async () => {
      const input = byTestId('dragino-list-file') as HTMLInputElement;
      const file = new File(['x'], 'Nummerierung.xlsx');
      Object.defineProperty(input, 'files', { value: [file], configurable: true });
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });

  beforeEach(() => {
    query.search = 'location=900&list=1';
    api.post.mockImplementation((url: string, body: unknown, ok: Ok) => {
      if (url.endsWith('sensor-list/')) {
        const apply = (body as FormData).get('apply') === '1';
        return ok({ data: apply ? { ...LIST, applied: { registered: ['861234500000041'] } } : LIST });
      }
      return ok({ data: {} });
    });
  });

  afterEach(() => {
    query.search = '';
  });

  it('pairs the rows of one measuring point once', () => {
    expect(swapPairs(LIST.rows).map(([a, b]) => [a.row, b.row])).toEqual([[3, 4]]);
  });

  it('opens from the device overview link, previews and applies', async () => {
    await render();

    expect((byTestId('dragino-list-location') as HTMLInputElement).value).toBe('900');
    expect((byTestId('dragino-list-preview') as HTMLButtonElement).disabled).toBe(true);
    await pickFile();
    await act(async () => {
      byTestId('dragino-list-preview')!.click();
    });

    const [url, body] = api.post.mock.calls[0] as [string, FormData];
    expect(url).toBe('/v1/dragino/sensor-list/');
    expect([body.get('location_id'), body.get('sensor_type'), body.get('apply')]).toEqual(['900', 'io_point', null]);
    expect(byTestId('dragino-list-status', '861234500000041')!.textContent).toBe('dragino_list_status_new');
    expect(byTestId('dragino-list-table')!.textContent).toContain('dragino_list_sent_before');
    expect(byTestId('dragino-list-apply')!.textContent).toBe('dragino_list_apply {"count":1}');
    api.get.mockClear();

    await act(async () => {
      byTestId('dragino-list-apply')!.click();
    });

    expect((api.post.mock.calls[1][1] as FormData).get('apply')).toBe('1');
    expect(byTestId('dragino-list-applied')!.textContent).toBe('dragino_list_applied {"count":1}');
    expect(api.get).toHaveBeenCalledWith('/v1/dragino/sensors/');
  });

  it('enters a swap of two rows and checks the list again', async () => {
    await render();
    await pickFile();
    await act(async () => {
      byTestId('dragino-list-preview')!.click();
    });

    await type('dragino-list-swap-since', '2026-03-06');
    await act(async () => {
      byTestId('dragino-list-swap-save')!.click();
    });

    const replace = api.post.mock.calls.find(([url]) => url === '/v1/dragino/replace/')!;
    expect(replace[1]).toMatchObject({
      old_imei: '861234500000066',
      new_imei: '861234500000058',
      since: '2026-03-06',
      location_id: 900,
      label: 'smartex io 9 (neu)',
      measure_point: 9,
    });
    // Checked again.
    expect(api.post.mock.calls.filter(([url]) => url === '/v1/dragino/sensor-list/')).toHaveLength(2);
  });
});

describe('DraginoSensorsView swap of a registered sensor', () => {
  it('is offered for a registered sensor only', async () => {
    await render();
    await act(async () => {
      byTestId('dragino-new')!.click();
    });
    expect(byTestId('dragino-replace')).toBeNull();
  });

  it('enters the new IMEI of a registered sensor', async () => {
    await render();
    await act(async () => {
      // The table reacts to clicks on its cells (data-tag="allowRowEvents").
      byTestId('dragino-registered-table')!
        .querySelector<HTMLElement>('.rdt_TableRow [data-tag="allowRowEvents"]')!
        .click();
    });
    expect((byTestId('dragino-replace-save') as HTMLButtonElement).disabled).toBe(true);
    await type('dragino-replace-imei', '861234500000058');
    await type('dragino-replace-since', '2026-03-06');

    await act(async () => {
      byTestId('dragino-replace-save')!.click();
    });

    expect(api.post.mock.calls[0].slice(0, 2)).toEqual([
      '/v1/dragino/replace/',
      { old_imei: '861234500000017', new_imei: '861234500000058', since: '2026-03-06' },
    ]);
    expect(byTestId('dragino-assign-modal')).toBeNull();
  });
});
