// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** The measure timeline loads only after the overview, then backwards in chunks. */

const api = vi.hoisted(() => ({ urls: [] as string[] }));
vi.mock('../axiosConfig', () => ({
  default: {
    perform_get: (_auth: unknown, url: string, ok: (response: unknown) => void) => {
      api.urls.push(url);
      const params = new URLSearchParams(url.split('?')[1]);
      const to = Number(params.get('to'));
      ok({
        data: {
          from: Number(params.get('from')),
          to,
          devices: [{ id: 1, label: '4700-01' }],
          // One measurement just before the chunk's end.
          series: { 1: [[to - 1000, 16]] },
        },
      });
      return Promise.resolve();
    },
  },
}));
vi.mock('../../hooks/CoreAuthProvider.tsx', () => ({ useAuth: () => ({ user: { is_staff: false } }) }));
vi.mock('notistack', () => ({ useSnackbar: () => ({ enqueueSnackbar: () => undefined }) }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('../components/ui/Snackbar.jsx', () => ({ showRequestError: () => undefined }));

const { default: useMeasureTimeline } = await import('./useMeasureTimeline');
const { DAY_MS } = await import('./measureTimelineModel');

let container: HTMLDivElement;
let root: Root;
let state: ReturnType<typeof useMeasureTimeline>;

const Probe = ({ locationId, enabled }: { locationId: number | null; enabled: boolean }) => {
  state = useMeasureTimeline(locationId, enabled);
  return null;
};

const render = async (locationId: number | null, enabled: boolean) => {
  await act(async () => root.render(<Probe locationId={locationId} enabled={enabled} />));
};

const spanOf = (url: string) => {
  const params = new URLSearchParams(url.split('?')[1]);
  return Math.round((Number(params.get('to')) - Number(params.get('from'))) / DAY_MS);
};

beforeEach(() => {
  api.urls.length = 0;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('useMeasureTimeline', () => {
  it('asks nothing until the overview is shown, then the last 7 days', async () => {
    await render(7, false);
    expect(api.urls).toEqual([]);

    await render(7, true);

    expect(api.urls).toHaveLength(1);
    expect(api.urls[0]).toContain('/v1/status/location_measure_timeline/?location=7&');
    expect(spanOf(api.urls[0])).toBe(7);
    expect(state.data?.measurements[1]).toHaveLength(1);
    expect(state.loading).toBe(false);
  });

  it('loads a longer range backwards in chunks and merges them', async () => {
    await render(7, true);

    await act(async () => state.showRange(90));

    // 7 days were loaded: 83 more in chunks of 30, 30 and 23 days.
    expect(api.urls.slice(1).map(spanOf)).toEqual([30, 30, 23]);
    expect(state.range).toBe(90);
    expect(state.data?.measurements[1]).toHaveLength(4);
    expect(Math.round((state.now - state.data!.from) / DAY_MS)).toBe(90);

    // A shorter range is loaded already.
    await act(async () => state.showRange(30));
    expect(api.urls).toHaveLength(4);
  });

  it('starts over for another location', async () => {
    await render(7, true);
    await render(8, false);

    expect(state.data).toBeNull();
    await render(8, true);
    expect(api.urls[1]).toContain('location=8&');
  });
});
