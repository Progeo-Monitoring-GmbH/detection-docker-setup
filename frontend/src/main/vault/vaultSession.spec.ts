import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryPins } from './pins';
import { VaultApiError } from './vaultApi';
import { KDF_FLOOR } from './vaultCrypto';
import { leaveVault } from './vaultExit';
import { FakeVaultServer } from './vaultServer.fixtures';
import {
  endVaultSession,
  type Phase,
  vaultSessionOf,
  VaultSession,
} from './vaultSession';

// Key derivations take their time, more so when every spec file runs at once.
vi.setConfig({ testTimeout: 60_000 });

/**
 * The unlocked vault in the tab: when it opens, and above all when it
 * closes again by itself - idle, ended by the server, logout, another user.
 */

const MASTER = 'Tresor-Hauptpasswort-Äpfel-4711';
const META = { name: 'Kundenportal', urls: ['https://portal.example.com'] };

let server: FakeVaultServer;

const sessionFor = (userId: number, name: string) => {
  if (!server.users.has(userId)) {
    server.addUser(userId, name);
  }
  return new VaultSession(
    userId,
    server.transportFor(userId),
    memoryPins(),
    KDF_FLOOR,
  );
};

const phases = (session: VaultSession) => {
  const seen: Phase[] = [];
  session.subscribe(() => {
    const { phase } = session.getState();
    if (seen[seen.length - 1] !== phase) {
      seen.push(phase);
    }
  });
  return seen;
};

beforeEach(() => {
  server = new FakeVaultServer();
});

afterEach(() => {
  endVaultSession();
  vi.useRealTimers();
});

describe('opening', () => {
  it('goes from new over unlocked to locked and back', async () => {
    const session = sessionFor(1, 'alice');
    const seen = phases(session);
    expect(session.getState().phase).toBe('loading');
    await session.refresh();
    await session.enroll(MASTER);
    await session.lock();
    await session.unlock(MASTER);
    expect(seen).toEqual(['new', 'unlocked', 'locked', 'unlocked']);
    expect(session.getState()).toMatchObject({ lockedBy: null, error: null });
    expect(session.getState().status?.fingerprint).toBe(
      session.client.fingerprint,
    );
  });

  it('stays locked after a wrong master password', async () => {
    const session = sessionFor(1, 'alice');
    await session.enroll(MASTER);
    await session.lock();
    await expect(session.unlock('falsch')).rejects.toMatchObject({
      code: 'unlock_failed',
    });
    expect(session.getState().phase).toBe('locked');
    expect(session.client.unlocked).toBe(false);
  });

  it('asks for two-factor authentication first where the policy wants it', async () => {
    const session = sessionFor(1, 'alice');
    const transport = server.transportFor(1);
    const without = new VaultSession(
      1,
      async (method, path, body, token) => {
        const answer = await transport(method, path, body, token);
        return path === 'status/'
          ? { ...(answer as object), two_factor_enabled: false }
          : answer;
      },
      memoryPins(),
      KDF_FLOOR,
    );
    await without.refresh();
    expect(without.getState().phase).toBe('two_factor');
    await session.refresh();
    expect(session.getState().phase).toBe('new');
  });

  it('says why the vault cannot be reached - and holds no key then', async () => {
    const refusing = new VaultSession(
      1,
      async () => {
        throw new VaultApiError(
          403,
          'impersonation',
          'Not while impersonating.',
        );
      },
      memoryPins(),
      KDF_FLOOR,
    );
    await refusing.refresh();
    expect(refusing.getState()).toMatchObject({
      phase: 'unavailable',
      error: { code: 'impersonation' },
    });
    expect(refusing.client.unlocked).toBe(false);
  });
});

