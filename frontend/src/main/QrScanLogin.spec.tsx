// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
  // The codes the camera reads, one per frame (null: none in the picture).
  frames: [] as (string | null)[],
  getUserMedia: vi.fn(),
  stopTrack: vi.fn(),
}));

vi.mock('../components/auth/qrScan', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createQrDecoder: () => Promise.resolve(() => Promise.resolve(mocks.frames.shift() ?? null)),
}));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'de' } }),
}));
vi.mock('../components/auth/AuthPage', () => ({
  default: ({ children, testId }: { children: React.ReactNode; testId: string }) => (
    <div data-testid={testId}>{children}</div>
  ),
  AuthLinks: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

const { default: QrScanLogin } = await import('./QrScanLogin');

let container: HTMLDivElement;
let root: Root;

const Where = () => {
  const location = useLocation();
  return <div data-testid="where">{`${location.pathname}${location.search}${location.hash}`}</div>;
};

const render = async (entry = '/login/scan') => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route path="/login/scan" element={<QrScanLogin />} />
          <Route path="*" element={<Where />} />
        </Routes>
      </MemoryRouter>,
    ),
  );
};

const byTestId = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const nextFrame = () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(250);
  });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  mocks.frames = [];
  mocks.stopTrack.mockReset();
  mocks.getUserMedia.mockReset().mockResolvedValue({ getTracks: () => [{ stop: mocks.stopTrack }] });
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: mocks.getUserMedia },
  });
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('QrScanLogin', () => {
  it('reads frames of the rear camera until a login code turns up, then redeems it there', async () => {
    mocks.frames = [null, 'https://portal.progeo.com/somewhere', 'https://portal.progeo.com/login/qr/#tok_9'];
    await render();

    expect(mocks.getUserMedia).toHaveBeenCalledWith({
      video: { facingMode: { ideal: 'environment' } },
      audio: false,
    });
    expect(byTestId('qr-scan-camera')).not.toBeNull();
    expect(byTestId('qr-scan-starting')).toBeNull();

    await nextFrame();
    expect(byTestId('qr-scan-foreign')).not.toBeNull();

    await nextFrame();
    expect(byTestId('where')?.textContent).toBe('/login/qr/#tok_9');
    expect(mocks.stopTrack).toHaveBeenCalled();
  });

  it('hands the page the login was asked for on', async () => {
    const query = `?forward=${encodeURIComponent('/auth/oidc/authorize/?client_id=progeo-matrix&state=s1')}`;
    mocks.frames = [null, 'https://portal.progeo.com/login/qr/?forward=/elsewhere#tok_9'];
    await render(`/login/scan${query}`);
    expect(byTestId('auth-back-to-login')?.getAttribute('href')).toBe(`/login${query}`);

    await nextFrame();
    expect(byTestId('where')?.textContent).toBe(`/login/qr/${query}#tok_9`);
  });

  it('says so when the camera is not allowed', async () => {
    mocks.getUserMedia.mockRejectedValue(Object.assign(new Error('denied'), { name: 'NotAllowedError' }));
    await render();

    expect(byTestId('qr-scan-denied')).not.toBeNull();
    expect(byTestId('qr-scan-camera')).toBeNull();
  });

  it('says so when there is no camera', async () => {
    mocks.getUserMedia.mockRejectedValue(Object.assign(new Error('none'), { name: 'NotFoundError' }));
    await render();

    expect(byTestId('qr-scan-unavailable')).not.toBeNull();
  });

  it('stops the camera when the page is left', async () => {
    await render();
    act(() => root.unmount());
    root = createRoot(container);

    expect(mocks.stopTrack).toHaveBeenCalled();
  });
});
