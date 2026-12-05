// @vitest-environment jsdom
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { formatDate } from './dateFormat';
import { pointRange } from './staff/measureEvents';

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

type Ok = (response: unknown) => void;
type Fail = (error: unknown) => void;

const api = vi.hoisted(() => ({
  post: vi.fn(),
  snackbar: vi.fn(),
  translation: {
    t: (key: string, options?: Record<string, unknown>) =>
      options ? `${key} ${JSON.stringify(options)}` : key,
    i18n: { language: 'de' },
  },
}));

vi.mock('../axiosConfig', () => ({
  default: {
    perform_post: (_auth: unknown, url: string, body: unknown, ok: Ok, fail: Fail) => {
      const data = api.post(url, body);
      return data && 'fail' in data ? fail(data.fail) : ok({ data });
    },
  },
}));
vi.mock('../../hooks/CoreAuthProvider', () => ({ useAuth: () => ({ user: { is_staff: true } }) }));
vi.mock('notistack', () => ({ useSnackbar: () => ({ enqueueSnackbar: api.snackbar }) }));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTranslation: () => api.translation,
}));
// The rating itself is the measure events page's (tested there): done or "next event".
vi.mock('./staff/RatePromptRating', () => ({
  default: ({ id, onDone, onSkip }: { id: number; onDone: () => void; onSkip: () => void }) => (
    <div data-testid="rating-of" data-id={id}>
      <button type="button" data-testid="rating-done" onClick={onDone} />
      <button type="button" data-testid="rating-next" onClick={onSkip} />
    </div>
  ),
}));

const { default: MarkPointEvent } = await import('./MarkPointEvent');

const HOUR = 3_600_000;
// The frame slider's moment - long ago, so the span is not cut at "now".
const TIME = new Date(2026, 10, 20, 8, 0).getTime();

let container: HTMLDivElement;
let root: Root;
let location = '';

const LocationProbe = () => {
  const current = useLocation();
  useEffect(() => {
    location = `${current.pathname}${current.search}`;
  });
  return null;
};

const render = async (props: Partial<Parameters<typeof MarkPointEvent>[0]> = {}) => {
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={['/analyse/3/']}>
        <MarkPointEvent
          projectId={4711}
          deviceId={12}
          deviceName="smartex dm 0042"
          time={TIME}
          pairIndices={[4, 2]}
          sensorNumbers={[5, null]}
          {...props}
        />
        <LocationProbe />
      </MemoryRouter>,
    );
  });
};

const byTestId = (id: string) => document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = (id: string) =>
  act(async () => {
    byTestId(id)!.click();
  });
const disabled = (id: string) => (byTestId(id) as HTMLButtonElement).disabled;

beforeEach(() => {
  api.post.mockReset();
  api.snackbar.mockReset();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('pointRange', () => {
  it('is the span around the moment', () => {
    expect(pointRange(TIME, 6, TIME + 24 * HOUR)).toEqual({ from: TIME - 3 * HOUR, to: TIME + 3 * HOUR });
  });

  it('does not reach beyond now - it reaches further back instead', () => {
    const now = TIME + HOUR;
    expect(pointRange(TIME, 6, now)).toEqual({ from: now - 6 * HOUR, to: now });
    // The newest frame (a moment just after "now" by the clocks): it ends there.
    expect(pointRange(TIME, 2, TIME - 1000)).toEqual({ from: TIME - 2 * HOUR, to: TIME });
  });
});

describe('MarkPointEvent', () => {
  it('asks like the rating prompt: device, moment, span and sensors in bold', async () => {
    await render();
    expect(byTestId('analyse-point-event-modal')).toBeNull();
    await click('analyse-point-event');

    const facts = byTestId('analyse-point-event-facts')!;
    const bold = [...facts.querySelectorAll('b')].map((b) => b.textContent);
    expect(bold[0]).toBe('smartex dm 0042');
    expect(bold[bold.length - 1]).toBe('5, me_mark_input {"input":3}');
    // 6 h around 08:00 by default.
    expect(byTestId('analyse-point-event-range')!.textContent).toBe(
      `${formatDate(TIME - 3 * HOUR)} – ${formatDate(TIME + 3 * HOUR)}`,
    );
    expect(byTestId('analyse-point-event-problem')).toBeNull();
    expect(byTestId('analyse-point-event-cancel')).not.toBeNull();

    await click('analyse-point-event-cancel');
    expect(byTestId('analyse-point-event-modal')).toBeNull();
  });

  it('"Create only" sends the span around the moment and the pairs - the toast links to the event', async () => {
    await render();
    await click('analyse-point-event');
    const select = byTestId('analyse-point-event-span') as HTMLSelectElement;
    await act(async () => {
      select.value = '2';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    api.post.mockReturnValue({ id: 31, event_id: 310, project_id: 4711, origin: 'manual' });

    await click('analyse-point-event-create');

    expect(api.post).toHaveBeenCalledWith('/v1/measure-events/manual/', {
      project_id: 4711,
      device_id: 12,
      from: '2026-11-20T07:00:00',
      to: '2026-11-20T09:00:00',
      pair_indices: [4, 2],
    });
    expect(byTestId('analyse-point-event-modal')).toBeNull();
    expect(api.snackbar).toHaveBeenCalledTimes(1);
    expect(api.snackbar.mock.calls[0][1]).toEqual({ variant: 'success' });
  });

  it('"Create and rate" opens the new event\'s rating in the modal, then thanks', async () => {
    await render();
    await click('analyse-point-event');
    api.post.mockReturnValue({ id: 31, event_id: 310, project_id: 4711, origin: 'manual' });

    await click('analyse-point-event-create-rate');

    expect(byTestId('rating-of')!.dataset.id).toBe('31');
    expect(byTestId('analyse-point-event-ask')).toBeNull();
    await click('rating-done');

    expect(byTestId('analyse-point-event-done')).not.toBeNull();
    expect(api.snackbar).not.toHaveBeenCalled();
    await click('analyse-point-event-open');
    expect(location).toBe('/staff/measure-events/?event=31&project=4711');
    expect(byTestId('analyse-point-event-modal')).toBeNull();
  });

  it('rating later keeps the event - the toast links to it', async () => {
    await render();
    await click('analyse-point-event');
    api.post.mockReturnValue({ id: 31, event_id: 310, project_id: 4711, origin: 'manual' });
    await click('analyse-point-event-create-rate');

    await click('analyse-point-event-later');

    expect(byTestId('analyse-point-event-modal')).toBeNull();
    expect(api.snackbar).toHaveBeenCalledTimes(1);
  });

  it('without selected sensors nothing can be created - it says where to select them', async () => {
    await render({ pairIndices: [], sensorNumbers: [] });
    await click('analyse-point-event');

    expect(byTestId('analyse-point-event-problem')!.textContent).toBe(
      'me_mark_no_sensors {"max":50} me_point_select_sensors',
    );
    expect(disabled('analyse-point-event-create')).toBe(true);
    expect(disabled('analyse-point-event-create-rate')).toBe(true);
  });

  it('a refused request shows the reason and keeps the question', async () => {
    await render();
    await click('analyse-point-event');
    api.post.mockReturnValue({ fail: { response: { data: { reason: 'no measurements in the region' } } } });

    await click('analyse-point-event-create-rate');

    expect(byTestId('analyse-point-event-ask')).not.toBeNull();
    expect(api.snackbar).toHaveBeenCalledTimes(1);
    expect(String(api.snackbar.mock.calls[0][0])).toContain('no measurements in the region');
  });
});
