import type { PinStore } from '../../../src/main/vault/pins';
import type { PublicKeys } from '../../../src/main/vault/protocol';
import type {
  Transport,
  UnlockActivity,
} from '../../../src/main/vault/vaultApi';
import { KeysChanged } from '../../../src/main/vault/vaultClient';
import { KDF_DEFAULT } from '../../../src/main/vault/vaultCrypto';
import { codeOf } from '../../../src/main/vault/vaultMessages';
import type { Tab } from '../browserApi';
import { ExtensionVaultClient } from '../extensionClient';
import type { FillResult } from '../fill';
import { type Login, type LoginOutcome, userIdOf, usernameOf } from '../portal';
import { fillableOn, type Page, pageOf } from '../site';
import { deadlineOf, endSnapshot, type Snapshot } from '../store';

/**
 * What the popup does, without its looks (Popup.tsx): log in, unlock, find
 * the logins for the page of the current tab, fill the one the user picks.
 *
 * The popup holds the vault client itself. It exists only while the user
 * has it open, and it opens only on the user's click - which is also what
 * gives the extension access to that one tab (activeTab). Nothing happens
 * on a page the user did not open the popup on.
 */

/** Everything the controller reaches outside itself - the specs put stand-ins here (env.ts has the real ones). */
export type Env = {
  readLogin: () => Promise<Login | null>;
  login: (
    username: string,
    password: string,
    otp?: string,
  ) => Promise<LoginOutcome>;
  logout: () => Promise<void>;
  transport: Transport;
  loadPins: (userId: number) => Promise<PinStore>;
  /** The id this extension is known again by at an unlock (store.ts). */
  deviceId: () => Promise<string>;
  readSnapshot: () => Promise<Snapshot | null>;
  saveSnapshot: (snapshot: Snapshot) => Promise<void>;
  clearSnapshot: () => Promise<void>;
  /** The tab the popup was opened on. */
  activeTab: () => Promise<Tab | null>;
  /** A tab as it is now - null if it is gone. */
  tab: (tabId: number) => Promise<Tab | null>;
  /** Run fill.ts in the tab's top frame. */
  inject: (
    tabId: number,
    origin: string,
    username: string,
    password: string,
  ) => Promise<FillOutcome>;
  kdfLeast?: typeof KDF_DEFAULT;
};

/** no_access: the browser does not let the extension into this page. */
export type FillOutcome = FillResult | { ok: false; reason: 'no_access' };

/** A login offered for the page - no secret in it. */
type Offer = {
  id: string;
  name: string;
  username: string;
  /** The shared vault it is in - null for the personal one. */
  vault: string | null;
};

/** The server shows other keys for someone than this extension knows. */
export type KeyChange = { userId: number; known: string; shown: PublicKeys };

export type State =
  | { view: 'loading' }
  | { view: 'login'; needsOtp: boolean }
  /** Nothing to do here before something is done elsewhere - or the server cannot be asked. */
  | {
      view: 'blocked';
      reason: 'two_factor' | 'not_enrolled' | 'error';
      error: unknown;
      username: string;
    }
  | { view: 'locked'; username: string; lockedBy: 'idle' | 'server' | null }
  | {
      view: 'unlocked';
      username: string;
      /** null: no page a login can be filled into (not https, a page of the browser). */
      page: Page | null;
      offers: Offer[];
      changes: KeyChange[];
      /** The unlock before this one and the wrong master passwords since. */
      notice: UnlockActivity | null;
    };

/** Why the vault is locked - shown with the master password field. */
type LockedBy = Extract<State, { view: 'locked' }>['lockedBy'];

const FALLBACK_IDLE_SECONDS = 300;
const FALLBACK_MAX_SECONDS = 8 * 3600;

export class PopupController {
  private state: State = { view: 'loading' };
  private readonly listeners = new Set<() => void>();
  private client: ExtensionVaultClient | null = null;
  private username = '';
  private tabId: number | null = null;
  private idleMs = FALLBACK_IDLE_SECONDS * 1000;
  private expiresAt = 0;

  constructor(private readonly env: Env) {}

  // Arrow functions: handed to useSyncExternalStore as they are.
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getState = (): State => this.state;

  private set(state: State) {
    this.state = state;
    for (const listener of [...this.listeners]) {
      listener();
    }
  }

