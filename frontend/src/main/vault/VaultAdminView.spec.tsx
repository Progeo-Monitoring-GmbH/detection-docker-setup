// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdminVault, AuditEntry } from './vaultApi';

/**
 * The administration of the password manager: what an administrator can do
 * without any key - and that every step that cannot be undone is asked for.
 */

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

type Call = [method: string, path: string, body: unknown];

const world = vi.hoisted(() => ({
  calls: [] as [string, string, unknown][],
  answer: (_method: string, _path: string, _body: unknown): unknown => ({}),
  snackbar: vi.fn(),
  translation: {
    t: (key: string, options?: Record<string, unknown>) =>
      options ? `${key} ${JSON.stringify(options)}` : key,
    i18n: { language: 'de' },
  },
}));

vi.mock('./vaultHttp', () => ({
  vaultEnvironment: {
    transport: async (method: string, path: string, body: unknown) => {
      world.calls.push([method, path, body]);
      return world.answer(method, path, body);
    },
    kdfLeast: { memory_kib: 19456, iterations: 2, parallelism: 1 },
  },
}));
vi.mock('notistack', () => ({
  useSnackbar: () => ({ enqueueSnackbar: world.snackbar }),
}));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTranslation: () => world.translation,
}));

const { default: VaultAdminView } = await import('./VaultAdminView');
const { VaultApiError } = await import('./vaultApi');

// Invented people and vaults only.
const SHARED = '7d0b5a2e-3c1f-4e6a-9b8d-2f4a6c8e0b1d';
const ORPHAN = '1c9e7a5b-8d2f-4b3a-a6c4-e0f2b4d6a8c1';
const member = (
  user_id: number,
  username: string,
  role: string,
  has_key: boolean,
) => ({
  user_id,
  username,
  name: '',
  active: true,
  role,
  has_key,
  enrolled: true,
});
const VAULTS: AdminVault[] = [
  {
    id: SHARED,
    key_version: 3,
    rotation_required: true,
    items: 12,
    member_list: [
      member(7, 'm.monteur', 'manager', true),
      member(8, 'k.kollege', 'reader', false),
    ] as AdminVault['member_list'],
    keyholders: 1,
    single_keyholder: true,
    orphaned: false,
  },
  {
    id: ORPHAN,
    key_version: 1,
    rotation_required: false,
    items: 4,
    member_list: [
      member(9, 'e.ehemalig', 'manager', false),
    ] as AdminVault['member_list'],
    keyholders: 0,
    single_keyholder: false,
    orphaned: true,
  },
];
const entry = (id: number, action: string): AuditEntry => ({
  id,
  time: 1_800_000_000 + id,
  user_id: 7,
  username: 'm.monteur',
  action,
  vault_id: SHARED,
  item_id: null,
  target_user_id: 8,
  detail: { role: 'reader' },
  ip: '192.0.2.10',
});

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  world.calls.length = 0;
  world.snackbar.mockReset();
  world.answer = (method, path) => {
    if (method === 'get' && path === 'admin/vaults/') {
      return { vaults: VAULTS };
    }
    if (method === 'get' && path.startsWith('admin/audit/?')) {
      return {
        entries: [entry(2, 'member_added'), entry(1, 'vault_created')],
        next_before: null,
      };
    }
    return {};
  };
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const render = async () => {
  await act(async () => {
    root.render(<VaultAdminView />);
  });
};
const byTestId = <T extends HTMLElement = HTMLElement>(
  id: string,
  key?: string,
) =>
  document.body.querySelector<T>(
    `[data-testid="${id}"]${key === undefined ? '' : `[data-test-key="${key}"]`}`,
  );
const keysOf = (id: string) =>
  [...document.body.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)].map(
    (element) => element.dataset.testKey,
  );
const click = (id: string, key?: string) =>
  act(async () => {
    byTestId(id, key)!.click();
  });
