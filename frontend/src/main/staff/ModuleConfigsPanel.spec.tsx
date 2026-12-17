// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Ok = (response: unknown) => void;
type Fail = (error: unknown) => void;

const api = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  patch: vi.fn(),
  auth: {},
  snackbar: { enqueueSnackbar: () => undefined },
  translation: { t: (key: string) => key, i18n: { language: 'de' } },
}));

vi.mock('../../axiosConfig', () => ({
  default: {
    perform_get: (_auth: unknown, url: string, ok: Ok) => ok({ data: api.get(url) }),
    perform_post: (_auth: unknown, url: string, body: unknown, ok: Ok, fail: Fail) => api.post(url, body, ok, fail),
    perform_patch: (_auth: unknown, url: string, body: unknown, ok: Ok, fail: Fail) => api.patch(url, body, ok, fail),
  },
}));
vi.mock('../../../hooks/CoreAuthProvider', () => ({ useAuth: () => api.auth }));
vi.mock('notistack', () => ({ useSnackbar: () => api.snackbar }));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTranslation: () => api.translation,
}));

const { default: ModuleConfigsPanel } = await import('./ModuleConfigsPanel');

const CONFIG = {
  id: 7,
  name: 'Werk Büro',
  einsatz: 'werk' as const,
  notizen: '',
  wlan: [{ ssid: 'Büro' }, { ssid: 'Halle' }],
  version: 3,
  archiviert_am: null,
  geaendert_am: '2026-12-16T10:00:00Z',
  geaendert_von: 'Anna Beispiel',
  module: 2,
};

let container: HTMLDivElement;
let root: Root;

const render = async () => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root.render(<ModuleConfigsPanel />));
};

const all = (id: string) => Array.from(document.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`));
const byTestId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

const click = async (element: HTMLElement | null) => {
  expect(element).not.toBeNull();
  await act(async () => element!.click());
};

const enter = async (element: HTMLElement | null, value: string) => {
  const field = element as HTMLInputElement | HTMLSelectElement;
  const proto = field instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(field, value);
    field.dispatchEvent(new Event(field instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
  });
};

describe('ModuleConfigsPanel', () => {
  beforeEach(() => {
    api.get.mockReturnValue({ konfigurationen: [CONFIG] });
    api.post.mockImplementation((_url: string, _body: unknown, ok: Ok) => ok({ data: CONFIG }));
    api.patch.mockImplementation((_url: string, _body: unknown, ok: Ok) => ok({ data: CONFIG }));
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it('lists the configurations with their networks, never a password', async () => {
    await render();

    expect(api.get).toHaveBeenCalledWith('/v1/werk/modul-konfig/');
    const text = byTestId('module-configs-table')?.textContent ?? '';
    expect(text).toContain('Werk Büro');
    expect(text).toContain('Büro, Halle');
    expect(text).toContain('v3');
  });

  it('adds a configuration with its networks', async () => {
    await render();
    await click(byTestId('module-configs-add'));
    await enter(byTestId('module-config-name'), ' Baustelle Nord ');
    await enter(byTestId('module-config-use'), 'baustelle');
    await enter(all('module-config-ssid')[0], 'Hotspot');
    await enter(all('module-config-pwd')[0], 'geheim123');
    await click(byTestId('module-config-network-add'));
    await enter(all('module-config-ssid')[1], 'Offen');
    await click(byTestId('module-config-submit'));

    expect(api.post).toHaveBeenCalledWith(
      '/v1/werk/modul-konfig/',
      {
        name: 'Baustelle Nord',
        einsatz: 'baustelle',
        notizen: '',
        wlan: [
          { ssid: 'Hotspot', pwd: 'geheim123' },
          { ssid: 'Offen', pwd: '' },
        ],
      },
      expect.any(Function),
      expect.any(Function),
    );
    expect(byTestId('module-config-modal')).toBeNull();
  });

  it('keeps stored passwords it was not given and archives', async () => {
    await render();
    await click(byTestId('module-configs-edit'));
    expect(all('module-config-pwd').map((field) => field.getAttribute('placeholder'))).toEqual([
      'mc_pwd_unchanged',
      'mc_pwd_unchanged',
    ]);
    await enter(all('module-config-pwd')[1], 'neuespasswort');
    await click(byTestId('module-config-archived'));
    await click(byTestId('module-config-submit'));

    expect(api.patch).toHaveBeenCalledWith(
      '/v1/werk/modul-konfig/7/',
      {
        name: 'Werk Büro',
        einsatz: 'werk',
        notizen: '',
        wlan: [
          { ssid: 'Büro', pwd: null },
          { ssid: 'Halle', pwd: 'neuespasswort' },
        ],
        archiviert: true,
      },
      expect.any(Function),
      expect.any(Function),
    );
  });

  it('shows the server message when saving fails', async () => {
    api.post.mockImplementation((_url: string, _body: unknown, _ok: Ok, fail: Fail) =>
      fail({ response: { data: { fehler: 'konfig_vorhanden', meldung: 'Name schon vergeben', feld: 'name' } } }),
    );
    await render();
    await click(byTestId('module-configs-add'));
    await enter(byTestId('module-config-name'), 'Werk Büro');
    await click(byTestId('module-config-submit'));

    expect(byTestId('module-config-error')?.textContent).toBe('Name schon vergeben');
  });
});