describe('closing by itself', () => {
  it('locks after the idle time of the policy - here and on the server', async () => {
    vi.useFakeTimers();
    server.policy.session.idle_seconds = 120;
    const session = sessionFor(1, 'alice');
    await session.enroll(MASTER);
    expect(server.sessions.size).toBe(1);

    await vi.advanceTimersByTimeAsync(119_000);
    expect(session.getState().phase).toBe('unlocked');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(session.getState()).toMatchObject({
      phase: 'locked',
      lockedBy: 'idle',
    });
    expect(session.client.unlocked).toBe(false);
    expect(server.sessions.size).toBe(0);
  });

  it('stays open while the user works in it', async () => {
    vi.useFakeTimers();
    server.policy.session.idle_seconds = 120;
    const session = sessionFor(1, 'alice');
    await session.enroll(MASTER);

    for (let minute = 0; minute < 5; minute += 1) {
      await vi.advanceTimersByTimeAsync(100_000);
      session.touch();
    }
    expect(session.getState().phase).toBe('unlocked');
    await session.run((client) => client.vaults());
    await vi.advanceTimersByTimeAsync(119_000);
    expect(session.getState().phase).toBe('unlocked');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(session.getState().phase).toBe('locked');
  });

  it('shows the lock when the server ended the session', async () => {
    const session = sessionFor(1, 'alice');
    await session.enroll(MASTER);
    const [vault] = await session.run((client) => client.vaults());
    await session.run((client) => client.createItem(vault.id, META, {}));

    server.sessions.clear(); // too old, or locked from another device
    await expect(
      session.run((client) => client.items(vault.id)),
    ).rejects.toMatchObject({ code: 'vault_locked' });
    expect(session.getState()).toMatchObject({
      phase: 'locked',
      lockedBy: 'server',
    });
    expect(session.client.fingerprint).toBeNull();
  });

  it('notices a session ended elsewhere when it asks for the status', async () => {
    const session = sessionFor(1, 'alice');
    await session.enroll(MASTER);
    server.sessions.clear();
    await session.refresh();
    expect(session.getState()).toMatchObject({
      phase: 'locked',
      lockedBy: 'server',
    });
  });

  it('keeps the vault open over a dropped connection', async () => {
    let offline = false;
    server.addUser(1, 'alice');
    const transport = server.transportFor(1);
    const session = new VaultSession(
      1,
      async (...request) => {
        if (offline) {
          throw new VaultApiError(0, 'network', 'Network Error');
        }
        return transport(...request);
      },
      memoryPins(),
      KDF_FLOOR,
    );
    await session.enroll(MASTER);
    offline = true;
    await session.refresh();
    expect(session.getState().phase).toBe('unlocked');
  });

  it('forgets the keys on logout, wherever the user is', async () => {
    const session = vaultSessionOf(1, () => sessionFor(1, 'alice'));
    await session.enroll(MASTER);
    expect(vaultSessionOf(1, () => sessionFor(1, 'alice'))).toBe(session);

    leaveVault();
    expect(session.client.unlocked).toBe(false);
    await Promise.resolve();
    expect(server.sessions.size).toBe(0);
    // The next login starts anew.
    const next = vaultSessionOf(1, () => sessionFor(1, 'alice'));
    expect(next).not.toBe(session);
    expect(next.client.unlocked).toBe(false);
  });

  it('never hands one user the open vault of another', async () => {
    const alice = vaultSessionOf(1, () => sessionFor(1, 'alice'));
    await alice.enroll(MASTER);
    const bob = vaultSessionOf(2, () => sessionFor(2, 'bob'));
    expect(bob.userId).toBe(2);
    expect(bob.client.unlocked).toBe(false);
    expect(alice.client.unlocked).toBe(false);
  });

  it('starts over after a reset with the login password', async () => {
    const session = sessionFor(1, 'alice');
    await session.enroll(MASTER);
    const answer = await session.reset('login-alice', false);
    expect(answer.vaults_lost).toHaveLength(1);
    expect(session.getState().phase).toBe('new');
    expect(session.client.unlocked).toBe(false);
  });
});
