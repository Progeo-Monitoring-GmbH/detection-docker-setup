import { clearCopied } from './clipboard';
import type { PinStore } from './pins';
import {
  apiErrorOf,
  type Browser,
  type ResetAnswer,
  type StatusAnswer,
  type Transport,
  type VaultApiError,
} from './vaultApi';
import { VaultClient } from './vaultClient';
import { KDF_DEFAULT } from './vaultCrypto';
import { onVaultExit } from './vaultExit';

/**
 * The unlocked vault of the user at this browser tab: one VaultClient, kept
 * in memory while the user moves through the portal, and what the pages
 * need to know about it.
 *
 * It locks by itself: after the idle time of the policy without anything
 * done in the password manager, when the server says the session is over,
 * on logout and when another user logs in. A reload of the page locks too -
 * nothing of it is ever written to a storage.
 */

export type Phase =
  /** The status is not known yet. */
  | 'loading'
  /** The server cannot be asked, or refuses (error says why). */
  | 'unavailable'
  /** The vault needs two-factor authentication, the user has none. */
  | 'two_factor'
  /** No keys yet: choose a master password. */
  | 'new'
  | 'locked'
  | 'unlocked';

export type SessionState = {
  phase: Phase;
  status: StatusAnswer | null;
  error: VaultApiError | null;
  /** Why it locked without the user asking - null if they did. */
  lockedBy: 'idle' | 'server' | null;
};

const FALLBACK_IDLE_SECONDS = 300;

export class VaultSession {
  readonly client: VaultClient;

  private state: SessionState = {
    phase: 'loading',
    status: null,
    error: null,
    lockedBy: null,
  };
  private readonly listeners = new Set<() => void>();
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private lastActivity = 0;

  constructor(
    readonly userId: number,
    transport: Transport,
    pins: PinStore,
    kdfLeast = KDF_DEFAULT,
    /** What this browser names itself as at an unlock (device.ts). */
    browser: Browser = {},
  ) {
    this.client = new VaultClient(transport, userId, pins, kdfLeast, browser);
  }

  // Arrow functions: handed to useSyncExternalStore and event handlers as they are.
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getState = (): SessionState => this.state;

  private set(change: Partial<SessionState>) {
    this.state = { ...this.state, ...change };
    for (const listener of [...this.listeners]) {
      listener();
    }
  }

  private phaseOf(status: StatusAnswer): Phase {
    if (status.policy.two_factor_required && !status.two_factor_enabled) {
      return 'two_factor';
    }
    if (!status.enrolled) {
      return 'new';
    }
    return this.client.unlocked ? 'unlocked' : 'locked';
  }

  /** Ask the server how things stand. */
  refresh = async () => {
    const wasUnlocked = this.client.unlocked;
    try {
      const status = await this.client.status();
      const phase = this.phaseOf(status);
      this.set({
        status,
        error: null,
        phase,
        // The server ended a session this tab still held.
        lockedBy:
          wasUnlocked && phase === 'locked' ? 'server' : this.state.lockedBy,
      });
      if (phase !== 'unlocked') {
        this.stopIdle();
      }
    } catch (error) {
      const failure = apiErrorOf(error);
      if (failure.code === 'network' && this.state.phase === 'unlocked') {
        // The connection dropped for a moment: the next request tells.
        return;
      }
      this.client.forget();
      this.stopIdle();
      this.set({
        phase:
          failure.code === 'two_factor_required' ? 'two_factor' : 'unavailable',
        error: failure,
      });
    }
  };

  private async opened() {
    this.set({ lockedBy: null });
    await this.refresh();
    this.touch();
  }

  async enroll(password: string, onProgress?: (progress: number) => void) {
    await this.client.enroll(password, onProgress);
    await this.opened();
  }

  async unlock(password: string, onProgress?: (progress: number) => void) {
    await this.client.unlock(password, onProgress);
    await this.opened();
  }

  /** Lock: the keys are gone at once, whatever the server answers. */
  lock = async (
    everywhere = false,
    by: SessionState['lockedBy'] = null,
  ): Promise<void> => {
    this.stopIdle();
    const told = this.client.lock(everywhere);
    void clearCopied();
    if (this.state.phase === 'unlocked') {
      this.set({ phase: 'locked', lockedBy: by });
    }
    await told;
  };

  /** The master password is forgotten: new keys, with the login password. */
  async reset(loginPassword: string, confirmLost: boolean) {
    const answer: ResetAnswer = await this.client.resetOwn(
      loginPassword,
      confirmLost,
    );
    this.stopIdle();
    await this.refresh();
    return answer;
  }

  /**
   * Work with the unlocked vault. If the server ended the session meanwhile
   * (the client then holds no key any more), the pages show the lock.
   */
  async run<T>(work: (client: VaultClient) => Promise<T>): Promise<T> {
    this.touch();
    try {
      return await work(this.client);
    } finally {
      if (!this.client.unlocked && this.state.phase === 'unlocked') {
        this.stopIdle();
        void clearCopied();
        this.set({ phase: 'locked', lockedBy: 'server' });
      }
    }
  }

  // -- idle --------------------------------------------------------------------

  private idleMs(): number {
    const seconds = this.state.status?.policy.session.idle_seconds;
    return (seconds && seconds > 0 ? seconds : FALLBACK_IDLE_SECONDS) * 1000;
  }

  /** The user did something in the password manager: the idle time starts anew. */
  touch = () => {
    if (!this.client.unlocked) {
      return;
    }
    this.lastActivity = Date.now();
    if (this.idleTimer === null) {
      this.schedule();
    }
  };

  private schedule() {
    const wait = this.lastActivity + this.idleMs() - Date.now();
    this.idleTimer = setTimeout(
      () => {
        this.idleTimer = null;
        if (Date.now() - this.lastActivity >= this.idleMs()) {
          void this.lock(false, 'idle');
        } else {
          this.schedule();
        }
      },
      Math.max(0, wait),
    );
  }

  private stopIdle() {
    if (this.idleTimer !== null) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  /** The user is gone: forget everything and tell the server, nobody listens any more. */
  end() {
    this.stopIdle();
    void this.client.lock();
    void clearCopied();
    this.listeners.clear();
  }
}

// -- the session of the user logged in -------------------------------------------

let current: VaultSession | null = null;

/** End the session there is - on logout (vaultExit.ts) and for another user. */
export const endVaultSession = () => {
  current?.end();
  current = null;
};

/** The session of `userId` - made with `make` if there is none; another user's ends. */
export const vaultSessionOf = (
  userId: number,
  make: () => VaultSession,
): VaultSession => {
  if (current?.userId !== userId) {
    endVaultSession();
    current = make();
  }
  return current!;
};

onVaultExit(endVaultSession);
