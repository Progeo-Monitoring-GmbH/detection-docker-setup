// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OverviewDevice } from './deviceListModel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const hooks = vi.hoisted(() => ({
  translation: { t: (key: string) => key, i18n: { language: 'de' } },
  panels: [] as { kind: string; props: Record<string, unknown> }[],
}));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTranslation: () => hooks.translation,
}));
vi.mock('../components/ui/kit/BoldTrans', () => ({
  default: ({ i18nKey }: { i18nKey: string }) => <>{i18nKey}</>,
}));
// The editors themselves have their own specs - here only what the dialog hands them.
vi.mock('../components/device/DeviceConfigPanel', () => ({
  default: (props: Record<string, unknown>) => {
    hooks.panels.push({ kind: 'lua', props });
    return <div data-testid="lua-panel" />;
  },
}));
vi.mock('../components/device/LegacyGprsConfigPanel', () => ({
  default: (props: Record<string, unknown>) => {
    hooks.panels.push({ kind: 'legacy', props });
    return <div data-testid="legacy-panel" />;
  },
}));

const { default: DeviceConfigDialog } = await import('./DeviceConfigDialog');
const { DeviceActions } = await import('./DeviceListChips');

const DEVICE: OverviewDevice = {
  id: 31,
  location: 7,
  raw_hash: '940001-01',
  display_name: 'Controller Nord',
  model: 'smartex dm',
  last_measurement_at: null,
  last_seen_at: null,
  online: true,
  hash_kind: 'project',
  ip: '10.0.0.5',
  ping: null,
  pull_resistance: 72,
  device_ip: '10.0.0.5',
  legacy_gprs: null,
};

let container: HTMLDivElement;
let root: Root;

const render = (node: React.ReactNode) => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root.render(<MemoryRouter>{node}</MemoryRouter>));
};

const lastPanel = () => hooks.panels[hooks.panels.length - 1];
const byTestId = (id: string) => document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  hooks.panels.length = 0;
});

const openDialog = (device: OverviewDevice, extra: { onSaved?: () => void; onClose?: () => void } = {}) =>
  render(
    <DeviceConfigDialog
      device={device}
      locationId={7}
      peSwitched
      canEdit
      onSaved={extra.onSaved ?? (() => {})}
      onClose={extra.onClose ?? (() => {})}
    />,
  );

describe('the config dialog of the device overview', () => {
  it('opens the live editor with the device, its location and the PE switch', () => {
    openDialog(DEVICE);

    expect(byTestId('lua-panel')).not.toBeNull();
    const { props } = lastPanel();
    expect(props.device).toBe(DEVICE);
    expect([props.locationId, props.peSwitched, props.canEdit]).toEqual([7, true, true]);
    expect(byTestId('device-config-dialog-offline')).toBeNull();
  });

  it('reloads the list after the pull resistance or the PE switch were saved', () => {
    const onSaved = vi.fn();
    openDialog(DEVICE, { onSaved });

    const { props } = lastPanel();
    (props.onPullResistanceSaved as (value: number) => void)(40);
    (props.onPeSwitchedSaved as (value: boolean) => void)(false);

    expect(onSaved).toHaveBeenCalledTimes(2);
  });

  it('configures a legacy GPRS controller through its own editor', () => {
    openDialog({ ...DEVICE, legacy_gprs: { script: 'gprs.php', role: 'master' } });

    expect(byTestId('legacy-panel')).not.toBeNull();
    expect(byTestId('lua-panel')).toBeNull();
    expect(lastPanel().props).toMatchObject({ deviceId: 31, locationId: 7, canEdit: true });
  });

  it('warns that an offline device will probably not answer', () => {
    openDialog({ ...DEVICE, online: false });

    expect(byTestId('device-config-dialog-offline')).not.toBeNull();
  });

  it('closes with the close button', () => {
    const onClose = vi.fn();
    openDialog(DEVICE, { onClose });

    act(() => document.body.querySelector<HTMLButtonElement>('.modal-header .btn-close')!.click());

    expect(onClose).toHaveBeenCalled();
  });
});

describe('the configure action of a device row', () => {
  const RIGHTS = {
    canCommands: false,
    canEdit: true,
    isSuperuser: false,
    isStaff: false,
    canProvision: false,
    canDelete: false,
  };
  const handlers = () => ({ onCommands: vi.fn(), onConfigure: vi.fn(), onTestMeasurements: vi.fn(), onDelete: vi.fn() });

  it('opens the editor of its device', () => {
    const actions = handlers();
    render(<DeviceActions device={DEVICE} rights={RIGHTS} handlers={actions} projectExample="940001-01" />);

    act(() => document.body.querySelector<HTMLButtonElement>('[data-testid="device-list-configure"]')!.click());

    expect(actions.onConfigure).toHaveBeenCalledWith(DEVICE);
  });

  it('is missing without the edit permission', () => {
    render(
      <DeviceActions device={DEVICE} rights={{ ...RIGHTS, canEdit: false }} handlers={handlers()} projectExample="940001-01" />,
    );

    expect(document.body.querySelector('[data-testid="device-list-configure"]')).toBeNull();
  });
});
