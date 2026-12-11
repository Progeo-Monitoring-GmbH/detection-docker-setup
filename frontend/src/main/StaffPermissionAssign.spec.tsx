// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { StaffUser } from './staffAdminData';
import type { ChangeRequest } from './staffAssignMoves';

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const saved = vi.hoisted(() => ({
  calls: [] as { changes: ChangeRequest[]; counts: { grant: number; revoke: number } }[],
}));

vi.mock('./useStaffUsers', () => ({
  useAssignPermission: () => ({
    assignBusy: false,
    saveChanges: (changes: ChangeRequest[], counts: { grant: number; revoke: number }, done: () => void) => {
      saved.calls.push({ changes, counts });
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

const VAULT = 'module_vault_enabled';
const BUG = 'module_bugreport_enabled';

const DEFS = [
  { code: VAULT, label: 'Passwortmanager' },
  { code: BUG, label: 'Fehler melden' },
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
  user(2, [VAULT]),
  user(3, [VAULT, BUG]),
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
        grantableCodes={[VAULT, BUG]}
        loading={false}
        legend={[]}
        withoutAccount={0}
        accountColorOf={() => '#b8b0b0'}
        fetchUsers={vi.fn()}
      />,
    ),
  );

const byTestId = (id: string) => document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const byKey = (id: string, key: string) =>
  document.body.querySelector<HTMLElement>(`[data-testid="${id}"][data-test-key="${key}"]`);

const click = (element: Element | null) => act(() => (element as HTMLElement).click());

const pick = (code: string) => byKey('staff-assign-picker-pick', code);
const pickerCell = (column: string, code: string) => byKey(`staff-assign-picker-${column}`, code);
const cell = (userId: number, code: string) => byKey('staff-assign-cell', `${userId}-${code}`);
const markOf = (userId: number, code: string) =>
  cell(userId, code)?.querySelector('.staff-assign-mark')?.classList[1];

/** The login names of the matrix's rows. */
const rows = () =>
  [...(byTestId('staff-assign-matrix')?.querySelectorAll('.staff-assign-user') ?? [])].map(
    (element) => element.firstElementChild?.textContent,
  );

const typeText = (element: HTMLElement | null, value: string) =>
  act(() => {
    const input = element as HTMLInputElement;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });

describe('StaffPermissionAssign', () => {
  it('lists the grantable permissions by group and shows ticked ones as columns', () => {
    render();

    expect(pickerCell('holders', VAULT)?.textContent).toBe('2/3');
    expect(pick('module_docker_enabled')).toBeNull();
    expect(byTestId('staff-assign-no-columns')).not.toBeNull();

    click(pick(VAULT));
    expect(byTestId('staff-assign-no-columns')).toBeNull();
    // Superusers hold everything anyway - not in the matrix.
    expect(rows()).toEqual(['nutzer1@progeo.com', 'nutzer2@progeo.com', 'nutzer3@progeo.com']);
    expect(markOf(1, VAULT)).toBe('none');
    expect(markOf(2, VAULT)).toBe('held');

    // A click on the name (the row) unticks it as well.
    click(pick(VAULT)?.nextElementSibling ?? null);
    expect(byTestId('staff-assign-no-columns')).not.toBeNull();
  });

  it('takes a whole group with the box in its head', () => {
    render();
    const group = byTestId('staff-assign-picker-group') as HTMLInputElement;
    click(group);
    expect(group.checked).toBe(true);
    expect(byTestId('staff-assign-no-columns')).toBeNull();
    click(group);
    expect(byTestId('staff-assign-no-columns')).not.toBeNull();
  });

  it('collects clicks on several permissions and saves them together', () => {
    render();
    click(pick(VAULT));
    click(pick(BUG));
    const save = byTestId('staff-assign-save') as HTMLButtonElement;
    expect(save.disabled).toBe(true);

    click(cell(1, VAULT));
    click(cell(3, BUG));
    click(cell(2, BUG));
    expect(markOf(1, VAULT)).toBe('grant');
    expect(markOf(3, BUG)).toBe('revoke');
    expect(byTestId('staff-assign-summary')?.textContent).toBe(
      'staff_assign_summary {"grant":2,"revoke":1,"users":3}',
    );
    // The picker counts what is pending.
    expect(pickerCell('pending', BUG)?.textContent).toBe('2');

    click(save);
    expect(saved.calls).toEqual([
      {
        changes: [
          { user_ids: [1], grant: [VAULT], revoke: [] },
          { user_ids: [3], grant: [], revoke: [BUG] },
          { user_ids: [2], grant: [BUG], revoke: [] },
        ],
        counts: { grant: 2, revoke: 1 },
      },
    ]);
    expect(markOf(1, VAULT)).toBe('none');
  });

  it('keeps changes of a permission whose column is hidden again', () => {
    render();
    click(pick(VAULT));
    click(cell(1, VAULT));
    click(pick(VAULT));

    expect(cell(1, VAULT)).toBeNull();
    expect(byTestId('staff-assign-summary')?.textContent).toContain('"grant":1');
  });

  it('sets a column for every user shown - the filter decides, not who holds it', () => {
    render();
    click(pick(BUG));
    typeText(byTestId('staff-assign-filter-text'), 'nutzer1');
    expect(rows()).toEqual(['nutzer1@progeo.com']);
    expect(byTestId('staff-assign-target-hint')?.textContent).toBe('staff_assign_target_shown {"count":1}');

    click(byKey('staff-assign-all-on', BUG));
    typeText(byTestId('staff-assign-filter-text'), '');

    expect(markOf(1, BUG)).toBe('grant');
    expect(markOf(2, BUG)).toBe('none');
    expect(markOf(3, BUG)).toBe('held');
  });

  it('shows only the changed users on request and discards everything', () => {
    render();
    click(pick(VAULT));
    click(cell(2, VAULT));

    const changedOnly = byTestId('staff-assign-filter-changed');
    click(changedOnly?.tagName === 'INPUT' ? changedOnly : (changedOnly?.querySelector('input') ?? null));
    expect(rows()).toEqual(['nutzer2@progeo.com']);

    click(byTestId('staff-assign-discard'));
    expect(rows()).toEqual([]);
    expect(byTestId('staff-assign-summary')?.textContent).toBe('staff_assign_nothing_pending');
  });
});
