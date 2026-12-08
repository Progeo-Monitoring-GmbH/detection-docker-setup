import { beforeEach, describe, expect, it, vi } from 'vitest';
import { b64u, randomBytes, randomUuid, utf8 } from './bytes';
import { deviceId, deviceIdOf, newDeviceId } from './device';
import { memoryPins, type PinStore, storedPins } from './pins';
import {
  aad,
  grantMessage,
  hpkeInfo,
  keyBindingMessage,
  SUITE_X25519,
} from './protocol';
import { type ClientKind, type Transport, VaultApiError } from './vaultApi';
import { KeysChanged, VaultClient } from './vaultClient';
import {
  encrypt,
  KDF_DEFAULT,
  KDF_FLOOR,
  Keys,
  Refused,
  seal,
} from './vaultCrypto';
import { FakeVaultServer } from './vaultServer.fixtures';

// Key derivations take their time, more so when every spec file runs at once.
vi.setConfig({ testTimeout: 60_000 });

/**
 * The browser's client against a stand-in server (vaultServer.fixtures.ts):
 * the ordinary life of a vault - and a server that lies, which the client
 * must not follow (docs/specs/password_manager.md, "Sicherheitsmodell").
 */

const MASTER = 'Tresor-Hauptpasswort-Äpfel-4711';
const META = {
  name: 'Kundenportal',
  username: 'technik@progeo.example',
  urls: ['https://portal.example.com/login'],
};
const SECRET = { password: 'Portal-Passwort-geheim-0815', notes: 'PIN 2468' };

let server: FakeVaultServer;

const person = (id: number, name: string, pins: PinStore = memoryPins()) => {
  server.addUser(id, name);
  // The floor instead of the default's 64 MiB: the specs derive dozens of keys.
  return new VaultClient(server.transportFor(id), id, pins, KDF_FLOOR);
};

/** Enrolled and unlocked. */
const member = async (id: number, name: string, password = MASTER) => {
  const client = person(id, name);
  await client.enroll(password);
  return client;
};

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

const personal = async (client: VaultClient) =>
  (await client.vaults()).find((vault) => vault.kind === 'personal')!;

const sharedVault = async (
  manager: VaultClient,
  name: string,
  ...others: [VaultClient, 'reader' | 'editor' | 'manager'][]
) => {
  const id = await manager.createVault(name);
  const directory = await manager.directory();
  for (const [other, role] of others) {
    await manager.addMember(
      id,
      directory.find((user) => user.user_id === other.userId)!,
      role,
    );
  }
  return id;
};

beforeEach(() => {
  server = new FakeVaultServer();
});

