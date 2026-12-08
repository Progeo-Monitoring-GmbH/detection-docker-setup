// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { duplicateTestIds } from '../../testIds';
import { newDeviceId } from './device';
import { memoryPins } from './pins';
import { VaultClient } from './vaultClient';
import { KDF_FLOOR } from './vaultCrypto';
import { leaveVault } from './vaultExit';
import { FakeVaultServer } from './vaultServer.fixtures';
import { endVaultSession } from './vaultSession';

// Key derivations take their time, more so when every spec file runs at once.
vi.setConfig({ testTimeout: 60_000 });

/**
 * The page of the password manager against a stand-in server, with the real
 * cryptography: what a user sees and can do - and what must not happen on
 * the way (a secret on the screen unasked, in the page after locking, in a
 * request, a key handed to keys nobody checked).
 */

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// DataTable follows the colour scheme; jsdom has no matchMedia.
window.matchMedia ??= (query: string) =>
  ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }) as MediaQueryList;

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const world = vi.hoisted(() => ({
  server: null as unknown as import('./vaultServer.fixtures').FakeVaultServer,
  userId: 1,
  snackbar: vi.fn(),
  translation: {
    t: (key: string, options?: Record<string, unknown>) =>
      options ? `${key} ${JSON.stringify(options)}` : key,
    i18n: { language: 'de' },
  },
}));

vi.mock('./vaultHttp', async () => {
  const { KDF_FLOOR: floor } = await import('./vaultCrypto');
  return {
    vaultEnvironment: {
      // The user logged in, at the stand-in server.
      transport: (...request: [never, never, never, never]) =>
        world.server.transportFor(world.userId)(...request),
      // The floor instead of 64 MiB: the specs derive many keys.
      kdfLeast: floor,
    },
  };
});
vi.mock('../../../hooks/CoreAuthProvider', () => ({
  useAuth: () => ({ user: { user_id: world.userId } }),
}));
vi.mock('notistack', () => ({
  useSnackbar: () => ({ enqueueSnackbar: world.snackbar }),
}));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTranslation: () => world.translation,
}));

const { default: VaultView } = await import('./VaultView');

const MASTER = 'Tresor-Hauptpasswort-Äpfel-4711';
const PASSWORD = 'Portal-Passwort-geheim-0815';

let container: HTMLDivElement;
let root: Root;
let clipboard: string[];

beforeEach(() => {
  world.server = new FakeVaultServer();
  world.server.addUser(1, 'alice');
  world.userId = 1;
  world.snackbar.mockReset();
  clipboard = [];
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: {
      writeText: async (text: string) => {
        clipboard.push(text);
      },
    },
  });
  window.localStorage.clear();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  endVaultSession();
});

// -- helpers --------------------------------------------------------------------

const byTestId = <T extends HTMLElement = HTMLElement>(
  id: string,
  key?: string | number,
) =>
  document.body.querySelector<T>(
    `[data-testid="${id}"]${key === undefined ? '' : `[data-test-key="${key}"]`}`,
  );
const keysOf = (id: string) =>
  [...document.body.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)].map(
    (element) => element.dataset.testKey,
  );
const phase = () => byTestId('page-vault')?.dataset.phase;

const pause = (ms: number) =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });

/** Until `check` holds - the key derivation and the requests take their time. */
const until = async (check: () => unknown, what: string, timeout = 15_000) => {
  const end = Date.now() + timeout;
  while (!check()) {
    if (Date.now() > end) {
      throw new Error(`waited in vain for: ${what}`);
    }
    await pause(15);
  }
};

const render = async () => {
  await act(async () => {
    root.render(<VaultView />);
  });
  await until(() => phase() !== 'loading', 'the status');
};

const click = async (id: string, key?: string | number) => {
  const element = byTestId(id, key);
  if (!element) {
    throw new Error(
      `nothing to click: ${id}${key === undefined ? '' : `[${key}]`}`,
    );
  }
  await act(async () => {
    element.click();
  });
};

/** Type into a field as a user does (React listens to the input event). */
const type = async (id: string, value: string) => {
  const input = byTestId<HTMLInputElement>(id);
  if (!input) {
    throw new Error(`nothing to type into: ${id}`);
  }
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(input),
      'value',
    )!.set!;
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

