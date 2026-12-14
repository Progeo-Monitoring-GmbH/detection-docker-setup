// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { formatBattery, moduleStatus } from './measuringModules';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Ok = (response: unknown) => void;
type Fail = (error: unknown) => void;

const api = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  patch: vi.fn(),
  // Stable like the app's (memoized auth, i18next's t): a new one would reload the list.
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

const { default: MeasuringModulesPanel } = await import('./MeasuringModulesPanel');

const MODULE = {
  modul: 'A1B2C3',
  name: 'Modul 3',
  hardware: 'XIAO nRF52840',
  einsatz: 'baustelle' as const,
  notizen: '',
  firmware: '2.0.0',
  akku_mv: 3712,
  zuerst_gesehen: '2026-12-01T08:00:00Z',
  zuletzt_gesehen: '2026-12-14T09:30:00Z',
  zuletzt_von: 'Anna Beispiel',
  messungen: 42,
  letzte_messung: '2026-12-14T09:30:00Z',
  verbunden_mit: 'Anna Beispiel',
  qr_code_fuer: 'Anna Beispiel',
  ausgemustert_am: null,
  automatisch: true,
  angelegt_am: '2026-12-01T08:00:00Z',
};
const FRESH = { ...MODULE, modul: 'D4E5F6', name: '', hardware: '', einsatz: '' as const, messungen: 1, verbunden_mit: null, qr_code_fuer: null };
const LIST = { module: [MODULE, FRESH] };

let container: HTMLDivElement;
let root: Root;

const render = async () => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root.render(<MeasuringModulesPanel />));
};

const byTestId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

const click = async (element: HTMLElement | null) => {
  expect(element).not.toBeNull();
  await act(async () => element!.click());
};

/** Sets a React-controlled input, textarea or select. */
const enter = async (element: HTMLElement | null, value: string) => {
  const field = element as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
  const proto =
    field instanceof HTMLSelectElement
      ? HTMLSelectElement.prototype
      : field instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(field, value);
    field.dispatchEvent(new Event(field instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
  });
};

describe('measuringModules', () => {
  it('names a module new until it has a name, and retired when it is', () => {
    expect(moduleStatus(MODULE)).toBe('aktiv');
    expect(moduleStatus(FRESH)).toBe('neu');
    expect(moduleStatus({ ...FRESH, automatisch: false })).toBe('aktiv');
    expect(moduleStatus({ ...MODULE, ausgemustert_am: '2026-12-14T10:00:00Z' })).toBe('ausgemustert');
  });

  it('shows the battery in volts', () => {
    expect(formatBattery(3712, 'de')).toBe('3,71 V');
    expect(formatBattery(null, 'de')).toBe('–');
  });
});

describe('MeasuringModulesPanel', () => {
  beforeEach(() => {
    api.get.mockReturnValue(LIST);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it('lists the modules with who holds them and their measurements', async () => {
    await render();

    expect(api.get).toHaveBeenCalledWith('/v1/werk/messmodule/');
    const table = byTestId('measuring-modules-table')?.textContent ?? '';
    expect(table).toContain('A1B2C3');
    expect(table).toContain('Modul 3');
    expect(table).toContain('2.0.0');
    expect(table).toContain('42');
    expect(table).toContain('D4E5F6');
    const statuses = [...document.querySelectorAll('[data-testid="measuring-modules-status"]')].map((el) => el.textContent);
    expect(statuses).toEqual(['mm_status_aktiv', 'mm_status_neu']);
  });

  it('adds a module by its Bluetooth name', async () => {
    api.post.mockImplementation((_url: string, _body: unknown, ok: Ok) => ok({ data: { ...FRESH, modul: '0A0B0C' } }));
    await render();
    await click(byTestId('measuring-modules-add'));
    const submit = () => byTestId('measuring-module-submit') as HTMLButtonElement;
    expect(submit().disabled).toBe(true);

    // Not hex: not a module's ID.
    await enter(byTestId('measuring-module-id'), 'XIAO-R-GHIJKL');
    expect(submit().disabled).toBe(true);
    await enter(byTestId('measuring-module-id'), 'xiao-r-0a0b0c');
    await enter(byTestId('measuring-module-name'), 'Modul 7');
    await enter(byTestId('measuring-module-use'), 'werk');
    await click(submit());

    expect(api.post.mock.calls[0].slice(0, 2)).toEqual([
      '/v1/werk/messmodule/',
      { modul: '0A0B0C', name: 'Modul 7', hardware: '', einsatz: 'werk', notizen: '' },
    ]);
    expect(byTestId('measuring-module-modal')).toBeNull();
    expect(api.get).toHaveBeenCalledTimes(2);
  });

  it('edits and retires a module', async () => {
    api.patch.mockImplementation((_url: string, _body: unknown, ok: Ok) => ok({ data: MODULE }));
    await render();
    await click(document.querySelector('[data-testid="measuring-modules-edit"][data-test-key="D4E5F6"]'));
    expect(byTestId('measuring-module-id')).toBeNull();

    await enter(byTestId('measuring-module-name'), 'Modul 8');
    await enter(byTestId('measuring-module-notes'), 'Gehäuse gerissen');
    await click(byTestId('measuring-module-retired'));
    await click(byTestId('measuring-module-submit'));

    expect(api.patch.mock.calls[0].slice(0, 2)).toEqual([
      '/v1/werk/messmodule/D4E5F6/',
      { name: 'Modul 8', hardware: '', einsatz: '', notizen: 'Gehäuse gerissen', ausgemustert: true },
    ]);
  });

  it('shows the server message when saving fails', async () => {
    api.post.mockImplementation((_url: string, _body: unknown, _ok: Ok, fail: Fail) =>
      fail({ response: { data: { fehler: 'modul_vorhanden', meldung: 'Messmodul A1B2C3 ist schon im Inventar.' } } }),
    );
    await render();
    await click(byTestId('measuring-modules-add'));
    await enter(byTestId('measuring-module-id'), 'A1B2C3');
    await click(byTestId('measuring-module-submit'));

    expect(byTestId('measuring-module-error')?.textContent).toContain('schon im Inventar');
    expect(byTestId('measuring-module-modal')).not.toBeNull();
  });
});