const type = (id: string, value: string) =>
  act(async () => {
    const input = byTestId<HTMLInputElement>(id)!;
    Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(input),
      'value',
    )!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
const choose = (id: string, value: string, key?: string) =>
  act(async () => {
    const select = byTestId<HTMLSelectElement>(id, key)!;
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
const writes = () =>
  world.calls.filter(([method]) => method !== 'get') as Call[];

describe('VaultAdminView', () => {
  it('lists the shared vaults by id with their members - and what is at risk', async () => {
    await render();
    expect(keysOf('vault-admin-vault')).toEqual([SHARED, ORPHAN]);
    expect(keysOf('vault-admin-member')).toEqual([
      `${SHARED}:7`,
      `${SHARED}:8`,
      `${ORPHAN}:9`,
    ]);
    const shared = byTestId('vault-admin-vault', SHARED)!;
    expect(shared.textContent).toContain('"items":12');
    expect(shared.textContent).toContain('vault_admin_single');
    expect(shared.textContent).toContain('vault_admin_rotation');
    expect(byTestId('vault-admin-orphaned', ORPHAN)).not.toBeNull();
    // Only a vault nobody can open may be deleted from here.
    expect(byTestId('vault-admin-delete', SHARED)).toBeNull();
    expect(byTestId('vault-admin-delete', ORPHAN)).not.toBeNull();
    expect(writes()).toEqual([]);
  });

  it('changes a role and takes access away - the latter only when confirmed', async () => {
    await render();
    await choose('vault-admin-role', 'manager', `${SHARED}:8`);
    expect(writes()).toEqual([
      ['patch', `admin/vaults/${SHARED}/members/8/`, { role: 'manager' }],
    ]);

    await click('vault-admin-remove', `${SHARED}:8`);
    expect(writes()).toHaveLength(1);
    await click('vault-admin-confirm-cancel');
    expect(writes()).toHaveLength(1);
    await click('vault-admin-remove', `${SHARED}:8`);
    await click('vault-admin-confirm-confirm');
    expect(writes()[1]).toEqual([
      'delete',
      `admin/vaults/${SHARED}/members/8/`,
      undefined,
    ]);
    expect(byTestId('vault-admin-confirm')).toBeNull();
  });

  it('deletes a vault nobody holds the key of, when confirmed', async () => {
    await render();
    await click('vault-admin-delete', ORPHAN);
    expect(byTestId('vault-admin-confirm')?.textContent).toContain(
      'vault_admin_orphan_text {"count":4}',
    );
    await click('vault-admin-confirm-confirm');
    expect(writes()).toEqual([
      ['delete', `admin/vaults/${ORPHAN}/`, undefined],
    ]);
  });

  it("throws a user's keys away - shared vaults only they can open only after a second question", async () => {
    world.answer = (method, path, body) => {
      if (method === 'post' && path === 'admin/users/7/reset/') {
        if (!(body as { confirm_lost_vaults: boolean }).confirm_lost_vaults) {
          throw new VaultApiError(409, 'sole_keyholder', 'sole keyholder');
        }
        return { reset: true, vaults_lost: [SHARED], vaults_pending: [] };
      }
      return method === 'get' && path === 'admin/vaults/'
        ? { vaults: VAULTS }
        : { entries: [], next_before: null };
    };
    await render();
    expect(byTestId<HTMLButtonElement>('vault-admin-reset')!.disabled).toBe(
      true,
    );
    await type('vault-admin-user-id', 'sieben');
    expect(byTestId<HTMLButtonElement>('vault-admin-reset')!.disabled).toBe(
      true,
    );
    await type('vault-admin-user-id', '7');
    await click('vault-admin-reset');
    expect(byTestId('vault-admin-confirm')?.textContent).toContain(
      'vault_admin_reset_text',
    );
    await click('vault-admin-confirm-confirm');
    // Not done: the server asks for a word on the vaults that would be lost.
    expect(writes()).toEqual([
      ['post', 'admin/users/7/reset/', { confirm_lost_vaults: false }],
    ]);
    expect(byTestId('vault-admin-confirm')?.textContent).toContain(
      'vault_admin_reset_lost_text',
    );
    await click('vault-admin-confirm-confirm');
    expect(writes()[1]).toEqual([
      'post',
      'admin/users/7/reset/',
      { confirm_lost_vaults: true },
    ]);
    expect(byTestId('vault-admin-confirm')).toBeNull();
  });

  it("locks a user's vault everywhere", async () => {
    await render();
    await type('vault-admin-user-id', '8');
    await click('vault-admin-sessions');
    await click('vault-admin-confirm-confirm');
    expect(writes()).toEqual([
      ['delete', 'admin/users/8/sessions/', undefined],
    ]);
  });

  it('shows the audit log, filtered and page by page', async () => {
    const pages: Record<string, unknown> = {
      'admin/audit/?limit=100': {
        entries: [entry(9, 'item_secret_read')],
        next_before: 9,
      },
      'admin/audit/?before=9&limit=100': {
        entries: [entry(8, 'unlocked')],
        next_before: null,
      },
      'admin/audit/?action=unlock_failed&user=7&limit=100': {
        entries: [entry(5, 'unlock_failed')],
        next_before: null,
      },
    };
    world.answer = (_method, path) =>
      path === 'admin/vaults/' ? { vaults: [] } : pages[path];
    await render();
    expect(keysOf('vault-audit-entry')).toEqual(['9']);
    expect(byTestId('vault-audit-entry', '9')?.textContent).toContain(
      'm.monteur',
    );
    expect(byTestId('vault-audit-entry', '9')?.textContent).toContain(
      '192.0.2.10',
    );

    await click('vault-admin-audit-older');
    expect(keysOf('vault-audit-entry')).toEqual(['9', '8']);
    expect(byTestId('vault-admin-audit-older')).toBeNull();

    await choose('vault-admin-filter-action', 'unlock_failed');
    await type('vault-admin-filter-user', '7');
    await click('vault-admin-filter-submit');
    expect(keysOf('vault-audit-entry')).toEqual(['5']);
  });

  it('verifies the chain of the log and says so when it is broken', async () => {
    let ok = true;
    world.answer = (_method, path) => {
      if (path === 'admin/audit/verify/') {
        return ok
          ? { ok: true, entries: 42, broken_at: null, reason: '', head: 'abc' }
          : {
              ok: false,
              entries: 17,
              broken_at: 18,
              reason: 'hash mismatch',
              head: '',
            };
      }
      return path === 'admin/vaults/'
        ? { vaults: [] }
        : { entries: [], next_before: null };
    };
    await render();
    await click('vault-admin-verify');
    expect(byTestId('vault-admin-verification')?.dataset.ok).toBe('true');
    expect(byTestId('vault-admin-verification')?.textContent).toContain(
      'vault_admin_verify_ok {"count":42}',
    );
    ok = false;
    await click('vault-admin-verify');
    expect(byTestId('vault-admin-verification')?.dataset.ok).toBe('false');
    expect(byTestId('vault-admin-verification')?.textContent).toContain(
      '"id":18',
    );
  });

  it('says so if the administration is not open to the user', async () => {
    world.answer = () => {
      throw new VaultApiError(
        403,
        'permission_required',
        'Missing required permissions',
      );
    };
    await render();
    expect(byTestId('vault-error')?.textContent).toContain(
      'vault_error_permission_required',
    );
    expect(byTestId('vault-admin-audit-error')).not.toBeNull();
  });
});
