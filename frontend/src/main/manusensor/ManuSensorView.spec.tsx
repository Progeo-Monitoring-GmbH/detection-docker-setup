// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NUS_RX, NUS_SERVICE, NUS_TX } from './moduleProtocol';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Ok = (response: unknown) => void;
type Fail = (error: unknown) => void;

const api = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  /** The module's reservation (useModuleReservation) - apart from the measurements. */
  reserve: vi.fn(),
  toast: vi.fn(),
  /** The page's handler of /ws/manusensor/ messages (manusensorSocket.ts). */
  live: null as null | ((message: unknown) => void),
  translation: {
    t: (key: string, options?: Record<string, unknown>) =>
      options && Object.keys(options).length ? `${key} ${JSON.stringify(options)}` : key,
    i18n: { language: 'de' },
  },
}));

vi.mock('../../axiosConfig', () => ({
  default: {
    perform_get: (_auth: unknown, url: string, ok: Ok, fail: Fail) => {
      const data = api.get(url);
      return data && 'fail' in data ? fail(data.fail) : ok({ data });
    },
    perform_post: (_auth: unknown, url: string, body: unknown, ok: Ok, fail: Fail) =>
      url.includes('/reservierung/') ? api.reserve(url, body, ok, fail) : api.post(url, body, ok, fail),
  },
}));
vi.mock('./manusensorSocket', () => ({
  connectManuSensorSocket: (onMessage: (message: unknown) => void) => {
    api.live = onMessage;
    return { close: () => undefined };
  },
}));
vi.mock('notistack', () => ({ useSnackbar: () => ({ enqueueSnackbar: api.toast }) }));
// Trans needs a real i18n - the key and its values are enough here.
vi.mock('../../components/ui/kit/BoldTrans', () => ({
  default: ({ i18nKey, values }: { i18nKey: string; values?: object }) => `${i18nKey} ${JSON.stringify(values)}`,
}));
const auth = vi.hoisted(() => ({ user: { username: 'monteur' } }));
vi.mock('../../../hooks/CoreAuthProvider', () => ({ useAuth: () => auth }));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTranslation: () => api.translation,
}));

const { default: ManuSensorView } = await import('./ManuSensorView');

const encode = (text: string) => new TextEncoder().encode(text);

/** The module's NUS characteristic: what the page writes, and notifications to it. */
class FakeCharacteristic extends EventTarget {
  value?: DataView;
  written: string[] = [];
  onWrite: (command: string) => void = () => {};
  startNotifications = vi.fn(async () => this);
  writeValueWithResponse = vi.fn(async (data: Uint8Array) => {
    const command = new TextDecoder().decode(data);
    this.written.push(command);
    this.onWrite(command);
  });
  writeValue = this.writeValueWithResponse;

  notify(text: string) {
    const bytes = encode(text);
    this.value = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.dispatchEvent(new Event('characteristicvaluechanged'));
  }
}

const rx = new FakeCharacteristic();
const tx = new FakeCharacteristic();
const server = {
  connected: false,
  connect: vi.fn(async () => {
    server.connected = true;
    return server;
  }),
  disconnect: vi.fn(() => {
    server.connected = false;
  }),
  getPrimaryService: vi.fn(async (uuid: string) => {
    expect(uuid).toBe(NUS_SERVICE);
    return { getCharacteristic: async (id: string) => (id === NUS_RX ? rx : id === NUS_TX ? tx : null) };
  }),
};
const device = Object.assign(new EventTarget(), { id: 'dev-1', name: 'XIAO-R-A1B2C3', gatt: server });
const requestDevice = vi.fn(async () => device);

const PROJECTS = { projekte: [{ projekt: '24017', name: 'Dach Nord', sensoren: 2, gemessen: 1 }] };
const SENSORS = {
  projekt: '24017',
  toleranz_prozent: 5,
  sensoren: [
    {
      id: 1,
      sensor: '000001',
      band: '4711',
      tag_uid: '04A1B2C3D4E5F6',
      r_werk_ohm: 88_120,
      airtable_nr: null,
      letzte_messung: null,
    },
    {
      id: 2,
      sensor: '000002',
      band: '4712',
      tag_uid: null,
      r_werk_ohm: 87_000,
      airtable_nr: null,
      letzte_messung: null,
    },
  ],
};

