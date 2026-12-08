import { beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryPins, type PinStore } from '../../../src/main/vault/pins';
import { VaultApiError } from '../../../src/main/vault/vaultApi';
import { VaultClient } from '../../../src/main/vault/vaultClient';
import { KDF_FLOOR } from '../../../src/main/vault/vaultCrypto';
import { FakeVaultServer } from '../../../src/main/vault/vaultServer.fixtures';
import type { Tab } from '../browserApi';
import { fakeBrowser, fakeToken } from '../fakeBrowser.fixtures';
import type { Login, LoginOutcome } from '../portal';
import {
  clearSnapshot,
  deadlineOf,
  deviceId,
  IDLE_ALARM,
  readSnapshot,
  saveSnapshot,
  type Snapshot,
} from '../store';
import {
  type Env,
  type FillOutcome,
  PopupController,
  type State,
} from './controller';

// Key derivations take their time, more so when every spec file runs at once.
vi.setConfig({ testTimeout: 60_000 });

/**
 * The popup against a stand-in server (vaultServer.fixtures.ts) with the
 * real cryptography and the real storage code: what a user can do in it -
 * and what must not happen: a secret fetched before the user picked a
 * login, a login filled into another site than the one it is saved for,
 * keys kept anywhere but in the browser's memory.
 */

const MASTER = 'Tresor-Hauptpasswort-Äpfel-4711';
const PASSWORD = 'Portal-Passwort-geheim-0815';
const PORTAL_LOGIN = 'https://portal.progeo.com/login';
const TAB_ID = 7;

let server: FakeVaultServer;
let browser: ReturnType<typeof fakeBrowser>;
let login: Login | null;
let tab: Tab | null;
let pins: PinStore;
let inject: ReturnType<typeof vi.fn<Env['inject']>>;
let portalLogin: ReturnType<typeof vi.fn<Env['login']>>;
let env: Env;
/** The portal's own client of the same user: what was saved there. */
let inPortal: VaultClient;
let itemId: string;

const personalVault = async (client: VaultClient) =>
  (await client.vaults()).find((vault) => vault.kind === 'personal')!.id;

const opened = async () => {
  const controller = new PopupController(env);
  await controller.start();
  return controller;
};

const unlocked = async () => {
  const controller = await opened();
  await controller.unlock(MASTER);
  return controller;
};

const stateOf = <View extends State['view']>(
  controller: PopupController,
  view: View,
) => {
  const state = controller.getState();
  expect(state.view).toBe(view);
  return state as Extract<State, { view: View }>;
};

const storedSnapshot = () =>
  browser.storage.session.values.get('vaultUnlocked') as Snapshot | undefined;

const secretsRead = () =>
  server.audit.filter(([action]) => action === 'item_secret_read').length;

/** The unlocked sessions besides the one of the portal's client (inPortal). */
const extensionSessions = () => server.sessions.size - 1;

const requestsTo = (path: string) =>
  server.requests.filter((request) => request.path.startsWith(path)).length;

const failure = async (run: Promise<unknown>): Promise<string> => {
  try {
    await run;
  } catch (error) {
    if (error instanceof VaultApiError) {
      return error.code;
    }
    throw error;
  }
  return 'accepted';
};

