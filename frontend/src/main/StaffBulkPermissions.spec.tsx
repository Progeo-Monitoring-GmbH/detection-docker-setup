// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import StaffBulkPermissions from './StaffBulkPermissions';
import type { StaffUser } from './staffAdminData';

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options ? `${key} ${JSON.stringify(options)}` : key,
  }),
}));

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const DEFS = [
  { code: 'module_locations_enabled', label: 'Locations' },
  { code: 'module_devices_enabled', label: 'Devices' },
  { code: 'module_docker_enabled', label: 'Docker' },
];

const user = (id: number, permissions: string[]): StaffUser => ({
  id,
  username: `kunde${id}@progeo.com`,
  email: `kunde${id}@progeo.com`,
  is_staff: false,
  is_superuser: false,
  is_active: true,
  permissions: Object.fromEntries(permissions.map((code) => [code, true])),
  grantable: {},
});

const USERS = [
  user(1, ['module_locations_enabled']),
  user(2, ['module_locations_enabled', 'module_devices_enabled']),
];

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
  document.body.innerHTML = '';
});

const render = (onApply = vi.fn(), users = USERS) => {
  act(() =>
    root.render(
      <StaffBulkPermissions
        show
        onHide={vi.fn()}
        users={users}
        permissionDefs={DEFS}
        grantableCodes={['module_locations_enabled', 'module_devices_enabled']}
        busy={false}
        onApply={onApply}
      />,
    ),
  );
  return onApply;
};

const byTestId = (id: string) =>
  document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);

const changeOf = (code: string) =>
  document.body.querySelector<HTMLSelectElement>(
    `[data-testid="staff-bulk-permissions-change"][data-test-key="${code}"]`,
  )!;

const pick = (code: string, value: string) =>
  act(() => {
    const select = changeOf(code);
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });

describe('StaffBulkPermissions', () => {
  it('names the ticked users and offers only what the editor may grant', () => {
    render();

    expect(byTestId('staff-bulk-permissions-users')?.textContent).toBe(
      'kunde1@progeo.com, kunde2@progeo.com',
    );
    expect(changeOf('module_locations_enabled')).not.toBeNull();
    expect(changeOf('module_devices_enabled')).not.toBeNull();
    expect(changeOf('module_docker_enabled')).toBeNull();
  });

  it('tells how many of the users hold each permission', () => {
    render();

    const holders = (code: string) =>
      changeOf(code).closest('.staff-bulk-row')?.querySelector('.staff-bulk-holders')
        ?.textContent;
    expect(holders('module_locations_enabled')).toBe('2/2');
    expect(holders('module_devices_enabled')).toBe('1/2');
  });

  it('applies only the picked changes - nothing picked, nothing to apply', () => {
    const onApply = render();
    const apply = byTestId('staff-bulk-permissions-apply') as HTMLButtonElement;
    expect(apply.disabled).toBe(true);

    pick('module_devices_enabled', 'grant');
    pick('module_locations_enabled', 'revoke');
    expect(byTestId('staff-bulk-permissions-summary')?.textContent).toBe(
      'staff_bulk_summary {"grant":1,"revoke":1}',
    );
    act(() => apply.click());

    expect(onApply).toHaveBeenCalledWith(
      ['module_devices_enabled'],
      ['module_locations_enabled'],
    );
  });

  it('forgets a change set back to "unchanged"', () => {
    const onApply = render();
    pick('module_devices_enabled', 'grant');
    pick('module_devices_enabled', '');

    expect(
      (byTestId('staff-bulk-permissions-apply') as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(onApply).not.toHaveBeenCalled();
  });

  it('counts the names beyond the first eight', () => {
    render(
      vi.fn(),
      Array.from({ length: 10 }, (_, index) => user(index + 1, [])),
    );

    expect(byTestId('staff-bulk-permissions-users')?.textContent).toContain(
      'staff_bulk_more {"count":2}',
    );
  });
});