describe('keys and the master password', () => {
  it('enrolls: new keys, a personal vault, unlocked - and the server never sees the password', async () => {
    const alice = person(1, 'alice');
    expect((await alice.status()).enrolled).toBe(false);
    const progress: number[] = [];
    await alice.enroll(MASTER, (value) => progress.push(value));

    expect(alice.unlocked).toBe(true);
    expect(progress[progress.length - 1]).toBe(1);
    expect(await alice.status()).toMatchObject({
      enrolled: true,
      unlocked: true,
      fingerprint: alice.fingerprint,
    });
    const vaults = await alice.vaults();
    expect(vaults).toMatchObject([
      {
        kind: 'personal',
        role: 'manager',
        name: 'personal',
        pending: false,
        problem: null,
      },
    ]);

    expect(server.users.get(1)!.keyset!.suite).toBe(
      'mlkem768x25519-hkdf-sha256-aes256gcm',
    );
    expect(server.everything()).not.toContain(MASTER);
    expect(server.everything()).not.toContain('Äpfel');
  });

  it('derives a new master password with 64 MiB and 3 passes unless told otherwise', async () => {
    server.addUser(1, 'alice');
    const alice = new VaultClient(server.transportFor(1), 1, memoryPins());
    await alice.enroll(MASTER);
    expect(server.users.get(1)!.keyset!.kdf).toMatchObject({
      alg: 'argon2id',
      ...KDF_DEFAULT,
    });
    // A policy that asks for more gets more - one that asks for less does not get less.
    server.policy.kdf.recommended = {
      alg: 'argon2id',
      memory_kib: 8,
      iterations: 1,
      parallelism: 1,
    };
    await alice.changePassword(MASTER, 'Neues-Hauptpasswort-2');
    expect(server.users.get(1)!.keyset!.kdf).toMatchObject(KDF_DEFAULT);
  }, 60_000);

  it('unlocks only with the master password', async () => {
    const alice = await member(1, 'alice');
    await alice.lock();
    expect(alice.unlocked).toBe(false);
    expect(server.sessions.size).toBe(0);

    expect(await failure(alice.unlock('falsch'))).toBe('unlock_failed');
    expect(alice.unlocked).toBe(false);
    await alice.unlock(MASTER);
    expect(alice.unlocked).toBe(true);
    expect((await personal(alice)).name).toBe('personal');
  });

  it('forgets every key when it locks, and when the server says the session is over', async () => {
    const alice = await member(1, 'alice');
    const id = (await personal(alice)).id;
    await alice.createItem(id, META, SECRET);

    server.sessions.clear(); // idle for too long, or locked from another device
    expect(await failure(alice.items(id))).toBe('vault_locked');
    expect(alice.unlocked).toBe(false);
    expect(alice.fingerprint).toBeNull();
    // Nothing is left to work with - not even from what was cached.
    expect(await failure(alice.items(id))).toBe('vault_locked');
  });

  it('changes the master password: the same keys, encrypted anew', async () => {
    const alice = await member(1, 'alice');
    const id = (await personal(alice)).id;
    const item = await alice.createItem(id, META, SECRET);
    const fingerprint = alice.fingerprint;
    const before = server.users.get(1)!.keyset!.protected_private_keys;

    expect(
      await failure(alice.changePassword('falsch', 'Neues-Hauptpasswort-2')),
    ).toBe('unlock_failed');
    await alice.changePassword(MASTER, 'Neues-Hauptpasswort-2');
    expect(server.users.get(1)!.keyset!.protected_private_keys).not.toBe(
      before,
    );
    expect(server.everything()).not.toContain('Neues-Hauptpasswort-2');

    await alice.lock();
    expect(await failure(alice.unlock(MASTER))).toBe('unlock_failed');
    await alice.unlock('Neues-Hauptpasswort-2');
    expect(alice.fingerprint).toBe(fingerprint);
    expect((await alice.item(item)).secret).toEqual(SECRET);
  });

  it('resets with the login password: new keys, the personal vault is gone, shared ones wait for a manager', async () => {
    const alice = await member(1, 'alice');
    const bob = await member(2, 'bob');
    const shared = await sharedVault(alice, 'Technik', [bob, 'editor']);
    await bob.createItem((await personal(bob)).id, META, SECRET);

    expect(await failure(bob.resetOwn('falsch', false))).toBe('wrong_password');
    const answer = await bob.resetOwn('login-bob', false);
    expect(answer.vaults_pending).toEqual([shared]);
    expect(answer.vaults_lost).toHaveLength(1);
    expect(bob.unlocked).toBe(false);

    await bob.enroll('Ein-ganz-neues-Hauptpasswort');
    const vaults = await bob.vaults();
    expect(vaults.map((vault) => [vault.kind, vault.pending])).toEqual([
      ['personal', false],
      ['shared', true],
    ]);
    expect(await bob.items(vaults[0].id)).toEqual([]);
    expect(await failure(bob.items(shared))).toBe('membership_pending');

    // Alice's browser knows Bob's old keys: she compares the new fingerprint first.
    const bobNow = (await alice.vault(shared)).memberList.find(
      (entry) => entry.user_id === 2,
    )!;
    expect(bobNow.trust).toBe('changed');
    const refused = (await alice
      .grantKey(shared, { user_id: 2, keys: bobNow.keys! })
      .catch((error: unknown) => error)) as KeysChanged;
    expect(refused).toBeInstanceOf(KeysChanged);
    expect([refused.userId, refused.shown.fingerprint]).toEqual([
      2,
      bob.fingerprint,
    ]);
    alice.acceptKeys(2, bobNow.keys!);
    await alice.grantKey(shared, { user_id: 2, keys: bobNow.keys! });
    expect((await bob.vaults())[1]).toMatchObject({
      name: 'Technik',
      pending: false,
    });
  });
});