  /** The popup opened: where do things stand? */
  start = async (): Promise<void> => {
    this.set({ view: 'loading' });
    const { env } = this;
    const login = await env.readLogin();
    const userId = login ? userIdOf(login) : null;
    const snapshot = await env.readSnapshot();
    if (!login || userId === null) {
      // No login, no vault: what is left of one is forgotten.
      if (snapshot) {
        await env.clearSnapshot();
      }
      this.client = null;
      this.set({ view: 'login', needsOtp: false });
      return;
    }
    this.username = usernameOf(login);
    const client = new ExtensionVaultClient(
      env.transport,
      userId,
      await env.loadPins(userId),
      env.kdfLeast ?? KDF_DEFAULT,
      // An unlock from a browser the server has not seen is mailed to the user.
      { device: await env.deviceId(), client: 'extension' },
    );
    this.client = client;

    const lockedBy = snapshot ? await this.resume(client, snapshot, userId) : null;
    const restored = client.unlocked;

    try {
      await this.showStatus(client, restored, lockedBy);
    } catch (error) {
      await this.failed(error);
    }
  };

  /**
   * The unlocked vault an earlier popup kept: taken up again while its time
   * lasts. Else it is ended - the lock it says why (null: nothing to say).
   */
  private async resume(
    client: ExtensionVaultClient,
    snapshot: Snapshot,
    userId: number,
  ): Promise<LockedBy> {
    const own = snapshot.userId === userId;
    if (own && Date.now() < deadlineOf(snapshot)) {
      try {
        client.restoreUnlocked(snapshot);
        this.idleMs = snapshot.idleMs;
        this.expiresAt = snapshot.expiresAt;
      } catch {
        await this.env.clearSnapshot();
      }
      return null;
    }
    // Its time is up, or it is another user's.
    await endSnapshot(snapshot, this.env.transport);
    return own ? 'idle' : null;
  }

  /** What the server says about the user's vault: blocked, the logins for the page, or locked. */
  private async showStatus(
    client: ExtensionVaultClient,
    restored: boolean,
    lockedBy: LockedBy,
  ) {
    const status = await client.status();
    if (status.policy.two_factor_required && !status.two_factor_enabled) {
      this.block('two_factor');
    } else if (!status.enrolled) {
      this.block('not_enrolled');
    } else if (client.unlocked) {
      await this.showOffers();
    } else {
      if (restored) {
        // The server ended the session meanwhile.
        await this.env.clearSnapshot();
      }
      this.set({
        view: 'locked',
        username: this.username,
        lockedBy: restored ? 'server' : lockedBy,
      });
    }
  }

  private block(
    reason: 'two_factor' | 'not_enrolled' | 'error',
    error: unknown = null,
  ) {
    this.set({ view: 'blocked', reason, error, username: this.username });
  }

  /** The login or the unlocked session is over: show that. False for any other failure. */
  private async ended(error: unknown): Promise<boolean> {
    const code = codeOf(error);
    if (code === 'not_authenticated') {
      await this.env.clearSnapshot();
      this.client?.forget();
      this.client = null;
      this.set({ view: 'login', needsOtp: false });
      return true;
    }
    if (code === 'vault_locked') {
      // Idle too long for the server, or locked from elsewhere.
      await this.env.clearSnapshot();
      this.client?.forget();
      this.set({ view: 'locked', username: this.username, lockedBy: 'server' });
      return true;
    }
    return false;
  }

  /** A request failed and there is nothing to go on with: show why. */
  private async failed(error: unknown) {
    if (await this.ended(error)) {
      return;
    }
    if (codeOf(error) === 'two_factor_required') {
      this.block('two_factor');
    } else {
      this.block('error', error);
    }
  }

  /** The user did something with the unlocked vault: the idle time starts anew. */
  private async touch() {
    const unlocked = this.client?.exportUnlocked();
    if (!this.client || !unlocked) {
      return;
    }
    await this.env.saveSnapshot({
      ...unlocked,
      userId: this.client.userId,
      activeAt: Date.now(),
      idleMs: this.idleMs,
      expiresAt: this.expiresAt,
    });
  }

