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

const { StatusChip } = await import('./DeviceListChips');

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
