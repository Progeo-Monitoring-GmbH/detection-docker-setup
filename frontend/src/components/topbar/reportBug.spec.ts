// @vitest-environment jsdom
import type { Options } from 'modern-screenshot';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('modern-screenshot', () => ({ domToBlob: vi.fn() }));

const {
  SKIP_ATTRIBUTE,
  capturePage,
  deviceOf,
  dialogName,
  openDialog,
  pageElements,
  renderFilter,
  reportMeta,
  reviewLink,
} = await import('./reportBug');
const { domToBlob } = await import('modern-screenshot');

/** jsdom lays nothing out: every element gets this box. */
const boxOf = (x: number, y: number, width: number, height: number) =>
  ({ x, y, width, height, top: y, left: x, right: x + width, bottom: y + height }) as DOMRect;

/** Boxes of single elements - the others: boxOf(10, 20, 100, 30). */
const boxes = new Map<Element, DOMRect>();
const placeAt = (element: Element, box: DOMRect) => boxes.set(element, box);

beforeEach(() => {
  boxes.clear();
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
    function (this: HTMLElement) {
      return boxes.get(this) ?? boxOf(10, 20, 100, 30);
    },
  );
  // jsdom: no layout - an element "is shown" when it has client rects.
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([
    boxOf(0, 0, 1, 1),
  ] as unknown as DOMRectList);
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
  })) as unknown as typeof window.matchMedia;
});

afterEach(() => {
  document.body.innerHTML = '';
  window.scrollY = 0;
  vi.restoreAllMocks();
});

describe('deviceOf', () => {
  it.each([
    [390, 844, false, 'mobile'],
    [640, 900, true, 'mobile'],
    [820, 1180, true, 'tablet'],
    [1180, 820, true, 'tabletwide'],
    [1180, 820, false, 'pc'],
    [1920, 1080, true, 'pc'],
  ] as const)('%i x %i (touch %s) is %s', (width, height, coarse, device) => {
    expect(deviceOf(width, height, coarse)).toBe(device);
  });
});

describe('pageElements', () => {
  it('lists test ids and named buttons in window pixels, without the skipped ones', () => {
    document.body.innerHTML = `
      <div data-testid="panel" data-test-key="3">Panel</div>
      <button aria-label="Speichern"></button>
      <button></button>
      <button data-testid="report-bug-button" ${SKIP_ATTRIBUTE}>Bug</button>`;
    // Scrolled: still the window's pixels - the screenshot is the window.
    window.scrollY = 500;

    expect(pageElements()).toEqual([
      { t: 'panel', k: '3', g: 'div', s: undefined, r: [10, 20, 100, 30] },
      { t: undefined, k: undefined, g: 'button', s: 'Speichern', r: [10, 20, 100, 30] },
    ]);
  });

  it('leaves out what is outside the window (a long list scrolled away)', () => {
    document.body.innerHTML =
      '<div data-testid="seen"></div><div data-testid="below"></div>';
    placeAt(
      document.querySelector('[data-testid="below"]') as HTMLElement,
      boxOf(10, window.innerHeight + 50, 100, 30),
    );

    expect(pageElements().map((element) => element.t)).toEqual(['seen']);
  });
});

