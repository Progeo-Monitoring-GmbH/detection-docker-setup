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

vi.mock('../axiosConfig', () => ({
  default: {
    perform_post: (_auth: unknown, url: string, body: unknown, ok: Ok, fail: Fail) => mocks.post(url, body, ok, fail),
  },
}));
vi.mock('../../hooks/CoreAuthProvider', () => ({ useAuth: () => ({ loginWithTokens: mocks.loginWithTokens }) }));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'de' } }),
}));
vi.mock('../components/auth/AuthPage', () => ({
  default: ({ children, testId }: { children: React.ReactNode; testId: string }) => (
    <div data-testid={testId}>{children}</div>
  ),
  AuthLinks: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

const { default: QrLogin } = await import('./QrLogin');

let container: HTMLDivElement;
let root: Root;

const Where = () => {
  const location = useLocation();
  return <div data-testid="where">{location.pathname}</div>;
};

const render = async (entry = '/login/qr/#tok_123') => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route path="/login/qr/" element={<QrLogin />} />
          <Route path="*" element={<Where />} />
        </Routes>
      </MemoryRouter>,
    ),
  );
};

const byTestId = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('QrLogin', () => {
  it('logs in with the code and opens the portal', async () => {
    mocks.post.mockImplementation((_url: string, _body: unknown, ok: Ok) =>
      ok({ data: { access: 'a', refresh: 'r', forward: '/' } }),
    );
    await render();

    expect(mocks.post).toHaveBeenCalledTimes(1);
    expect(mocks.post.mock.calls[0].slice(0, 2)).toEqual(['/api/auth-support/qr-login/', { token: 'tok_123' }]);
    expect(mocks.loginWithTokens).toHaveBeenCalledWith('a', 'r');
    expect(byTestId('where')?.textContent).toBe('/');
  });

  it('never follows a forward to another origin', async () => {
    mocks.post.mockImplementation((_url: string, _body: unknown, ok: Ok) =>
      ok({ data: { access: 'a', refresh: 'r', forward: '//evil.example' } }),
    );
    await render();

    expect(byTestId('where')?.textContent).toBe('/');
  });

  it('goes on to the page the login was asked for', async () => {
    mocks.post.mockImplementation((_url: string, _body: unknown, ok: Ok) =>
      ok({ data: { access: 'a', refresh: 'r', forward: '/' } }),
    );
    await render('/login/qr/?forward=/location/7/status#tok_123');

    expect(byTestId('where')?.textContent).toBe('/location/7/status');
  });

  it('goes back to the chat login with a one-time login', async () => {
    const authorize = '/auth/oidc/authorize/?client_id=progeo-matrix&state=s1';
    const assign = vi.fn();
    vi.stubGlobal('location', { origin: 'https://dashboard.progeo.com', assign });
    mocks.post.mockImplementation((url: string, _body: unknown, ok: Ok) =>
      ok({
        data:
          url === '/v1/user/matrix/qr/'
            ? { link: 'https://mobile.element.io/element?login_hint=progeo-qr%3Aabc' }
            : { access: 'a', refresh: 'r', forward: '/' },
      }),
    );
    await render(`/login/qr/?forward=${encodeURIComponent(authorize)}#tok_123`);

    expect(mocks.loginWithTokens).toHaveBeenCalledWith('a', 'r');
    expect(assign).toHaveBeenCalledExactlyOnceWith(
      `https://dashboard.progeo.com${authorize}&login_hint=progeo-qr%3Aabc`,
    );
  });

  it('says so when the code is no longer valid', async () => {
    mocks.post.mockImplementation((_url: string, _body: unknown, _ok: Ok, fail: Fail) =>
      fail({ response: { status: 400, data: { reason: 'invalid_token' } } }),
    );
    await render();

    expect(byTestId('qr-login-invalid')?.textContent).toBe('qr_login_invalid');
    expect(mocks.loginWithTokens).not.toHaveBeenCalled();
  });

  it('says to wait when too many codes were tried', async () => {
    mocks.post.mockImplementation((_url: string, _body: unknown, _ok: Ok, fail: Fail) =>
      fail({ response: { status: 429 } }),
    );
    await render();

    expect(byTestId('qr-login-invalid')?.textContent).toBe('auth_too_many_requests');
  });

  it('sends nothing without a token', async () => {
    await render('/login/qr/');

    expect(mocks.post).not.toHaveBeenCalled();
    expect(byTestId('qr-login-invalid')?.textContent).toBe('qr_login_invalid');
  });
});
