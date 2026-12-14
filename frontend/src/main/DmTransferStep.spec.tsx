// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BandProposal } from './dmTransferBands';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const proposal = (
  id: number,
  point: [number, number],
  start: [number, number] | null,
  end: [number, number] | null,
): BandProposal => ({
  id,
  sensor_order: id,
  name: null,
  status: start ? 'found' : 'no_line',
  had_end: false,
  nx: start ? start[0] : null,
  ny: start ? start[1] : null,
  nx_end: end ? end[0] : null,
  ny_end: end ? end[1] : null,
  start,
  end,
  point,
  length: start ? 0.4 : null,
});

// On a 1000 x 500 plan: 1 from (100, 250) to (500, 250) px, 2 from (600, 250)
// to (900, 250), 3 a point without a band. The frame: nx/ny = the fractions.
const ANSWER = {
  lageplan_id: 3,
  proposals: [
    proposal(1, [0.1, 0.5], [0.1, 0.5], [0.5, 0.5]),
    proposal(2, [0.6, 0.5], [0.6, 0.5], [0.9, 0.5]),
    proposal(3, [0.95, 0.9], null, null),
  ],
  counts: { found: 2, no_line: 1 },
  frame: { x: [1, 0], y: [1, 0] },
};

const api = vi.hoisted(() => ({ posts: [] as Array<{ url: string; data: Record<string, unknown> }> }));
vi.mock('../axiosConfig', () => ({
  default: {
    perform_post: (_auth: unknown, url: string, data: Record<string, unknown>, ok: (response: unknown) => void) => {
      api.posts.push({ url, data });
      ok({ data: url.endsWith('apply/') ? { stored: (data.points as unknown[]).length } : ANSWER });
      return Promise.resolve();
    },
  },
}));
vi.mock('../../hooks/CoreAuthProvider', () => ({ useAuth: () => ({}) }));
vi.mock('notistack', () => ({ enqueueSnackbar: vi.fn() }));
// jsdom loads no images: the plan is there at once, 1000 x 500.
vi.mock('./planImage', () => ({
  usePlanImage: (url: string | null) => (url ? 'blob:plan' : null),
  useImageSize: (src: string | null) => (src ? { width: 1000, height: 500 } : null),
}));

const { default: DmTransferStep } = await import('./DmTransferStep');

let container: HTMLDivElement;
let root: Root;
const POINTER_CAPTURE = ['setPointerCapture', 'releasePointerCapture', 'hasPointerCapture'] as const;

beforeEach(() => {
  api.posts.length = 0;
  // DataTable asks for the colour scheme; jsdom has no matchMedia.
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  })) as typeof window.matchMedia;
  // Client pixels are plan pixels (jsdom has no layout).
  const identity = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0, inverse: () => identity };
  (SVGSVGElement.prototype as unknown as { getScreenCTM: () => unknown }).getScreenCTM = () => identity;
  // jsdom 31.2 has pointer capture and throws for the synthetic pointer (id 0)
  // of these MouseEvents, which never had a real pointerdown.
  // Own properties of SVGElement.prototype, so deleting them restores jsdom's.
  Object.assign(SVGElement.prototype, {
    setPointerCapture: () => undefined,
    releasePointerCapture: () => undefined,
    hasPointerCapture: () => false,
  });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  delete (SVGSVGElement.prototype as unknown as { getScreenCTM?: unknown }).getScreenCTM;
  for (const name of POINTER_CAPTURE) {
    delete (SVGElement.prototype as unknown as Record<string, unknown>)[name];
  }
});

const byTestId = (id: string) => container.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
const repeated = (id: string, key: string | number) =>
  container.querySelector(`[data-testid="${id}"][data-test-key="${key}"]`) as Element;
const line = (key: string) => repeated('dm-transfer-line', key);
const status = (id: number) =>
  repeated('dm-transfer-row', id).closest('[role="row"]')!.querySelector('.dm-transfer-status')!.textContent;
const dispatch = (element: Element, type: string, x: number, y: number) =>
  act(() => {
    element.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 }));
  });

