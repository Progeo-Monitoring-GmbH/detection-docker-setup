import { readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { memoryPins } from './pins';
import {
  apiErrorOf,
  SESSION_HEADER,
  type Transport,
  VAULT_BASE,
  VaultApiError,
} from './vaultApi';
import { VaultClient } from './vaultClient';
import { KDF_FLOOR, Refused } from './vaultCrypto';

/**
 * The browser's client against the REAL backend - not the stand-in of the
 * other specs. Started by the backend's test
 * (progeo/vault/tests/test_vault_browser_client.py), which serves its
 * /v1/vault/ over a local port and afterwards looks with its own reference
 * client at what this client left behind. Skipped everywhere else.
 *
 *   VAULT_LIVE_URL    where the backend listens
 *   VAULT_LIVE_FILE   a JSON file both sides read and write: user ids in,
 *                     what was made out
 *   VAULT_LIVE_PHASE  1: this client sets up and shares
 *                     2: it reads what the reference client shared with it
 */

const LIVE = process.env.VAULT_LIVE_URL ?? '';
const FILE = process.env.VAULT_LIVE_FILE ?? '';
const PHASE = process.env.VAULT_LIVE_PHASE ?? '';

const MASTER = 'Browser-Hauptpasswort-Übung-4711';
const MASTER_NEXT = 'Browser-Hauptpasswort-danach-0815';
const META = {
  name: 'Kundenportal',
  username: 'technik@progeo.example',
  urls: ['https://portal.example.com/login'],
};
const SECRET = { password: 'Portal-Passwort-geheim-0815', notes: 'PIN 2468' };

type Shared = {
  users: { alice: number; bob: number; carol: number };
  /** Phase 1 -> backend. */
  browser?: {
    vault: string;
    item: string;
    second: string;
    fingerprint: string;
  };
  /** Backend -> phase 2. */
  reference?: {
    vault: string;
    item: string;
    name: string;
    meta: typeof META;
    secret: typeof SECRET;
  };
};

const read = (): Shared => JSON.parse(readFileSync(FILE, 'utf-8'));

/** The login is the backend test's business: it knows the user by this header. */
const transportFor =
  (userId: number): Transport =>
  async (method, path, body, session) => {
    const response = await fetch(`${LIVE}${VAULT_BASE}${path}`, {
      method: method.toUpperCase(),
      headers: {
        'Content-Type': 'application/json',
        'X-Test-User': String(userId),
        ...(session ? { [SESSION_HEADER]: session } : {}),
      },
      body: method === 'get' ? undefined : JSON.stringify(body ?? {}),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw apiErrorOf({ response: { status: response.status, data } });
    }
    return data;
  };

const clientOf = (userId: number) =>
  new VaultClient(transportFor(userId), userId, memoryPins(), KDF_FLOOR);

const failure = async (run: Promise<unknown>): Promise<string> => {
  try {
    await run;
  } catch (error) {
    if (error instanceof Refused || error instanceof VaultApiError) {
      return error.code;
    }
    throw error;
  }
  return 'accepted';
};

describe.runIf(LIVE && PHASE === '1')(
  'the browser client against the real backend',
  () => {
    it('sets up, shares, rotates and locks - as the backend expects it', async () => {
      const shared = read();
      const { users } = shared;
      const alice = clientOf(users.alice);
      const bob = clientOf(users.bob);

      // -- keys
      const status = await alice.status();
      expect(status).toMatchObject({ enrolled: false, unlocked: false });
      expect(status.policy.suites[0]).toBe(
        'mlkem768x25519-hkdf-sha256-aes256gcm',
      );
      await alice.enroll(MASTER);
      await bob.enroll(`${MASTER}-bob`);
      expect(await alice.status()).toMatchObject({
        enrolled: true,
        unlocked: true,
        fingerprint: alice.fingerprint,
      });
      expect(await failure(alice.enroll(MASTER))).toBe('already_enrolled');
      const [personal] = await alice.vaults();
      expect(personal).toMatchObject({
        kind: 'personal',
        role: 'manager',
        name: 'personal',
        problem: null,
      });

      // -- a shared vault: Bob set up here, Carol by the backend's reference client
      const vault = await alice.createVault('Technik');
      const directory = await alice.directory();
      const entryOf = (id: number) =>
        directory.find((user) => user.user_id === id)!;
      expect(alice.trustOf(users.carol, entryOf(users.carol).keys)).toBe('new');
      await alice.addMember(vault, entryOf(users.bob), 'editor');
      await alice.addMember(vault, entryOf(users.carol), 'reader');
      const detail = await alice.vault(vault);
      expect(detail.name).toBe('Technik');
      expect(
        detail.memberList.map((member) => [
          member.user_id,
          member.role,
          member.has_key,
        ]),
      ).toEqual(
        expect.arrayContaining([
          [users.alice, 'manager', true],
          [users.bob, 'editor', true],
          [users.carol, 'reader', true],
        ]),
      );

      // -- items
      const item = await alice.createItem(vault, META, SECRET);
      expect(
        (await bob.vaults()).find((entry) => entry.id === vault),
      ).toMatchObject({
        name: 'Technik',
        role: 'editor',
        problem: null,
      });
      const [listed] = await bob.items(vault);
      expect(listed).toMatchObject({ id: item, meta: META, version: 1 });
      expect(listed.secret).toBeUndefined();
      const full = await bob.item(item);
      expect(full.secret).toEqual(SECRET);

      await bob.updateItem(
        full,
        { ...META, name: 'Kundenportal (neu)' },
        SECRET,
      );
      expect((await alice.item(item)).meta?.name).toBe('Kundenportal (neu)');
      // Alice still holds version 1: she must not overwrite Bob's change.
      expect(await failure(alice.updateItem(listed, META, SECRET))).toBe(
        'version_conflict',
      );
      expect(
        await failure(bob.addMember(vault, entryOf(users.carol), 'reader')),
      ).toBe('role_required');

      // -- lookup by address
      const found = await alice.lookup(
        'https://login.portal.example.com/start',
      );
      expect(found.map((entry) => entry.id)).toEqual([item]);
      expect(await alice.lookup('https://portal.example.org/')).toEqual([]);

      // -- taking access away, and a new key
      expect(await alice.removeMember(vault, users.bob)).toMatchObject({
        removed: true,
        rotation_required: true,
      });
      expect(await failure(bob.items(vault))).toBe('not_found');
      expect(await alice.rotate(vault)).toMatchObject({
        key_version: 2,
        pending: [],
      });
      const after = (await alice.vaults()).find((entry) => entry.id === vault)!;
      expect(after).toMatchObject({
        keyVersion: 2,
        rotationRequired: false,
        name: 'Technik',
      });
      expect((await alice.item(item)).secret).toEqual(SECRET);
      const second = await alice.createItem(
        vault,
        { name: 'Nach dem Schlüsselwechsel' },
        { password: 'zweites-geheimnis' },
      );
      const audit = await alice.vaultAudit(vault);
      expect(audit.entries.map((entry) => entry.action)).toEqual(
        expect.arrayContaining([
          'vault_created',
          'member_added',
          'item_created',
          'item_secret_read',
          'member_removed',
          'vault_rotated',
        ]),
      );

      // -- the master password
      expect(await failure(alice.changePassword('falsch', MASTER_NEXT))).toBe(
        'unlock_failed',
      );
      await alice.changePassword(MASTER, MASTER_NEXT);
      await alice.lock();
      expect(alice.unlocked).toBe(false);
      expect(await failure(alice.vaults())).toBe('vault_locked');
      expect(await failure(alice.unlock(MASTER))).toBe('unlock_failed');
      await alice.unlock(MASTER_NEXT);
      expect((await alice.item(second)).secret).toEqual({
        password: 'zweites-geheimnis',
      });
      const fingerprint = alice.fingerprint!;
      await alice.lock(true);
      expect((await alice.status()).unlocked).toBe(false);

      writeFileSync(
        FILE,
        JSON.stringify({
          ...shared,
          browser: { vault, item, second, fingerprint },
        }),
        'utf-8',
      );
    }, 120_000);
  },
);

describe.runIf(LIVE && PHASE === '2')(
  'the browser client reads what the backend client shared',
  () => {
    it('opens a vault whose key, name and items the reference client made', async () => {
      const { users, reference } = read();
      const alice = clientOf(users.alice);
      await alice.unlock(MASTER_NEXT);

      const vault = (await alice.vaults()).find(
        (entry) => entry.id === reference!.vault,
      )!;
      // Its key was sealed and signed by the reference client: verified here.
      expect(vault).toMatchObject({
        name: reference!.name,
        role: 'reader',
        pending: false,
        problem: null,
      });
      const items = await alice.items(vault.id);
      expect(items.map((entry) => [entry.id, entry.meta])).toEqual([
        [reference!.item, reference!.meta],
      ]);
      expect((await alice.item(reference!.item)).secret).toEqual(
        reference!.secret,
      );
      const found = await alice.lookup(reference!.meta.urls[0]);
      expect(found.map((entry) => entry.id)).toContain(reference!.item);

      // A reader: the backend does not take a change from them.
      expect(
        await failure(
          alice.createItem(vault.id, { name: 'Nicht erlaubt' }, {}),
        ),
      ).toBe('role_required');
      await alice.lock();
    }, 120_000);
  },
);

// Not started by the backend's test: nothing to do here.
describe.skipIf(LIVE)('the browser client against the real backend', () => {
  it.skip('runs from progeo/vault/tests/test_vault_browser_client.py', () => {});
});