describe('items', () => {
  it('stores a login encrypted and gives the secret only for the one item asked for', async () => {
    const alice = await member(1, 'alice');
    const vault = (await personal(alice)).id;
    const id = await alice.createItem(vault, META, SECRET);

    const listed = await alice.items(vault);
    expect(listed).toMatchObject([
      { id, vaultId: vault, version: 1, meta: META, problem: null },
    ]);
    expect(listed[0].secret).toBeUndefined();
    expect(
      server.audit.filter(([action]) => action === 'item_secret_read'),
    ).toEqual([]);

    expect((await alice.item(id)).secret).toEqual(SECRET);
    expect(
      server.audit.filter(([action]) => action === 'item_secret_read'),
    ).toEqual([['item_secret_read', 1, id]]);

    const everything = server.everything();
    for (const plain of [
      SECRET.password,
      SECRET.notes,
      META.name,
      META.username,
      'portal.example.com',
    ]) {
      expect(everything, plain).not.toContain(plain);
    }
  });

  it('saves the next version and notices when someone else was faster', async () => {
    const alice = await member(1, 'alice');
    const bob = await member(2, 'bob');
    const vault = await sharedVault(alice, 'Technik', [bob, 'editor']);
    const id = await alice.createItem(vault, META, SECRET);

    const mine = await alice.item(id);
    const theirs = await bob.item(id);
    await bob.updateItem(
      theirs,
      { ...META, name: 'Portal (neu)' },
      { password: 'von Bob' },
    );
    expect(
      await failure(alice.updateItem(mine, META, { password: 'von Alice' })),
    ).toBe('version_conflict');

    const now = await alice.item(id);
    expect([now.version, now.meta?.name, now.secret]).toEqual([
      2,
      'Portal (neu)',
      { password: 'von Bob' },
    ]);
    await alice.updateItem(now, META, { password: 'von Alice' });
    expect((await bob.item(id)).secret).toEqual({ password: 'von Alice' });

    await alice.deleteItem(id);
    expect(await alice.items(vault)).toEqual([]);
  });

  it('keeps only what was entered', async () => {
    const alice = await member(1, 'alice');
    const vault = (await personal(alice)).id;
    const id = await alice.createItem(
      vault,
      {
        name: '  Router  ',
        username: ' ',
        urls: [' 192.168.1.1 ', ''],
        folder: '',
      },
      { password: ' mit Leerzeichen ', totp: '', notes: '' },
    );
    const item = await alice.item(id);
    expect(item.meta).toEqual({ name: 'Router', urls: ['192.168.1.1'] });
    // A password is kept exactly as typed.
    expect(item.secret).toEqual({ password: ' mit Leerzeichen ' });
  });

  it('finds the logins for a page - without telling the server the address', async () => {
    const alice = await member(1, 'alice');
    const bob = await member(2, 'bob');
    const shared = await sharedVault(alice, 'Technik', [bob, 'reader']);
    const own = (await personal(alice)).id;
    const portal = await alice.createItem(shared, META, SECRET);
    const parent = await alice.createItem(
      own,
      { name: 'Konzern', urls: ['example.com'] },
      { password: 'a' },
    );
    await alice.createItem(
      own,
      { name: 'Anderes', urls: ['https://other.example.com'] },
      { password: 'b' },
    );
    await alice.createItem(
      own,
      { name: 'Fremd', urls: ['https://portal.example.org'] },
      { password: 'c' },
    );

    const found = await alice.lookup('https://portal.example.com/login?next=/');
    expect(found.map((item) => item.id).sort()).toEqual(
      [portal, parent].sort(),
    );
    expect(found.every((item) => item.secret === undefined)).toBe(true);
    // Not on a sibling, not on a look-alike, not without a host.
    expect(
      (await alice.lookup('https://login.example.com')).map((item) => item.id),
    ).toEqual([parent]);
    expect(
      await alice.lookup('https://portal.example.com.evil.test/login'),
    ).toEqual([]);
    expect(await alice.lookup('https://example.org')).toEqual([]);
    expect(await alice.lookup('   ')).toEqual([]);
    // Bob finds what is shared with him, nothing of Alice's own vault.
    expect(
      (await bob.lookup('portal.example.com')).map((item) => item.id),
    ).toEqual([portal]);

    const lookups = server.requests.filter(
      (request) => request.path === 'lookup/',
    );
    expect(lookups.length).toBeGreaterThan(0);
    expect(JSON.stringify(lookups)).not.toMatch(/example|portal/);
    // The tags differ by vault: the server cannot tell the two items are for the same domain.
    const tags = [...server.items.values()].flatMap((item) => item.tags);
    expect(new Set(tags).size).toBe(tags.length);
  });
});