let container: HTMLDivElement;
let root: Root;

const flush = async () => {
  await act(async () => {
    for (let i = 0; i < 5; i += 1) {
      await Promise.resolve();
    }
  });
};

const render = async (path = '/manusensor/') => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={[path]}>
        <ManuSensorView />
      </MemoryRouter>,
    ),
  );
  await flush();
};

const reservation = (fields: Record<string, unknown> = {}) => ({
  modul: 'A1B2C3',
  frei: false,
  eigene: true,
  benutzer: 'Anna Beispiel',
  seit: '2026-12-14T08:00:00Z',
  gueltig_bis: '2026-12-14T08:10:00Z',
  ...fields,
});

/** The 409 of a module a colleague holds. */
const heldByColleague = {
  response: {
    status: 409,
    data: {
      fehler: 'modul_belegt',
      meldung: 'Messmodul A1B2C3 ist bereits mit Ben Muster verbunden.',
      reservierung: reservation({ eigene: false, benutzer: 'Ben Muster' }),
    },
  },
};

const byTestId = (id: string, key?: string) =>
  container.querySelector<HTMLElement>(`[data-testid="${id}"]${key ? `[data-test-key="${key}"]` : ''}`);

const click = async (element: HTMLElement | null) => {
  expect(element).not.toBeNull();
  await act(async () => element!.click());
  await flush();
};

