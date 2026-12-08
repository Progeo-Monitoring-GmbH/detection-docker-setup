// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { StaffUser } from './staffAdminData';

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const saved = vi.hoisted(() => ({
  calls: [] as { code: string; grant: number[]; revoke: number[] }[],
}));

vi.mock('./useStaffUsers', () => ({
  useAssignPermission: () => ({
    assignBusy: false,
    saveAssignment: (
      code: string,
      grant: number[],
      revoke: number[],
      done: () => void,
    ) => {
      saved.calls.push({ code, grant, revoke });
      done();
    },
  }),
}));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options ? `${key} ${JSON.stringify(options)}` : key,
  }),
}));

const { default: StaffPermissionAssign } = await import('./StaffPermissionAssign');

const DEFS = [
  { code: 'module_vault_enabled', label: 'Passwortmanager' },
  { code: 'module_bugreport_enabled', label: 'Fehler melden' },
  { code: 'module_docker_enabled', label: 'Docker' },
];

const user = (id: number, permissions: string[], extra: Partial<StaffUser> = {}): StaffUser => ({
  id,
  username: `nutzer${id}@progeo.com`,
  email: `nutzer${id}@progeo.com`,
  is_staff: false,
  is_superuser: false,
  is_active: true,
  permissions: Object.fromEntries(permissions.map((code) => [code, true])),
  grantable: {},
  ...extra,
});

const USERS = [
  user(1, []),
  user(2, ['module_vault_enabled']),
  user(3, ['module_vault_enabled', 'module_bugreport_enabled']),
  user(4, [], { is_superuser: true }),
];

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  saved.calls = [];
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
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = '';
});

const render = () =>
  act(() =>
    root.render(
      <StaffPermissionAssign
        users={USERS}
        permissionDefs={DEFS}
        grantableCodes={['module_vault_enabled', 'module_bugreport_enabled']}
        loading={false}
        legend={[]}
        withoutAccount={0}
        accountColorOf={() => '#b8b0b0'}
        fetchUsers={vi.fn()}
      />,
    ),
  );

const byTestId = (id: string) =>
  document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);

const click = (element: Element | null) =>
  act(() => (element as HTMLElement).click());

/** The login names of one side's rows. */
const rowsOf = (side: 'without' | 'with') =>
  [...(byTestId(`staff-assign-${side}`)?.querySelectorAll('.staff-assign-user') ?? [])].map(
    (cell) => cell.firstElementChild?.textContent,
  );

/** Ticks a user's checkbox on one side. */
const tick = (side: 'without' | 'with', username: string) => {
  const cell = [
    ...(byTestId(`staff-assign-${side}`)?.querySelectorAll('.staff-assign-user') ?? []),
  ].find((element) => element.firstElementChild?.textContent === username);
  const row = cell?.closest('[role="row"]');
  click(row?.querySelector('input[type="checkbox"]') ?? null);
};

const permission = (code: string) =>
  document.body.querySelector(
    `[data-testid="staff-assign-picker-permission"][data-test-key="${code}"]`,
  );

describe('StaffPermissionAssign', () => {
  it('offers only grantable permissions and splits users without superusers', () => {
    render();

    expect(permission('module_vault_enabled')).not.toBeNull();
    expect(permission('module_docker_enabled')).toBeNull();
    expect(permission('module_vault_enabled')?.textContent).toContain('2/3');
    expect(rowsOf('without')).toEqual(['nutzer1@progeo.com']);
    expect(rowsOf('with')).toEqual(['nutzer2@progeo.com', 'nutzer3@progeo.com']);
  });

  it('moves ticked users and saves grant and removal at once', () => {
    render();
    const save = byTestId('staff-assign-save') as HTMLButtonElement;
    expect(save.disabled).toBe(true);

    tick('without', 'nutzer1@progeo.com');
    click(byTestId('staff-assign-grant'));
    tick('with', 'nutzer3@progeo.com');
    click(byTestId('staff-assign-revoke'));

    expect(rowsOf('without')).toEqual(['nutzer3@progeo.com']);
    expect(rowsOf('with')).toEqual(['nutzer1@progeo.com', 'nutzer2@progeo.com']);
    expect(byTestId('staff-assign-summary')?.textContent).toBe(
      'staff_bulk_summary {"grant":1,"revoke":1}',
    );

    click(save);
    expect(saved.calls).toEqual([
      { code: 'module_vault_enabled', grant: [1], revoke: [3] },
    ]);
  });

  it('asks before another permission discards the moves', () => {
    render();
    tick('without', 'nutzer1@progeo.com');
    click(byTestId('staff-assign-grant'));

    click(permission('module_bugreport_enabled'));
    expect(byTestId('staff-assign-label')?.textContent).toBe('Passwortmanager');
    expect(byTestId('staff-assign-switch-dialog')).not.toBeNull();

    click(byTestId('staff-assign-switch-dialog-confirm'));
    expect(byTestId('staff-assign-label')?.textContent).toBe('Fehler melden');
    expect(rowsOf('with')).toEqual(['nutzer3@progeo.com']);
    expect(byTestId('staff-assign-summary')?.textContent).toBe(
      'staff_bulk_summary {"grant":0,"revoke":0}',
    );
  });
});