beforeEach(async () => {
  server = new FakeVaultServer();
  browser = fakeBrowser();
  server.addUser(1, 'anna');
  inPortal = new VaultClient(
    server.transportFor(1),
    1,
    memoryPins(),
    KDF_FLOOR,
  );
  await inPortal.enroll(MASTER);
  const vaultId = await personalVault(inPortal);
  itemId = await inPortal.createItem(
    vaultId,
    {
      name: 'Kundenportal',
      username: 'technik@progeo.com',
      urls: [PORTAL_LOGIN],
    },
    { password: PASSWORD },
  );
  await inPortal.createItem(
    vaultId,
    {
      name: 'Lieferant',
      username: 'einkauf',
      urls: ['https://lieferant.test'],
    },
    { password: 'Lieferanten-Passwort-1' },
  );
  await inPortal.createItem(
    vaultId,
    { name: 'Alles unter co.uk', username: 'irgendwer', urls: ['co.uk'] },
    { password: 'Suffix-Passwort-1' },
  );

  login = { access: fakeToken(1, 'anna'), refresh: 'refresh-1' };
  tab = { id: TAB_ID, url: PORTAL_LOGIN };
  pins = memoryPins();
  inject = vi.fn<Env['inject']>(async () => ({
    ok: true,
    username: true,
    password: true,
  }));
  portalLogin = vi.fn<Env['login']>(async () => ({ ok: true }));
  env = {
    readLogin: async () => login,
    login: portalLogin,
    logout: vi.fn(async () => {
      login = null;
    }),
    transport: server.transportFor(1),
    loadPins: async () => pins,
    deviceId,
    readSnapshot,
    saveSnapshot,
    clearSnapshot,
    activeTab: async () => tab,
    tab: async (tabId) => (tab?.id === tabId ? tab : null),
    inject,
    kdfLeast: KDF_FLOOR,
  };
});

describe('login and master password', () => {
  it('asks for the portal login first, with the second factor when the portal wants it', async () => {
    login = null;
    const controller = await opened();
    expect(stateOf(controller, 'login').needsOtp).toBe(false);

    portalLogin.mockResolvedValueOnce({ ok: false, reason: 'otp_required' });
    expect(await controller.signIn('anna', 'Login-Passwort-1')).toEqual({
      ok: false,
      reason: 'otp_required',
    });
    expect(stateOf(controller, 'login').needsOtp).toBe(true);

    portalLogin.mockImplementationOnce(async (): Promise<LoginOutcome> => {
      login = { access: fakeToken(1, 'anna'), refresh: 'refresh-1' };
      return { ok: true };
    });
    await controller.signIn('anna', 'Login-Passwort-1', '123456');
    expect(portalLogin).toHaveBeenLastCalledWith(
      'anna',
      'Login-Passwort-1',
      '123456',
    );
    expect(stateOf(controller, 'locked')).toMatchObject({
      username: 'anna',
      lockedBy: null,
    });
  });

  it('sends who has no vault yet to the portal', async () => {
    server.addUser(2, 'ben');
    login = { access: fakeToken(2, 'ben'), refresh: 'refresh-2' };
    env.transport = server.transportFor(2);
    expect(stateOf(await opened(), 'blocked').reason).toBe('not_enrolled');
  });

  it('shows why when the portal refuses or cannot be reached', async () => {
    env.transport = async () => {
      throw new VaultApiError(
        403,
        'permission_required',
        'Missing required permissions',
      );
    };
    const state = stateOf(await opened(), 'blocked');
    expect(state.reason).toBe('error');
    expect((state.error as VaultApiError).code).toBe('permission_required');
  });

  it('goes back to the login when the portal no longer takes it', async () => {
    await unlocked();
    env.transport = async () => {
      throw new VaultApiError(401, 'not_authenticated', 'Please log in.');
    };
    stateOf(await opened(), 'login');
    expect(storedSnapshot()).toBeUndefined();
  });

  it('stays locked with a wrong master password', async () => {
    const controller = await opened();
    stateOf(controller, 'locked');
    expect(await failure(controller.unlock('nicht-das-Hauptpasswort'))).toBe(
      'unlock_failed',
    );
    stateOf(controller, 'locked');
    expect(storedSnapshot()).toBeUndefined();

    await controller.unlock(MASTER);
    stateOf(controller, 'unlocked');
  });
});

