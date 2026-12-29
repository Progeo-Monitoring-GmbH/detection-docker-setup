// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const api = vi.hoisted(() => ({
  post: vi.fn(),
  answer: null as unknown,
  chatLogin: null as unknown,
  options: { pattern_login: true, pattern_min_points: 6 } as unknown,
}));
const auth = vi.hoisted(() => ({ loginWithTokens: vi.fn() }));

vi.mock('../axiosConfig', () => ({
  default: {
    perform_get: (_auth: unknown, _url: string, ok: (response: unknown) => void, failed: (error: unknown) => void) => {
      if (api.options instanceof Error) {
        failed(api.options);
      } else {
        ok({ data: api.options });
      }
    },
    perform_post: (
      _auth: unknown,
      url: string,
      body: unknown,
      ok: (response: unknown) => void,
      failed: (error: unknown) => void,
    ) => {
      api.post(url, body);
      const answer = url === '/v1/user/matrix/qr/' ? api.chatLogin : api.answer;
      if (answer instanceof Error) {
        failed(answer);
      } else {
        ok({ data: answer });
      }
    },
  },
}));
vi.mock('../../hooks/CoreAuthProvider', () => ({ useAuth: () => auth }));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTranslation: () => ({
    t: (key: string, options?: object) => (options ? `${key}:${JSON.stringify(options)}` : key),
    i18n: { language: 'de', changeLanguage: () => Promise.resolve() },
  }),
}));

const { default: PatternLogin } = await import('./PatternLogin');

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  api.post.mockClear();
  auth.loginWithTokens.mockClear();
  api.answer = { access: 'A', refresh: 'R', forward: '/' };
  api.options = { pattern_login: true, pattern_min_points: 6 };
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const render = (entry = '/login/pattern') =>
  act(() => {
    root.render(
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route path="/login/pattern" element={<PatternLogin />} />
          <Route path="/login" element={<div data-testid="password-login" />} />
          <Route path="/location/7/status" element={<div data-testid="forwarded" />} />
          <Route path="/" element={<div data-testid="home" />} />
        </Routes>
      </MemoryRouter>,
    );
  });
const byTestId = (id: string) => container.querySelector(`[data-testid="${id}"]`);
const note = () => byTestId('pattern-login-note') as HTMLElement;

const failure = (status: number, data: object) => Object.assign(new Error('refused'), { response: { status, data } });

/** One stroke over the centres of `points` on a 300 px pad at the window's origin. */
const draw = (points: number[]) => {
  const pad = byTestId('pattern-login-pad') as SVGSVGElement;
  pad.getBoundingClientRect = () => ({ left: 0, top: 0, width: 300, height: 300 }) as DOMRect;
  const at = (point: number) => ({
    bubbles: true,
    clientX: (point % 3) * 100 + 50,
    clientY: Math.floor(point / 3) * 100 + 50,
  });
  act(() => {
    pad.dispatchEvent(new MouseEvent('pointerdown', at(points[0])));
  });
  for (const point of points.slice(1)) {
    act(() => {
      pad.dispatchEvent(new MouseEvent('pointermove', at(point)));
    });
  }
  act(() => {
    pad.dispatchEvent(new MouseEvent('pointerup', at(points[points.length - 1])));
  });
};

