// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const api = vi.hoisted(() => ({
  post: vi.fn(),
  status: { available: true, set: false, min_points: 6 } as object,
  answer: null as unknown,
}));

vi.mock('../axiosConfig', () => ({
  default: {
    perform_get: (_auth: unknown, _url: string, ok: (response: unknown) => void) => ok({ data: api.status }),
    perform_post: (
      _auth: unknown,
      url: string,
      body: unknown,
      ok: (response: unknown) => void,
      failed: (error: unknown) => void,
    ) => {
      api.post(url, body);
      if (api.answer instanceof Error) {
        failed(api.answer);
      } else {
        ok({ data: api.answer });
      }
    },
  },
}));
vi.mock('../../hooks/CoreAuthProvider.tsx', () => ({ useAuth: () => ({ token: 't' }) }));
vi.mock('notistack', () => ({ useSnackbar: () => ({ enqueueSnackbar: vi.fn() }) }));
vi.mock('../components/ui/Snackbar.jsx', () => ({ showRequestError: vi.fn(), showSuccessBar: vi.fn() }));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'de' } }),
}));

const { default: PatternLoginSettings } = await import('./PatternLoginSettings');

const SNAKE = [0, 1, 2, 5, 4, 3];
const OTHER = [6, 7, 8, 5, 4, 3];

let container: HTMLDivElement;
let root: Root;
const onSetChange = vi.fn();

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  api.post.mockClear();
  onSetChange.mockClear();
  api.status = { available: true, set: false, min_points: 6 };
  api.answer = { available: true, set: true, min_points: 6 };
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const render = (needsPassword = true) =>
  act(() => {
    root.render(<PatternLoginSettings needsPassword={needsPassword} onSetChange={onSetChange} />);
  });
const byTestId = (id: string) => container.querySelector(`[data-testid="${id}"]`);
const click = (id: string) => act(() => (byTestId(id) as HTMLButtonElement).click());
const step = () => byTestId('pattern-settings-panel')?.getAttribute('data-step');
const failure = (code: string) =>
  Object.assign(new Error('refused'), { response: { status: 400, data: { code } } });

const type = (id: string, value: string) => {
  const input = byTestId(id) as HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  act(() => {
    setter?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

/** One stroke over the centres of `points` on a 300 px pad at the window's origin. */
const draw = (points: number[]) => {
  const pad = byTestId('pattern-settings-pad') as SVGSVGElement;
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

describe('PatternLoginSettings', () => {
  it('stores a pattern drawn twice and confirmed with the password', () => {
    render();
    expect(byTestId('pattern-settings-status')?.textContent).toBe('pattern_status_off');
    expect(byTestId('pattern-settings-remove')).toBeNull();

    click('pattern-settings-start');
    draw(SNAKE);
    expect(step()).toBe('repeat');
    draw(SNAKE);
    expect(step()).toBe('confirm');
    expect((byTestId('pattern-settings-save') as HTMLButtonElement).disabled).toBe(true);
    type('pattern-settings-password', 'geheim');
    click('pattern-settings-save');

    expect(api.post).toHaveBeenCalledWith('/v1/user/pattern/set/', { password: 'geheim', pattern: SNAKE });
    expect(byTestId('pattern-settings-status')?.textContent).toBe('pattern_status_on');
    expect(onSetChange).toHaveBeenCalledWith(true);
    expect(byTestId('pattern-settings-panel')).toBeNull();
  });

  it('asks no password of a user who has none', () => {
    render(false);

    click('pattern-settings-start');
    draw(SNAKE);
    draw(SNAKE);
    expect(byTestId('pattern-settings-password')).toBeNull();
    click('pattern-settings-save');

    expect(api.post).toHaveBeenCalledWith('/v1/user/pattern/set/', { pattern: SNAKE });
  });

  it('starts over when the second drawing differs', () => {
    render();

    click('pattern-settings-start');
    draw(SNAKE);
    draw(OTHER);

    expect(step()).toBe('draw');
    expect(byTestId('pattern-settings-error')?.textContent).toBe('pattern_mismatch');
    expect(api.post).not.toHaveBeenCalled();
  });

  it('takes no pattern that is too short', () => {
    render();

    click('pattern-settings-start');
    draw(SNAKE.slice(0, 5));

    expect(step()).toBe('draw');
    expect(byTestId('pattern-settings-error')?.textContent).toBe('pattern_too_short');
  });

  it('asks for another pattern when the backend refuses this one', () => {
    api.answer = failure('pattern_taken');
    render(false);

    click('pattern-settings-start');
    draw(SNAKE);
    draw(SNAKE);
    click('pattern-settings-save');

    expect(step()).toBe('draw');
    expect(byTestId('pattern-settings-error')?.textContent).toBe('pattern_taken');
    expect(onSetChange).not.toHaveBeenCalled();
  });

  it('keeps the pattern and asks the password again when it was wrong', () => {
    api.answer = failure('wrong_password');
    render();

    click('pattern-settings-start');
    draw(SNAKE);
    draw(SNAKE);
    type('pattern-settings-password', 'falsch');
    click('pattern-settings-save');

    expect(step()).toBe('confirm');
    expect(byTestId('pattern-settings-error')?.textContent).toBe('tfa_password_wrong');
    expect((byTestId('pattern-settings-password') as HTMLInputElement).value).toBe('');
  });

  it('removes the pattern', () => {
    api.status = { available: true, set: true, min_points: 6 };
    api.answer = { available: true, set: false, min_points: 6 };
    render();

    click('pattern-settings-remove');

    expect(api.post).toHaveBeenCalledWith('/v1/user/pattern/delete/', {});
    expect(byTestId('pattern-settings-status')?.textContent).toBe('pattern_status_off');
    expect(onSetChange).toHaveBeenCalledWith(false);
  });

  it('only lets an account remove its pattern once it may not use one any more', () => {
    api.status = { available: false, set: true, min_points: 6 };
    render();

    expect(byTestId('pattern-settings-unavailable')).not.toBeNull();
    expect(byTestId('pattern-settings-start')).toBeNull();
    expect(byTestId('pattern-settings-remove')).not.toBeNull();
  });
});
