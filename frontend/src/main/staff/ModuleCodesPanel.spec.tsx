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
  // Stable like the app's (memoized auth, i18next's t): a new one would reload the list.
  auth: {},
  snackbar: { enqueueSnackbar: () => undefined },
  translation: { t: (key: string) => key, i18n: { language: 'de' } },
}));

vi.mock('../../axiosConfig', () => ({
  default: {
    perform_get: (_auth: unknown, url: string, ok: Ok) => ok({ data: api.get(url) }),
    perform_post: (_auth: unknown, url: string, body: unknown, ok: Ok, fail: Fail) => api.post(url, body, ok, fail),
  },
}));
vi.mock('../../../hooks/CoreAuthProvider', () => ({ useAuth: () => api.auth }));
vi.mock('notistack', () => ({ useSnackbar: () => api.snackbar }));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTranslation: () => api.translation,
}));
vi.mock('../../components/ui/kit/BoldTrans', () => ({
  default: ({ i18nKey, values }: { i18nKey: string; values?: object }) => `${i18nKey} ${JSON.stringify(values)}`,
}));

const { default: ModuleCodesPanel } = await import('./ModuleCodesPanel');

const CODE = {
  id: 7,
  modul: 'A1B2C3',
  benutzer_id: 11,
  benutzer: 'Anna Beispiel',
  login: 'anna@progeo.com',
  bezeichnung: 'Kolonne Nord',
  angelegt_am: '2026-12-14T08:00:00Z',
  angelegt_von: 'Paul Planer',
  zuletzt_benutzt: null,
  problem: null,
};
const LIST = { codes: [CODE], benutzer: [{ id: 11, name: 'Anna Beispiel', login: 'anna@progeo.com' }] };

let container: HTMLDivElement;
let root: Root;

const render = async () => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root.render(<ModuleCodesPanel />));
};

const byTestId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

const click = async (element: HTMLElement | null) => {
  expect(element).not.toBeNull();
  await act(async () => element!.click());
};

/** Sets a React-controlled input or select. */
const enter = async (element: HTMLElement | null, value: string) => {
  const field = element as HTMLInputElement | HTMLSelectElement;
  const proto = field instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(field, value);
    field.dispatchEvent(new Event(field instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
  });
};

beforeEach(() => {
  api.get.mockReturnValue(LIST);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.clearAllMocks();
});

describe('ModuleCodesPanel', () => {
  it('lists the active codes with their module and account', async () => {
    await render();

    expect(api.get).toHaveBeenCalledWith('/v1/werk/modul-codes/');
    const table = byTestId('module-codes-table')?.textContent ?? '';
    expect(table).toContain('A1B2C3');
    expect(table).toContain('Anna Beispiel');
    expect(table).toContain('Kolonne Nord');
  });

  it('makes a code for a module and shows it once to print', async () => {
    api.post.mockImplementation((_url: string, _body: unknown, ok: Ok) =>
      ok({ data: { ...CODE, url: 'https://portal.progeo.com/manusensor/qr/#tok', qr: 'data:image/png;base64,AAAA' } }),
    );
    await render();
    await click(byTestId('module-codes-add'));
    const submit = () => byTestId('module-code-create-submit') as HTMLButtonElement;
    expect(submit().disabled).toBe(true);

    await enter(byTestId('module-code-module'), 'xiao-r-a1b2c3');
    await enter(byTestId('module-code-user'), '11');
    await click(submit());

    expect(api.post.mock.calls[0].slice(0, 2)).toEqual([
      '/v1/werk/modul-codes/',
      { modul: 'A1B2C3', benutzer: 11, bezeichnung: '' },
    ]);
    expect(byTestId('module-code-url')?.textContent).toBe('https://portal.progeo.com/manusensor/qr/#tok');
    // The list is loaded again.
    expect(api.get).toHaveBeenCalledTimes(2);
  });

  it('revokes a code after asking', async () => {
    api.post.mockImplementation((_url: string, _body: unknown, ok: Ok) => ok({ data: { widerrufen: true } }));
    await render();
    await click(document.querySelector('[data-testid="module-codes-revoke"]'));
    expect(byTestId('module-codes-revoke-dialog')?.textContent).toContain('A1B2C3');

    await click(byTestId('module-codes-revoke-dialog-confirm'));
    expect(api.post.mock.calls[0][0]).toBe('/v1/werk/modul-codes/7/widerrufen/');
    expect(byTestId('module-codes-revoke-dialog')).toBeNull();
  });
});