describe('sharing', () => {
  it('hands the vault key to a member, who reads with their own keys', async () => {
    const alice = await member(1, 'alice');
    const bob = await member(2, 'bob');
    const vault = await sharedVault(alice, 'Technik', [bob, 'reader']);
    const id = await alice.createItem(vault, META, SECRET);

    const seen = (await bob.vaults()).find((entry) => entry.id === vault)!;
    expect(seen).toMatchObject({
      name: 'Technik',
      role: 'reader',
      pending: false,
      problem: null,
    });
    expect((await bob.item(id)).secret).toEqual(SECRET);
    // A reader reads - the server refuses the rest.
    expect(await failure(bob.createItem(vault, META, SECRET))).toBe(
      'role_required',
    );
    expect(await failure(bob.renameVault(vault, 'Bobs'))).toBe('role_required');
    expect(server.everything()).not.toContain('Technik');

    const detail = await alice.vault(vault);
    expect(
      detail.memberList.map((entry) => [
        entry.username,
        entry.role,
        entry.has_key,
        entry.trust,
      ]),
    ).toEqual([
      ['alice', 'manager', true, 'known'],
      ['bob', 'reader', true, 'known'],
    ]);
  });

  it('adds a user without keys as a pending member and hands the key over later', async () => {
    const alice = await member(1, 'alice');
    const carol = person(3, 'carol');
    const vault = await alice.createVault('Technik');
    const before = (await alice.directory()).find(
      (user) => user.user_id === 3,
    )!;
    expect(before).toMatchObject({ enrolled: false, keys: null });
    await alice.addMember(vault, before, 'editor');

    await carol.enroll(MASTER);
    expect(
      (await carol.vaults()).find((entry) => entry.id === vault),
    ).toMatchObject({ pending: true, name: null });
    expect(await failure(carol.items(vault))).toBe('membership_pending');

    const now = (await alice.vault(vault)).memberList.find(
      (entry) => entry.user_id === 3,
    )!;
    expect([now.has_key, now.trust]).toEqual([false, 'new']);
    await alice.grantKey(vault, { user_id: 3, keys: now.keys! });
    expect(
      (await carol.vaults()).find((entry) => entry.id === vault),
    ).toMatchObject({ pending: false, name: 'Technik' });
    await carol.createItem(vault, META, SECRET);
    expect(await alice.items(vault)).toHaveLength(1);
  });

  it('seals to either suite', async () => {
    const alice = await member(1, 'alice');
    server.policy.suites = [SUITE_X25519];
    const bob = await member(2, 'bob');
    expect(server.users.get(2)!.keyset!.suite).toBe(SUITE_X25519);
    const vault = await sharedVault(alice, 'Gemischt', [bob, 'manager']);
    const id = await bob.createItem(vault, META, SECRET);
    expect((await alice.item(id)).secret).toEqual(SECRET);
    // And back: Bob (X25519) seals a new key to Alice (hybrid) - her client
    // notices the new key version by itself, reading and writing.
    await bob.rotate(vault);
    expect((await alice.item(id)).secret).toEqual(SECRET);
    await bob.rotate(vault);
    expect((await alice.items(vault)).map((item) => item.meta?.name)).toEqual([
      META.name,
    ]);
    await bob.rotate(vault);
    const second = await alice.createItem(
      vault,
      { name: 'Nach der Rotation' },
      { password: 'x' },
    );
    await bob.rotate(vault);
    await alice.updateItem(
      { id: second, vaultId: vault, version: 1 },
      { name: 'Geändert' },
      { password: 'y' },
    );
    expect((await bob.item(second)).secret).toEqual({ password: 'y' });
  });

  it('rotates the key: who is left out has no access, everything else stays readable', async () => {
    const alice = await member(1, 'alice');
    const bob = await member(2, 'bob');
    const carol = await member(3, 'carol');
    const vault = await sharedVault(
      alice,
      'Technik',
      [bob, 'editor'],
      [carol, 'reader'],
    );
    const id = await alice.createItem(vault, META, SECRET);
    const oldWrapped = server.items.get(id)!.wrapped_item_key;
    const oldTags = server.items.get(id)!.tags;

    await alice.removeMember(vault, 2);
    expect(
      (await alice.vaults()).find((entry) => entry.id === vault)!
        .rotationRequired,
    ).toBe(true);
    const answer = await alice.rotate(vault);
    expect(answer).toMatchObject({ key_version: 2, pending: [] });

    const stored = server.items.get(id)!;
    expect(stored.wrapped_item_key).not.toBe(oldWrapped);
    expect(stored.tags).not.toEqual(oldTags);
    expect(stored.tags).toHaveLength(1);
    for (const client of [alice, carol]) {
      expect(
        (await client.vaults()).find((entry) => entry.id === vault),
      ).toMatchObject({
        name: 'Technik',
        keyVersion: 2,
        rotationRequired: false,
      });
      expect((await client.item(id)).secret).toEqual(SECRET);
      expect(
        (await client.lookup('portal.example.com')).map((item) => item.id),
      ).toEqual([id]);
    }
    expect(await failure(bob.items(vault))).toBe('not_found');
    // New items use the new key.
    await alice.createItem(vault, { name: 'Neu' }, { password: 'x' });
    expect(await carol.items(vault)).toHaveLength(2);
  });

  it('keeps a member out of a rotation without removing them: pending until a manager grants again', async () => {
    const alice = await member(1, 'alice');
    const bob = await member(2, 'bob');
    const vault = await sharedVault(alice, 'Technik', [bob, 'editor']);
    expect((await alice.rotate(vault, [1])).pending).toEqual([2]);
    expect(
      (await bob.vaults()).find((entry) => entry.id === vault),
    ).toMatchObject({ pending: true, name: null });
  });
});

