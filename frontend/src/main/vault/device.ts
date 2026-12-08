import { b64u, randomBytes } from './bytes';

/**
 * The id this browser is known again by (progeo/vault/activity.py): 32
 * random bytes, made once and kept. A client names it when it enrolls and
 * unlocks; the server stores its hash and mails the user when the vault is
 * unlocked from a browser it has not seen for them.
 *
 * It is no secret worth more than the login next to it: whoever copies this
 * storage has both. What it tells apart is the master password used from
 * somewhere else.
 */

const DEVICE_KEY = 'vaultDevice';
const SHAPE = /^[A-Za-z0-9_-]{43}$/;

type Store = Pick<Storage, 'getItem' | 'setItem'>;

/** A new id: 32 random bytes, base64url. */
export const newDeviceId = (): string => b64u(randomBytes(32));

/** `value` if it is an id as newDeviceId() makes them. */
export const deviceIdOf = (value: unknown): string | null =>
  typeof value === 'string' && SHAPE.test(value) ? value : null;

/**
 * This browser's id - made at the first call. Without a storage that keeps
 * it (private mode, storage refused) every call gives a new one: the browser
 * then counts as new at every unlock, which is the safe side.
 */
export const deviceId = (store?: Store): string => {
  try {
    const kept = store ?? window.localStorage;
    const known = deviceIdOf(kept.getItem(DEVICE_KEY));
    if (known) {
      return known;
    }
    const made = newDeviceId();
    kept.setItem(DEVICE_KEY, made);
    return made;
  } catch {
    return newDeviceId();
  }
};
