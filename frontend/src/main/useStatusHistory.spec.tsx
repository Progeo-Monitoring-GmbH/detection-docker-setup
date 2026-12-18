// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The histories of the status page: the shown range first, the whole
 * history only once that is there (not both at once), "Letzte Messung" on
 * its own - and a history kept from the last visit shown at once.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Asked = { spec: unknown; profile: string; cacheKey: string | null };
type Answer = { history: unknown; loading: boolean; denied: boolean; loadedAt: number | null };

const world = vi.hoisted(() => ({
  // The requests of the last render, in order.
  asked: [] as Asked[],
  answer: (_asked: Asked): Answer => ({ history: null, loading: false, denied: false, loadedAt: null }),
}));

vi.mock('./useLocationHistory', () => ({
  useLocationHistory: (
    _locationId: number,
    _demo: boolean,
    spec: unknown,
    profile = 'diff',
    _revision = 0,
    _kind?: string,
    cacheKey: string | null = null,
  ) => {
    const asked = { spec, profile, cacheKey };
    world.asked.push(asked);
    return world.answer(asked);
  },
}));
vi.mock('../../hooks/CoreAuthProvider.tsx', () => ({ useAuth: () => ({ user: { user_id: 5 }, viewAsUser: false }) }));

const { useStatusHistory } = await import('./useStatusHistory');
const { keepHistory, historyCacheKey } = await import('./historyCache');

type Args = Parameters<typeof useStatusHistory>[0];
const OPENED = Date.parse('2026-12-02T00:00:00Z');
const BASE: Args = {
  locationId: 7,
  demo: false,
  isSmartexIo: false,
  isLatest: false,
  rangeDays: 7,
  measurementRange: { first: '2026-01-01T00:00:00Z', last: '2026-12-01T00:00:00Z' } as Args['measurementRange'],
  measurementRangeFailed: false,
  openedAt: OPENED,
  heatProfile: 'diff',
  pickedStep: null,
  rangeRevision: 1,
  liveRevision: 2,
};

let root: Root;
let shown: ReturnType<typeof useStatusHistory> | null = null;

const Probe = ({ args }: { args: Args }) => {
  world.asked.length = 0;
  shown = useStatusHistory(args);
  return null;
};

beforeEach(() => {
  world.answer = () => ({ history: null, loading: false, denied: false, loadedAt: null });
  root = createRoot(document.createElement('div'));
});
afterEach(() => {
  act(() => root.unmount());
});

const render = (args: Args) => act(() => root.render(<Probe args={args} />));
/** The windows asked for: "recent" (the range), "period" (the whole history) or "latest". */
const kindOf = ({ spec, profile, cacheKey }: Asked) => {
  if (spec === 'latest') {
    return 'latest';
  }
  // The range is asked for in |WP - EP| only; the whole one is kept per user.
  return cacheKey || profile !== 'diff' ? 'period' : 'recent';
};
const requests = () =>
  world.asked.filter(({ spec }) => spec !== null).map((asked) => `${kindOf(asked)}:${asked.profile}`);
const history = (name: string) => ({ step: 900, name });

describe('useStatusHistory', () => {
  it('loads the shown range first and the whole history once that is there - then shows the whole one', () => {
    world.answer = () => ({ history: null, loading: true, denied: false, loadedAt: null });
    render(BASE);
    expect(requests()).toEqual(['recent:diff']);
    expect(shown!.loading).toBe(true);

    world.answer = (asked) =>
      kindOf(asked) === 'recent'
        ? { history: history('range'), loading: false, denied: false, loadedAt: OPENED }
        : { history: null, loading: asked.spec !== null, denied: false, loadedAt: null };
    render(BASE);
    expect(requests()).toEqual(['recent:diff', 'period:diff']);
    expect(shown!.history).toEqual(history('range'));

    world.answer = (asked) => ({
      history: asked.spec === null ? null : history(kindOf(asked)),
      loading: false,
      denied: false,
      loadedAt: OPENED,
    });
    render(BASE);
    expect(shown!.history).toEqual(history('period'));
    // The range's frames are not needed any more.
    render(BASE);
    expect(requests()).toEqual(['period:diff']);
  });

  it('asks for the whole history in the picked heat profile too - only the plan uses it', () => {
    world.answer = (asked) => ({ history: history(asked.profile), loading: false, denied: false, loadedAt: OPENED });
    render({ ...BASE, heatProfile: 'wp' as Args['heatProfile'] });
    render({ ...BASE, heatProfile: 'wp' as Args['heatProfile'] });
    expect(requests()).toEqual(['period:diff', 'period:wp']);
    expect(shown!.history).toEqual(history('diff'));
    expect(shown!.profileLoading).toBe(false);
  });

  it('"Letzte Messung" asks for the latest frames alone', () => {
    render({ ...BASE, isLatest: true, heatProfile: 'wp' as Args['heatProfile'] });
    expect(requests()).toEqual(['latest:diff', 'latest:wp']);
  });

  it('asks nothing for smartex io - its panels load their own', () => {
    render({ ...BASE, isSmartexIo: true });
    expect(requests()).toEqual([]);
  });

  it('asks for no range when the range was refused', () => {
    world.answer = (asked) => ({ history: null, loading: false, denied: kindOf(asked) === 'recent', loadedAt: null });
    render(BASE);
    expect(requests()).toEqual(['recent:diff']);
    expect(shown!.denied).toBe(true);
  });

  it('shows a history kept from the last visit at once and asks only for the fresh one', () => {
    keepHistory(historyCacheKey({ user_id: 5 }, false, false, 7, 'diff', undefined), {
      history: { step: 900 },
      loadedAt: OPENED,
    } as never);
    world.answer = (asked) => ({ history: null, loading: asked.spec !== null, denied: false, loadedAt: null });
    render(BASE);
    expect(requests()).toEqual(['period:diff']);
  });
});