describe('a server that lies', () => {
  it('cannot talk the client into a weak key derivation', async () => {
    const alice = await member(1, 'alice');
    await alice.lock();
    const before = server.requests.length;
    // To guess the master password from the proof the client would send.
    server.users.get(1)!.keyset!.kdf = {
      ...server.users.get(1)!.keyset!.kdf,
      memory_kib: 8,
      iterations: 1,
    };
    expect(await failure(alice.unlock(MASTER))).toBe('weak_kdf');
    expect(
      server.requests.slice(before).map((request) => request.path),
    ).toEqual(['keys/kdf/']);
  });

  it("cannot hand out other private keys, or show other public keys than the user's", async () => {
    const alice = await member(1, 'alice');
    const mallory = await member(9, 'mallory');
    await alice.lock();
    const keyset = server.users.get(1)!.keyset!;
    const real = { ...keyset };

    keyset.protected_private_keys =
      server.users.get(9)!.keyset!.protected_private_keys;
    expect(await failure(alice.unlock(MASTER))).toBe('bad_keys');
    expect(alice.unlocked).toBe(false);
    // The session the server opened for the refused unlock is ended again.
    await Promise.resolve();
    expect([...server.sessions.values()]).toEqual([9]);

    Object.assign(keyset, real, {
      enc_public_key: server.users.get(9)!.keyset!.enc_public_key,
    });
    expect(await failure(alice.unlock(MASTER))).toBe('keys_mismatch');
    Object.assign(keyset, real);
    await alice.unlock(MASTER);
    expect(mallory.unlocked).toBe(true);
  });

  it('cannot slip a key of its own into a vault', async () => {
    const alice = await member(1, 'alice');
    const bob = await member(2, 'bob');
    const vault = await sharedVault(alice, 'Technik', [bob, 'editor']);
    await bob.vaults(); // Bob's browser has seen Alice's keys.
    const row = server.vaults.get(vault)!.members.get(2)!;
    const bobs = server.users.get(2)!.keyset!;

    // A key the server knows, sealed to Bob: everything Bob then stores, the server could read.
    const serversKey = randomBytes(32);
    row.wrapped_key = seal(
      bobs.suite,
      bobs.enc_public_key,
      serversKey,
      hpkeInfo(vault, 1, 2),
    );
    const seen = (await bob.vaults()).find((entry) => entry.id === vault)!;
    expect([seen.name, seen.problem?.code]).toEqual([null, 'bad_grant']);
    expect(await failure(bob.createItem(vault, META, SECRET))).toBe(
      'bad_grant',
    );
    expect(server.items.size).toBe(0);
  });

  it('cannot sign a grant itself - not even with keys it made up for the granter', async () => {
    const alice = await member(1, 'alice');
    const bob = await member(2, 'bob');
    const vault = await sharedVault(alice, 'Technik', [bob, 'editor']);
    await bob.vaults();
    const row = server.vaults.get(vault)!.members.get(2)!;
    const bobs = server.users.get(2)!.keyset!;

    // The server replaces Alice's keys by its own and signs with them.
    const forged = Keys.generate(SUITE_X25519);
    const serversKey = randomBytes(32);
    row.wrapped_key = seal(
      bobs.suite,
      bobs.enc_public_key,
      serversKey,
      hpkeInfo(vault, 1, 2),
    );
    row.grant_signature = forged.sign(
      grantMessage(vault, 1, 1, 2, bobs.fingerprint, row.wrapped_key),
    );
    row.granted_by_fingerprint = forged.fingerprint;
    Object.assign(server.users.get(1)!.keyset!, {
      suite: forged.suite,
      enc_public_key: forged.encPublic,
      sig_public_key: forged.sigPublic,
      key_signature: forged.sign(
        keyBindingMessage(1, forged.suite, forged.encPublic),
      ),
      fingerprint: forged.fingerprint,
    });

    const seen = (await bob.vaults()).find((entry) => entry.id === vault)!;
    expect(seen.problem).toBeInstanceOf(KeysChanged);
    expect(seen.name).toBeNull();
    // Nor in another member's name whose keys Bob has not seen.
    const mallory = await member(9, 'mallory');
    row.granted_by = 9;
    row.granted_by_fingerprint = mallory.fingerprint!;
    expect(
      (await bob.vaults()).find((entry) => entry.id === vault)!.problem?.code,
    ).toBe('bad_grant');
  });

  it('cannot have a vault key sealed to keys it swapped in for a colleague', async () => {
    const alice = await member(1, 'alice');
    const bob = await member(2, 'bob');
    const first = await sharedVault(alice, 'Technik', [bob, 'reader']);
    const second = await alice.createVault('Vertrieb');
    await alice.createItem(second, META, SECRET);

    const forged = Keys.generate(SUITE_X25519);
    Object.assign(server.users.get(2)!.keyset!, {
      suite: forged.suite,
      enc_public_key: forged.encPublic,
      sig_public_key: forged.sigPublic,
      key_signature: forged.sign(
        keyBindingMessage(2, forged.suite, forged.encPublic),
      ),
      fingerprint: forged.fingerprint,
    });
    const shown = (await alice.directory()).find((user) => user.user_id === 2)!;
    expect(alice.trustOf(2, shown.keys)).toBe('changed');
    const refused = await alice
      .addMember(second, shown, 'reader')
      .catch((error) => error);
    expect(refused).toBeInstanceOf(KeysChanged);
    expect(server.vaults.get(second)!.members.has(2)).toBe(false);
    // The same for the next key of the vault Bob is in.
    expect(await failure(alice.rotate(first))).toBe('keys_changed');
    expect(server.vaults.get(first)!.key_version).toBe(1);
  });

  it('cannot pass off keys that do not belong together', async () => {
    const alice = await member(1, 'alice');
    const bob = await member(2, 'bob');
    const carol = await member(3, 'carol');
    const vault = await alice.createVault('Technik');
    const directory = await alice.directory();
    const bobs = directory.find((user) => user.user_id === 2)!;
    const carols = directory.find((user) => user.user_id === 3)!;

    const mixed = [
      // Bob's signing key with Carol's encryption key.
      { ...bobs.keys!, enc_public_key: carols.keys!.enc_public_key },
      // Carol's keys under Bob's id.
      carols.keys!,
      { ...bobs.keys!, fingerprint: carols.keys!.fingerprint },
      { ...bobs.keys!, suite: 'rsa' as never },
    ];
    for (const keys of mixed) {
      expect(alice.trustOf(2, keys)).toBe('inconsistent');
      expect(
        await failure(alice.addMember(vault, { user_id: 2, keys }, 'reader')),
      ).toBe('keys_inconsistent');
      expect(() => alice.acceptKeys(2, keys)).toThrow(Refused);
    }
    expect(server.vaults.get(vault)!.members.size).toBe(1);
    expect([bob.unlocked, carol.unlocked]).toEqual([true, true]);
  });

  it('cannot move, swap or roll back what is stored', async () => {
    const alice = await member(1, 'alice');
    const vault = await alice.createVault('Technik');
    const other = (await personal(alice)).id;
    const first = await alice.createItem(vault, META, SECRET);
    const second = await alice.createItem(
      vault,
      { name: 'Zweiter' },
      { password: 'zwei' },
    );
    const third = await alice.createItem(
      vault,
      { name: 'Dritter' },
      { password: 'drei' },
    );
    const old = { ...server.items.get(first)! };
    await alice.updateItem(await alice.item(first), META, {
      password: 'geändert',
    });

    // The old ciphertext under the new version number: the changed password undone.
    Object.assign(server.items.get(first)!, {
      secret: old.secret,
      meta: old.meta,
      wrapped_item_key: old.wrapped_item_key,
    });
    // The secret of one item under another.
    server.items.get(second)!.secret = server.items.get(third)!.secret;
    server.items.get(second)!.wrapped_item_key =
      server.items.get(third)!.wrapped_item_key;
    const [a, b, c] = await Promise.all(
      [first, second, third].map((id) => alice.item(id)),
    );
    expect([a.problem?.code, a.meta, a.secret]).toEqual([
      'bad_ciphertext',
      null,
      undefined,
    ]);
    expect([b.problem?.code, b.secret]).toEqual(['bad_ciphertext', undefined]);
    expect([c.problem, c.secret]).toEqual([null, { password: 'drei' }]);
    // One broken item does not hide the others.
    expect(
      (await alice.items(vault)).map((item) => item.meta?.name ?? null),
    ).toEqual([null, null, 'Dritter']);

    // An item moved into another vault of the user.
    server.items.get(third)!.vault_id = other;
    expect((await alice.item(third)).problem?.code).toBe('bad_ciphertext');
    // A vault's name replaced by another vault's.
    server.vaults.get(vault)!.name = server.vaults.get(other)!.name;
    expect(
      (await alice.vaults()).find((entry) => entry.id === vault),
    ).toMatchObject({ name: null, problem: { code: 'bad_ciphertext' } });
  });

  it('cannot plant an item: without the vault key nothing decrypts', async () => {
    const alice = await member(1, 'alice');
    const vault = (await personal(alice)).id;
    const id = randomUuid();
    const key = randomBytes(32);
    server.items.set(id, {
      id,
      vault_id: vault,
      key_version: 1,
      version: 1,
      created_at: 1,
      updated_at: 1,
      updated_by: 9,
      wrapped_item_key: encrypt(
        key,
        randomBytes(32),
        aad.itemKey(vault, id, 1),
      ),
      meta: encrypt(
        key,
        utf8(JSON.stringify({ name: 'Bank', urls: ['https://bank.example'] })),
        aad.itemMeta(id, 1),
      ),
      secret: encrypt(key, utf8('{}'), aad.itemSecret(id, 1)),
      tags: [b64u(randomBytes(32))],
    });
    expect(await alice.items(vault)).toMatchObject([
      { id, meta: null, problem: { code: 'bad_ciphertext' } },
    ]);
  });

  it('cannot answer a lookup with items of another address', async () => {
    const alice = await member(1, 'alice');
    const vault = (await personal(alice)).id;
    const bank = await alice.createItem(
      vault,
      { name: 'Bank', urls: ['https://bank.example'] },
      { password: 'x' },
    );
    await alice.createItem(vault, META, SECRET);
    // Whatever is asked, the server answers with the bank login.
    const transport = server.transportFor(1);
    const lying: Transport = async (method, path, body, session) =>
      path === 'lookup/'
        ? {
            items: [
              (
                (await transport(
                  'get',
                  `vaults/${vault}/items/`,
                  undefined,
                  session,
                )) as { items: { id: string }[] }
              ).items.find((item) => item.id === bank),
            ],
          }
        : transport(method, path, body, session);
    const client = new VaultClient(lying, 1, memoryPins(), KDF_FLOOR);
    await client.unlock(MASTER);
    expect(await client.lookup('https://portal.example.com')).toEqual([]);
    expect(
      (await client.lookup('https://bank.example/login')).map(
        (item) => item.id,
      ),
    ).toEqual([bank]);
  });
});