  private async showOffers() {
    const client = this.client!;
    await this.touch();
    const tab = await this.env.activeTab();
    const page = pageOf(tab?.url);
    this.tabId = page && tab?.id !== undefined ? tab.id : null;

    const vaults = await client.vaults();
    const changes = new Map<number, KeyChange>();
    for (const { problem } of vaults) {
      if (problem instanceof KeysChanged) {
        changes.set(problem.userId, {
          userId: problem.userId,
          known: problem.known,
          shown: problem.shown,
        });
      }
    }
    const shared = new Map(
      vaults
        .filter((vault) => vault.kind === 'shared')
        .map((vault) => [vault.id, vault.name ?? '']),
    );
    // The client's lookup keeps what is for this page; site.ts then drops
    // what is saved for more than one site (a public suffix).
    const found = page ? await client.lookup(page.url) : [];
    const offers = found
      .filter((item) => item.meta && fillableOn(item.meta.urls, page!.url))
      .map((item) => ({
        id: item.id,
        name: item.meta!.name,
        username: item.meta!.username ?? '',
        vault: shared.get(item.vaultId) ?? null,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
    this.set({
      view: 'unlocked',
      username: this.username,
      page,
      offers,
      changes: [...changes.values()],
      notice: client.lastUnlock,
    });
  }

  /** Log in at the portal. The outcome says what the form is to ask for next. */
  signIn = async (
    username: string,
    password: string,
    otp = '',
  ): Promise<LoginOutcome> => {
    const outcome = await this.env.login(username, password, otp);
    if (outcome.ok) {
      await this.start();
    } else if (
      outcome.reason === 'otp_required' ||
      outcome.reason === 'otp_invalid'
    ) {
      this.set({ view: 'login', needsOtp: true });
    }
    return outcome;
  };

  /** Unlock with the master password - it goes no further than the client's key derivation. */
  unlock = async (
    password: string,
    onProgress?: (progress: number) => void,
  ): Promise<void> => {
    const client = this.client;
    if (!client) {
      return this.start();
    }
    try {
      await client.unlock(password, onProgress);
      const policy = client.policy?.session;
      this.idleMs = (policy?.idle_seconds || FALLBACK_IDLE_SECONDS) * 1000;
      this.expiresAt =
        Date.now() + (policy?.max_seconds || FALLBACK_MAX_SECONDS) * 1000;
      await this.showOffers();
    } catch (error) {
      await this.ended(error);
      throw error;
    }
  };

  /**
   * Fill the login the user picked into the page the popup was opened on.
   * The secret is fetched only now (the server notes it in the audit log),
   * and only if the tab still shows that site - checked again after the
   * fetch, and once more inside the page (fill.ts).
   */
  fill = async (offerId: string): Promise<FillOutcome> => {
    const { state, client, tabId, env } = this;
    if (state.view !== 'unlocked' || !client || !state.page || tabId === null) {
      return { ok: false, reason: 'moved' };
    }
    const origin = state.page.origin;
    const pageNow = async () => {
      const now = pageOf((await env.tab(tabId))?.url);
      return now && now.origin === origin ? now : null;
    };
    if (!(await pageNow())) {
      return { ok: false, reason: 'moved' };
    }
    await this.touch();
    let item;
    try {
      item = await client.item(offerId);
    } catch (error) {
      await this.ended(error);
      throw error;
    }
    const page = await pageNow();
    // The item as just decrypted decides, not the list shown a while ago.
    if (!page || !item.meta || !fillableOn(item.meta.urls, page.url)) {
      return { ok: false, reason: 'moved' };
    }
    return env.inject(
      tabId,
      page.origin,
      item.meta.username ?? '',
      item.secret?.password ?? '',
    );
  };

  /** The user compared the new fingerprint with its owner: these are their keys from now on. */
  acceptKeys = async (change: KeyChange): Promise<void> => {
    if (!this.client?.unlocked) {
      return;
    }
    this.client.acceptKeys(change.userId, change.shown);
    try {
      await this.showOffers();
    } catch (error) {
      await this.failed(error);
    }
  };

  lock = async (): Promise<void> => {
    await this.env.clearSnapshot();
    await this.client?.lock();
    this.set({ view: 'locked', username: this.username, lockedBy: null });
  };

  signOut = async (): Promise<void> => {
    await this.env.clearSnapshot();
    await this.client?.lock();
    this.client = null;
    await this.env.logout();
    this.set({ view: 'login', needsOtp: false });
  };
}
