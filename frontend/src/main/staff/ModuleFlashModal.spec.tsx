// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Ok = (response: unknown) => void;
type Fail = (error: unknown) => void;

const CONFIG_LINE =
  'config {"v":1,"server":"https://api.example/v1/werk/messmodule/567BD8/messungen","token":"geheim",' +
  '"wlan":[{"ssid":"Büro","pwd":"passwort1"}],"mode":"werk","cfg":{"name":"Werk Büro","version":3}}';
const SERVER = 'https://api.example/v1/werk/messmodule/567BD8/messungen';
const STATE = { server: SERVER, token: true, wlan: ['Büro'], cfg: { name: 'Werk Büro', version: 3 }, mode: 'werk' };

const api = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  auth: {},
  translation: { t: (key: string) => key, i18n: { language: 'de' } },
  connectChip: vi.fn(),
  writeImages: vi.fn(),
  releaseChip: vi.fn(),
  checkBundle: vi.fn(),
  findPortAgain: vi.fn(),
  console: { open: vi.fn(), close: vi.fn(), configCommand: vi.fn() },
  requestPort: vi.fn(),
}));

vi.mock('../../axiosConfig', () => ({
  default: {
    perform_get: (_auth: unknown, url: string, ok: Ok, fail: Fail) => {
      try {
        ok({ data: api.get(url) });
      } catch (error) {
        fail(error);
      }
    },
    perform_post: (_auth: unknown, url: string, body: unknown, ok: Ok, fail: Fail) => {
      try {
        ok({ data: api.post(url, body) });
      } catch (error) {
        fail(error);
      }
    },
  },
}));
vi.mock('../../../hooks/CoreAuthProvider', () => ({ useAuth: () => api.auth }));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTranslation: () => api.translation,
}));
vi.mock('./moduleFlasher', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  connectChip: api.connectChip,
  writeImages: api.writeImages,
  releaseChip: api.releaseChip,
}));
vi.mock('./firmwareBundle', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  checkBundle: api.checkBundle,
}));
vi.mock('./moduleSerial', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  findPortAgain: api.findPortAgain,
  ModuleConsole: class {
    open = api.console.open;
    close = api.console.close;
    configCommand = api.console.configCommand;
  },
}));

const { default: ModuleFlashModal } = await import('./ModuleFlashModal');
const { WrongChipError } = await import('./moduleFlasher');
const { BundleError } = await import('./firmwareBundle');
const { ConsoleTimeout } = await import('./moduleSerial');

const CONFIGS = {
  konfigurationen: [
    {
      id: 7,
      name: 'Werk Büro',
      einsatz: 'werk',
      notizen: '',
      wlan: [{ ssid: 'Büro' }],
      version: 3,
      archiviert_am: null,
    },
    { id: 8, name: 'Alt', einsatz: 'werk', notizen: '', wlan: [], version: 1, archiviert_am: '2026-12-01T00:00:00Z' },
  ],
};
const FIRMWARE = {
  bundles: [{ id: 'lcd349-rx-2.3.0', firmware: '2.3.0', latest_in: ['lcdrx'], size: 3, sha256: 'ab', sig: 'main:x' }],
  vorgabe: 'lcd349-rx-2.3.0',
};
const PORT = { getInfo: () => ({ usbVendorId: 0x303a, usbProductId: 0x1001 }) };
const SEGMENTS = [{ name: 'firmware', address: 0x10000, data: new Uint8Array(4) }];

let container: HTMLDivElement;
let root: Root;
const onHide = vi.fn();
const onFlashed = vi.fn();

const render = async () => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root.render(<ModuleFlashModal modules={[]} onHide={onHide} onFlashed={onFlashed} />));
};

const byTestId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

const click = async (id: string) => {
  const element = byTestId(id);
  expect(element).not.toBeNull();
  await act(async () => element!.click());
};

/** Connect and flash, as staff click it; waits until the dialog has finished. */
const connectAndFlash = async () => {
  await render();
  await click('module-flash-connect');
  await click('module-flash-start');
  await vi.waitFor(() => expect(byTestId('module-flash-done') ?? byTestId('module-flash-error')).not.toBeNull());
};

const resultBody = () => api.post.mock.calls.find(([url]) => String(url).includes('/ergebnis/'))?.[1];