describe('PatternLogin', () => {
  it('signs in with the drawn pattern', () => {
    render();

    draw([0, 1, 2, 5, 4, 3]);

    expect(api.post).toHaveBeenCalledWith('/api/auth-support/pattern-login/', { pattern: [0, 1, 2, 5, 4, 3] });
    expect(auth.loginWithTokens).toHaveBeenCalledWith('A', 'R');
    expect(byTestId('home')).not.toBeNull();
  });

  it('takes a crossed free point along', () => {
    render();

    // 0 -> 2 crosses 1, 2 -> 8 crosses 5, 8 -> 6 crosses 7.
    draw([0, 2, 8, 6]);

    expect(api.post).toHaveBeenCalledWith('/api/auth-support/pattern-login/', { pattern: [0, 1, 2, 5, 8, 7, 6] });
  });

  it('goes on to the page the login was asked for - inside the app only', () => {
    render('/login/pattern?forward=/location/7/status');
    draw([0, 1, 2, 5, 4, 3]);
    expect(byTestId('forwarded')).not.toBeNull();
  });

  it('never leaves the app after the login', () => {
    render('/login/pattern?forward=//evil.progeo.com/');
    draw([0, 1, 2, 5, 4, 3]);
    expect(byTestId('home')).not.toBeNull();
  });

  describe('for the chat app', () => {
    const authorize = '/auth/oidc/authorize/?client_id=progeo-matrix&state=s1';
    const assign = vi.fn();

    beforeEach(() => {
      assign.mockClear();
      vi.stubGlobal('location', { origin: 'https://dashboard.progeo.com', assign });
    });

    it('goes back to the chat login with a one-time login', () => {
      api.chatLogin = { link: 'https://mobile.element.io/element?login_hint=progeo-qr%3Aabc' };
      render(`/login/pattern?forward=${encodeURIComponent(authorize)}`);
      draw([0, 1, 2, 5, 4, 3]);

      expect(auth.loginWithTokens).toHaveBeenCalledWith('A', 'R');
      expect(api.post).toHaveBeenLastCalledWith('/v1/user/matrix/qr/', {});
      expect(assign).toHaveBeenCalledExactlyOnceWith(
        `https://dashboard.progeo.com${authorize}&login_hint=progeo-qr%3Aabc`,
      );
    });

    it('stays in the portal when the user may not use the chat', () => {
      api.chatLogin = failure(400, { code: 'matrix_not_allowed' });
      render(`/login/pattern?forward=${encodeURIComponent(authorize)}`);
      draw([0, 1, 2, 5, 4, 3]);

      expect(assign).not.toHaveBeenCalled();
      expect(byTestId('home')).not.toBeNull();
    });
  });

  it('does not send a pattern that is too short', () => {
    render();

    draw([0, 1, 2, 5, 4]);

    expect(api.post).not.toHaveBeenCalled();
    expect(note().dataset.note).toBe('short');
    expect(byTestId('pattern-login-pad')?.getAttribute('data-pattern-length')).toBe('5');
    // Shown briefly, then the pad is free again.
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(byTestId('pattern-login-pad')?.getAttribute('data-pattern-length')).toBe('0');
  });

  it('says that a pattern is not known', () => {
    api.answer = failure(400, { reason: 'invalid_pattern' });
    render();

    draw([0, 1, 2, 5, 4, 3]);

    expect(auth.loginWithTokens).not.toHaveBeenCalled();
    expect(note().dataset.note).toBe('wrong');
    expect(note().getAttribute('role')).toBe('alert');
  });

  it('counts the wait down after too many wrong patterns', () => {
    api.answer = failure(429, { code: 'login_throttled', retry_after: 2 });
    render();
    draw([0, 1, 2, 5, 4, 3]);
    expect(note().dataset.note).toBe('throttled');
    expect(note().dataset.retryAfter).toBe('2');

    // Refused meanwhile: nothing is sent.
    api.post.mockClear();
    draw([0, 1, 2, 5, 4, 3]);
    expect(api.post).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(note().dataset.note).toBe('hint');
    api.answer = { access: 'A', refresh: 'R', forward: '/' };
    draw([0, 1, 2, 5, 4, 3]);
    expect(auth.loginWithTokens).toHaveBeenCalled();
  });

  it('does not blame the pattern when the server does not answer', () => {
    api.answer = new Error('Network Error');
    render();

    draw([0, 1, 2, 5, 4, 3]);

    expect(note().dataset.note).toBe('error');
    expect(byTestId('pattern-login-pad')?.getAttribute('data-pattern-length')).toBe('0');
  });

  it('shows no pad once the backend says it has no pattern login', () => {
    api.answer = failure(404, { reason: 'disabled' });
    render();

    draw([0, 1, 2, 5, 4, 3]);

    expect(byTestId('pattern-login-pad')).toBeNull();
    expect(byTestId('pattern-login-unavailable')).not.toBeNull();
  });

  it('shows no pad where the pattern login is switched off', () => {
    api.options = { pattern_login: false, pattern_min_points: 6 };
    render();

    expect(byTestId('pattern-login-pad')).toBeNull();
    expect(byTestId('pattern-login-unavailable')).not.toBeNull();
    expect(byTestId('pattern-login-back')?.getAttribute('href')).toBe('/login');
  });
});
