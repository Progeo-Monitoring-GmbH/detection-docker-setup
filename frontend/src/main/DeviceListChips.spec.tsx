// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OverviewDevice } from './deviceListModel';

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));

const { MuxCell, StatusChip } = await import('./DeviceListChips');

const device = (changes: Partial<OverviewDevice>) =>
  ({
    id: 7,
    raw_hash: '861234500000017',
    model: 'Dragino PS-NB',
    last_measurement_at: '2026-12-11T09:00:00Z',
    last_seen_at: '2026-12-11T09:00:00Z',
    online: true,
    hash_kind: 'legacy',
    ip: null,
    ping: null,
    ...changes,
  }) as OverviewDevice;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const render = (row: OverviewDevice) =>
  act(() => {
    root.render(<StatusChip device={row} />);
  });

describe('StatusChip', () => {
  it('adds the low battery to the status, with the voltage as title', () => {
    render(device({ battery_low: true, battery_v: 3.36 }));

    const chip = container.querySelector<HTMLElement>('[data-testid="device-list-battery-low"]')!;
    expect(chip.textContent).toBe('devices_battery_low');
    expect(chip.title).toBe('3.36 V');
    expect(container.querySelector('[data-testid="device-list-status"]')!.textContent).toBe('devices_status_online');
  });

  it('shows the status alone otherwise', () => {
    render(device({ battery_low: false, battery_v: 3.6 }));

    expect(container.querySelector('[data-testid="device-list-battery-low"]')).toBeNull();
  });
});

describe('MuxCell', () => {
  const show = (mux: OverviewDevice['mux']) =>
    act(() => {
      root.render(<MuxCell device={device({ mux })} />);
    });

  it('is red with the problems of the MUXes, green without', () => {
    show({ count: 2, found: [1], missing: [2], unexpected: [], faults: [{ mux: 2, missing_channels: 16 }] });
    expect(container.querySelector('.device-list-chip--danger')!.textContent).toBe('1/2');
    expect(container.querySelectorAll('.device-list-mux-problem')).toHaveLength(2);

    show({ count: 2, found: [1, 2], missing: [], unexpected: [], faults: [] });
    expect(container.querySelector('.device-list-chip--ok')!.textContent).toBe('2/2');
    expect(container.querySelector('.device-list-mux-problem')).toBeNull();
  });

  it('shows a dash for a device that reports no MUXes', () => {
    show(null);
    expect(container.textContent).toBe('–');
  });
});