describe('what the browser keeps', () => {
  it('is fingerprints only - no key, no password, no session', async () => {
    const stored = new Map<string, string>();
    const storage = {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => void stored.set(key, value),
    };
    const alice = person(1, 'alice', storedPins(1, storage));
    await alice.enroll(MASTER);
    const bob = await member(2, 'bob');
    const vault = await sharedVault(alice, 'Technik', [bob, 'reader']);
    await alice.createItem(vault, META, SECRET);

    expect([...stored.keys()]).toEqual(['vaultKeyPins:1']);
    expect(JSON.parse(stored.get('vaultKeyPins:1')!)).toEqual({
      1: alice.fingerprint,
      2: bob.fingerprint,
    });
    // The pins outlive the visit: a new client of the same browser still knows Bob.
    const again = new VaultClient(
      server.transportFor(1),
      1,
      storedPins(1, storage),
      KDF_FLOOR,
    );
    await again.unlock(MASTER);
    const bobs = (await again.directory()).find((user) => user.user_id === 2)!;
    expect(again.trustOf(2, bobs.keys)).toBe('known');
    // Another login at this browser starts without them.
    expect(storedPins(5, storage).get(2)).toBeNull();
  });

  it('survives a storage that is full or blocked - for the visit', () => {
    const pins = storedPins(1, {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('full');
      },
    });
    expect(pins.get(2)).toBeNull();
    pins.set(2, 'abc');
    expect(pins.get(2)).toBe('abc');
  });
});