const choose = async (id: string, value: string, key?: string | number) => {
  const select = byTestId<HTMLSelectElement>(id, key)!;
  await act(async () => {
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
};

const disabled = (id: string) => byTestId<HTMLButtonElement>(id)!.disabled;
const valueOf = (id: string) => byTestId<HTMLInputElement>(id)!.value;
const messages = () => world.snackbar.mock.calls.map(([text]) => String(text));

/** Set up the vault of the user logged in, through the page. */
const setUp = async (password = MASTER) => {
  await render();
  await type('vault-setup-password', password);
  await type('vault-setup-password-repeat', password);
  await click('vault-setup-understood');
  await click('vault-setup-submit');
  await until(() => phase() === 'unlocked', 'the open vault');
  await until(() => keysOf('vault-entry').length > 0, 'the vaults');
};

const personalId = () =>
  [...world.server.vaults.values()].find(
    (vault) => vault.kind === 'personal' && vault.members.has(world.userId),
  )!.id;

/** A new item through the dialog - its id. */
const addItem = async (fields: Record<string, string>) => {
  const before = new Set(world.server.items.keys());
  await click('vault-item-new');
  for (const [name, value] of Object.entries(fields)) {
    await type(`vault-item-${name}`, value);
  }
  await click('vault-item-save');
  await until(() => !byTestId('vault-item-modal'), 'the dialog to close');
  const id = [...world.server.items.keys()].find((key) => !before.has(key))!;
  await until(() => byTestId('vault-item', id), 'the item in the list');
  return id;
};

/** Another user with a vault of their own - not through the page. */
const colleague = async (id: number, name: string) => {
  world.server.addUser(id, name);
  const client = new VaultClient(
    world.server.transportFor(id),
    id,
    memoryPins(),
    KDF_FLOOR,
  );
  await client.enroll(`${name}-Hauptpasswort-lang-genug`);
  return client;
};

// -- the specs --------------------------------------------------------------------

describe('setting up and unlocking', () => {
  it('asks a new user for a master password - a good one, typed twice, with the warning read', async () => {
    await render();
    expect(phase()).toBe('new');
    expect(disabled('vault-setup-submit')).toBe(true);

    await type('vault-setup-password', 'kurz');
    expect(byTestId('vault-master-problem')?.textContent).toContain(
      'vault_master_short',
    );
    await type('vault-setup-password', 'aaaaaaaaaaaaaaaaaaaa');
    expect(byTestId('vault-master-problem')?.textContent).toContain(
      'vault_master_weak',
    );
    expect(byTestId('vault-strength')?.dataset.level).toBe('0');

    await type('vault-setup-password', MASTER);
    expect(byTestId('vault-master-problem')).toBeNull();
    await type('vault-setup-password-repeat', `${MASTER}x`);
    expect(byTestId('vault-master-mismatch')).not.toBeNull();
    await type('vault-setup-password-repeat', MASTER);
    // Not without the word on "cannot be recovered".
    expect(disabled('vault-setup-submit')).toBe(true);
    await click('vault-setup-understood');
    expect(disabled('vault-setup-submit')).toBe(false);
    expect(world.server.users.get(1)!.keyset).toBeNull();
  });

  it('sets the vault up: the personal vault is there, and the server never saw the master password', async () => {
    await setUp();
    expect(byTestId('vault-entry', personalId())?.textContent).toContain(
      'vault_personal',
    );
    expect(world.server.users.get(1)!.keyset?.suite).toBe(
      'mlkem768x25519-hkdf-sha256-aes256gcm',
    );
    expect(world.server.everything()).not.toContain(MASTER);
    expect(world.server.everything()).not.toContain('Äpfel');
    expect(duplicateTestIds(document.body)).toEqual([]);
  });

  it('never lets the browser keep the master password: the field is hidden and not for autofill', async () => {
    await render();
    const field = byTestId<HTMLInputElement>('vault-setup-password')!;
    expect(field.type).toBe('password');
    expect(field.autocomplete).toBe('off');
    await click('vault-setup-password-reveal');
    expect(field.type).toBe('text');
  });

  it('locks on the button and opens with the master password only', async () => {
    await setUp();
    await click('vault-lock');
    expect(phase()).toBe('locked');
    expect(world.server.sessions.size).toBe(0);
    // Asked for by the user: no word on why.
    expect(byTestId('vault-locked-by')).toBeNull();

    await type('vault-unlock-password', 'falsches-passwort');
    await click('vault-unlock-submit');
    await until(() => byTestId('vault-error'), 'the refusal');
    expect(byTestId('vault-error')?.textContent).toBe(
      'vault_error_unlock_failed {"seconds":0,"minutes":1}',
    );
    // The wrong try does not stay in the field.
    expect(valueOf('vault-unlock-password')).toBe('');
    expect(phase()).toBe('locked');

    await type('vault-unlock-password', MASTER);
    await click('vault-unlock-submit');
    await until(() => phase() === 'unlocked', 'the open vault');
  });

  it('says how long to wait after too many wrong master passwords', async () => {
    await setUp();
    await click('vault-lock');
    const transport = world.server.transportFor(1);
    const { VaultApiError } = await import('./vaultApi');
    world.server.transportFor = () => async (method, path, body, session) => {
      if (path === 'keys/unlock/') {
        throw new VaultApiError(429, 'unlock_throttled', 'later', {
          retry_after: 300,
        });
      }
      return transport(method, path, body, session);
    };
    await type('vault-unlock-password', MASTER);
    await click('vault-unlock-submit');
    await until(() => byTestId('vault-error'), 'the refusal');
    expect(byTestId('vault-error')?.textContent).toContain('"minutes":5');
  });

  it('points to two-factor authentication where the policy wants it', async () => {
    const transport = world.server.transportFor(1);
    world.server.transportFor = () => async (method, path, body, session) => {
      const answer = await transport(method, path, body, session);
      return path === 'status/'
        ? { ...(answer as object), two_factor_enabled: false }
        : answer;
    };
    await render();
    expect(phase()).toBe('two_factor');
    expect(byTestId('vault-two-factor')).not.toBeNull();
    expect(byTestId('vault-setup')).toBeNull();
  });

  it('starts over with the login password when the master password is forgotten', async () => {
    await setUp();
    await addItem({ name: 'Kundenportal', password: PASSWORD });
    await click('vault-lock');
    await click('vault-forgot');
    expect(disabled('vault-reset-submit')).toBe(true);
    await type('vault-reset-password', 'falsch');
    await click('vault-reset-understood');
    await click('vault-reset-submit');
    await until(() => byTestId('vault-reset-error'), 'the refusal');
    expect(byTestId('vault-reset-error')?.textContent).toContain(
      'vault_error_wrong_password',
    );

    await type('vault-reset-password', 'login-alice');
    await click('vault-reset-submit');
    await until(() => phase() === 'new', 'the setup form');
    expect(world.server.items.size).toBe(0);
    expect(world.server.users.get(1)!.keyset).toBeNull();
  });
});

describe('items', () => {
  it('stores a login: only ciphertext reaches the server, the list shows no secret', async () => {
    await setUp();
    const id = await addItem({
      name: 'Kundenportal',
      username: 'technik@progeo.example',
      password: PASSWORD,
      urls: 'https://portal.example.com/login',
      notes: 'PIN 2468',
    });

    const row = byTestId('vault-item', id)!.closest('[role="row"]')!;
    expect(row.textContent).toContain('Kundenportal');
    expect(row.textContent).toContain('technik@progeo.example');
    expect(row.textContent).toContain('portal.example.com');
    expect(document.body.textContent).not.toContain(PASSWORD);

    const everything = world.server.everything();
    for (const secret of [
      PASSWORD,
      'Kundenportal',
      'technik@progeo.example',
      'portal.example.com',
      'PIN 2468',
    ]) {
      expect(everything).not.toContain(secret);
    }
    // The list came without any secret - none was fetched for it.
    expect(world.server.audit.map(([action]) => action)).not.toContain(
      'item_secret_read',
    );
  });

  it('shows the password of an item only when asked, and copies it for a while only', async () => {
    await setUp();
    const id = await addItem({ name: 'Kundenportal', password: PASSWORD });

    await click('vault-item', id);
    await until(() => byTestId('vault-item-password'), 'the item');
    const field = byTestId<HTMLInputElement>('vault-item-password')!;
    expect(field.type).toBe('password');
    expect(field.value).toBe(PASSWORD);
    // Fetching the secret is in the audit log.
    expect(
      world.server.audit.filter(([action]) => action === 'item_secret_read'),
    ).toHaveLength(1);

    await click('vault-item-copy-password');
    expect(clipboard).toEqual([PASSWORD]);
    expect(messages().join()).toContain('vault_copied_secret {"seconds":30}');

    // Locking empties the clipboard and takes the secret off the page.
    await click('vault-lock');
    await until(() => clipboard.length === 2, 'the clipboard to be emptied');
    expect(clipboard).toEqual([PASSWORD, '']);
    expect(byTestId('vault-item-modal')).toBeNull();
    expect(document.body.innerHTML).not.toContain(PASSWORD);
  });

  it('copies user name and password from the list - the password with one audited request', async () => {
    await setUp();
    const id = await addItem({
      name: 'Kundenportal',
      username: 'technik',
      password: PASSWORD,
    });
    await click('vault-copy-username', id);
    expect(clipboard).toEqual(['technik']);
    await click('vault-copy-password', id);
    await until(() => clipboard.length === 2, 'the copy');
    expect(clipboard[1]).toBe(PASSWORD);
    expect(document.body.innerHTML).not.toContain(PASSWORD);
    expect(
      world.server.audit.filter(([action]) => action === 'item_secret_read'),
    ).toHaveLength(1);
  });

  it('changes and deletes an item', async () => {
    await setUp();
    const id = await addItem({ name: 'Kundenportal', password: PASSWORD });

    await click('vault-item', id);
    await until(() => byTestId('vault-item-name'), 'the item');
    await type('vault-item-name', 'Kundenportal neu');
    await click('vault-item-save');
    await until(() => !byTestId('vault-item-modal'), 'the dialog to close');
    await until(
      () => byTestId('vault-item', id)?.textContent === 'Kundenportal neu',
      'the new name',
    );
    expect(world.server.items.get(id)!.version).toBe(2);

    await click('vault-item', id);
    await until(() => byTestId('vault-item-delete'), 'the item');
    await click('vault-item-delete');
    await click('vault-item-delete-dialog-confirm');
    await until(() => !byTestId('vault-item', id), 'the item to go');
    expect(world.server.items.size).toBe(0);
  });

  it('does not overwrite what someone else saved meanwhile', async () => {
    await setUp();
    const id = await addItem({ name: 'Kundenportal', password: PASSWORD });
    await click('vault-item', id);
    await until(() => byTestId('vault-item-name'), 'the item');

    world.server.items.get(id)!.version = 2; // saved from another device
    await type('vault-item-name', 'Meine Fassung');
    await click('vault-item-save');
    await until(() => byTestId('vault-item-error'), 'the conflict');
    expect(byTestId('vault-item-error')?.textContent).toContain(
      'vault_error_version_conflict',
    );
    expect(byTestId('vault-item-reload')).not.toBeNull();
    expect(byTestId('vault-item-modal')).not.toBeNull();
  });

  it('makes links of web addresses only - an address is data, never code', async () => {
    await setUp();
    await click('vault-item-new');
    await type(
      'vault-item-urls',
      'https://portal.example.com/login\njavascript:alert(document.cookie)\nintern.example.com',
    );
    const links = [
      ...document.body.querySelectorAll<HTMLAnchorElement>(
        '[data-testid="vault-item-open"]',
      ),
    ];
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      'https://portal.example.com/login',
      'https://intern.example.com',
    ]);
    for (const link of links) {
      expect(link.rel).toBe('noopener noreferrer');
      expect(link.target).toBe('_blank');
    }
  });

  it('generates a password with the browser CSPRNG', async () => {
    await setUp();
    await click('vault-item-new');
    const random = vi.spyOn(Math, 'random');
    await click('vault-item-generate');
    await click('vault-generator-use');
    const generated = valueOf('vault-item-password');
    expect(generated).toHaveLength(24);
    await click('vault-generator-set', 'symbols');
    await click('vault-generator-set', 'upper');
    await click('vault-generator-set', 'lower');
    await click('vault-generator-use');
    expect(valueOf('vault-item-password')).toMatch(/^[0-9]{24}$/);
    expect(random).not.toHaveBeenCalled();
    random.mockRestore();
  });

  it('shows the current one-time code of a stored secret', async () => {
    await setUp();
    await click('vault-item-new');
    await type('vault-item-totp', 'kein geheimnis!');
    expect(byTestId('vault-item-totp-invalid')).not.toBeNull();
    await type('vault-item-totp', 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(
      byTestId('vault-item-totp-code')?.querySelector('code')?.textContent,
    ).toMatch(/^[0-9]{6}$/);
    // The secret itself stays hidden.
    expect(byTestId<HTMLInputElement>('vault-item-totp')!.type).toBe(
      'password',
    );
  });
});

describe('importing from the browser', () => {
  /** As Chrome and Edge export their saved passwords. */
  const EXPORT = [
    'name,url,username,password,note',
    'portal.progeo.com,https://portal.progeo.com/login,technik@progeo.com,Browser-Passwort-alt-1,',
    'lieferant.test,https://lieferant.test/,einkauf,Lieferanten-Passwort-2,Kundennummer 4711',
    'wetter.test,https://wetter.test/,technik@progeo.com,Wetter-Passwort-3,',
  ].join('\n');
  const IMPORTED = [
    'Browser-Passwort-alt-1',
    'Lieferanten-Passwort-2',
    'Wetter-Passwort-3',
  ];

  /** Pick a file in a file field as a user does. */
  const chooseFile = async (id: string, name: string, text: string) => {
    const input = byTestId<HTMLInputElement>(id)!;
    await act(async () => {
      Object.defineProperty(input, 'files', {
        configurable: true,
        value: [new File([text], name, { type: 'text/csv' })],
      });
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
  };

  it('takes the logins of a browser’s export: listed without a password, encrypted here, a known one left out', async () => {
    await setUp();
    await addItem({
      name: 'Kundenportal',
      username: 'technik@progeo.com',
      password: PASSWORD,
      urls: 'https://portal.progeo.com/login',
    });

    await click('vault-import-open');
    await chooseFile('vault-import-file', 'Chrome-Passwörter.csv', EXPORT);
    await until(
      () => byTestId('vault-import-review'),
      'the logins of the file',
    );
    expect(keysOf('vault-import-row')).toHaveLength(3);
    // The portal's login is in the vault already: shown, not ticked.
    expect(keysOf('vault-import-exists')).toEqual(['0']);
    for (const password of IMPORTED) {
      expect(document.body.textContent).not.toContain(password);
    }

    await click('vault-import-submit');
    await until(() => byTestId('vault-import-done'), 'the import');
    expect(byTestId('vault-import-result')!.textContent).toContain('"count":2');
    expect(world.server.items.size).toBe(3);

    // Nothing of the file reached the server as it was.
    const everything = world.server.everything();
    for (const secret of [
      ...IMPORTED,
      'lieferant.test',
      'einkauf',
      'Kundennummer 4711',
    ]) {
      expect(everything).not.toContain(secret);
    }
    // What was stored opens with the user's keys, like an item typed in.
    const reader = new VaultClient(
      world.server.transportFor(1),
      1,
      memoryPins(),
      KDF_FLOOR,
    );
    await reader.unlock(MASTER);
    const supplier = (await reader.items(personalId())).find(
      (item) => item.meta?.name === 'lieferant.test',
    )!;
    expect(supplier.meta).toEqual({
      name: 'lieferant.test',
      username: 'einkauf',
      urls: ['https://lieferant.test/'],
    });
    expect((await reader.item(supplier.id)).secret).toEqual({
      password: 'Lieferanten-Passwort-2',
      notes: 'Kundennummer 4711',
    });
    expect((await reader.lookup('https://wetter.test/login')).length).toBe(1);

    await click('vault-import-close');
    await until(
      () => keysOf('vault-item').length === 3,
      'the imported items in the list',
    );
    expect(document.body.textContent).not.toContain('Wetter-Passwort-3');
  });

  it('takes no file that is something else', async () => {
    await setUp();
    await click('vault-import-open');
    await chooseFile(
      'vault-import-file',
      'Umsatz.csv',
      'Datum;Betrag\n1.1.2026;12,50',
    );
    await until(() => byTestId('vault-import-problem'), 'the refusal');
    expect(byTestId('vault-import-problem')!.textContent).toBe(
      'vault_import_problem_unreadable',
    );
    expect(byTestId('vault-import-submit')).toBeNull();
    expect(world.server.items.size).toBe(0);
  });
});

describe('logins for a website', () => {
  it('finds the items for an address without telling the server the address', async () => {
    await setUp();
    const id = await addItem({
      name: 'Kundenportal',
      username: 'technik',
      password: PASSWORD,
      urls: 'https://example.com',
    });
    await addItem({ name: 'Anderes', urls: 'https://anderswo.example.org' });
    const before = world.server.requests.length;

    await type('vault-lookup-address', 'https://login.example.com/start?x=1');
    await click('vault-lookup-submit');
    await until(() => byTestId('vault-lookup-results'), 'the result');
    expect(keysOf('vault-found')).toEqual([id]);
    expect(byTestId('vault-found', id)?.textContent).toContain('Kundenportal');

    const asked = JSON.stringify(world.server.requests.slice(before));
    expect(asked).toContain('lookup/');
    expect(asked).not.toContain('example.com');
    expect(asked).not.toContain('login.');
    // No secret was fetched for the search.
    expect(world.server.audit.map(([action]) => action)).not.toContain(
      'item_secret_read',
    );

    await type('vault-lookup-address', 'https://evil-example.com/');
    await click('vault-lookup-submit');
    await until(() => byTestId('vault-lookup-none'), 'the empty result');
    expect(keysOf('vault-found')).toEqual([]);
  });
});

describe('sharing', () => {
  /** Alice (the page) with a shared vault "Technik" - its id. */
  const withShared = async () => {
    await setUp();
    await click('vault-new');
    await type('vault-new-name', 'Technik');
    await click('vault-new-submit');
    await until(
      () =>
        [...world.server.vaults.values()].some(
          (vault) => vault.kind === 'shared',
        ),
      'the vault',
    );
    const id = [...world.server.vaults.values()].find(
      (vault) => vault.kind === 'shared',
    )!.id;
    await until(
      () =>
        byTestId('vault-entry', id)?.getAttribute('aria-current') === 'true',
      'the vault to be picked',
    );
    return id;
  };

  const openMembers = async () => {
    await click('vault-members-open');
    await until(() => keysOf('vault-member').length > 0, 'the members');
  };

  it('creates a shared vault whose name the server cannot read', async () => {
    const id = await withShared();
    expect(byTestId('vault-entry', id)?.textContent).toContain('Technik');
    expect(byTestId('vault-role')?.textContent).toBe('vault_role_manager');
    expect(world.server.everything()).not.toContain('Technik');
  });

  it('offers no shared vaults to a user without the right to share', async () => {
    world.server.users.get(1)!.share = false;
    await setUp();
    expect(byTestId('vault-new')).toBeNull();
  });

  it('adds a colleague and hands them the key - signed, for their keys only', async () => {
    const bob = await colleague(2, 'bob');
    const id = await withShared();
    await addItem({ name: 'Router', password: PASSWORD });
    await openMembers();

    await choose('vault-member-add-user', '2');
    await choose('vault-member-add-role', 'editor');
    await click('vault-member-add-submit');
    await until(() => keysOf('vault-member').length === 2, 'the new member');
    expect(byTestId('vault-member-pending', 2)).toBeNull();

    // Bob can read it with his own keys.
    const items = await bob.items(id);
    expect(items.map((item) => item.meta?.name)).toEqual(['Router']);
    expect((await bob.item(items[0].id)).secret?.password).toBe(PASSWORD);
    expect((await bob.vaults()).find((vault) => vault.id === id)).toMatchObject(
      {
        name: 'Technik',
        role: 'editor',
      },
    );
  });

  it('adds a colleague without a vault as waiting, and hands the key over later', async () => {
    world.server.addUser(3, 'carol');
    const id = await withShared();
    await openMembers();
    await choose('vault-member-add-user', '3');
    await click('vault-member-add-submit');
    await until(
      () => byTestId('vault-member-pending', 3),
      'the waiting member',
    );
    expect(byTestId('vault-member-pending', 3)?.textContent).toBe(
      'vault_key_not_enrolled',
    );
    expect(byTestId('vault-member-grant', 3)).toBeNull();
    await click('vault-members-modal'); // nothing happens by a stray click
    expect(world.server.vaults.get(id)!.members.get(3)!.wrapped_key).toBe('');
  });

  it('does not hand a key to keys the server swapped in for a colleague', async () => {
    const bob = await colleague(2, 'bob');
    const id = await withShared();
    await openMembers();
    await choose('vault-member-add-user', '2');
    await click('vault-member-add-submit');
    await until(() => keysOf('vault-member').length === 2, 'the new member');
    const known = bob.fingerprint!;

    // Bob "starts over" - or the server puts keys of its own in his place.
    await bob.resetOwn('login-bob', false);
    await bob.enroll('bob-ein-neues-Hauptpasswort-lang');
    expect(bob.fingerprint).not.toBe(known);

    // The page is opened anew: Bob waits for the key, his keys are not the known ones.
    await act(async () => {
      byTestId('vault-members-modal')!
        .querySelector<HTMLButtonElement>('.btn-close')!
        .click();
    });
    await openMembers();
    expect(byTestId('vault-member-trust', 2)?.dataset.trust).toBe('changed');

    await click('vault-member-grant', 2);
    await until(() => byTestId('vault-keycheck'), 'the question');
    expect(
      byTestId('vault-keycheck-known')?.textContent?.replace(/ /g, ''),
    ).toBe(known);
    expect(
      byTestId('vault-keycheck-shown')?.textContent?.replace(/ /g, ''),
    ).toBe(bob.fingerprint);
    // Nothing was handed over by asking.
    expect(world.server.vaults.get(id)!.members.get(2)!.wrapped_key).toBe('');

    // Not accepted: still nothing.
    await click('vault-keycheck-cancel');
    expect(world.server.vaults.get(id)!.members.get(2)!.wrapped_key).toBe('');

    // Compared with Bob and accepted: now the key goes to the new keys.
    await click('vault-member-grant', 2);
    await until(() => byTestId('vault-keycheck'), 'the question');
    await click('vault-keycheck-confirm');
    await until(
      () => byTestId('vault-member-trust', 2) === null,
      'the keys to be known',
    );
    await click('vault-member-grant', 2);
    await until(
      () => world.server.vaults.get(id)!.members.get(2)!.wrapped_key !== '',
      'the key',
    );
    expect((await bob.vaults()).find((vault) => vault.id === id)?.name).toBe(
      'Technik',
    );
  });

  it('takes access away and renews the key afterwards', async () => {
    const bob = await colleague(2, 'bob');
    const id = await withShared();
    await addItem({ name: 'Router', password: PASSWORD });
    await openMembers();
    await choose('vault-member-add-user', '2');
    await click('vault-member-add-submit');
    await until(() => keysOf('vault-member').length === 2, 'the new member');

    await click('vault-member-remove', 2);
    await click('vault-members-confirm-confirm');
    await until(() => keysOf('vault-member').length === 1, 'the member to go');
    expect(byTestId('vault-rotation-required')).not.toBeNull();
    await expect(bob.items(id)).rejects.toMatchObject({ code: 'not_found' });

    await click('vault-rotate');
    await click('vault-members-confirm-confirm');
    await until(() => !byTestId('vault-rotation-required'), 'the new key');
    expect(world.server.vaults.get(id)!.key_version).toBe(2);
    expect(world.server.vaults.get(id)!.rotation_required).toBe(false);
  });

  it('lets a reader read and copy, not change', async () => {
    const bob = await colleague(2, 'bob');
    const shared = await bob.createVault('Lieferanten');
    const item = await bob.createItem(
      shared,
      { name: 'Großhandel', username: 'einkauf' },
      { password: PASSWORD },
    );
    world.server.addUser(1, 'alice');
    await setUp();
    const alice = (await bob.directory()).find((user) => user.user_id === 1)!;
    await bob.addMember(shared, alice, 'reader');

    // The page of Alice, loaded anew.
    act(() => root.unmount());
    root = createRoot(container);
    await render();
    await until(() => byTestId('vault-entry', shared), 'the shared vault');
    await click('vault-entry', shared);
    await until(() => byTestId('vault-item', item), 'its items');
    expect(byTestId('vault-role')?.textContent).toBe('vault_role_reader');
    expect(byTestId('vault-item-new')).toBeNull();
    expect(byTestId('vault-import-open')).toBeNull();

    await click('vault-item', item);
    await until(() => byTestId('vault-item-password'), 'the item');
    expect(valueOf('vault-item-password')).toBe(PASSWORD);
    expect(byTestId<HTMLInputElement>('vault-item-name')!.readOnly).toBe(true);
    expect(byTestId('vault-item-save')).toBeNull();
    expect(byTestId('vault-item-delete')).toBeNull();
    expect(byTestId('vault-item-generate')).toBeNull();
    expect(byTestId('vault-item-read-only')).not.toBeNull();
  });

  it('shows a member who waits for the key what to do - and no item', async () => {
    const bob = await colleague(2, 'bob');
    const shared = await bob.createVault('Lieferanten');
    await bob.createItem(
      shared,
      { name: 'Großhandel' },
      { password: PASSWORD },
    );
    await bob.addMember(shared, { user_id: 1, keys: null }, 'reader');

    await setUp();
    await click('vault-entry', shared);
    await until(() => byTestId('vault-pending'), 'the hint');
    expect(byTestId('vault-items')).toBeNull();
    expect(byTestId('vault-item-new')).toBeNull();
    expect(byTestId('vault-import-open')).toBeNull();
    expect(byTestId('vault-entry', shared)?.textContent).toContain(
      'vault_name_unreadable',
    );
  });

  it('does not use a vault key the server slipped in without a valid grant', async () => {
    const bob = await colleague(2, 'bob');
    const shared = await bob.createVault('Lieferanten');
    await bob.createItem(
      shared,
      { name: 'Großhandel' },
      { password: PASSWORD },
    );
    await setUp();
    const alice = (await bob.directory()).find((user) => user.user_id === 1)!;
    await bob.addMember(shared, alice, 'reader');
    // The server exchanges the signature of the grant.
    const member = world.server.vaults.get(shared)!.members.get(1)!;
    member.grant_signature = world.server.vaults
      .get(personalId())!
      .members.get(1)!.grant_signature;

    act(() => root.unmount());
    root = createRoot(container);
    await render();
    await until(() => byTestId('vault-entry', shared), 'the shared vault');
    await click('vault-entry', shared);
    await until(() => byTestId('vault-problem'), 'the refusal');
    expect(byTestId('vault-problem')?.textContent).toContain(
      'vault_error_bad_grant',
    );
    expect(byTestId('vault-items')).toBeNull();
    expect(document.body.textContent).not.toContain('Großhandel');
  });
});

describe('closing by itself', () => {
  it('locks when idle and leaves no secret on the page', async () => {
    world.server.policy.session.idle_seconds = 1;
    await setUp();
    const id = await addItem({ name: 'Kundenportal', password: PASSWORD });
    await click('vault-item', id);
    await until(() => byTestId('vault-item-password'), 'the item');
    await click('vault-item-password-reveal');
    expect(byTestId<HTMLInputElement>('vault-item-password')!.type).toBe(
      'text',
    );

    await until(() => phase() === 'locked', 'the lock', 5_000);
    expect(byTestId('vault-locked-by')?.textContent).toBe(
      'vault_locked_by_idle',
    );
    expect(byTestId('vault-item-modal')).toBeNull();
    expect(document.body.innerHTML).not.toContain(PASSWORD);
    expect(document.body.textContent).not.toContain('Kundenportal');
    expect(world.server.sessions.size).toBe(0);
  });

  it('shows the lock when the server ended the session', async () => {
    await setUp();
    world.server.sessions.clear();
    await click('vault-item-new');
    await type('vault-item-name', 'Kundenportal');
    await click('vault-item-save');
    await until(() => phase() === 'locked', 'the lock');
    expect(byTestId('vault-locked-by')?.textContent).toBe(
      'vault_locked_by_server',
    );
  });

  it('stays open while the user moves through the portal - and is closed by the logout', async () => {
    await setUp();
    act(() => root.unmount());
    root = createRoot(container);
    await render();
    expect(phase()).toBe('unlocked');

    act(() => root.unmount());
    leaveVault(); // CoreAuthProvider's logout
    await pause(0);
    expect(world.server.sessions.size).toBe(0);
    root = createRoot(container);
    await render();
    expect(phase()).toBe('locked');
  });

  it('never shows one user the open vault of another at the same browser', async () => {
    await setUp();
    await addItem({ name: 'Kundenportal', password: PASSWORD });
    world.server.addUser(2, 'bob');
    world.userId = 2;
    act(() => root.unmount());
    root = createRoot(container);
    await render();
    // Without a logout in between (that one also ends the session on the
    // server): the keys and the session token of Alice are forgotten here.
    expect(phase()).toBe('new');
    expect(document.body.textContent).not.toContain('Kundenportal');
    expect(byTestId('vault-entry')).toBeNull();
  });

  it('keeps nothing secret in the storages of the browser', async () => {
    await setUp();
    await addItem({ name: 'Kundenportal', password: PASSWORD });
    const stored = JSON.stringify([
      { ...window.localStorage },
      { ...window.sessionStorage },
      document.cookie,
    ]);
    for (const secret of [MASTER, PASSWORD, 'Kundenportal']) {
      expect(stored).not.toContain(secret);
    }
    const session = [...world.server.sessions.keys()][0];
    expect(stored).not.toContain(session);
    // Only the id this browser is known again by (no secret: device.ts)
    // and the fingerprints of keys seen.
    expect(Object.keys(window.localStorage).sort()).toEqual([
      'vaultDevice',
      'vaultKeyPins:1',
    ]);
  });

  it('locks every device from the settings', async () => {
    await setUp();
    const other = new VaultClient(
      world.server.transportFor(1),
      1,
      memoryPins(),
      KDF_FLOOR,
    );
    await other.unlock(MASTER);
    expect(world.server.sessions.size).toBe(2);

    await click('vault-settings-open');
    expect(
      byTestId('vault-own-fingerprint')?.textContent?.replace(/ /g, ''),
    ).toBe(other.fingerprint);
    await click('vault-lock-everywhere');
    await until(() => phase() === 'locked', 'the lock');
    await until(() => world.server.sessions.size === 0, 'the sessions to end');
  });

  it('changes the master password in the settings', async () => {
    await setUp();
    const next = 'Ein-anderes-Hauptpasswort-9000';
    await click('vault-settings-open');
    await type('vault-master-current', MASTER);
    await type('vault-master-next', next);
    await type('vault-master-next-repeat', next);
    await click('vault-master-change-submit');
    await until(
      () => messages().some((text) => text.startsWith('vault_master_changed')),
      'the change',
    );
    expect(world.server.everything()).not.toContain(next);

    await act(async () => {
      byTestId('vault-settings')!
        .querySelector<HTMLButtonElement>('.btn-close')!
        .click();
    });
    await click('vault-lock');
    await type('vault-unlock-password', MASTER);
    await click('vault-unlock-submit');
    await until(() => byTestId('vault-error'), 'the refusal');
    await type('vault-unlock-password', next);
    await click('vault-unlock-submit');
    await until(() => phase() === 'unlocked', 'the open vault');
  });
});

describe('noticing someone else at the vault', () => {
  /** The same user at another browser - a stranger with the login, as far as the page knows. */
  const elsewhere = (client: 'portal' | 'extension' = 'portal') =>
    new VaultClient(world.server.transportFor(1), 1, memoryPins(), KDF_FLOOR, {
      device: newDeviceId(),
      client,
    });
  const unlockHere = async () => {
    await type('vault-unlock-password', MASTER);
    await click('vault-unlock-submit');
    await until(() => phase() === 'unlocked', 'the open vault');
  };
  const actions = () =>
    [
      ...document.body.querySelectorAll<HTMLElement>(
        '[data-testid="vault-activity-entry"]',
      ),
    ].map((element) => element.dataset.action);

  it('names this browser to the server - by an id that is kept, and known again', async () => {
    await setUp();
    const device = window.localStorage.getItem('vaultDevice')!;
    expect(device).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect([...world.server.devices.get(1)!]).toEqual([device]);
    const sent = world.server.requests.filter((request) =>
      ['keys/enroll/', 'keys/unlock/'].includes(request.path),
    );
    expect(sent.map((request) => request.body)).toEqual([
      expect.objectContaining({ device, client: 'portal' }),
      expect.objectContaining({ device, client: 'portal' }),
    ]);
    // The first unlock has nothing to tell.
    expect(byTestId('vault-notice-last')).toBeNull();
    expect(byTestId('vault-notice-new-device')).toBeNull();

    await click('vault-lock');
    await unlockHere();
    expect(window.localStorage.getItem('vaultDevice')).toBe(device);
    expect(byTestId('vault-notice-new-device')).toBeNull();
    expect(byTestId('vault-notice-failed')).toBeNull();
    const last = byTestId('vault-notice-last')!.textContent!;
    expect(last).toContain('vault_notice_last_unlock');
    expect(last).toContain('Firefox 133 · Windows');
    expect(last).toContain('192.0.2.7');
    expect(last).toContain('vault_activity_this_device');
    expect(duplicateTestIds(document.body)).toEqual([]);
  });

  it('says after unlocking that the master password was tried wrongly meanwhile', async () => {
    await setUp();
    await click('vault-lock');
    const stranger = elsewhere();
    for (const guess of [
      'geraten-und-falsch-0001',
      'geraten-und-falsch-0002',
    ]) {
      await expect(stranger.unlock(guess)).rejects.toThrow();
    }

    await unlockHere();
    expect(byTestId('vault-notice-failed')?.textContent).toContain(
      'vault_notice_failed {"count":2}',
    );
    // Told once: the next unlock starts counting anew.
    await click('vault-lock');
    await unlockHere();
    expect(byTestId('vault-notice-failed')).toBeNull();
  });

  it('says after unlocking that the vault was last opened from another browser', async () => {
    await setUp();
    await click('vault-lock');
    await elsewhere('extension').unlock(MASTER);

    await unlockHere();
    const last = byTestId('vault-notice-last')!.textContent!;
    expect(last).toContain('vault_activity_other_device');
    expect(last).toContain('vault_activity_extension');
    expect(last).not.toContain('vault_activity_this_device');
    // This browser itself is known.
    expect(byTestId('vault-notice-new-device')).toBeNull();
  });

  it('says so when the server did not know this browser - a mail went out', async () => {
    await setUp();
    await click('vault-lock');
    // As after a new master password set elsewhere: every other browser is forgotten.
    world.server.devices.set(1, new Set());

    await unlockHere();
    expect(byTestId('vault-notice-new-device')?.textContent).toBe(
      'vault_notice_new_device',
    );
    await click('vault-lock');
    await unlockHere();
    expect(byTestId('vault-notice-new-device')).toBeNull();
  });

  it('lists where the vault is open and what happened with the account - and locks everywhere', async () => {
    await setUp();
    const id = await addItem({ name: 'Kundenportal', password: PASSWORD });
    await click('vault-copy-password', id);
    await until(() => clipboard.length === 1, 'the copy');
    await elsewhere().unlock(MASTER);
    // Somebody else's doings are not the user's activity.
    await colleague(2, 'bob');

    await click('vault-activity-open');
    await until(() => byTestId('vault-activity-entries'), 'the activity');
    expect(keysOf('vault-session')).toHaveLength(2);
    expect(
      byTestId('vault-sessions')!.textContent!.split(
        'vault_activity_this_session',
      ),
    ).toHaveLength(2);
    expect(actions().sort()).toEqual([
      'item_created',
      'item_secret_read',
      'unlocked',
      'unlocked',
      'vault_created',
    ]);
    const shown = byTestId('vault-activity')!.textContent!;
    expect(shown).toContain('Firefox 133 · Windows');
    expect(shown).toContain(`vault_audit_item {"id":"${id.slice(0, 8)}"}`);
    // No secret on the way.
    expect(shown).not.toContain(PASSWORD);
    expect(duplicateTestIds(document.body)).toEqual([]);

    await click('vault-activity-lock-everywhere');
    await until(() => phase() === 'locked', 'the lock');
    // Bob's session is none of this user's.
    await until(
      () => ![...world.server.sessions.values()].includes(1),
      'the sessions to end',
    );
    expect(world.server.sessions.size).toBe(1);
    expect(byTestId('vault-activity')).toBeNull();
  });

  it('opens the activity from the note after an unlock', async () => {
    await setUp();
    await click('vault-lock');
    await unlockHere();
    await click('vault-notice-open');
    await until(() => byTestId('vault-activity-entries'), 'the activity');
    expect(actions()).toContain('unlocked');
  });

  it('lays a decoy: an item like any other - until someone opens it', async () => {
    await setUp();
    await click('vault-item-new');
    await type('vault-item-name', 'Bank Zugang alt');
    await type('vault-item-password', PASSWORD);
    expect(byTestId('vault-item-decoy-hint')).toBeNull();
    await click('vault-item-decoy');
    expect(byTestId('vault-item-decoy-hint')?.textContent).toBe(
      'vault_item_decoy_hint',
    );
    await click('vault-item-save');
    await until(() => !byTestId('vault-item-modal'), 'the dialog to close');
    const id = [...world.server.items.keys()][0];
    await until(() => byTestId('vault-item', id), 'the item in the list');
    expect([...world.server.decoys]).toEqual([id]);

    // Nothing tells it apart: not the list, not what the server answers.
    const plain = await addItem({ name: 'Kundenportal', password: PASSWORD });
    const rows = [id, plain].map((item) =>
      byTestId('vault-item', item)!
        .closest('[role="row"]')!
        .innerHTML.split(item)
        .join('')
        .replace('Bank Zugang alt', '')
        .replace('Kundenportal', ''),
    );
    expect(rows[0]).toBe(rows[1]);
    expect(document.body.innerHTML).not.toContain('decoy');

    await click('vault-item', id);
    await until(() => byTestId('vault-item-password'), 'the item');
    // Answered like any item - and never to be marked or unmarked afterwards.
    expect(valueOf('vault-item-password')).toBe(PASSWORD);
    expect(byTestId('vault-item-decoy')).toBeNull();
    expect(world.server.audit.map(([action]) => action)).toContain(
      'alert_decoy_read',
    );
    // The alarm ended every unlocked session: the next step meets the lock.
    expect(world.server.sessions.size).toBe(0);
    await click('vault-item-save');
    await until(() => phase() === 'locked', 'the lock');
    expect(byTestId('vault-locked-by')?.textContent).toBe(
      'vault_locked_by_server',
    );
    expect(document.body.innerHTML).not.toContain(PASSWORD);
  });

  it('makes no decoy unasked: the box starts unticked and nothing is sent', async () => {
    await setUp();
    await click('vault-item-new');
    expect(byTestId<HTMLInputElement>('vault-item-decoy')!.checked).toBe(false);
    await type('vault-item-name', 'Kundenportal');
    await click('vault-item-save');
    await until(() => !byTestId('vault-item-modal'), 'the dialog to close');
    expect(world.server.decoys.size).toBe(0);
    expect(world.server.everything()).not.toContain('decoy');
  });
});