describe('the logins for a page', () => {
  it('offers what is saved for the site of the tab - and fetches no secret for that', async () => {
    const state = stateOf(await unlocked(), 'unlocked');
    expect(state.page?.host).toBe('portal.progeo.com');
    expect(state.offers).toEqual([
      {
        id: itemId,
        name: 'Kundenportal',
        username: 'technik@progeo.com',
        vault: null,
      },
    ]);
    expect(secretsRead()).toBe(0);
    expect(JSON.stringify(state)).not.toContain(PASSWORD);
    // The server was asked with tags, never with the address.
    expect(server.everything()).not.toContain('portal.progeo.com');
  });

  it('offers nothing saved for a public suffix, though the portal’s search finds it', async () => {
    const page = 'https://bank.co.uk/login';
    expect(
      (await inPortal.lookup(page)).map((item) => item.meta?.name),
    ).toEqual(['Alles unter co.uk']);
    tab = { id: TAB_ID, url: page };
    const state = stateOf(await unlocked(), 'unlocked');
    expect(state.page?.host).toBe('bank.co.uk');
    expect(state.offers).toEqual([]);
  });

  it('offers nothing on a page without https, and asks the server nothing about it', async () => {
    tab = { id: TAB_ID, url: 'http://portal.progeo.com/login' };
    const controller = await unlocked();
    const state = stateOf(controller, 'unlocked');
    expect(state.page).toBeNull();
    expect(state.offers).toEqual([]);
    expect(requestsTo('lookup/')).toBe(0);
    expect(await controller.fill(itemId)).toEqual({
      ok: false,
      reason: 'moved',
    });
    expect(inject).not.toHaveBeenCalled();
    expect(secretsRead()).toBe(0);
  });
});

describe('filling', () => {
  it('fetches the secret when the user picks a login and puts it into that tab', async () => {
    const controller = await unlocked();
    expect(await controller.fill(itemId)).toEqual({
      ok: true,
      username: true,
      password: true,
    });
    expect(inject).toHaveBeenCalledExactlyOnceWith(
      TAB_ID,
      'https://portal.progeo.com',
      'technik@progeo.com',
      PASSWORD,
    );
    expect(secretsRead()).toBe(1);
  });

  it('fills nothing once the tab shows another site - and fetches no secret', async () => {
    const controller = await unlocked();
    tab = { id: TAB_ID, url: 'https://portal.progeo.com.evil.test/login' };
    expect(await controller.fill(itemId)).toEqual({
      ok: false,
      reason: 'moved',
    });
    tab = null;
    expect(await controller.fill(itemId)).toEqual({
      ok: false,
      reason: 'moved',
    });
    expect(inject).not.toHaveBeenCalled();
    expect(secretsRead()).toBe(0);
  });

  it('fills nothing if the tab left the site while the secret was fetched', async () => {
    const send = env.transport;
    env.transport = async (method, path, body, session) => {
      const answer = await send(method, path, body, session);
      if (path === `items/${itemId}/`) {
        tab = { id: TAB_ID, url: 'https://evil.test/login' };
      }
      return answer;
    };
    const controller = await unlocked();
    expect(await controller.fill(itemId)).toEqual({
      ok: false,
      reason: 'moved',
    });
    expect(secretsRead()).toBe(1);
    expect(inject).not.toHaveBeenCalled();
  });

  it('fills no login that is not saved for the site, whatever id is asked for', async () => {
    const other = (await inPortal.items(await personalVault(inPortal))).find(
      (item) => item.meta?.name === 'Lieferant',
    )!;
    const controller = await unlocked();
    expect(await controller.fill(other.id)).toEqual({
      ok: false,
      reason: 'moved',
    });
    expect(inject).not.toHaveBeenCalled();
  });

  it('passes on what the page said', async () => {
    const outcomes: FillOutcome[] = [
      { ok: false, reason: 'no_field' },
      { ok: false, reason: 'no_access' },
      { ok: true, username: true, password: false },
    ];
    const controller = await unlocked();
    for (const outcome of outcomes) {
      inject.mockResolvedValueOnce(outcome);
      expect(await controller.fill(itemId)).toEqual(outcome);
    }
  });
});

