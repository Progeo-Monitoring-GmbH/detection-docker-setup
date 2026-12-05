// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const state = vi.hoisted(() => ({
  allowed: true,
  navigate: vi.fn(),
  post: vi.fn(),
  capture: vi.fn(),
  enqueue: vi.fn(),
}));

vi.mock('../../../hooks/CoreAuthProvider.tsx', () => ({
  useAuth: () => ({ viewAsUser: false }),
}));
vi.mock('../../main/access', () => ({
  useAccess: () => ({ can: () => state.allowed }),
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

beforeEach(() => {
  state.allowed = true;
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

  it('is not there without the screen review', async () => {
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

    await act(async () => button()?.click());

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

    await act(async () => button()?.click());

    const [, , form] = state.post.mock.calls[0];
    expect(JSON.parse((form as FormData).get('meta') as string).modal).toBe(
      'topbar-logout-dialog',
    );
  });

  it('says so when the page cannot be rendered - nothing is sent', async () => {
    state.capture.mockRejectedValue(new Error('tainted canvas'));
    await render();

    await act(async () => button()?.click());

    expect(state.post).not.toHaveBeenCalled();
    expect(state.navigate).not.toHaveBeenCalled();
    expect(state.enqueue).toHaveBeenCalledWith(
      'topbar_report_bug_capture_failed',
      { variant: 'error' },
    );
    expect(button()?.disabled).toBe(false);
  });
});
