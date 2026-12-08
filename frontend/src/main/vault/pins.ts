/**
 * The fingerprints of other users' keys this browser has seen (trust on
 * first use): a vault key is only sealed to, and a grant only accepted from,
 * keys with the fingerprint known for that user. If the server later shows
 * other keys for someone, the client stops and the user compares the new
 * fingerprint with that person before going on.
 *
 * Kept per login in localStorage - fingerprints are public, and what could
 * rewrite them there (a script in this page) could do anything anyway.
 */

export type PinStore = {
  get: (userId: number) => string | null;
  set: (userId: number, fingerprint: string) => void;
};

export const memoryPins = (): PinStore => {
  const pins = new Map<number, string>();
  return {
    get: (userId) => pins.get(userId) ?? null,
    set: (userId, fingerprint) => void pins.set(userId, fingerprint),
  };
};

const storageKey = (ownUserId: number) => `vaultKeyPins:${ownUserId}`;

/** The pins of the user logged in, in `storage` - in memory only if it is unavailable. */
export const storedPins = (
  ownUserId: number,
  storage?: Pick<Storage, 'getItem' | 'setItem'>,
): PinStore => {
  let target = storage;
  if (!target) {
    try {
      target = window.localStorage;
    } catch {
      return memoryPins();
    }
  }
  const store = target;
  const read = (): Record<string, string> => {
    try {
      const pins = JSON.parse(store.getItem(storageKey(ownUserId)) ?? '{}');
      return pins && typeof pins === 'object' && !Array.isArray(pins)
        ? pins
        : {};
    } catch {
      return {};
    }
  };
  // Also what could not be written (storage full or blocked): for this visit.
  const unsaved = new Map<number, string>();
  return {
    get: (userId) => {
      const pin = unsaved.get(userId) ?? read()[String(userId)];
      return typeof pin === 'string' ? pin : null;
    },
    set: (userId, fingerprint) => {
      try {
        store.setItem(
          storageKey(ownUserId),
          JSON.stringify({ ...read(), [String(userId)]: fingerprint }),
        );
        unsaved.delete(userId);
      } catch {
        unsaved.set(userId, fingerprint);
      }
    },
  };
};