describe('the unlocked vault between two popups', () => {
  it('goes on in the next popup without the master password - kept in the browser’s memory only', async () => {
    await unlocked();
    const snapshot = storedSnapshot()!;
    expect(Object.keys(snapshot).sort()).toEqual([
      'activeAt',
      'expiresAt',
      'idleMs',
      'keys',
      // What the server said at the unlock (no secret).
      'notice',
      'session',
      'userId',
    ]);
    expect(snapshot.idleMs).toBe(900_000);
    expect(browser.alarms.at.get(IDLE_ALARM)).toBe(deadlineOf(snapshot));
    // Nothing of it on disk.
    const onDisk = JSON.stringify([...browser.storage.local.values]);
    expect(onDisk).not.toContain(snapshot.keys);
    expect(onDisk).not.toContain(snapshot.session);

    const unlocks = requestsTo('keys/unlock/');
    const next = await opened();
    expect(stateOf(next, 'unlocked').offers).toHaveLength(1);
    expect(requestsTo('keys/unlock/')).toBe(unlocks);
    expect(await next.fill(itemId)).toMatchObject({ ok: true });
  });

  it('locks when the idle time is over, here and on the server', async () => {
    await unlocked();
    const snapshot = storedSnapshot()!;
    browser.storage.session.values.set('vaultUnlocked', {
      ...snapshot,
      activeAt: snapshot.activeAt - snapshot.idleMs - 1,
    });

    expect(stateOf(await opened(), 'locked').lockedBy).toBe('idle');
    expect(storedSnapshot()).toBeUndefined();
    expect(browser.alarms.at.has(IDLE_ALARM)).toBe(false);
    expect(extensionSessions()).toBe(0);
  });

  it('locks when the server ended the session', async () => {
    await unlocked();
    server.sessions.clear();
    expect(stateOf(await opened(), 'locked').lockedBy).toBe('server');
    expect(storedSnapshot()).toBeUndefined();
  });

  it('locks when the server ends the session while the popup is open', async () => {
    const controller = await unlocked();
    server.sessions.clear();
    expect(await failure(controller.fill(itemId))).toBe('vault_locked');
    expect(stateOf(controller, 'locked').lockedBy).toBe('server');
    expect(storedSnapshot()).toBeUndefined();
    expect(inject).not.toHaveBeenCalled();
  });

  it('does not go on with another user’s vault', async () => {
    await unlocked();
    server.addUser(2, 'ben');
    login = { access: fakeToken(2, 'ben'), refresh: 'refresh-2' };
    env.transport = server.transportFor(2);
    stateOf(await opened(), 'blocked');
    expect(storedSnapshot()).toBeUndefined();
  });

  it('forgets a vault that is left without a login', async () => {
    await unlocked();
    login = null;
    stateOf(await opened(), 'login');
    expect(storedSnapshot()).toBeUndefined();
  });

  it('locks and logs out on request', async () => {
    const controller = await unlocked();
    await controller.lock();
    expect(stateOf(controller, 'locked').lockedBy).toBeNull();
    expect(storedSnapshot()).toBeUndefined();
    expect(extensionSessions()).toBe(0);

    await controller.unlock(MASTER);
    await controller.signOut();
    stateOf(controller, 'login');
    expect(storedSnapshot()).toBeUndefined();
    expect(extensionSessions()).toBe(0);
    expect(env.logout).toHaveBeenCalledOnce();
  });
});

