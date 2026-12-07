// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StaffUser } from './staffAdminData';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));

const { default: UserFormModal } = await import('./StaffUserForm');

const userOf = (id: number, email: string): StaffUser => ({
  id,
  username: email,
  email,
  is_staff: false,
  is_superuser: false,
  is_active: true,
  permissions: {},
  grantable: {},
  accounts: [],
});

const ANNA = userOf(1, 'anna@progeo.com');
const BERTA = userOf(2, 'berta@progeo.com');

const CHOICES = {
  grantableCodes: [],
  permissionDefs: [],
  accountChoices: [],
  accountColorOf: () => '#888',
  users: [],
};
const RIGHTS = {
  staffFields: false,
  canInvite: false,
  canDisable: false,
  customerAdmin: false,
  accountsLocked: null,
};

let container: HTMLDivElement;
let root: Root;

const emailField = () =>
  document.querySelector<HTMLInputElement>('[data-testid="staff-user-edit-email"]');

const show = (user: StaffUser | null) =>
  act(() =>
    root.render(
      <UserFormModal
        show={user !== null}
        onHide={() => undefined}
        title="Edit"
        user={user}
        isNew={false}
        onSave={() => undefined}
        choices={CHOICES}
        rights={RIGHTS}
        testId="staff-user-edit"
      />,
    ),
  );

/** Types into the field the way React sees it. */
const type = (field: HTMLInputElement, value: string) =>
  act(() => {
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    setValue?.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('UserFormModal', () => {
  it('opens with the fields of its user', () => {
    show(ANNA);

    expect(emailField()?.value).toBe('anna@progeo.com');
  });

  it('starts a new form for another user, even without closing in between', () => {
    show(ANNA);
    type(emailField()!, 'typed@progeo.com');
    expect(emailField()?.value).toBe('typed@progeo.com');

    show(BERTA);

    expect(emailField()?.value).toBe('berta@progeo.com');
  });

  it('forgets what was typed when the same user is opened again', () => {
    show(ANNA);
    type(emailField()!, 'typed@progeo.com');

    show(null);
    show(ANNA);

    expect(emailField()?.value).toBe('anna@progeo.com');
  });
});