describe('ModuleFlashModal', () => {
  beforeEach(() => {
    Object.defineProperty(navigator, 'serial', { value: { requestPort: api.requestPort }, configurable: true });
    api.requestPort.mockResolvedValue(PORT);
    const answers: Record<string, unknown> = {
      '/v1/werk/modul-konfig/': CONFIGS,
      '/v1/werk/lcd349/firmware/': FIRMWARE,
      '/v1/werk/lcd349/firmware/lcd349-rx-2.3.0/': new ArrayBuffer(3),
    };
    api.get.mockImplementation((url: string) => {
      if (!(url in answers)) {
        throw new Error(`unexpected GET ${url}`);
      }
      return answers[url];
    });
    api.post.mockImplementation((url: string) => {
      if (url === '/v1/werk/messmodule/567BD8/flash/') {
        return { flash: 11, modul: '567BD8', config_line: CONFIG_LINE, server: SERVER };
      }
      return { id: 11 };
    });
    api.connectChip.mockResolvedValue({ chip: 'ESP32-S3', mac: 'aa:bb:cc:56:7b:d8', moduleId: '567BD8' });
    api.checkBundle.mockReturnValue({ bundleId: 'lcd349-rx-2.3.0', firmware: '2.3.0', segments: SEGMENTS });
    api.writeImages.mockImplementation(async (_connection, _segments, progress: (value: number) => void) =>
      progress(1),
    );
    api.findPortAgain.mockResolvedValue(PORT);
    api.console.open.mockResolvedValue(undefined);
    api.console.close.mockResolvedValue(undefined);
    api.console.configCommand.mockImplementation(async (line: string) => ({
      dev: '567BD8',
      ok: true,
      msg: '',
      fw: '2.3.0',
      state: line === 'config?' ? { ...STATE, token: false, wlan: [], cfg: { name: '', version: 0 } } : STATE,
    }));
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it('flashes and configures a module and reports success', async () => {
    await connectAndFlash();

    expect(byTestId('module-flash-done')).not.toBeNull();
    expect(byTestId('module-flash-chip')?.textContent).toContain('aa:bb:cc:56:7b:d8');
    expect(api.requestPort).toHaveBeenCalledWith({ filters: [{ usbVendorId: 0x303a }] });
    expect(api.post).toHaveBeenCalledWith('/v1/werk/messmodule/567BD8/flash/', {
      konfig: 7,
      bundle: 'lcd349-rx-2.3.0',
    });
    expect(api.writeImages).toHaveBeenCalledWith(expect.anything(), SEGMENTS, expect.any(Function));
    expect(api.console.configCommand.mock.calls.map(([line]) => line)).toEqual(['config?', CONFIG_LINE]);
    expect(resultBody()).toEqual({ ok: true, fw: '2.3.0' });
    expect(onFlashed).toHaveBeenCalled();
    // The token and passwords never reach the page.
    expect(document.body.textContent).not.toContain('geheim');
    expect(document.body.textContent).not.toContain('passwort1');
  });

  it('stops at a chip that is not an ESP32-S3', async () => {
    api.connectChip.mockRejectedValue(new WrongChipError('ESP32-C3'));
    await render();
    await click('module-flash-connect');

    expect(byTestId('module-flash-error')?.textContent).toBe('mf_wrong_chip');
    expect(byTestId('module-flash-start')).toBeNull();
    expect(api.post).not.toHaveBeenCalled();
  });

  it('writes nothing and creates no token for a bundle that fails its check', async () => {
    api.checkBundle.mockImplementation(() => {
      throw new BundleError('signature');
    });
    await connectAndFlash();

    expect(byTestId('module-flash-error')?.textContent).toBe('mf_bundle_signature');
    expect(api.post).not.toHaveBeenCalled();
    expect(api.writeImages).not.toHaveBeenCalled();
  });

  it('reports a failed flash when the module refuses the configuration', async () => {
    api.console.configCommand.mockImplementation(async (line: string) => ({
      dev: '567BD8',
      ok: line === 'config?',
      msg: line === 'config?' ? '' : 'wlan: pwd 8-63',
      fw: '2.3.0',
      state: STATE,
    }));
    await connectAndFlash();

    expect(byTestId('module-flash-error')?.textContent).toBe('mf_config_refused');
    expect(resultBody()).toEqual({ ok: false, fehler: 'mf_config_refused' });
    expect(api.console.close).toHaveBeenCalled();
  });

  it('reports a failed flash when the module does not answer', async () => {
    api.console.configCommand.mockImplementation(async (line: string) => {
      if (line === 'config?') {
        return { dev: '567BD8', ok: true, msg: '', fw: '2.3.0', state: STATE };
      }
      throw new ConsoleTimeout('no answer');
    });
    await connectAndFlash();

    expect(resultBody()).toEqual({ ok: false, fehler: 'mf_no_answer' });
  });

  it('reports a failed flash when the module holds another configuration than sent', async () => {
    api.console.configCommand.mockImplementation(async () => ({
      dev: '567BD8',
      ok: true,
      msg: '',
      fw: '2.3.0',
      state: { ...STATE, wlan: ['Anderes'] },
    }));
    await connectAndFlash();

    expect(resultBody()).toEqual({ ok: false, fehler: 'mf_config_mismatch' });
  });

  it('lets staff pick the port again when it does not come back after the reset', async () => {
    api.findPortAgain.mockResolvedValue(null);
    await render();
    await click('module-flash-connect');
    await click('module-flash-start');
    await vi.waitFor(() => expect(byTestId('module-flash-pick-again')).not.toBeNull());
    expect(resultBody()).toBeUndefined();

    await click('module-flash-pick-again');
    await vi.waitFor(() => expect(byTestId('module-flash-done')).not.toBeNull());
    expect(resultBody()).toEqual({ ok: true, fw: '2.3.0' });
  });
});
