// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { couplingRows, electrodesOf, type CouplingAnswer } from './couplingRuns';
import { PORTAL_NAV_ITEMS, portalItemFits } from './portalNav';

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// DataTable follows the colour scheme; jsdom has no matchMedia.
window.matchMedia ??= (query: string) =>
  ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }) as MediaQueryList;
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const outlet = vi.hoisted(() => ({ value: { location: null as unknown, locationId: 7 } }));
const translation = vi.hoisted(() => ({
  t: (key: string, options?: Record<string, unknown>) => (options ? `${key} ${JSON.stringify(options)}` : key),
}));
const request = vi.hoisted(() => ({
  urls: [] as (string | null)[],
  answer: { data: null as unknown, loading: false, error: null as unknown },
}));

vi.mock('react-router', () => ({
  useOutletContext: () => outlet.value,
}));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTranslation: () => translation,
}));
vi.mock('../../hooks/CoreAuthProvider.tsx', () => ({
  useAuth: () => ({}),
}));
vi.mock('../hooks/useRequest', () => ({
  useRequest: (url: string | null) => {
    request.urls.push(url);
    return request.answer;
  },
}));

const { default: LocationAnkopplungTab } = await import('./LocationAnkopplungTab');

// Invented sections and values (µV).
const ANSWER: CouplingAnswer = {
  devices: [{ id: 3, name: 'MEA_11', points: ['11-1-1', '11-1-2', '11-2-1'] }],
  runs: [
    {
      id: 21,
      device: 3,
      measured: '2026-11-16T19:49:00',
      eigenpotenzial: [200, -400, 0],
      wirkpotenzial: [300, -100, 0],
      differenz: [0.0001, 0.0003, null],
      missing: [3],
      stempel: { signalu: 3.7 },
    },
    {
      id: 20,
      device: 3,
      measured: '2026-11-01T19:49:00',
      eigenpotenzial: [100, 100, 100],
      wirkpotenzial: [100, 100, 100],
      differenz: [0, 0, 0],
      missing: [],
      stempel: {},
    },
  ],
  limit: 200,
};

describe('the Ankopplung runs', () => {
  it('leave missing electrodes out and show mV', () => {
    const [run] = ANSWER.runs;
    expect(electrodesOf(run, ANSWER.devices[0])).toEqual([
      { order: 1, name: '11-1-1', ohne: 0.2, mit: 0.3, differenz: 0.1 },
      { order: 2, name: '11-1-2', ohne: -0.4, mit: -0.1, differenz: expect.closeTo(0.3) },
    ]);
  });

  it('sum a run up per row', () => {
    const [first, second] = couplingRows(ANSWER);
    expect(first).toMatchObject({ section: 'MEA_11', electrodes: 2, total: 3, maxDiff: expect.closeTo(0.3) });
    expect(first.meanOhne).toBeCloseTo(-0.1);
    expect(first.meanMit).toBeCloseTo(0.1);
    expect(second).toMatchObject({ electrodes: 3, total: 3, meanOhne: expect.closeTo(0.1), maxDiff: 0 });
    expect(couplingRows(null)).toEqual([]);
  });

  it('get a portal page only on geologger locations', () => {
    const item = PORTAL_NAV_ITEMS.find((candidate) => candidate.key === 'ankopplung')!;
    expect(item.segment).toBe('coupling');
    expect([portalItemFits(item, 2), portalItemFits(item, 1), portalItemFits(item, null)]).toEqual([
      true,
      false,
      false,
    ]);
    const status = PORTAL_NAV_ITEMS.find((candidate) => candidate.key === 'status')!;
    expect(portalItemFits(status, 1)).toBe(true);
  });
});

describe('LocationAnkopplungTab', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    request.urls = [];
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const render = () => act(() => root.render(<LocationAnkopplungTab />));

  it('lists the runs, newest first, and opens the electrodes of a clicked one', () => {
    request.answer = { data: ANSWER, loading: false, error: null };
    render();

    expect(request.urls[0]).toBe('/v1/location/7/coupling-runs/');
    const runs = [...container.querySelectorAll('[data-testid="ankopplung-run"]')];
    expect(runs.map((cell) => cell.getAttribute('data-test-key'))).toEqual(['21', '20']);
    expect(container.querySelector('[data-testid="ankopplung-electrodes"]')).toBeNull();

    act(() => (runs[0] as HTMLElement).click());

    expect(container.querySelector('[data-testid="ankopplung-electrodes"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="ankopplung-missing"]')?.textContent).toBe(
      'ankopplung_missing {"count":1,"names":"11-2-1"}',
    );
  });

  it('says when there is nothing yet', () => {
    request.answer = { data: { ...ANSWER, runs: [] }, loading: false, error: null };
    render();

    expect(container.querySelector('[data-testid="ankopplung-empty"]')).not.toBeNull();
  });
});
