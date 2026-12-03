// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const row = (location: number, project_id: number | null, name: string | null, city: string | null = null) => ({
  location,
  project_id,
  name,
  city,
  visited: '2026-12-03T10:00:00',
});

const state = vi.hoisted(() => ({
  gets: [] as string[],
  favorites: [] as unknown[],
  recent: [] as unknown[],
  auth: { token: '', user: null as Record<string, unknown> | null },
  pathname: '/project/4711/status',
  navigate: vi.fn(),
}));

vi.mock('../axiosConfig', () => ({
  default: {
    perform_get: (_auth: unknown, url: string, ok: (response: unknown) => void) => {
      state.gets.push(url);
      ok({ data: url.endsWith('/recent/') ? { recent: state.recent, max: 50 } : { favorites: state.favorites, max: 10 } });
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
vi.mock('react-router', () => ({
  useLocation: () => ({ pathname: state.pathname, search: '', hash: '' }),
  useNavigate: () => state.navigate,
  Link: ({ to, children, ...rest }: { to: string; children: unknown }) => (
    <a href={to} {...rest}>
      {children as never}
    </a>
  ),
}));

const { filterRecent } = await import('./favorites');
const { default: RecentFilter } = await import('./RecentFilter');
const { default: FavoritesBar } = await import('./FavoritesBar');
const { switchLocationPath } = await import('./portalNav');

/** An unsigned JWT of user `userId`. */
const jwt = (userId: number) => {
  const part = (value: object) => btoa(JSON.stringify(value)).replace(/=+$/, '');
  return `${part({ alg: 'none' })}.${part({ user_id: userId, jti: 'a' })}.sig`;
};

let container: HTMLDivElement;
let root: Root;
let nextUser = 500;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  state.gets = [];
  state.favorites = [];
  state.recent = [];
  state.pathname = '/project/4711/status';
  state.navigate.mockReset();
  // A user of its own per test: the stores are module-wide.
  nextUser += 1;
  state.auth = { token: jwt(nextUser), user: { user_id: nextUser } };
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const $ = (selector: string) => container.querySelector<HTMLElement>(selector);
const input = () => $('[data-testid="recent-filter-input"]') as HTMLInputElement;
const items = () =>
  [...container.querySelectorAll<HTMLElement>('[data-testid="recent-filter-item"]')].map((item) =>
    Number(item.dataset.testKey),
  );

const type = (value: string) => {
  // React's onChange listens to the native input event.
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  act(() => {
    setter.call(input(), value);
    input().dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const press = (key: string) =>
  act(() => {
    input().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
  });

describe('filterRecent', () => {
  const rows = [row(1, 4711, 'Parkhaus Nord', 'Köln'), row(2, 812, 'Halle Süd', 'Bonn'), row(3, null, null)];

  it('matches every word in number, name or city - accents and case ignored', () => {
    expect(filterRecent(rows, '').map((r) => r.location)).toEqual([1, 2, 3]);
    expect(filterRecent(rows, '4711').map((r) => r.location)).toEqual([1]);
    expect(filterRecent(rows, 'koln park').map((r) => r.location)).toEqual([1]);
    expect(filterRecent(rows, 'SUD').map((r) => r.location)).toEqual([2]);
    expect(filterRecent(rows, 'halle köln')).toEqual([]);
  });
});

describe('RecentFilter', () => {
  it('loads the visited locations on focus and lists them without the one open now', () => {
    state.recent = [row(9, 4711, 'Offen jetzt'), row(7, 812, 'Halle Süd', 'Bonn'), row(5, 990, 'Lager West')];
    act(() => root.render(<RecentFilter />));
    expect($('[data-testid="recent-filter-menu"]')).toBeNull();

    act(() => input().focus());

    expect(state.gets).toEqual(['/v1/favorite/recent/']);
    expect(items()).toEqual([7, 5]);
  });

  it('narrows the list while typing and opens the highlighted one with Enter', () => {
    state.recent = [row(7, 812, 'Halle Süd', 'Bonn'), row(5, 990, 'Lager West'), row(3, 991, 'Lager Ost')];
    act(() => root.render(<RecentFilter />));
    act(() => input().focus());

    type('lager');
    expect(items()).toEqual([5, 3]);
    press('ArrowDown');
    press('Enter');

    expect(state.navigate).toHaveBeenCalledWith(
      switchLocationPath(state.pathname, { id: 3, project_id: 991 }, ''),
    );
    expect($('[data-testid="recent-filter-menu"]')).toBeNull();
    expect(input().value).toBe('');
  });

  it('says so when nothing matches, and closes on Escape', () => {
    state.recent = [row(7, 812, 'Halle Süd')];
    act(() => root.render(<RecentFilter />));
    act(() => input().focus());

    type('zzz');
    expect($('[data-testid="recent-filter-notice"]')?.textContent).toBe('recent_no_match');

    press('Escape');
    expect($('[data-testid="recent-filter-menu"]')).toBeNull();
  });

  it('is not there for the demo user (its locations live in the demo database)', () => {
    state.auth = { token: jwt(nextUser), user: { user_id: nextUser, is_demo: true } };
    act(() => root.render(<RecentFilter />));

    expect($('[data-testid="recent-filter"]')).toBeNull();
  });
});

describe('FavoritesBar', () => {
  it('lays the favorites out as a grid of tiles - number and name apart', async () => {
    state.favorites = [
      { location: 1, project_id: 5977, name: 'Ohio Health Women Center', city: null },
      { location: 2, project_id: 1500, name: 'Holzbau-Forum 2026', city: null },
    ];
    await act(async () => root.render(<FavoritesBar />));

    const grid = $('[data-testid="favorites-bar-grid"]');
    expect(grid?.tagName).toBe('UL');
    const tiles = [...grid!.querySelectorAll<HTMLElement>('[data-testid="favorites-bar-item"]')];
    expect(tiles.map((tile) => tile.querySelector('.favorites-bar-number')?.textContent)).toEqual(['5977', '1500']);
    expect(tiles[0].querySelector('.favorites-bar-name')?.textContent).toBe('Ohio Health Women Center');
    expect($('[data-testid="favorites-bar-title"]')?.textContent).toBe('favorites_title2/10');
    expect($('[data-testid="recent-filter"]')).not.toBeNull();
  });

  it('shows the quick filter and a hint at the stars without favorites', async () => {
    await act(async () => root.render(<FavoritesBar />));

    expect($('[data-testid="favorites-bar-grid"]')).toBeNull();
    expect($('[data-testid="favorites-bar-empty"]')?.textContent).toBe('favorites_empty');
    expect($('[data-testid="recent-filter"]')).not.toBeNull();
  });
});
