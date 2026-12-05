// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const state = vi.hoisted(() => ({
  allowed: true,
  bugReport: false,
  navigate: vi.fn(),
  post: vi.fn(),
  capture: vi.fn(),
  enqueue: vi.fn(),
}));

vi.mock('../../../hooks/CoreAuthProvider.tsx', () => ({
  useAuth: () => ({ viewAsUser: false }),
}));
vi.mock('../../main/access', () => ({
  useAccess: () => ({
    can: () => state.allowed,
    hasPermission: (code: string) =>
      code === 'module_bugreport_enabled' && state.bugReport,
  }),
  routeRule: (route: string) => route,
}));
vi.mock('../../axiosConfig', () => ({ default: { perform_post: state.post } }));
vi.mock('react-router', () => ({ useNavigate: () => state.navigate }));
vi.mock('notistack', () => ({
  useSnackbar: () => ({ enqueueSnackbar: state.enqueue }),
}));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'de' } }),
}));
vi.mock('./reportBug', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  capturePage: state.capture,
}));

const { default: ReportBugButton } = await import('./ReportBugButton');

let container: HTMLDivElement;
let root: Root;

const render = async () => {
  await act(async () => root.render(<ReportBugButton />));
};

const button = () =>
  document.body.querySelector<HTMLButtonElement>(
    '[data-testid="report-bug-button"]',
  );

const intro = () => document.body.querySelector('[data-testid="report-bug-intro"]');

/** Unlocks the button (the intro) and reports with its second click. */
const reportClicks = async () => {
  await act(async () => button()?.click());
  await act(async () => button()?.click());
};

beforeEach(() => {
  state.allowed = true;
  state.bugReport = false;
  URL.createObjectURL = vi.fn(() => 'blob:screen');
  URL.revokeObjectURL = vi.fn();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
  })) as unknown as typeof window.matchMedia;
});

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
  vi.clearAllMocks();
});

describe('ReportBugButton', () => {
  it('floats in the body, outside the top bar, and is left out of the screenshot', async () => {
    await render();

    expect(button()?.parentElement).toBe(document.body);
    expect(button()?.hasAttribute('data-screenshot-skip')).toBe(true);
  });

  it('is not there without the screen review or the bug report permission', async () => {
    state.allowed = false;
    await render();

    expect(button()).toBeNull();
  });

  it('uploads the screenshot and opens it on the review page', async () => {
    state.capture.mockResolvedValue(new Blob(['png'], { type: 'image/png' }));
    state.post.mockImplementation((_auth, _url, _form, ok) =>
      ok({ data: { run: 'bugs-2026-12-05', image: 'pc-staff-de-bug-101500-start.png' } }),
    );
    await render();

    await reportClicks();

    expect(state.capture).toHaveBeenCalledOnce();
    const [, url, form] = state.post.mock.calls[0];
    expect(url).toBe('/v1/screen-review/report/');
    expect((form as FormData).get('image')).toBeInstanceOf(Blob);
    expect(JSON.parse((form as FormData).get('meta') as string)).toMatchObject({
      language: 'de',
      view_as_user: false,
      modal: null,
    });
    expect(state.navigate).toHaveBeenCalledWith(
      '/review/screens/?run=bugs-2026-12-05&image=pc-staff-de-bug-101500-start.png',
    );
    expect(button()?.disabled).toBe(false);
  });

  it('names the open dialog', async () => {
    state.capture.mockResolvedValue(new Blob(['png']));
    document.body.insertAdjacentHTML(
      'beforeend',
      '<div role="dialog" aria-modal="true" data-testid="topbar-logout-dialog"></div>',
    );
    vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([
      {},
    ] as unknown as DOMRectList);
    await render();

    await reportClicks();

    const [, , form] = state.post.mock.calls[0];
    expect(JSON.parse((form as FormData).get('meta') as string).modal).toBe(
      'topbar-logout-dialog',
    );
  });

  it('is locked: the first click only explains, the next one - on the button above the intro - reports', async () => {
    state.capture.mockResolvedValue(new Blob(['png']));
    state.post.mockImplementation((_auth, _url, _form, ok) =>
      ok({ data: { run: 'bugs-2026-12-05', image: 'pc-staff-de-bug-101500-start.png' } }),
    );
    await render();

    await act(async () => button()?.click());
    expect(intro()).not.toBeNull();
    expect(intro()?.hasAttribute('data-screenshot-skip')).toBe(true);
    expect(state.capture).not.toHaveBeenCalled();

    await act(async () => button()?.click());
    expect(state.capture).toHaveBeenCalledOnce();
    // The intro is gone - not in the screenshot, not named as its dialog.
    expect(intro()).toBeNull();
    const [, , form] = state.post.mock.calls[0];
    expect(JSON.parse((form as FormData).get('meta') as string).modal).toBeNull();
  });

  it('reports from the intro, too - and locks again afterwards', async () => {
    state.capture.mockResolvedValue(new Blob(['png']));
    state.post.mockImplementation((_auth, _url, _form, ok) =>
      ok({ data: { run: 'bugs-2026-12-05', image: 'pc-staff-de-bug-101500-start.png' } }),
    );
    await render();

    await act(async () => button()?.click());
    await act(async () =>
      document.body.querySelector<HTMLButtonElement>('[data-testid="report-bug-intro-report"]')?.click(),
    );
    expect(state.capture).toHaveBeenCalledOnce();
    expect(intro()).toBeNull();

    await act(async () => button()?.click());
    expect(intro()).not.toBeNull();
    expect(state.capture).toHaveBeenCalledOnce();
  });

  it('takes nothing when the intro is cancelled', async () => {
    await render();

    await act(async () => button()?.click());
    await act(async () =>
      document.body.querySelector<HTMLButtonElement>('[data-testid="report-bug-intro-cancel"]')?.click(),
    );

    expect(intro()).toBeNull();
    expect(state.capture).not.toHaveBeenCalled();
    // Locked again: the next click explains first.
    await act(async () => button()?.click());
    expect(intro()).not.toBeNull();
    expect(state.capture).not.toHaveBeenCalled();
  });

  it('says so when the page cannot be rendered - nothing is sent', async () => {
    state.capture.mockRejectedValue(new Error('tainted canvas'));
    await render();

    await reportClicks();

    expect(state.post).not.toHaveBeenCalled();
    expect(state.navigate).not.toHaveBeenCalled();
    expect(state.enqueue).toHaveBeenCalledWith(
      'topbar_report_bug_capture_failed',
      { variant: 'error' },
    );
    expect(button()?.disabled).toBe(false);
  });
});

