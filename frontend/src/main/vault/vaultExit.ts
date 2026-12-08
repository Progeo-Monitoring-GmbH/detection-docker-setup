/**
 * "The user leaves": the password manager forgets its keys at once - on
 * logout, wherever the user is in the portal.
 *
 * A module of its own without any import, so the login code can call it
 * without loading the password manager (its cryptography is only loaded
 * with its pages).
 */

const handlers = new Set<() => void>();

/** Run `handler` when the user leaves - returns how to stop that. */
export const onVaultExit = (handler: () => void): (() => void) => {
  handlers.add(handler);
  return () => {
    handlers.delete(handler);
  };
};

/** Called on logout, before the login is given up (the lock request still needs it). */
export const leaveVault = () => {
  for (const handler of [...handlers]) {
    try {
      handler();
    } catch {
      // Leaving must not fail because of the password manager.
    }
  }
};
