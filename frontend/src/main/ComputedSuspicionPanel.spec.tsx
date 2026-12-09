// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComputedSuspicionPoint } from './computedSuspicion';

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const translation = vi.hoisted(() => ({
  t: (key: string, values?: Record<string, unknown>) =>
    values?.count != null ? `${key}:${values.count}` : key,
  i18n: { language: 'de' },
}));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTranslation: () => translation,
}));
// The dialog's bold message (tested in BoldTrans.spec) as the mocked t's text.
vi.mock('../components/ui/kit/BoldTrans', () => ({
  default: ({ i18nKey, values }: { i18nKey: string; values?: Record<string, unknown> }) =>
    translation.t(i18nKey, values),
}));

const { default: ComputedSuspicionPanel } =
  await import('./ComputedSuspicionPanel');

const point = (
  id: string,
  overrides: Partial<ComputedSuspicionPoint> = {},
): ComputedSuspicionPoint => ({
  id,
  x: 0.2,
  y: 0.3,
  lageplan: 5,
  strength: 1,
  sensor_ids: [3, 4, 5],
  state: 'neu',
  active: true,
  severity: 'alarm',
  max_value: 250,
  max_exceedance: 2.5,
  first_seen: null,
  last_seen: null,
  readings: 3,
  alarm_ids: [10, 20],
  pending_ack_alarm_ids: [10],
  x_m: null,
  y_m: null,
  alarms: [],
  ...overrides,
});

/** `count` readings of the sensors 3 and 4, newest first. */
const history = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    id: `${index % 2 ? 4 : 3}:${index}`,
    sensor_id: index % 2 ? 4 : 3,
    triggered_at: new Date(Date.UTC(2026, 10, 20, 12) - index * 60_000).toISOString(),
    value: 200 + index,
    state: 'neu' as const,
  }));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  // DataTable asks for the colour scheme; jsdom has no matchMedia.
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as typeof window.matchMedia;
  // Its pagination watches its size.
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const renderPanel = (
  props: Partial<Parameters<typeof ComputedSuspicionPanel>[0]> = {},
) => {
  const onAcknowledge = vi.fn();
  act(() => {
    root.render(
      <ComputedSuspicionPanel
        points={[
          point('computed-3'),
          point('computed-9', { state: 'geloest', pending_ack_alarm_ids: [] }),
        ]}
        loading={false}
        denied={false}
        sensorLabel={(id) => `Sensor ${id}`}
        acknowledging={new Set()}
        onAcknowledge={onAcknowledge}
        readOnly={false}
        {...props}
      />,
    );
  });
  return onAcknowledge;
};

const byTestId = (id: string, key?: string) =>
  container.querySelector<HTMLElement>(
    `[data-testid="${id}"]${key ? `[data-test-key="${key}"]` : ''}`,
  );

describe('ComputedSuspicionPanel', () => {
  it('letters the points like their rings on the plan, with their peak', () => {
    renderPanel();

    const rows = container.querySelectorAll(
      '[data-testid="computed-suspicion-row"]',
    );
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain('A');
    expect(rows[0].textContent).toContain('suspicion_computed_point:3');
    // Customers see the peak's ratio to its threshold (max_exceedance).
    expect(byTestId('computed-suspicion-peak', 'computed-3')?.textContent).toBe('2.50x');
    expect(
      rows[1].querySelector('.computed-suspicion-letter--geloest')?.textContent,
    ).toBe('B');
  });

  it('names a point of mx-va / mx-al by its segment instead of "area around n sensors"', () => {
    const field = {
      id: 'f4',
      name: 'mx 04',
      lageplan: 5,
      points: [[0, 0], [1, 0], [1, 1]] as Array<[number, number]>,
      sensor_ids: [3, 4],
    };
    renderPanel({ points: [point('computed-3', { segments: [field] })] });

    const row = container.querySelector('[data-testid="computed-suspicion-row"]');
    expect(row?.textContent).toContain('suspicion_segment_label:1');
    expect(row?.textContent).not.toContain('suspicion_computed_point');
  });

  it('opens a point in place of the list - with its sensors - and goes back to it', () => {
    renderPanel();

    act(() => byTestId('computed-suspicion-toggle', 'computed-3')!.click());
    const details = byTestId('computed-suspicion-details', 'computed-3');
    expect(details?.textContent).toContain('Sensor 3, Sensor 4, Sensor 5');
    expect(byTestId('computed-suspicion-list')).toBeNull();

    act(() => byTestId('computed-suspicion-back')!.click());
    expect(byTestId('computed-suspicion-details', 'computed-3')).toBeNull();
    expect(byTestId('computed-suspicion-list')).not.toBeNull();
  });

  it('shows the plan of a picked point - none for an unplaced one or when closing', () => {
    const onPlanSelect = vi.fn();
    renderPanel({
      onPlanSelect,
      points: [
        point('computed-3', { lageplan: 7 }),
        point('computed-9', { lageplan: null, x: null, y: null }),
      ],
    });

    act(() => byTestId('computed-suspicion-toggle', 'computed-3')!.click());
    expect(onPlanSelect).toHaveBeenCalledExactlyOnceWith(7);

    act(() => byTestId('computed-suspicion-back')!.click());
    act(() => byTestId('computed-suspicion-toggle', 'computed-9')!.click());
    expect(onPlanSelect).toHaveBeenCalledTimes(1);
  });

  it('shows how the points are computed behind the info button', () => {
    renderPanel();
    expect(byTestId('computed-suspicion-hint')).toBeNull();

    act(() => byTestId('computed-suspicion-hint-toggle')!.click());
    expect(byTestId('computed-suspicion-hint')?.textContent).toBe(
      'suspicion_computed_hint',
    );
  });

  it('shows the header actions (the staff switch) in the panel header', () => {
    renderPanel({ headerActions: <span data-testid="switch">switch</span> });

    expect(
      container.querySelector('.progeo-panel-head [data-testid="switch"]'),
    ).not.toBeNull();
  });

  it('says so when there is nothing or no access', () => {
    renderPanel({ points: [] });
    expect(byTestId('computed-suspicion-empty')).not.toBeNull();

    renderPanel({ denied: true });
    expect(byTestId('computed-suspicion-denied')).not.toBeNull();
  });
});

