import { deviceIdOf, newDeviceId } from '../../src/main/vault/device';
import { type PinStore, storedPins } from '../../src/main/vault/pins';
import type { Transport } from '../../src/main/vault/vaultApi';
import { ext } from './browserApi';
import type { Unlocked } from './extensionClient';

/**
 * What the extension keeps between two openings of its popup.
 *
 * storage.session - memory of the browser, never on disk, only for the
 * extension's own pages, empty after a browser restart:
 *   the unlocked vault (session token, private keys) with the time it locks.
 * storage.local - on disk, like a page's localStorage:
 *   the fingerprints of other users' keys (public, trust on first use), the
 *   login tokens (portal.ts) and the id this extension is known again by
 *   at an unlock (device.ts).
 */

export type Snapshot = Unlocked & {
  userId: number;
  /** The last time the user did something in the popup. */
  activeAt: number;
  /** Locks after this long without (the policy's idle time). */
  idleMs: number;
  /** Locks then at the latest (the policy's session lifetime). */
  expiresAt: number;
};

const SNAPSHOT_KEY = 'vaultUnlocked';
/** The alarm the background script wakes up for (background.ts). */
export const IDLE_ALARM = 'vault-idle';

const whole = (value: unknown): value is number => Number.isSafeInteger(value);

/** When this unlocked vault locks by itself. */
export const deadlineOf = (snapshot: Snapshot): number =>
  Math.min(snapshot.activeAt + snapshot.idleMs, snapshot.expiresAt);

export const readSnapshot = async (): Promise<Snapshot | null> => {
  const stored = (await ext().storage.session.get(SNAPSHOT_KEY))[
    SNAPSHOT_KEY
  ] as Partial<Snapshot> | undefined;
  return stored &&
    typeof stored.session === 'string' &&
    typeof stored.keys === 'string' &&
    whole(stored.userId) &&
    whole(stored.activeAt) &&
    whole(stored.idleMs) &&
    whole(stored.expiresAt)
    ? (stored as Snapshot)
    : null;
};

/** Keep the unlocked vault and wake the background script when it is to lock. */
export const saveSnapshot = async (snapshot: Snapshot) => {
  await ext().storage.session.set({ [SNAPSHOT_KEY]: snapshot });
  await ext().alarms.create(IDLE_ALARM, { when: deadlineOf(snapshot) });
};

export const clearSnapshot = async () => {
  await ext().storage.session.remove(SNAPSHOT_KEY);
  await ext().alarms.clear(IDLE_ALARM);
};

/**
 * An unlocked vault is over: the keys are gone here at once, and the server
 * is told to end the session - if it answers; it ends it by itself anyway.
 */
export const endSnapshot = async (snapshot: Snapshot, send: Transport) => {
  await clearSnapshot();
  await send('post', 'keys/lock/', {}, snapshot.session).catch(() => undefined);
};

const DEVICE_KEY = 'vaultDevice';

/**
 * The id this extension names at every unlock (device.ts) - made once, kept
 * with the login. Its own, not the portal page's: the extension is another
 * client, and its first unlock is mailed to the user like any new browser.
 * A storage that does not keep it gives a new one every time.
 */
export const deviceId = async (): Promise<string> => {
  try {
    const known = deviceIdOf(
      (await ext().storage.local.get(DEVICE_KEY))[DEVICE_KEY],
    );
    if (known) {
      return known;
    }
    const made = newDeviceId();
    await ext().storage.local.set({ [DEVICE_KEY]: made });
    return made;
  } catch {
    return newDeviceId();
  }
};

/**
 * The fingerprints this extension has seen for other users (pins.ts), per
 * login. The extension's storage answers asynchronously, the client asks
 * synchronously: everything is read once, and written through from then on.
 */
export const loadPins = async (ownUserId: number): Promise<PinStore> => {
  const key = `vaultKeyPins:${ownUserId}`;
  let text = (await ext().storage.local.get(key))[key];
  return storedPins(ownUserId, {
    getItem: () => (typeof text === 'string' ? text : null),
    setItem: (_name, value) => {
      text = value;
      void ext().storage.local.set({ [key]: value });
    },
  });
};