describe('noticing someone else at the vault', () => {
  const browser = (kind: 'portal' | 'extension' = 'portal') => ({
    device: newDeviceId(),
    client: kind,
  });
  const at = (id: number, known: { device: string; client: ClientKind }) =>
    new VaultClient(
      server.transportFor(id),
      id,
      memoryPins(),
      KDF_FLOOR,
      known,
    );
  const sent = (path: string) =>
    server.requests
      .filter((request) => request.path === path)
      .map((request) => request.body as Record<string, unknown>);

  it('names its browser when it enrolls and unlocks - and nowhere else', async () => {
    server.addUser(1, 'alice');
    const here = browser();
    const alice = at(1, here);
    await alice.enroll(MASTER);
    await alice.lock();
    await alice.unlock(MASTER);
    await alice.createItem((await personal(alice)).id, META, SECRET);

    expect(sent('keys/enroll/')).toEqual([expect.objectContaining(here)]);
    expect(sent('keys/unlock/')).toEqual([
      expect.objectContaining(here),
      expect.objectContaining(here),
    ]);
    const others = server.requests.filter(
      (request) => !/^keys\/(enroll|unlock)\/$/.test(request.path),
    );
    expect(JSON.stringify(others)).not.toContain(here.device);
    expect([...server.devices.get(1)!]).toEqual([here.device]);
  });

  it('names no browser when it has none: the server takes it as new every time', async () => {
    const alice = await member(1, 'alice');
    expect(sent('keys/unlock/')[0]).not.toHaveProperty('device');
    await alice.lock();
    await alice.unlock(MASTER);
    expect(alice.lastUnlock?.new_device).toBe(true);
  });

  it('keeps what the server said at the unlock: the one before, wrong tries, a new browser', async () => {
    server.addUser(1, 'alice');
    const here = browser();
    const alice = at(1, here);
    expect(alice.lastUnlock).toBeNull();
    await alice.enroll(MASTER);
    // The browser the vault was set up in is known; there was no unlock before.
    expect(alice.lastUnlock).toEqual({
      new_device: false,
      failed_unlocks: 0,
      last_unlock: null,
    });

    await alice.lock();
    // Locked: nothing of the last visit stays.
    expect(alice.lastUnlock).toBeNull();
    const stranger = at(1, browser('extension'));
    expect(await failure(stranger.unlock('geraten-und-falsch-0001'))).toBe(
      'unlock_failed',
    );
    await stranger.unlock(MASTER);
    expect(stranger.lastUnlock).toMatchObject({
      new_device: true,
      failed_unlocks: 1,
      last_unlock: { client: 'portal', this_device: false },
    });

    await alice.unlock(MASTER);
    expect(alice.lastUnlock).toEqual({
      new_device: false,
      failed_unlocks: 0,
      last_unlock: {
        time: server.now,
        ip: '192.0.2.7',
        client: 'extension',
        browser: 'Firefox 133 · Windows',
        this_device: false,
      },
    });
  });

  it('reads the own activity: the sessions open and what happened - only with the vault unlocked', async () => {
    const alice = await member(1, 'alice');
    const bob = await member(2, 'bob');
    const id = await alice.createItem((await personal(alice)).id, META, SECRET);
    await alice.item(id);
    await at(1, browser()).unlock(MASTER);

    const page = await alice.activity();
    expect(page.sessions.map((session) => session.current).sort()).toEqual([
      false,
      true,
    ]);
    expect(page.entries.map((entry) => entry.action).sort()).toEqual([
      'item_created',
      'item_secret_read',
      'unlocked',
      'unlocked',
      'vault_created',
    ]);
    expect(page.entries.every((entry) => entry.user_id === 1)).toBe(true);
    expect((await bob.activity()).sessions).toHaveLength(1);

    await alice.lock();
    expect(await failure(alice.activity())).toBe('vault_locked');
  });

  it('marks a decoy only when it is made - and is told of none', async () => {
    const alice = await member(1, 'alice');
    const vault = (await personal(alice)).id;
    const plain = await alice.createItem(vault, META, SECRET);
    const decoy = await alice.createItem(vault, META, SECRET, true);

    const bodies = sent(`vaults/${vault}/items/`);
    expect(bodies[0]).not.toHaveProperty('decoy');
    expect(bodies[1]).toHaveProperty('decoy', true);
    expect([...server.decoys]).toEqual([decoy]);
    // The list and the items look alike.
    const listed = await alice.items(vault);
    expect(listed.map((item) => Object.keys(item).sort())).toEqual([
      Object.keys(listed[0]).sort(),
      Object.keys(listed[0]).sort(),
    ]);
    expect(JSON.stringify(listed)).not.toContain('decoy');
    expect((await alice.item(plain)).secret).toEqual(SECRET);
    expect(server.sessions.size).toBe(1);

    // Opened: answered like any item, the alarm raised, every session ended.
    const { session } = server.requests[server.requests.length - 1];
    const answer = (await server.transportFor(1)(
      'get',
      `items/${decoy}/`,
      undefined,
      session,
    )) as Record<string, unknown>;
    expect(answer).not.toHaveProperty('decoy');
    expect(answer).toHaveProperty('secret');
    expect(server.audit[server.audit.length - 1]).toEqual([
      'alert_decoy_read',
      1,
      decoy,
    ]);
    expect(server.sessions.size).toBe(0);
    expect(await failure(alice.items(vault))).toBe('vault_locked');
  });
});

describe('the id a browser is known again by', () => {
  const storage = () => {
    const kept = new Map<string, string>();
    return {
      kept,
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => void kept.set(key, value),
    };
  };

  it('is made once - 32 random bytes - and kept', () => {
    const store = storage();
    const id = deviceId(store);
    expect(id).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(deviceId(store)).toBe(id);
    expect([...store.kept]).toEqual([['vaultDevice', id]]);
    expect(deviceId(storage())).not.toBe(id);
    expect(newDeviceId()).not.toBe(newDeviceId());
  });

  it('replaces what is no id', () => {
    const store = storage();
    for (const junk of ['', 'abc', 'x'.repeat(44), `${'x'.repeat(42)}=`]) {
      store.kept.set('vaultDevice', junk);
      expect(deviceIdOf(junk)).toBeNull();
      const id = deviceId(store);
      expect(id).not.toBe(junk);
      expect(store.kept.get('vaultDevice')).toBe(id);
    }
    expect(deviceIdOf(7)).toBeNull();
  });

  it('gives a new id every time where nothing can be kept: new at every unlock, the safe side', () => {
    const blocked = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('full');
      },
    };
    const first = deviceId(blocked);
    expect(first).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(deviceId(blocked)).not.toBe(first);
  });
});