const renderAndDetect = () => {
  act(() =>
    root.render(
      <DmTransferStep
        locationId={7078}
        plan={{ id: 3, url: '/media/plan.png' }}
        pointCount={3}
        pointsWithEnd={0}
        canEdit
        onStored={() => undefined}
      />,
    ),
  );
  act(() => byTestId('dm-transfer-detect')!.click());
};

describe('DmTransferStep - editing the bands', () => {
  it('drags the end of a selected band longer and stores it', () => {
    renderAndDetect();
    expect(byTestId('dm-transfer-store')!.textContent).toBe('Store 2 band(s)');

    dispatch(line('band-1'), 'click', 300, 250);
    expect(byTestId('dm-transfer-selection')!.textContent).toContain('Sensor 1');
    const end = repeated('dm-transfer-handle', 'end');
    dispatch(end, 'pointerdown', 500, 250);
    // Off the band: the end stays on it.
    dispatch(end, 'pointermove', 560, 270);
    dispatch(end, 'pointerup', 560, 270);

    expect(status(1)).toBe('Edited');
    act(() => byTestId('dm-transfer-store')!.click());
    const stored = api.posts[api.posts.length - 1].data.points as Array<Record<string, number>>;
    expect(stored[0]).toMatchObject({ id: 1, nx: 0.1, ny: 0.5 });
    expect(stored[0].nx_end).toBeCloseTo(0.56);
    expect(stored[0].ny_end).toBeCloseTo(0.5);
  });

  it('splits a band, gives the loose piece to a point without a band, and undoes it', () => {
    renderAndDetect();

    act(() => byTestId('dm-transfer-split')!.click());
    dispatch(line('band-2'), 'click', 750, 250);
    expect(status(2)).toBe('Edited');
    expect(byTestId('dm-transfer-selection')!.textContent).toContain('1 loose piece(s)');

    dispatch(line('line-1'), 'click', 800, 250);
    expect(byTestId('dm-transfer-selection')!.textContent).toContain('Loose piece');
    act(() => byTestId('dm-transfer-join')!.click());
    dispatch(repeated('dm-transfer-point', 3), 'click', 950, 450);

    expect(status(3)).toBe('Edited');
    expect(byTestId('dm-transfer-selection')!.textContent).not.toContain('loose piece');
    expect(byTestId('dm-transfer-store')!.textContent).toBe('Store 3 band(s)');

    act(() => byTestId('dm-transfer-undo')!.click());
    expect(status(3)).toBe('No line');
  });

  it('joins two bands - the other point has no band then', () => {
    renderAndDetect();

    dispatch(line('band-1'), 'click', 300, 250);
    act(() => byTestId('dm-transfer-join')!.click());
    dispatch(line('band-2'), 'click', 700, 250);

    expect(status(1)).toBe('Edited');
    expect(status(2)).toBe('Removed');
    expect(byTestId('dm-transfer-store')!.textContent).toBe('Store 1 band(s)');
  });

  it('draws the band of a point without one, from its ring', () => {
    renderAndDetect();

    dispatch(repeated('dm-transfer-point', 3), 'click', 950, 450);
    act(() => byTestId('dm-transfer-draw')!.click());
    dispatch(repeated('dm-transfer-point', 3), 'click', 950, 450);
    dispatch(byTestId('dm-transfer-plan')!, 'click', 950, 300);

    expect(status(3)).toBe('Edited');
  });

  it('zooms to the band of a row clicked', () => {
    renderAndDetect();
    const svg = byTestId('dm-transfer-plan')!;
    expect(svg.getAttribute('viewBox')).toBe('0 0 1000 500');

    act(() => (repeated('dm-transfer-row', 2) as HTMLElement).click());

    const [x, , w] = svg.getAttribute('viewBox')!.split(' ').map(Number);
    expect(w).toBeLessThan(1000);
    // Band 2 (600..900 px) is in the view.
    expect(x).toBeLessThanOrEqual(600);
    expect(x + w).toBeGreaterThanOrEqual(900);
    expect(byTestId('dm-transfer-selection')!.textContent).toContain('Sensor 2');
  });
});
