// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const auth = vi.hoisted(() => ({ loginAction: vi.fn() }));
const options = vi.hoisted(() => ({ patternLogin: false, patternMinPoints: 6 }));

vi.mock('../../../hooks/CoreAuthProvider', () => ({ useAuth: () => auth }));
vi.mock('../../main/loginOptions', () => ({ useLoginOptions: () => options }));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal()),
  useTranslation: () => ({
    t: (key, options) => (options ? `${key}:${JSON.stringify(options)}` : key),
    i18n: { language: 'de', changeLanguage: () => Promise.resolve() },
  }),
}));

const { default: LoginForm } = await import('./LoginForm');

let container;
let root;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  auth.loginAction.mockReset();
  options.patternLogin = false;
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

const render = (entry = '/login') =>
  act(() => {
    root.render(
      <MemoryRouter initialEntries={[entry]}>
        <LoginForm />
      </MemoryRouter>,
    );
  });
const byTestId = (id) => container.querySelector(`[data-testid="${id}"]`);
const submit = (form = 'login-form') =>
  act(async () => {
    byTestId(form).dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
const type = (id, value) =>
  act(() => {
    const input = byTestId(id);
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
const tick = (ms) =>
  act(() => {
    vi.advanceTimersByTime(ms);
  });

describe('LoginForm', () => {
  it('offers the pattern login only where the installation switched it on', () => {
    render();
    expect(byTestId('login-pattern-link')).toBeNull();

    options.patternLogin = true;
    render();

    expect(byTestId('login-pattern-link').getAttribute('href')).toBe('/login/pattern');
  });

  it('offers scanning a login QR code only on touch devices with a camera', () => {
    render();
    expect(byTestId('login-qr-scan-link')).toBeNull();

    const matchMedia = vi.fn((query) => ({
      matches: query === '(pointer: coarse)',
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    vi.stubGlobal('matchMedia', matchMedia);
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: () => Promise.reject(new Error('unused')) },
    });
    try {
      act(() => root.unmount());
      root = createRoot(container);
      render();

      expect(byTestId('login-qr-scan-link').getAttribute('href')).toBe('/login/scan');

      act(() => root.unmount());
      root = createRoot(container);
      render('/login?forward=/map/');
      expect(byTestId('login-qr-scan-link').getAttribute('href')).toBe('/login/scan?forward=/map/');
    } finally {
      vi.unstubAllGlobals();
      delete navigator.mediaDevices;
    }
  });

  it('hands the requested page on to the mailed login link', () => {
    render('/login?forward=/map/');

    expect(byTestId('login-magic-link-link').getAttribute('href')).toBe('/login/link?forward=/map/');
  });

  it('shows the wrong-credentials error', async () => {
    auth.loginAction.mockResolvedValue('failed');
    render();
    expect(byTestId('login-error')).toBeNull();

    await submit();

    expect(byTestId('login-error').textContent).toBe('login_failed');
    expect(byTestId('login-throttled')).toBeNull();
    expect(byTestId('login-submit').disabled).toBe(false);
  });

  it('counts the throttle wait down with the submit button disabled', async () => {
    auth.loginAction.mockResolvedValue({ retryAfter: 2 });
    render();

    await submit();

    const notice = byTestId('login-throttled');
    expect(notice.getAttribute('data-retry-after')).toBe('2');
    expect(notice.textContent).toBe('login_throttled:{"seconds":2}');
    expect(byTestId('login-error')).toBeNull();
    expect(byTestId('login-submit').disabled).toBe(true);

    tick(1000);
    expect(byTestId('login-throttled').getAttribute('data-retry-after')).toBe('1');
    expect(byTestId('login-throttled').textContent).toBe('login_throttled:{"seconds":1}');
    expect(byTestId('login-submit').disabled).toBe(true);

    tick(1000);
    expect(byTestId('login-throttled')).toBeNull();
    expect(byTestId('login-submit').disabled).toBe(false);
  });

  it('hides the last error while the next attempt runs', async () => {
    auth.loginAction.mockResolvedValueOnce('failed');
    render();
    await submit();
    expect(byTestId('login-error')).not.toBeNull();

    let finish;
    auth.loginAction.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    await submit();
    expect(byTestId('login-error')).toBeNull();

    await act(async () => finish('failed'));
    expect(byTestId('login-error')).not.toBeNull();
  });

  it('sends email and password again with the 2FA code', async () => {
    auth.loginAction.mockResolvedValueOnce('otp_required');
    render();
    type('login-username', 'max@example.com');
    type('login-password', 'secret');
    await submit();
    expect(auth.loginAction.mock.calls[0][0]).toEqual({
      username: 'max@example.com',
      password: 'secret',
    });

    auth.loginAction.mockResolvedValueOnce('ok');
    type('login-otp', '123456');
    await submit('login-otp-form');

    expect(auth.loginAction.mock.calls[1][0]).toEqual({
      username: 'max@example.com',
      password: 'secret',
      otp: '123456',
    });
  });

  it('forwards to the requested page after the login', async () => {
    auth.loginAction.mockResolvedValue('ok');
    render('/login?forward=%2Flocation%2F5%2Fstatus');
    await submit();
    expect(auth.loginAction.mock.calls[0][1]).toBe('/location/5/status');
  });

  it('never forwards back to a login page - the form would show again', async () => {
    // A 401 on the login page (stale tokens) used to build /login?forward=/login:
    // after the right 2FA code the user landed on the empty login form again.
    auth.loginAction.mockResolvedValue('ok');
    render('/login?forward=/login');
    await submit();
    expect(auth.loginAction.mock.calls[0][1]).toBe('/v1/0/overview');
  });

  it('keeps the 2FA step when the code check is throttled', async () => {
    auth.loginAction.mockResolvedValueOnce('otp_required');
    render();
    await submit();
    expect(byTestId('login-otp-form')).not.toBeNull();

    auth.loginAction.mockResolvedValueOnce({ retryAfter: 4 });
    await submit('login-otp-form');

    expect(byTestId('login-otp-form')).not.toBeNull();
    expect(byTestId('login-throttled').getAttribute('data-retry-after')).toBe('4');
    expect(byTestId('login-otp-submit').disabled).toBe(true);
  });
});