describe('ComputedSuspicionPanel acknowledging', () => {
  it('acknowledges a point from its details - after the confirmation, which counts its alarms', () => {
    const onAcknowledge = renderPanel();

    act(() => byTestId('computed-suspicion-toggle', 'computed-3')?.click());
    act(() =>
      byTestId('computed-suspicion-acknowledge', 'computed-3')?.click(),
    );
    const dialog = byTestId('computed-suspicion-acknowledge-dialog');
    expect(dialog?.textContent).toContain('acknowledge_alarms_point_message:1');
    expect(onAcknowledge).not.toHaveBeenCalled();

    act(() => byTestId('computed-suspicion-acknowledge-dialog-confirm')?.click());
    expect(onAcknowledge).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'computed-3' }),
    );
    expect(byTestId('computed-suspicion-acknowledge-dialog')).toBeNull();
  });

  it('acknowledges nothing when the confirmation is cancelled', () => {
    const onAcknowledge = renderPanel();

    act(() => byTestId('computed-suspicion-toggle', 'computed-3')?.click());
    act(() =>
      byTestId('computed-suspicion-acknowledge', 'computed-3')?.click(),
    );
    act(() => byTestId('computed-suspicion-acknowledge-dialog-cancel')?.click());

    expect(onAcknowledge).not.toHaveBeenCalled();
    expect(byTestId('computed-suspicion-acknowledge-dialog')).toBeNull();
  });

  it('offers nothing to acknowledge without pending alarms, and nothing in the demo', () => {
    renderPanel({ readOnly: true });

    act(() => byTestId('computed-suspicion-toggle', 'computed-9')?.click());
    const button = byTestId(
      'computed-suspicion-acknowledge',
      'computed-9',
    ) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.hidden).toBe(true);
  });
});

describe('ComputedSuspicionPanel details', () => {
  it('pages the alarm history of a point, 10 rows at a time, with the sensor of each', () => {
    renderPanel({ points: [point('computed-3', { alarms: history(30) })] });

    act(() => byTestId('computed-suspicion-toggle', 'computed-3')?.click());

    const rows = container.querySelectorAll(
      '[data-testid="computed-suspicion-history-row"]',
    );
    expect(rows).toHaveLength(10);
    const table = byTestId('computed-suspicion-history-computed-3');
    expect(table?.textContent).toContain('status_col_sensor');
    expect(table?.textContent).toContain('Sensor 4');
  });

  it('names a single-sensor point by its sensor and marks it unplaced without a position', () => {
    renderPanel({
      points: [
        point('computed-9', { sensor_ids: [9], x: null, y: null, lageplan: null }),
      ],
    });

    const row = byTestId('computed-suspicion-row', 'computed-9');
    expect(row?.textContent).toContain('Sensor 9');
    act(() => byTestId('computed-suspicion-toggle', 'computed-9')!.click());
    expect(
      byTestId('computed-suspicion-details', 'computed-9')?.textContent,
    ).toContain('suspicion_unplaced');
  });

  it('jumps to the event from the details - also in the demo', () => {
    const onShowMoment = vi.fn();
    renderPanel({
      readOnly: true,
      onShowMoment,
      points: [point('computed-3', { first_seen: '2026-11-02T08:00:00Z' }), point('computed-9')],
    });
    act(() => byTestId('computed-suspicion-toggle', 'computed-3')!.click());
    act(() => byTestId('computed-suspicion-jump', 'computed-3')!.click());
    // On the point's plan - beside it, the details stay open.
    expect(onShowMoment).toHaveBeenCalledWith('2026-11-02T08:00:00Z', 5);
    expect(byTestId('computed-suspicion-details', 'computed-3')).not.toBeNull();

    // Without a detection there is nothing to jump to.
    act(() => byTestId('computed-suspicion-back')!.click());
    act(() => byTestId('computed-suspicion-toggle', 'computed-9')!.click());
    expect(byTestId('computed-suspicion-jump', 'computed-9')).toBeNull();
  });
});

