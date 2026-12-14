// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Ok = (response: unknown) => void;
type Fail = (error: unknown) => void;

const mocks = vi.hoisted(() => ({
  post: vi.fn(),
  loginWithTokens: vi.fn(),
}));

vi.mock('../../axiosConfig', () => ({
  default: {
    perform_post: (_auth: unknown, url: string, body: unknown, ok: Ok, fail: Fail) => mocks.post(url, body, ok, fail),
  },
}));
vi.mock('../../../hooks/CoreAuthProvider', () => ({ useAuth: () => ({ loginWithTokens: mocks.loginWithTokens }) }));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'de' } }),
}));
vi.mock('../../components/auth/AuthPage', () => ({
  default: ({ children, testId }: { children: React.ReactNode; testId: string }) => (
    <div data-testid={testId}>{children}</div>
  ),
  AuthLinks: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

const { default: ModuleQrLogin } = await import('./ModuleQrLogin');

let container: HTMLDivElement;
let root: Root;

const Where = () => {
  const location = useLocation();
  return <div data-testid="where">{`${location.pathname}${location.search}`}</div>;
};

const render = async () => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={['/manusensor/qr/#tok_123']}>
        <Routes>
          <Route path="/manusensor/qr/" element={<ModuleQrLogin />} />
          <Route path="/manusensor/" element={<Where />} />
        </Routes>
      </MemoryRouter>,
    ),
  );
};

const byTestId = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.clearAllMocks();
});

describe('ModuleQrLogin', () => {
  it('logs in with the code and opens the page of its module', async () => {
    mocks.post.mockImplementation((_url: string, _body: unknown, ok: Ok) =>
      ok({ data: { access: 'a', refresh: 'r', modul: 'A1B2C3', reservierung: {} } }),
    );
    await render();

    expect(mocks.post).toHaveBeenCalledTimes(1);
    expect(mocks.post.mock.calls[0].slice(0, 2)).toEqual(['/v1/werk/modul-login/', { token: 'tok_123' }]);
    expect(mocks.loginWithTokens).toHaveBeenCalledWith('a', 'r');
    expect(byTestId('where')?.textContent).toBe('/manusensor/?modul=A1B2C3');
  });

  it('says so when the code is no longer valid', async () => {
    mocks.post.mockImplementation((_url: string, _body: unknown, _ok: Ok, fail: Fail) =>
      fail({ response: { status: 400, data: { fehler: 'code_ungueltig', meldung: '…' } } }),
    );
    await render();

    expect(byTestId('module-qr-login-invalid')?.textContent).toBe('ms_qr_invalid');
    expect(mocks.loginWithTokens).not.toHaveBeenCalled();
  });
});