const selectProject = async (value: string) => {
  const select = byTestId('manusensor-project') as HTMLSelectElement;
  await act(async () => {
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await flush();
};

const connect = async () => {
  await click(byTestId('manusensor-connect'));
  await act(async () =>
    tx.notify('{"v":1,"evt":"status","dev":"A1B2C3","fw":"2.0.0","vb":3910,"usb":false,"nfc":true}'),
  );
};

const measurement = (fields: string) =>
  `{"v":1,"evt":"messung","dev":"A1B2C3","seq":3,"rb":"22k","n":64,"vb":3910,"u":2300,${fields}}`;

beforeEach(() => {
  localStorage.clear();
  api.get.mockImplementation((url: string) => (url === '/v1/werk/projekte/' ? PROJECTS : SENSORS));
  api.post.mockImplementation((_url: string, body: { mess_id: string }, ok: Ok) =>
    ok({ data: { mess_id: body.mess_id, r_werk_ohm: 88_120, delta_prozent: -0.8, toleranz_prozent: 5, status: 'ok' } }),
  );
  api.reserve.mockImplementation((_url: string, _body: unknown, ok: Ok) => ok({ data: reservation() }));
  Object.defineProperty(navigator, 'bluetooth', { value: { requestDevice }, configurable: true });
  rx.written = [];
  rx.onWrite = () => {};
  server.connected = false;
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.clearAllMocks();
});

describe('ManuSensorView', () => {
  it('measures the chosen sensor with the module and shows the verdict', async () => {
    await render();
    await connect();
    expect(requestDevice).toHaveBeenCalledWith({
      // The XIAO and the display module (ESP32S3_LCD349_Rx, "ProGeo_DM_Tester").
      filters: [{ namePrefix: 'XIAO-R-' }, { namePrefix: 'ProGeo_DM' }, { services: [NUS_SERVICE] }],
      optionalServices: [NUS_SERVICE],
    });
    expect(byTestId('manusensor-module-state')?.textContent).toContain('ms_connection_verbunden');
    expect(byTestId('manusensor-module-state')?.textContent).toContain('A1B2C3');

    await selectProject('24017');
    expect(api.get).toHaveBeenCalledWith('/v1/werk/baustelle/24017/sensor/');
    await click(byTestId('manusensor-sensor-choice', '000001'));
    expect(byTestId('manusensor-chosen')?.textContent).toContain('000001');
    expect(byTestId('manusensor-check')?.textContent).toContain('ms_check_found');

    // The module answers "messen" with its measurement.
    rx.onWrite = (command) => {
      if (command === 'messen') {
        queueMicrotask(() => tx.notify(measurement('"src":"app","uid":"","tag":"","r":87420,"rs":"ok"')));
      }
    };
    await click(byTestId('manusensor-measure-button'));
    expect(rx.written).toContain('messen');

    expect(api.post).toHaveBeenCalledTimes(1);
    const [url, body] = api.post.mock.calls[0];
    expect(url).toBe('/v1/werk/baustelle/24017/messungen');
    expect(body).toMatchObject({
      projekt: '24017',
      sensor: '000001',
      band: '4711',
      identifizierung: 'manuell',
      ausloeser: 'app',
      r_ohm: 87_420,
      r_status: 'ok',
      geraet: { id: 'A1B2C3', fw: '2.0.0', seq: 3, vbat_mv: 3910 },
      app: { plattform: 'web' },
      benutzer: 'monteur',
    });
    expect(byTestId('manusensor-result-verdict')?.textContent).toBe('fs_status_ok');
    expect(byTestId('manusensor-result-delta')?.textContent).toContain('-0,8 %');
    // The chosen sensor is used up: the next band needs its own.
    expect(byTestId('manusensor-chosen')).toBeNull();
    expect(byTestId('manusensor-today-row')).not.toBeNull();
  });

  it('takes the sensor from the tag on the module and asks on a conflict', async () => {
    await render();
    await connect();
    await act(async () =>
      tx.notify('{"v":1,"evt":"tag","dev":"A1B2C3","uid":"04A1B2C3D4E5F6","tag":"DM1;P=24017;S=2;B=4712"}'),
    );
    await flush();
    expect((byTestId('manusensor-project') as HTMLSelectElement).value).toBe('24017');
    expect(byTestId('manusensor-chosen')?.textContent).toContain('000002');
    expect(byTestId('manusensor-chosen')?.textContent).toContain('ms_from_tag');

    // The module's button, with another band's tag on it: which sensor?
    await act(async () =>
      tx.notify(measurement('"src":"taster","uid":"04FFFFFFFFFFFF","tag":"DM1;P=24017;S=1","r":88000,"rs":"ok"')),
    );
    await flush();
    expect(byTestId('manusensor-pending', 'konflikt')).not.toBeNull();
    expect(api.post).not.toHaveBeenCalled();
    await click(byTestId('manusensor-use-tag'));
    expect(api.post.mock.calls[0][1]).toMatchObject({
      sensor: '000001',
      identifizierung: 'nfc',
      ausloeser: 'taster',
      tag_uid: '04FFFFFFFFFFFF',
    });
  });

  it('holds an implausible value until it is confirmed', async () => {
    await render();
    await connect();
    await selectProject('24017');
    await click(byTestId('manusensor-sensor-choice', '000002'));
    await act(async () => tx.notify(measurement('"src":"taster","uid":"","tag":"","r":500,"rs":"ok"')));
    await flush();
    expect(byTestId('manusensor-pending', 'bestaetigen')).not.toBeNull();
    await click(byTestId('manusensor-confirm'));
    expect(api.post.mock.calls[0][1]).toMatchObject({ sensor: '000002', r_ohm: 500 });
  });

  it('keeps a measurement the server could not take and sends it later', async () => {
    api.post.mockImplementation((_url: string, _body: unknown, _ok: Ok, fail: Fail) =>
      fail(new Error('Network Error')),
    );
    await render();
    await connect();
    await selectProject('24017');
    await click(byTestId('manusensor-sensor-choice', '000001'));
    await act(async () => tx.notify(measurement('"src":"taster","uid":"","tag":"","r":87000,"rs":"ok"')));
    await flush();
    const stored = JSON.parse(localStorage.getItem('progeo.manusensor.messungen.monteur') ?? '[]');
    expect(stored).toHaveLength(1);
    expect(stored[0].state).toBe('wartet');
    expect(byTestId('manusensor-send-now')).not.toBeNull();

    api.post.mockImplementation((_url: string, body: { mess_id: string }, ok: Ok) =>
      ok({
        data: { mess_id: body.mess_id, r_werk_ohm: 88_120, delta_prozent: -1.3, toleranz_prozent: 5, status: 'ok' },
      }),
    );
    await click(byTestId('manusensor-send-now'));
    expect(JSON.parse(localStorage.getItem('progeo.manusensor.messungen.monteur') ?? '[]')[0].state).toBe('gesendet');
  });

  it('says which browser it needs without Web Bluetooth', async () => {
    Object.defineProperty(navigator, 'bluetooth', { value: undefined, configurable: true });
    await render();
    expect(byTestId('manusensor-support')?.textContent).toContain('ms_support_browser');
    expect((byTestId('manusensor-connect') as HTMLButtonElement).disabled).toBe(true);
  });

  it('tells an iPhone that no browser there has Web Bluetooth', async () => {
    Object.defineProperty(navigator, 'bluetooth', { value: undefined, configurable: true });
    const userAgent = vi
      .spyOn(navigator, 'userAgent', 'get')
      .mockReturnValue('Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 CriOS/131.0 Mobile');
    try {
      await render();
      expect(byTestId('manusensor-support')?.textContent).toContain('ms_support_ios');
      expect((byTestId('manusensor-connect') as HTMLButtonElement).disabled).toBe(true);
    } finally {
      userAgent.mockRestore();
    }
  });

  it('explains a closed chooser and offers every Bluetooth device', async () => {
    // Closed - or no module in the list (still connected to the app).
    requestDevice.mockRejectedValueOnce(
      new DOMException('User cancelled the requestDevice() chooser.', 'NotFoundError'),
    );
    await render();
    await click(byTestId('manusensor-connect'));
    expect(byTestId('manusensor-problem', 'abgebrochen')).not.toBeNull();
    expect((byTestId('manusensor-help') as HTMLDetailsElement).open).toBe(true);
    expect(byTestId('manusensor-help')?.textContent).toContain('ms_help_busy');

    await click(byTestId('manusensor-every-device'));
    expect(requestDevice).toHaveBeenLastCalledWith({ acceptAllDevices: true, optionalServices: [NUS_SERVICE] });
    expect(byTestId('manusensor-module-state')?.textContent).toContain('ms_connection_verbunden');
    expect(byTestId('manusensor-problem')).toBeNull();
    expect(byTestId('manusensor-help')).toBeNull();
  });

  it('says when Bluetooth is off', async () => {
    requestDevice.mockRejectedValueOnce(new DOMException('Bluetooth adapter not available.', 'NotFoundError'));
    await render();
    await click(byTestId('manusensor-connect'));
    expect(byTestId('manusensor-problem', 'kein_adapter')).not.toBeNull();
  });

  it('keeps trying a module that is busy', async () => {
    server.connect.mockRejectedValueOnce(new DOMException('Connection failed for unknown reason.', 'NetworkError'));
    await render();
    await click(byTestId('manusensor-connect'));
    expect(byTestId('manusensor-problem', 'belegt')?.textContent).toContain('Connection failed for unknown reason.');
    expect(byTestId('manusensor-module-state')?.textContent).toContain('ms_connection_verloren');
    // The next try (1 s later) finds it free.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 1_100));
    });
    await flush();
    expect(byTestId('manusensor-module-state')?.textContent).toContain('ms_connection_verbunden');
    expect(byTestId('manusensor-problem')).toBeNull();
  });

  it('gives up on a device that is no measuring module', async () => {
    server.getPrimaryService.mockRejectedValueOnce(
      new DOMException(`No Services matching UUID ${NUS_SERVICE} found in Device.`, 'NotFoundError'),
    );
    await render();
    await click(byTestId('manusensor-every-device'));
    expect(byTestId('manusensor-problem', 'kein_modul')).not.toBeNull();
    expect(byTestId('manusensor-module-state')?.textContent).toContain('ms_connection_getrennt');
    expect(server.disconnect).toHaveBeenCalled();
  });
});