describe('renderFilter', () => {
  const byId = (id: string) => document.getElementById(id) as HTMLElement;

  it('leaves out <noscript>, the skipped and the content of what is outside the window', () => {
    document.body.innerHTML = `
      <noscript>JS</noscript>
      <div id="far"><span id="inFar"></span></div>
      <div id="near"><span id="inNear"></span></div>
      <div id="pane"><span id="marker"></span></div>
      <button ${SKIP_ATTRIBUTE}><svg id="icon"></svg></button>`;
    placeAt(byId('far'), boxOf(0, window.innerHeight + 10, 300, 200));
    // A box without a size (Leaflet's panes) - its content may be anywhere.
    placeAt(byId('pane'), boxOf(-5000, -5000, 0, 0));
    const rendered = renderFilter();

    expect(rendered(document.querySelector('noscript') as Node)).toBe(false);
    expect(rendered(byId('far'))).toBe(true);
    expect(rendered(byId('inFar'))).toBe(false);
    expect(rendered(byId('inNear'))).toBe(true);
    expect(rendered(byId('marker'))).toBe(true);
    expect(rendered(document.getElementById('icon') as unknown as Node)).toBe(
      false,
    );
  });

  it('keeps a dialog (and what is fixed) inside a parent scrolled out of the window', () => {
    // The logout dialog sits in the top bar - scrolled away, it still shows.
    document.body.innerHTML = `
      <div id="topbar">
        <span id="pill"></span>
        <div id="backdrop" class="progeo-dialog-backdrop"><div role="dialog" id="dialog"></div></div>
        <div id="toast" style="position: fixed"></div>
      </div>`;
    placeAt(byId('topbar'), boxOf(0, -200, 1440, 80));
    const rendered = renderFilter();

    expect(rendered(byId('pill'))).toBe(false);
    expect(rendered(byId('backdrop'))).toBe(true);
    expect(rendered(byId('dialog'))).toBe(true);
    expect(rendered(byId('toast'))).toBe(true);
  });
});

describe('the open dialog', () => {
  it('is the topmost modal or own dialog, named by its test id', () => {
    document.body.innerHTML = `
      <div class="modal show" data-testid="staffUserEditDialog"></div>
      <div role="dialog" aria-modal="true" data-testid="topbar-logout-dialog"></div>`;

    const dialog = openDialog();

    expect(dialog?.getAttribute('data-testid')).toBe('topbar-logout-dialog');
    expect(dialogName(document.querySelector('.modal') as HTMLElement)).toBe(
      'staff-user-edit-dialog',
    );
  });

  it('takes the content test id of a Bootstrap modal without its own', () => {
    document.body.innerHTML = `
      <div class="modal show"><div class="modal-dialog"><div class="modal-content" data-testid="device-edit"></div></div></div>`;

    expect(dialogName(openDialog() as HTMLElement)).toBe('device-edit');
  });

  it('is none without a dialog', () => {
    document.body.innerHTML = '<div class="modal"></div>';

    expect(openDialog()).toBeNull();
  });
});

describe('reportMeta', () => {
  it('describes the page and its elements', () => {
    window.history.replaceState(null, '', '/location/12/analyse/?tab=heatmap');
    document.body.innerHTML = '<div data-testid="panel"></div>';

    const meta = reportMeta('en-US', true);

    expect(meta).toMatchObject({
      url: '/location/12/analyse/?tab=heatmap',
      language: 'en',
      view_as_user: true,
      modal: null,
      viewport: [window.innerWidth, window.innerHeight],
    });
    expect(meta.elements.map((element) => element.t)).toEqual(['panel']);
  });

  it('with a dialog open: its name and only its elements', () => {
    document.body.innerHTML = `
      <div data-testid="page-panel"></div>
      <div role="dialog" aria-modal="true"><button data-testid="dialog-ok">OK</button></div>`;

    const meta = reportMeta('de', false);

    expect(meta.modal).toBe('dialog');
    expect(meta.elements.map((element) => element.t)).toEqual(['dialog-ok']);
  });
});

describe('capturePage', () => {
  it('renders the window from <html>, moved up by the scroll, filtered', async () => {
    const png = new Blob(['png'], { type: 'image/png' });
    vi.mocked(domToBlob).mockResolvedValue(png);
    window.scrollY = 200;

    expect(await capturePage()).toBe(png);

    const [root, options] = vi.mocked(domToBlob).mock.calls[0] as unknown as [
      Node,
      Options,
    ];
    expect(root).toBe(document.documentElement);
    expect(options).toMatchObject({
      width: window.innerWidth,
      height: window.innerHeight,
      scale: 1,
      style: { marginTop: '-200px', marginLeft: '0px' },
      filter: expect.any(Function),
    });
  });
});

it('links the review page with the screenshot open', () => {
  expect(reviewLink('bugs-2026-12-05', 'pc-staff-de-bug-101500-start.png')).toBe(
    '/review/screens/?run=bugs-2026-12-05&image=pc-staff-de-bug-101500-start.png',
  );
});
