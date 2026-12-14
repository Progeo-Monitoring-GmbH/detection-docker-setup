// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const state = vi.hoisted(() => ({
  gets: 0,
  favorites: [] as { location: number }[],
  warm: undefined as { warm: number[]; warming: boolean } | undefined,
  warmAnswers: [] as { warm: number[]; warming: boolean }[],
  warmGets: 0,
  /** Set: the favorites' answer waits until this is called. */
  hold: null as null | ((answer: () => void) => void),
  auth: { token: '', user: null as Record<string, unknown> | null },
}));

vi.mock('../axiosConfig', () => ({
  default: {
    perform_get: (_auth: unknown, url: string, ok: (response: unknown) => void) => {
      if (url.endsWith('/warm/')) {
        state.warmGets += 1;
        ok({ data: state.warmAnswers.shift() ?? { warm: [], warming: false } });
        return Promise.resolve();
      }
      state.gets += 1;
      const answer = () => ok({ data: { favorites: state.favorites, max: 10, ...state.warm } });
      if (state.hold) {
        state.hold(answer);
      } else {
        answer();
      }
      return Promise.resolve();
    },
    perform_post: () => Promise.resolve(),
  },
}));
vi.mock('../../hooks/CoreAuthProvider', () => ({ useAuth: () => state.auth }));
vi.mock('notistack', () => ({ useSnackbar: () => ({ enqueueSnackbar: () => undefined }) }));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));

const { useFavorites, useFavoritesWarmth, WARM_POLL_MS } = await import('./favorites');

/** An unsigned JWT - `jti` tells the tokens of one user apart. */
const jwt = (userId: number, jti: string) => {
  const part = (value: object) => btoa(JSON.stringify(value)).replace(/=+$/, '');
  return `${part({ alg: 'none' })}.${part({ user_id: userId, jti })}.sig`;
};

let container: HTMLDivElement;
let root: Root;
// The locations of every render - collected, not assigned during render.
const history: number[][] = [];
/** The last render's locations. */
const shown = () => history[history.length - 1];

const Probe = () => {
  const { favorites } = useFavorites();
  history.push(favorites.map((row) => row.location));
  return null;
};

const render = async (token: string, userId: number | null) => {
  state.auth = { token, user: userId == null ? null : { user_id: userId } };
  await act(async () => {
    root.render(<Probe />);
  });
};

beforeEach(() => {
  state.gets = 0;
  state.warm = undefined;
  state.warmAnswers = [];
  state.warmGets = 0;
  state.hold = null;
  window.localStorage.clear();
  history.length = 0;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('useFavorites', () => {
  it('keeps the favorites when the token of the same user is renewed', async () => {
    state.favorites = [{ location: 1 }, { location: 2 }];
    await render(jwt(41, 'a'), 41);
    expect(shown()).toEqual([1, 2]);
    const loaded = history.length;

    await render(jwt(41, 'b'), 41);

    expect(state.gets).toBe(1);
    // Never emptied in between (the bar would flicker).
    expect(history.slice(loaded).every((row) => row.length === 2)).toBe(true);
  });

  it('loads them again for another user', async () => {
    state.favorites = [{ location: 1 }];
    await render(jwt(42, 'a'), 42);
    state.favorites = [{ location: 3 }];

    await render(jwt(43, 'a'), 43);

    expect(state.gets).toBe(2);
    expect(shown()).toEqual([3]);
  });

  it('loads them again after a logout and a new login of the same user', async () => {
    state.favorites = [{ location: 1 }];
    await render(jwt(44, 'a'), 44);
    await render('', null);
    expect(shown()).toEqual([]);
    state.favorites = [{ location: 5 }];

    await render(jwt(44, 'b'), 44);

    expect(state.gets).toBe(2);
    expect(shown()).toEqual([5]);
  });

  it('shows the kept favorites at once, then the server answer', async () => {
    window.localStorage.setItem('progeo:favorites:user:45', JSON.stringify({ favorites: [{ location: 7 }], max: 10 }));
    let answer: () => void = () => undefined;
    state.hold = (send) => {
      answer = send;
    };
    state.favorites = [{ location: 7 }, { location: 8 }];

    await render(jwt(45, 'a'), 45);
    expect(shown()).toEqual([7]);

    await act(async () => answer());
    expect(shown()).toEqual([7, 8]);
    // Kept for the next visit.
    expect(JSON.parse(window.localStorage.getItem('progeo:favorites:user:45') ?? '{}').favorites).toHaveLength(2);
  });

  it('never shows the kept favorites of another user', async () => {
    window.localStorage.setItem('progeo:favorites:user:46', JSON.stringify({ favorites: [{ location: 9 }], max: 10 }));
    state.hold = () => undefined;

    await render(jwt(47, 'a'), 47);

    expect(shown()).toEqual([]);
  });
});

describe('useFavoritesWarmth', () => {
  const warmHistory: number[][] = [];
  const WarmProbe = () => {
    const { favorites, isWarm } = useFavorites();
    useFavoritesWarmth();
    warmHistory.push(favorites.filter((row) => isWarm(row.location)).map((row) => row.location));
    return null;
  };

  afterEach(() => {
    vi.useRealTimers();
    warmHistory.length = 0;
  });

  it('marks the loaded favorites and asks again while the warm-up runs', async () => {
    vi.useFakeTimers();
    state.favorites = [{ location: 1 }, { location: 2 }];
    state.warm = { warm: [], warming: true };
    state.warmAnswers = [
      { warm: [1], warming: true },
      { warm: [1, 2], warming: false },
    ];
    state.auth = { token: jwt(48, 'a'), user: { user_id: 48 } };
    await act(async () => {
      root.render(<WarmProbe />);
    });
    expect(warmHistory[warmHistory.length - 1]).toEqual([]);

    await act(async () => {
      vi.advanceTimersByTime(WARM_POLL_MS);
    });
    expect(warmHistory[warmHistory.length - 1]).toEqual([1]);

    await act(async () => {
      vi.advanceTimersByTime(WARM_POLL_MS);
    });
    expect(warmHistory[warmHistory.length - 1]).toEqual([1, 2]);

    // Done: no more questions.
    await act(async () => {
      vi.advanceTimersByTime(WARM_POLL_MS * 3);
    });
    expect(state.warmGets).toBe(2);
  });

  it('asks nothing without a running warm-up', async () => {
    vi.useFakeTimers();
    state.favorites = [{ location: 1 }];
    state.warm = { warm: [1], warming: false };
    state.auth = { token: jwt(49, 'a'), user: { user_id: 49 } };
    await act(async () => {
      root.render(<WarmProbe />);
    });

    await act(async () => {
      vi.advanceTimersByTime(WARM_POLL_MS * 3);
    });

    expect(warmHistory[warmHistory.length - 1]).toEqual([1]);
    expect(state.warmGets).toBe(0);
  });
});