describe('ManuSensorView - modules on site', () => {
  it('reserves the connected module and gives it back on "Trennen"', async () => {
    localStorage.setItem('authToken', 'access-jwt');
    const fetchMock = vi.fn(async () => new Response('{}'));
    vi.stubGlobal('fetch', fetchMock);
    await render();
    expect(api.reserve).not.toHaveBeenCalled();

    await connect();
    expect(api.reserve).toHaveBeenCalledWith(
      '/v1/werk/module/A1B2C3/reservierung/',
      { aktion: 'reservieren' },
      expect.any(Function),
      expect.any(Function),
    );
    expect(byTestId('manusensor-reservation', 'own')).not.toBeNull();

    await click(byTestId('manusensor-disconnect'));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain('/v1/werk/module/A1B2C3/reservierung/');
    expect(init).toMatchObject({ method: 'POST', keepalive: true, body: JSON.stringify({ aktion: 'freigeben' }) });
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer access-jwt');
    vi.unstubAllGlobals();
  });

  it('says who holds the module, blocks measuring and takes it over', async () => {
    api.reserve.mockImplementation((_url: string, body: { aktion: string }, ok: Ok, fail: Fail) =>
      body.aktion === 'uebernehmen' ? ok({ data: reservation() }) : fail(heldByColleague),
    );
    await render();
    await connect();

    expect(byTestId('manusensor-reservation', 'taken')?.textContent).toContain('Ben Muster');
    expect((byTestId('manusensor-measure-button') as HTMLButtonElement).disabled).toBe(true);

    await click(byTestId('manusensor-take-over'));
    expect(api.reserve).toHaveBeenLastCalledWith(
      '/v1/werk/module/A1B2C3/reservierung/',
      { aktion: 'uebernehmen' },
      expect.any(Function),
      expect.any(Function),
    );
    expect(byTestId('manusensor-reservation', 'own')).not.toBeNull();
    expect((byTestId('manusensor-measure-button') as HTMLButtonElement).disabled).toBe(false);
  });

  it("reserves the QR code's module at once and offers only that one", async () => {
    await render('/manusensor/?modul=a1b2c3');
    expect(api.reserve).toHaveBeenCalledWith(
      '/v1/werk/module/A1B2C3/reservierung/',
      { aktion: 'reservieren' },
      expect.any(Function),
      expect.any(Function),
    );
    expect(byTestId('manusensor-reservation', 'own')?.textContent).toContain('ms_reservation_connect');

    await connect();
    expect(requestDevice).toHaveBeenCalledWith({
      // Display modules share one name: all of them, the ID is checked once connected.
      filters: [{ name: 'XIAO-R-A1B2C3' }, { namePrefix: 'ProGeo_DM' }],
      optionalServices: [NUS_SERVICE],
    });
    expect(byTestId('manusensor-module-state')?.textContent).toContain('ms_connection_verbunden');
  });

  it("drops a display module that is not the QR code's", async () => {
    requestDevice.mockResolvedValueOnce(
      Object.assign(new EventTarget(), { id: 'dev-2', name: 'ProGeo_DM_Tester', gatt: server }) as never,
    );
    await render('/manusensor/?modul=a1b2c3');
    await click(byTestId('manusensor-connect'));
    await act(async () =>
      tx.notify('{"v":1,"evt":"status","dev":"567BD8","fw":"1.9.1","vb":3910,"usb":false,"nfc":false}'),
    );
    await flush();
    expect(byTestId('manusensor-problem', 'falsches_modul')?.textContent).toContain('567BD8');
    expect(byTestId('manusensor-module-state')?.textContent).toContain('ms_connection_getrennt');
    expect(server.disconnect).toHaveBeenCalled();
  });

  it('asks again when the socket says the module changed hands', async () => {
    await render();
    await connect();
    const asked = api.reserve.mock.calls.length;

    await act(async () => api.live?.({ kind: 'module', modul: 'OTHER1' }));
    expect(api.reserve).toHaveBeenCalledTimes(asked);
    await act(async () => api.live?.({ kind: 'module', modul: 'A1B2C3' }));
    expect(api.reserve).toHaveBeenCalledTimes(asked + 1);
  });

  it("shows a toast for a colleague's measurement, not for the user's own", async () => {
    await render();
    const message = {
      kind: 'measurement',
      projekt: '24017',
      sensor: '000001',
      status: 'pruefen',
      benutzer: 'Ben Muster',
      eigene: false,
    };

    await act(async () => api.live?.(message));
    expect(api.toast).toHaveBeenCalledWith(
      'ms_live_measurement_by {"projekt":"24017","sensor":"000001","benutzer":"Ben Muster"}',
      { variant: 'warning' },
    );
    await act(async () => api.live?.({ ...message, eigene: true }));
    expect(api.toast).toHaveBeenCalledTimes(1);
  });
});
