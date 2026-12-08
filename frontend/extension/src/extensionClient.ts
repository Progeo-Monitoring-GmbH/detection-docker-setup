import { b64u, b64uBytes, wipe } from '../../src/main/vault/bytes';
import type { UnlockActivity } from '../../src/main/vault/vaultApi';
import { VaultClient } from '../../src/main/vault/vaultClient';
import { Keys } from '../../src/main/vault/vaultCrypto';

/**
 * The vault client of the extension: the portal's client unchanged, plus a
 * way to carry an unlocked vault from one opening of the popup to the next.
 *
 * A popup lives only while it is open, and the browser stops the background
 * script after seconds without work - memory alone would ask for the master
 * password at every click. So the unlocked state (the session token and the
 * private keys) is put into storage.session (store.ts): kept in the
 * browser's memory, never written to disk, readable by the extension's own
 * pages only, gone when the browser closes. Vault and item keys are not
 * kept; they are opened anew from what the server sends, with every check
 * the client makes.
 */

export type Unlocked = {
  /** The token of the unlocked session (X-Vault-Session). */
  session: string;
  /** The private keys as Keys.serialize() writes them, base64url. */
  keys: string;
  /** What the unlock told about the ones before it - shown until the vault locks. */
  notice?: UnlockActivity | null;
};

export class ExtensionVaultClient extends VaultClient {
  /** What restoreUnlocked() needs to go on from here - null while locked. */
  exportUnlocked(): Unlocked | null {
    if (!this.keys || !this.session) {
      return null;
    }
    const serialized = this.keys.serialize();
    try {
      return {
        session: this.session,
        keys: b64u(serialized),
        notice: this.lastUnlock,
      };
    } finally {
      wipe(serialized);
    }
  }

  /**
   * Go on with an unlocked vault of an earlier popup. Whether the session
   * still counts is the server's word: the first request tells, and a
   * session that ended there locks this client again.
   */
  restoreUnlocked(state: Unlocked) {
    const serialized = b64uBytes(state.keys);
    try {
      const keys = Keys.deserialize(serialized);
      this.forget();
      this.keys = keys;
      this.session = state.session;
      this.lastUnlock = state.notice ?? null;
    } finally {
      wipe(serialized);
    }
  }
}