describe('ComputedSuspicionPanel hover and highlight', () => {
  it('reports a hovered point and highlights the one pointed out elsewhere', () => {
    const onPointHover = vi.fn();
    renderPanel({ onPointHover, highlightedId: 'computed-9' });

    expect(byTestId('computed-suspicion-toggle', 'computed-9')!.className).toContain('is-highlighted');
    expect(byTestId('computed-suspicion-toggle', 'computed-3')!.className).not.toContain('is-highlighted');
    const row = byTestId('computed-suspicion-row', 'computed-3')!;
    act(() => {
      row.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    });
    expect(onPointHover).toHaveBeenLastCalledWith('computed-3');
    act(() => {
      row.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
    });
    expect(onPointHover).toHaveBeenLastCalledWith(null);
  });

  it('points a hovered member sensor out on the plan', () => {
    const onSensorHover = vi.fn();
    renderPanel({ onSensorHover });
    act(() => byTestId('computed-suspicion-toggle', 'computed-3')!.click());

    const chip = byTestId('computed-suspicion-sensor', '4')!;
    act(() => {
      chip.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    });
    expect(onSensorHover).toHaveBeenLastCalledWith(4);
    act(() => {
      chip.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
    });
    expect(onSensorHover).toHaveBeenLastCalledWith(null);
  });

  it('keeps a tapped sensor marked on the plan until it is tapped again or the point closes', () => {
    const onSensorHover = vi.fn();
    renderPanel({ onSensorHover });
    act(() => byTestId('computed-suspicion-toggle', 'computed-3')!.click());

    const chip = () => byTestId('computed-suspicion-sensor', '4')!;
    act(() => chip().click());
    expect(onSensorHover).toHaveBeenLastCalledWith(4);
    expect(chip().getAttribute('aria-pressed')).toBe('true');
    // Leaving it (the mouse, or the focus) keeps the mark.
    act(() => {
      chip().dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
    });
    expect(onSensorHover).toHaveBeenLastCalledWith(4);

    act(() => chip().click());
    expect(onSensorHover).toHaveBeenLastCalledWith(null);
    expect(chip().getAttribute('aria-pressed')).toBe('false');

    act(() => chip().click());
    act(() => byTestId('computed-suspicion-back')!.click());
    expect(onSensorHover).toHaveBeenLastCalledWith(null);
  });
});

/** The hooks of a block run in an 800 px wide panel. */
const useWidePanel = () => {
  let originalObserver: typeof ResizeObserver;

  beforeEach(() => {
    originalObserver = globalThis.ResizeObserver;
    // Every observed element reports its size at once.
    globalThis.ResizeObserver = class {
      constructor(private readonly callback: ResizeObserverCallback) {}
      observe(target: Element) {
        this.callback(
          [{ target, contentRect: { width: 800, height: 400 } } as ResizeObserverEntry],
          this as unknown as ResizeObserver,
        );
      }
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
      configurable: true,
      get: () => 800,
    });
  });

  afterEach(() => {
    globalThis.ResizeObserver = originalObserver;
    delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
  });
};

describe('in a wide panel (a tablet held upright)', () => {
  useWidePanel();

  it('shows tiles and the details of the tapped one in a sheet below, the tiles staying', () => {
    renderPanel();

    expect(container.querySelector('.computed-suspicion-tiles')).not.toBeNull();
    act(() => byTestId('computed-suspicion-toggle', 'computed-3')!.click());

    const details = document.querySelector(
      '[data-testid="computed-suspicion-details"][data-test-key="computed-3"]',
    );
    expect(details?.closest('.computed-suspicion-sheet')).not.toBeNull();
    // No way back needed - the tiles stay.
    expect(details?.querySelector('[data-testid="computed-suspicion-back"]')).toBeNull();
    expect(byTestId('computed-suspicion-list')).not.toBeNull();
    expect(
      byTestId('computed-suspicion-toggle', 'computed-3')?.getAttribute('aria-expanded'),
    ).toBe('true');
  });

  it('closes the sheet to show the event on the plan', () => {
    const onShowMoment = vi.fn();
    renderPanel({
      onShowMoment,
      points: [point('computed-3', { first_seen: '2026-11-02T08:00:00Z' })],
    });
    act(() => byTestId('computed-suspicion-toggle', 'computed-3')!.click());

    act(() =>
      document
        .querySelector<HTMLElement>(
          '[data-testid="computed-suspicion-jump"][data-test-key="computed-3"]',
        )!
        .click(),
    );
    expect(onShowMoment).toHaveBeenCalledWith('2026-11-02T08:00:00Z', 5);
    expect(
      byTestId('computed-suspicion-toggle', 'computed-3')?.getAttribute('aria-expanded'),
    ).toBe('false');
  });
});