describe('keys of others', () => {
  it('does not use a vault whose granter shows other keys, until the user compared them', async () => {
    server.addUser(2, 'ben');
    const ben = new VaultClient(
      server.transportFor(2),
      2,
      memoryPins(),
      KDF_FLOOR,
    );
    await ben.enroll(MASTER);
    const shared = await ben.createVault('Technik');
    const anna = (await ben.directory()).find((user) => user.user_id === 1)!;
    await ben.addMember(shared, anna, 'reader');
    await ben.createItem(
      shared,
      { name: 'Geteiltes Portal', username: 'team', urls: [PORTAL_LOGIN] },
      { password: 'Team-Passwort-1' },
    );

    const before = stateOf(await unlocked(), 'unlocked');
    expect(before.changes).toEqual([]);
    expect(before.offers.map((offer) => [offer.name, offer.vault])).toEqual([
      ['Geteiltes Portal', 'Technik'],
      ['Kundenportal', null],
    ]);

    // Ben starts over with new keys and shares another vault - or a server
    // that wants in shows keys of its own for him.
    const known = ben.fingerprint;
    await ben.resetOwn('login-ben', true);
    await ben.enroll(MASTER);
    const again = await ben.createVault('Technik neu');
    await ben.addMember(again, anna, 'reader');
    await ben.createItem(
      again,
      { name: 'Neues Portal', username: 'team', urls: [PORTAL_LOGIN] },
      { password: 'Team-Passwort-2' },
    );

    const controller = await opened();
    const after = stateOf(controller, 'unlocked');
    expect(after.offers.map((offer) => offer.name)).toEqual(['Kundenportal']);
    expect(after.changes).toMatchObject([
      { userId: 2, known, shown: { fingerprint: ben.fingerprint } },
    ]);

    // Compared and accepted: what Ben handed over with the new keys counts
    // now - what he signed with the old ones can no longer be verified.
    await controller.acceptKeys(after.changes[0]);
    const accepted = stateOf(controller, 'unlocked');
    expect(accepted.changes).toEqual([]);
    expect(accepted.offers.map((offer) => [offer.name, offer.vault])).toEqual([
      ['Kundenportal', null],
      ['Neues Portal', 'Technik neu'],
    ]);
  });
});

describe('noticing someone else at the vault', () => {
  const unlockBodies = () =>
    server.requests
      .filter((request) => request.path === 'keys/unlock/')
      .map((request) => request.body as Record<string, unknown>);

  it('names itself to the server: as the extension, by an id kept in its storage', async () => {
    const controller = await unlocked();
    const device = browser.storage.local.values.get('vaultDevice') as string;
    expect(device).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // The portal's client of the specs names no browser; the extension does.
    expect(unlockBodies().pop()).toMatchObject({
      device,
      client: 'extension',
    });
    expect([...server.devices.get(1)!]).toEqual([device]);
    // Its first unlock: new to the server, which mails the user.
    expect(stateOf(controller, 'unlocked').notice).toMatchObject({
      new_device: true,
      failed_unlocks: 0,
      last_unlock: { this_device: false },
    });

    await controller.lock();
    await controller.unlock(MASTER);
    expect(browser.storage.local.values.get('vaultDevice')).toBe(device);
    expect(unlockBodies().pop()).toMatchObject({ device });
    expect(stateOf(controller, 'unlocked').notice).toEqual({
      new_device: false,
      failed_unlocks: 0,
      last_unlock: {
        time: server.now,
        ip: '192.0.2.7',
        client: 'extension',
        browser: 'Firefox 133 · Windows',
        this_device: true,
      },
    });
  });

  it('says what happened since the last unlock - wrong master passwords first', async () => {
    const controller = await opened();
    expect(await failure(controller.unlock('nicht-das-Hauptpasswort'))).toBe(
      'unlock_failed',
    );
    expect(await failure(inPortal.unlock('auch-nicht-das-richtige'))).toBe(
      'unlock_failed',
    );
    await controller.unlock(MASTER);
    expect(stateOf(controller, 'unlocked').notice?.failed_unlocks).toBe(2);

    await controller.lock();
    await controller.unlock(MASTER);
    expect(stateOf(controller, 'unlocked').notice?.failed_unlocks).toBe(0);
  });

  it('still says it in the next popup: the note is kept with the unlocked vault, and gone with it', async () => {
    const controller = await unlocked();
    const notice = stateOf(controller, 'unlocked').notice;
    expect(notice).not.toBeNull();
    expect(storedSnapshot()!.notice).toEqual(notice);

    const next = await opened();
    expect(stateOf(next, 'unlocked').notice).toEqual(notice);
    await next.lock();
    expect(storedSnapshot()).toBeUndefined();
  });

  it('counts as new in every popup where the storage keeps nothing', async () => {
    browser.storage.local.set = async () => {
      throw new Error('full');
    };
    await (await unlocked()).lock();
    const controller = await unlocked();
    const [first, second] = unlockBodies().slice(-2);
    expect(first.device).not.toBe(second.device);
    expect(stateOf(controller, 'unlocked').notice?.new_device).toBe(true);
  });
});
