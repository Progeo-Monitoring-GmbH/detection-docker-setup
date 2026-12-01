// @vitest-environment jsdom
import { act, isValidElement, useEffect, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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
    perform_post: (
      _auth: unknown,
      url: string,
      body: unknown,
      ok: Ok,
      fail: Fail,
    ) => {
      const data = api.post(url, body);
      return data && 'fail' in data ? fail(data.fail) : ok({ data });
    },
  },
}));
const auth = vi.hoisted(() => ({ user: { is_staff: true } }));
vi.mock('../../hooks/CoreAuthProvider', () => ({ useAuth: () => auth }));
vi.mock('notistack', () => ({
  useSnackbar: () => ({ enqueueSnackbar: api.snackbar }),
}));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTranslation: () => api.translation,
}));

const { default: MarkMeasureEventButton } =
  await import('./MarkMeasureEventButton');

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

// The span picked with S + drag on the time plots (as the compare chart reports it): 4 h.
const FROM = new Date(2026, 10, 20, 6, 0).getTime();
const TO = new Date(2026, 10, 20, 10, 0).getTime();

const render = async (
  props: Partial<Parameters<typeof MarkMeasureEventButton>[0]> = {},
) => {
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={['/analyse/3/']}>
        <MarkMeasureEventButton
          projectId={4711}
          deviceId={12}
          deviceName="smartex dm 0042"
          range={{ from: FROM, to: TO }}
          pairIndices={[4, 2, 6]}
          sensorNumbers={[5, 3, null]}
          {...props}
        />
        <LocationProbe />
      </MemoryRouter>,
    );
  });
};

const byTestId = (id: string) =>
  document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = (id: string) =>
  act(async () => {
    byTestId(id)!.click();
  });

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

describe('MarkMeasureEventButton', () => {
  it('nothing without a picked span or without selected sensors', async () => {
    await render({ range: null });
    expect(byTestId('analyse-mark-event')).toBeNull();
    await render({ pairIndices: [], sensorNumbers: [] });
    expect(byTestId('analyse-mark-event')).toBeNull();
  });

  it('the dialog shows device, from, to and the sensors in bold; confirm sends the pairs', async () => {
    await render();
    expect(byTestId('analyse-mark-event-dialog')).toBeNull();
    await click('analyse-mark-event');

    const facts = byTestId('analyse-mark-event-facts')!;
    const bold = [...facts.querySelectorAll('b')].map((b) => b.textContent);
    expect(bold[0]).toBe('smartex dm 0042');
    // Today's numbers, an input without a plan point by its input number.
    expect(bold[bold.length - 1]).toBe('5, 3, me_mark_input {"input":7}');
    expect(bold).toHaveLength(4);
    expect(facts.textContent).toContain('me_mark_numbers_hint');
    expect(byTestId('analyse-mark-event-problem')).toBeNull();

    api.post.mockReturnValue({
      id: 31,
      event_id: 310,
      project_id: 4711,
      origin: 'manual',
    });
    await click('analyse-mark-event-dialog-confirm');
    expect(api.post).toHaveBeenCalledWith('/v1/measure-events/manual/', {
      project_id: 4711,
      device_id: 12,
      from: '2026-11-20T06:00:00',
      to: '2026-11-20T10:00:00',
      // The pairs: the server numbers them as at "from" (sensor mapping).
      pair_indices: [4, 2, 6],
    });
    expect(byTestId('analyse-mark-event-dialog')).toBeNull();

    // The toast links to the event (and its project) on the measure events page.
    const [message, options] = api.snackbar.mock.calls[0] as [
      ReactNode,
      object,
    ];
    expect(options).toEqual({ variant: 'success' });
    expect(isValidElement(message)).toBe(true);
    const toast = document.createElement('div');
    document.body.appendChild(toast);
    const toastRoot = createRoot(toast);
    // Rendered inside the same router as the button, like the app's toasts navigate it.
    await act(async () => {
      toastRoot.render(message);
    });
    const link = toast.querySelector<HTMLAnchorElement>(
      '[data-testid="analyse-mark-event-link"]',
    )!;
    expect(link.getAttribute('href')).toBe(
      '/staff/measure-events/?event=31&project=4711',
    );
    await act(async () => link.click());
    expect(location).toBe('/staff/measure-events/?event=31&project=4711');
    act(() => toastRoot.unmount());
    toast.remove();
  });

  it('a span under 1 hour or over 50 sensors cannot be created', async () => {
    await render({ range: { from: FROM, to: FROM + 30 * 60_000 } });
    await click('analyse-mark-event');
    expect(byTestId('analyse-mark-event-problem')!.textContent).toBe(
      'me_mark_too_short {"max":50}',
    );
    expect(
      (byTestId('analyse-mark-event-dialog-confirm') as HTMLButtonElement)
        .disabled,
    ).toBe(true);

    await render({
      pairIndices: Array.from({ length: 51 }, (_, i) => i),
      sensorNumbers: Array.from({ length: 51 }, (_, i) => i + 1),
    });
    expect(byTestId('analyse-mark-event-problem')!.textContent).toBe(
      'me_mark_too_many {"max":50}',
    );
  });

  it('a refused request shows the reason and keeps the dialog', async () => {
    await render();
    await click('analyse-mark-event');
    api.post.mockReturnValue({
      fail: {
        response: { data: { reason: 'No such device in this project' } },
      },
    });
    await click('analyse-mark-event-dialog-confirm');

    expect(api.snackbar).toHaveBeenCalledWith(
      'me_mark_failed {"reason":"No such device in this project"}',
      { variant: 'error' },
    );
    expect(byTestId('analyse-mark-event-dialog')).not.toBeNull();
  });
});