const byTestId = <T extends HTMLElement>(id: string) =>
  document.body.querySelector<T>(`[data-testid="${id}"]`);

/** Types into a controlled field (React listens to the native setter). */
const typeInto = (field: HTMLTextAreaElement, text: string) => {
  const setter = Object.getOwnPropertyDescriptor(
    HTMLTextAreaElement.prototype,
    'value',
  )!.set!;
  setter.call(field, text);
  field.dispatchEvent(new Event('input', { bubbles: true }));
};

describe('ReportBugButton without the screen review (module_bugreport_enabled)', () => {
  beforeEach(() => {
    state.allowed = false;
    state.bugReport = true;
    state.capture.mockResolvedValue(new Blob(['png'], { type: 'image/png' }));
  });

  const openDialog = async () => {
    await render();
    await reportClicks();
  };

  it('asks what is wrong before anything is sent', async () => {
    await openDialog();

    expect(byTestId('report-bug-dialog')).not.toBeNull();
    expect(byTestId<HTMLImageElement>('report-bug-preview')?.src).toBe('blob:screen');
    expect(byTestId<HTMLButtonElement>('report-bug-send')?.disabled).toBe(true);
    expect(state.post).not.toHaveBeenCalled();
    // One report at a time.
    expect(button()?.disabled).toBe(true);
  });

  it('sends the screenshot with the comment and thanks in a dialog - no review page', async () => {
    state.post.mockImplementation((_auth, _url, _form, ok) =>
      ok({ data: { run: 'bugs-2026-12-05', image: 'pc-user-de-bug-101500-start.png', note: 7 } }),
    );
    await openDialog();

    await act(async () =>
      typeInto(byTestId<HTMLTextAreaElement>('report-bug-comment')!, '  Legende verdeckt die Skala '),
    );
    await act(async () => byTestId<HTMLButtonElement>('report-bug-send')?.click());

    const [, url, form] = state.post.mock.calls[0];
    expect(url).toBe('/v1/screen-review/report/');
    expect((form as FormData).get('comment')).toBe('Legende verdeckt die Skala');
    expect((form as FormData).get('image')).toBeInstanceOf(Blob);
    expect(state.navigate).not.toHaveBeenCalled();
    expect(byTestId('report-bug-dialog')).toBeNull();
    expect(button()?.disabled).toBe(false);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:screen');
    // Thanks: sent and being looked into - until closed.
    expect(byTestId('report-bug-thanks')?.textContent).toContain('topbar_report_bug_thanks');
    await act(async () => byTestId<HTMLButtonElement>('report-bug-thanks-close')?.click());
    expect(byTestId('report-bug-thanks')).toBeNull();
  });

  it('shows no thanks when sending fails', async () => {
    state.post.mockImplementation((_auth, _url, _form, _ok, failed) =>
      failed(new Error('offline')),
    );
    await openDialog();

    await act(async () =>
      typeInto(byTestId<HTMLTextAreaElement>('report-bug-comment')!, 'Karte leer'),
    );
    await act(async () => byTestId<HTMLButtonElement>('report-bug-send')?.click());

    expect(byTestId('report-bug-thanks')).toBeNull();
  });

  it('keeps the comment when sending fails', async () => {
    state.post.mockImplementation((_auth, _url, _form, _ok, failed) =>
      failed(new Error('offline')),
    );
    await openDialog();

    await act(async () =>
      typeInto(byTestId<HTMLTextAreaElement>('report-bug-comment')!, 'Karte leer'),
    );
    await act(async () => byTestId<HTMLButtonElement>('report-bug-send')?.click());

    expect(byTestId<HTMLTextAreaElement>('report-bug-comment')?.value).toBe('Karte leer');
    expect(byTestId<HTMLButtonElement>('report-bug-send')?.disabled).toBe(false);
  });

  it('sends nothing on "Cancel"', async () => {
    await openDialog();

    await act(async () => byTestId<HTMLButtonElement>('report-bug-cancel')?.click());

    expect(state.post).not.toHaveBeenCalled();
    expect(button()?.disabled).toBe(false);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:screen');
  });
});
