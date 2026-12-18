import { sha256 } from '@noble/hashes/sha2.js';
import {
  type Bytes,
  b64u,
  fromUtf8,
  hex,
  randomBytes,
  randomUuid,
  utf8,
  wipe,
} from './bytes';
import { hostOf, hostsAbove, hostsOf, isFor } from './hosts';
import type { PinStore } from './pins';
import {
  aad,
  fingerprint as fingerprintOf,
  grantMessage,
  hpkeInfo,
  INFO_AUTH,
  INFO_KEK,
  isSuite,
  keyBindingMessage,
  type PublicKeys,
} from './protocol';
import {
  type ActivityPage,
  auditQuery,
  type AuditFilter,
  type AuditPage,
  type Browser,
  type DirectoryUser,
  type ItemAnswer,
  type MemberAnswer,
  type Method,
  type Policy,
  type ResetAnswer,
  type Role,
  type StatusAnswer,
  type Transport,
  type UnlockActivity,
  type UnlockAnswer,
  type VaultAnswer,
  VaultApiError,
  type VaultDetailAnswer,
} from './vaultApi';
import {
  decrypt,
  decryptJson,
  encrypt,
  encryptJson,
  KDF_DEFAULT,
  type KdfParams,
  Keys,
  lookupKey,
  lookupTag,
  masterKey,
  newKdf,
  Refused,
  seal,
  subkey,
  verifySignature,
} from './vaultCrypto';

/**
 * The browser's client of the password manager - the counterpart of the
 * backend's reference client (progeo/vault/tests/reference_client.py,
 * docs/specs/password_manager.md).
 *
 * Everything secret stays in here, in memory: the keys derived from the
 * master password, the private keys, the vault keys. Nothing of it is
 * written to any storage; lock() and a reload of the page forget it.
 *
 * The client does not trust the server:
 * - it refuses key-derivation parameters below its own floor;
 * - it checks that the private keys it decrypted belong to the public keys
 *   the server shows;
 * - it accepts a vault key only with a valid signature of who granted it,
 *   made with keys whose fingerprint it knows (pins.ts);
 * - every ciphertext is bound to its place: a value the server moved, mixed
 *   up or rolled back does not decrypt.
 */

/** What the listings need of an item - encrypted with the item's key. */
export type ItemMeta = {
  name: string;
  username?: string;
  urls?: string[];
  folder?: string;
};

/** What is only fetched for one item at a time - every fetch is in the audit log. */
export type ItemSecret = {
  password?: string;
  totp?: string;
  notes?: string;
};

export type VaultEntry = {
  id: string;
  kind: 'personal' | 'shared';
  role: Role;
  keyVersion: number;
  rotationRequired: boolean;
  /** The decrypted name - null without a usable key. */
  name: string | null;
  /** The key was not handed to this user yet. */
  pending: boolean;
  /** Why the key the server sent is not used - null if it is. */
  problem: Refused | null;
  items?: number;
  members?: number;
};

/** known: the keys this browser has seen; new: none seen yet; changed / inconsistent: not used; none: no keys. */
type Trust = 'known' | 'new' | 'changed' | 'inconsistent' | 'none';

export type Member = MemberAnswer & { trust: Trust };

export type VaultDetail = VaultEntry & { memberList: Member[] };

export type Item = {
  id: string;
  vaultId: string;
  version: number;
  updatedAt: number | null;
  updatedBy: number | null;
  /** null: this item does not decrypt (problem says why). */
  meta: ItemMeta | null;
  secret?: ItemSecret;
  problem: Refused | null;
};

/** The server shows other keys for a user than this browser knows: compare the fingerprint with them first. */
export class KeysChanged extends Refused {
  userId: number;
  shown: PublicKeys;
  known: string;

  constructor(userId: number, shown: PublicKeys, known: string) {
    super(
      'keys_changed',
      `the keys of user ${userId} changed - compare the fingerprint first`,
    );
    this.name = 'KeysChanged';
    this.userId = userId;
    this.shown = shown;
    this.known = known;
  }
}

/** The name the personal vault is stored under - the pages show their own caption for it. */
const PERSONAL_NAME = 'personal';

const consistent = (userId: number, keys: PublicKeys): boolean => {
  try {
    return (
      isSuite(keys?.suite) &&
      fingerprintOf(keys.suite, keys.sig_public_key, keys.enc_public_key) ===
        keys.fingerprint &&
      verifySignature(
        keys.sig_public_key,
        keyBindingMessage(userId, keys.suite, keys.enc_public_key),
        keys.key_signature,
      )
    );
  } catch {
    return false;
  }
};

const asRefused = (error: unknown): Refused =>
  error instanceof Refused
    ? error
    : new Refused('bad_ciphertext', 'does not decrypt');

const cleanMeta = (meta: ItemMeta): ItemMeta => {
  const urls = (meta.urls ?? []).map((url) => url.trim()).filter(Boolean);
  return {
    name: meta.name.trim(),
    ...(meta.username?.trim() ? { username: meta.username.trim() } : {}),
    ...(urls.length ? { urls } : {}),
    ...(meta.folder?.trim() ? { folder: meta.folder.trim() } : {}),
  };
};

const cleanSecret = (secret: ItemSecret): ItemSecret => ({
  ...(secret.password ? { password: secret.password } : {}),
  ...(secret.totp?.trim() ? { totp: secret.totp.trim() } : {}),
  ...(secret.notes ? { notes: secret.notes } : {}),
});

export class VaultClient {
  /** The policy of the last status() - null before. */
  policy: Policy | null = null;
  /**
   * What the unlock of this session told about the ones before it (the last
   * unlock, wrong master passwords since) - null while locked.
   */
  lastUnlock: UnlockActivity | null = null;

  // protected, not private: the browser extension keeps an unlocked vault
  // across its popup's short life (extension/src/extensionClient.ts). The
  // portal's pages never take either out of the client.
  protected session: string | null = null;
  protected keys: Keys | null = null;
  /** Verified and opened vault keys, by what they were opened from. */
  private readonly vaultKeys = new Map<string, Bytes>();
  /** The vaults as last listed - their key versions for writes. */
  private readonly known = new Map<string, VaultAnswer>();

  constructor(
    private readonly transport: Transport,
    /** The user logged in - part of what the private keys and every grant are bound to. */
    readonly userId: number,
    private readonly pins: PinStore,
    /** The least a new master password's key derivation costs (vaultCrypto.KDF_DEFAULT). */
    private readonly kdfLeast = KDF_DEFAULT,
    /** What this client names itself as when it enrolls and unlocks (device.ts). */
    private readonly browser: Browser = {},
  ) {}

  get unlocked(): boolean {
    return this.keys !== null && this.session !== null;
  }

  /** The fingerprint of the own keys, to compare with colleagues. */
  get fingerprint(): string | null {
    return this.keys?.fingerprint ?? null;
  }

  private async call<T>(
    method: Method,
    path: string,
    body?: unknown,
  ): Promise<T> {
    try {
      return (await this.transport(method, path, body, this.session)) as T;
    } catch (error) {
      if (error instanceof VaultApiError && error.code === 'vault_locked') {
        // The session ran out (idle, lifetime) or was ended elsewhere.
        this.forget();
      }
      throw error;
    }
  }

  private own(): Keys {
    if (!this.keys) {
      throw new VaultApiError(403, 'vault_locked', 'The vault is locked.');
    }
    return this.keys;
  }

  /** Forget every key - without telling the server (lock() does). */
  forget() {
    this.keys?.wipe();
    this.keys = null;
    this.session = null;
    this.lastUnlock = null;
    wipe(...this.vaultKeys.values());
    this.vaultKeys.clear();
    this.known.clear();
  }

  // -- keys ------------------------------------------------------------------

  async status(): Promise<StatusAnswer> {
    const status = (await this.transport(
      'get',
      'status/',
      undefined,
      this.session,
    )) as StatusAnswer;
    this.policy = status.policy;
    if (!status.unlocked && this.session) {
      this.forget();
    }
    return status;
  }

  private async policyNow(): Promise<Policy> {
    return this.policy ?? (await this.status()).policy;
  }

  /** The vault key sealed to a user's keys, and the signature of who hands it over. */
  private grantBody(
    signer: Keys,
    vaultId: string,
    keyVersion: number,
    vaultKey: Bytes,
    recipientId: number,
    recipient: Pick<PublicKeys, 'suite' | 'enc_public_key' | 'fingerprint'>,
  ) {
    const wrapped = seal(
      recipient.suite,
      recipient.enc_public_key,
      vaultKey,
      hpkeInfo(vaultId, keyVersion, recipientId),
    );
    return {
      wrapped_key: wrapped,
      grant_signature: signer.sign(
        grantMessage(
          vaultId,
          keyVersion,
          this.userId,
          recipientId,
          recipient.fingerprint,
          wrapped,
        ),
      ),
      recipient_fingerprint: recipient.fingerprint,
    };
  }

  private newVaultBody(signer: Keys, name: string) {
    const id = randomUuid();
    const key = randomBytes(32);
    try {
      return {
        id,
        name: encrypt(key, utf8(name), aad.vaultName(id, 1)),
        ...this.grantBody(signer, id, 1, key, this.userId, {
          suite: signer.suite,
          enc_public_key: signer.encPublic,
          fingerprint: signer.fingerprint,
        }),
      };
    } finally {
      wipe(key);
    }
  }

  /** Take the session and the private keys out of an unlock answer - or refuse it. */
  private adopt(answer: UnlockAnswer, kek: Bytes) {
    let keys: Keys;
    try {
      keys = Keys.deserialize(
        decrypt(
          kek,
          answer.protected_private_keys,
          aad.privateKeys(this.userId),
        ),
      );
    } catch {
      throw new Refused('bad_keys', 'the private keys do not decrypt');
    }
    if (
      answer.user_id !== this.userId ||
      keys.suite !== answer.suite ||
      keys.encPublic !== answer.enc_public_key ||
      keys.sigPublic !== answer.sig_public_key
    ) {
      keys.wipe();
      throw new Refused(
        'keys_mismatch',
        'the server shows other public keys than mine',
      );
    }
    this.forget();
    this.keys = keys;
    this.session = answer.session;
    this.lastUnlock = answer.activity ?? null;
    this.pins.set(this.userId, keys.fingerprint);
  }

  private async open(authKey: Bytes, kek: Bytes) {
    const answer = (await this.transport(
      'post',
      'keys/unlock/',
      { auth_key: b64u(authKey), ...this.browser },
      null,
    )) as UnlockAnswer;
    try {
      this.adopt(answer, kek);
    } catch (error) {
      // Not used: the session the server opened is ended again.
      void this.transport('post', 'keys/lock/', {}, answer?.session).catch(
        () => undefined,
      );
      throw error;
    }
  }

  /**
   * First use: a master password, new keys, the personal vault - then
   * unlocked. The password never leaves this function.
   */
  async enroll(password: string, onProgress?: (progress: number) => void) {
    const policy = await this.policyNow();
    const suite = policy.suites.find(isSuite);
    if (!suite) {
      throw new Refused(
        'unsupported_suite',
        'the server offers no suite this client knows',
      );
    }
    const kdf = newKdf(policy.kdf.recommended, this.kdfLeast);
    const master = await masterKey(password, kdf, onProgress);
    const authKey = subkey(master, INFO_AUTH);
    const kek = subkey(master, INFO_KEK);
    const keys = Keys.generate(suite);
    try {
      await this.transport(
        'post',
        'keys/enroll/',
        {
          kdf,
          auth_key: b64u(authKey),
          suite,
          enc_public_key: keys.encPublic,
          sig_public_key: keys.sigPublic,
          key_signature: keys.sign(
            keyBindingMessage(this.userId, suite, keys.encPublic),
          ),
          protected_private_keys: encrypt(
            kek,
            keys.serialize(),
            aad.privateKeys(this.userId),
          ),
          personal_vault: this.newVaultBody(keys, PERSONAL_NAME),
          ...this.browser,
        },
        null,
      );
      await this.open(authKey, kek);
    } finally {
      keys.wipe();
      wipe(master, authKey, kek);
    }
  }

  /** Derive, prove, and take the private keys out of what comes back. */
  async unlock(password: string, onProgress?: (progress: number) => void) {
    const { kdf } = (await this.transport(
      'get',
      'keys/kdf/',
      undefined,
      null,
    )) as { kdf: KdfParams };
    // Refused here if the server names parameters below the floor.
    const master = await masterKey(password, kdf, onProgress);
    const authKey = subkey(master, INFO_AUTH);
    const kek = subkey(master, INFO_KEK);
    try {
      await this.open(authKey, kek);
    } finally {
      wipe(master, authKey, kek);
    }
  }

  /** Lock - here in any case, on the server if it answers (`everywhere`: all sessions of the user). */
  async lock(everywhere = false) {
    const session = this.session;
    this.forget();
    if (session) {
      await this.transport(
        'post',
        'keys/lock/',
        { all: everywhere },
        session,
      ).catch(() => undefined);
    }
  }

  /** A new master password: the keys stay, encrypted anew; every other session ends. */
  async changePassword(
    current: string,
    next: string,
    onProgress?: (progress: number) => void,
  ) {
    const keys = this.own();
    const { kdf: kdfNow } = await this.call<{ kdf: KdfParams }>(
      'get',
      'keys/kdf/',
    );
    const half = (offset: number) => (progress: number) =>
      onProgress?.(offset + progress / 2);
    const masterNow = await masterKey(current, kdfNow, half(0));
    const kdf = newKdf((await this.policyNow()).kdf.recommended, this.kdfLeast);
    const master = await masterKey(next, kdf, half(0.5));
    const authNow = subkey(masterNow, INFO_AUTH);
    const authKey = subkey(master, INFO_AUTH);
    const kek = subkey(master, INFO_KEK);
    try {
      return await this.call<{ changed: boolean; sessions_ended: number }>(
        'post',
        'keys/password/',
        {
          auth_key: b64u(authNow),
          kdf,
          new_auth_key: b64u(authKey),
          protected_private_keys: encrypt(
            kek,
            keys.serialize(),
            aad.privateKeys(this.userId),
          ),
        },
      );
    } finally {
      wipe(masterNow, master, authNow, authKey, kek);
    }
  }

  /**
   * The master password is forgotten: throw the keys away, with the login
   * password. The personal vault is lost; shared vaults wait for a manager
   * to hand their keys to the new keys.
   */
  async resetOwn(
    loginPassword: string,
    confirmLost: boolean,
  ): Promise<ResetAnswer> {
    const answer = (await this.transport(
      'post',
      'keys/reset/',
      { password: loginPassword, confirm_lost_vaults: confirmLost },
      null,
    )) as ResetAnswer;
    this.forget();
    return answer;
  }

  /**
   * The user's own activity: their unlocked sessions - here and elsewhere -
   * and the audit entries about them, newest first (`before` pages back).
   * What tells them that someone else unlocked their vault.
   */
  async activity(before?: number, limit = 50): Promise<ActivityPage> {
    return this.call<ActivityPage>(
      'get',
      `activity/${auditQuery({ before, limit })}`,
    );
  }

  // -- others' keys ----------------------------------------------------------

  /** How this browser stands to the keys the server shows for a user - without remembering them. */
  trustOf(userId: number, keys: PublicKeys | null): Trust {
    if (!keys) {
      return 'none';
    }
    if (!consistent(userId, keys)) {
      return 'inconsistent';
    }
    const known = this.pins.get(userId);
    if (known === null) {
      return 'new';
    }
    return known === keys.fingerprint ? 'known' : 'changed';
  }

  /** The public keys of a user, if they are consistent and the ones this browser knows for them (first use pins them). */
  trust(userId: number, keys: PublicKeys): PublicKeys {
    if (!consistent(userId, keys)) {
      throw new Refused('keys_inconsistent', 'public keys are not consistent');
    }
    const known = this.pins.get(userId);
    if (known === null) {
      this.pins.set(userId, keys.fingerprint);
    } else if (known !== keys.fingerprint) {
      throw new KeysChanged(userId, keys, known);
    }
    return keys;
  }

  /** The fingerprint this browser knows for a user - null if it has seen no keys of theirs. */
  knownFingerprint(userId: number): string | null {
    return this.pins.get(userId);
  }

  /** The user compared the new fingerprint with its owner: these are their keys from now on. */
  acceptKeys(userId: number, keys: PublicKeys) {
    if (!consistent(userId, keys)) {
      throw new Refused('keys_inconsistent', 'public keys are not consistent');
    }
    this.pins.set(userId, keys.fingerprint);
  }

  async directory(): Promise<DirectoryUser[]> {
    return (await this.call<{ users: DirectoryUser[] }>('get', 'users/')).users;
  }

  // -- vaults ----------------------------------------------------------------

  /**
   * The vault's key: only from a grant whose signature verifies with the
   * granter's trusted keys - never just because the server sent it.
   */
  private vaultKey(vault: VaultAnswer): Bytes {
    const keys = this.own();
    const key = vault.key;
    if (!key || !vault.has_key) {
      throw new Refused('pending', 'no key for this vault yet');
    }
    if (key.key_version !== vault.key_version) {
      throw new Refused('stale_key', "the key is not the vault's current one");
    }
    const cacheKey = `${vault.id}|${key.key_version}|${hex(
      sha256(utf8(`${key.grant_signature}|${key.wrapped_key}`)),
    )}`;
    const cached = this.vaultKeys.get(cacheKey);
    if (cached) {
      return cached;
    }
    const granter = key.granted_by;
    if (!granter?.keys) {
      throw new Refused(
        'grant_unverifiable',
        'the grant cannot be verified any more',
      );
    }
    const publicKeys = this.trust(granter.user_id, granter.keys);
    const message = grantMessage(
      vault.id,
      key.key_version,
      granter.user_id,
      this.userId,
      keys.fingerprint,
      key.wrapped_key,
    );
    if (
      !verifySignature(publicKeys.sig_public_key, message, key.grant_signature)
    ) {
      throw new Refused('bad_grant', "the grant's signature does not verify");
    }
    const opened = keys.open(
      key.wrapped_key,
      hpkeInfo(vault.id, key.key_version, this.userId),
    );
    if (opened.length !== 32) {
      throw new Refused('bad_ciphertext', 'not a vault key');
    }
    this.vaultKeys.set(cacheKey, opened);
    return opened;
  }

  private entry(vault: VaultAnswer): VaultEntry {
    const entry: VaultEntry = {
      id: vault.id,
      kind: vault.kind,
      role: vault.role,
      keyVersion: vault.key_version,
      rotationRequired: vault.rotation_required,
      name: null,
      pending: !vault.has_key,
      problem: null,
      items: vault.items,
      members: vault.members,
    };
    if (vault.has_key) {
      try {
        entry.name = fromUtf8(
          decrypt(
            this.vaultKey(vault),
            vault.name,
            aad.vaultName(vault.id, vault.key_version),
          ),
        );
      } catch (error) {
        entry.problem = asRefused(error);
      }
    }
    return entry;
  }

  /** The user's vaults, names decrypted - the personal one first. */
  async vaults(): Promise<VaultEntry[]> {
    const { vaults } = await this.call<{ vaults: VaultAnswer[] }>(
      'get',
      'vaults/',
    );
    this.known.clear();
    for (const vault of vaults) {
      this.known.set(vault.id, vault);
    }
    return vaults
      .map((vault) => this.entry(vault))
      .sort(
        (a, b) => Number(b.kind === 'personal') - Number(a.kind === 'personal'),
      );
  }

  /**
   * The vault as last listed - fetched again if it is not known, or not in
   * the key version asked for (someone else rotated the key meanwhile).
   */
  private async answerOf(
    vaultId: string,
    keyVersion?: number,
  ): Promise<VaultAnswer> {
    const known = this.known.get(vaultId);
    if (
      known &&
      (keyVersion === undefined || known.key_version === keyVersion)
    ) {
      return known;
    }
    const vault = await this.call<VaultDetailAnswer>(
      'get',
      `vaults/${vaultId}/`,
    );
    this.known.set(vault.id, vault);
    return vault;
  }

  /** A write with the vault's key: once more with the vault fetched anew if its key was rotated meanwhile. */
  private async writing<T>(
    vaultId: string,
    write: (vault: VaultAnswer) => Promise<T>,
  ): Promise<T> {
    try {
      return await write(await this.answerOf(vaultId));
    } catch (error) {
      if (
        !(error instanceof VaultApiError) ||
        error.code !== 'key_version_mismatch'
      ) {
        throw error;
      }
      this.known.delete(vaultId);
      return write(await this.answerOf(vaultId));
    }
  }

  /** A vault with its members - everyone sees who else has access. */
  async vault(vaultId: string): Promise<VaultDetail> {
    const vault = await this.call<VaultDetailAnswer>(
      'get',
      `vaults/${vaultId}/`,
    );
    this.known.set(vault.id, vault);
    return {
      ...this.entry(vault),
      memberList: vault.member_list.map((member) => ({
        ...member,
        trust: this.trustOf(member.user_id, member.keys),
      })),
    };
  }

  /** A new shared vault with its own key - the creating user is its manager. */
  async createVault(name: string): Promise<string> {
    const vault = await this.call<VaultAnswer>(
      'post',
      'vaults/',
      this.newVaultBody(this.own(), name.trim()),
    );
    this.known.set(vault.id, vault);
    return vault.id;
  }

  // fallow-ignore-next-line unused-class-member -- called in session.run((client) => ...) callbacks
  async renameVault(vaultId: string, name: string) {
    const vault = await this.answerOf(vaultId);
    await this.call('patch', `vaults/${vaultId}/`, {
      name: encrypt(
        this.vaultKey(vault),
        utf8(name.trim()),
        aad.vaultName(vaultId, vault.key_version),
      ),
    });
    this.known.delete(vaultId);
  }

  // fallow-ignore-next-line unused-class-member -- called in a session.run callback
  async deleteVault(vaultId: string) {
    await this.call('delete', `vaults/${vaultId}/`);
    this.known.delete(vaultId);
  }

  private async grantFor(vaultId: string, userId: number, keys: PublicKeys) {
    const vault = await this.answerOf(vaultId);
    const recipient = this.trust(userId, keys);
    return this.grantBody(
      this.own(),
      vaultId,
      vault.key_version,
      this.vaultKey(vault),
      userId,
      recipient,
    );
  }

  /**
   * Add a member. With keys the vault key is sealed to them at once; a user
   * without keys yet becomes a pending member (grantKey later).
   */
  async addMember(
    vaultId: string,
    user: Pick<DirectoryUser, 'user_id' | 'keys'>,
    role: Role,
  ) {
    const grant = user.keys
      ? await this.grantFor(vaultId, user.user_id, user.keys)
      : {};
    return this.call<MemberAnswer>('post', `vaults/${vaultId}/members/`, {
      user_id: user.user_id,
      role,
      ...grant,
    });
  }

  /** Hand the key to a pending member. */
  async grantKey(vaultId: string, user: { user_id: number; keys: PublicKeys }) {
    return this.call(
      'patch',
      `vaults/${vaultId}/members/${user.user_id}/`,
      await this.grantFor(vaultId, user.user_id, user.keys),
    );
  }

  // fallow-ignore-next-line unused-class-member -- called in a session.run callback
  async setRole(vaultId: string, userId: number, role: Role) {
    return this.call('patch', `vaults/${vaultId}/members/${userId}/`, { role });
  }

  /** Takes the access away at once - the key they may have kept needs rotate() and new passwords. */
  async removeMember(vaultId: string, userId: number) {
    return this.call<{ removed: boolean; rotation_required: boolean }>(
      'delete',
      `vaults/${vaultId}/members/${userId}/`,
    );
  }

  /**
   * A new vault key, all or nothing: every item's key under it, new lookup
   * tags, the key sealed for every member who keeps access (`keep`: user
   * ids, default everyone with keys).
   */
  async rotate(vaultId: string, keep?: readonly number[]) {
    const keys = this.own();
    const vault = await this.call<VaultDetailAnswer>(
      'get',
      `vaults/${vaultId}/`,
    );
    const oldKey = this.vaultKey(vault);
    const version = vault.key_version + 1;
    const newKey = randomBytes(32);
    const tagKey = lookupKey(newKey);
    try {
      const name = decrypt(
        oldKey,
        vault.name,
        aad.vaultName(vaultId, vault.key_version),
      );
      const members = vault.member_list
        .filter(
          (member) => member.keys && (!keep || keep.includes(member.user_id)),
        )
        .map((member) => ({
          user_id: member.user_id,
          ...this.grantBody(
            keys,
            vaultId,
            version,
            newKey,
            member.user_id,
            this.trust(member.user_id, member.keys!),
          ),
        }));
      const { items } = await this.call<{ items: ItemAnswer[] }>(
        'get',
        `vaults/${vaultId}/items/`,
      );
      const rewrapped = items.map((item) => {
        const itemKey = decrypt(
          oldKey,
          item.wrapped_item_key,
          aad.itemKey(vaultId, item.id, item.key_version),
        );
        const meta = decryptJson<ItemMeta>(
          itemKey,
          item.meta,
          aad.itemMeta(item.id, item.version),
        );
        const entry = {
          id: item.id,
          version: item.version,
          wrapped_item_key: encrypt(
            newKey,
            itemKey,
            aad.itemKey(vaultId, item.id, version),
          ),
          lookup_tags: hostsOf(meta.urls).map((host) =>
            lookupTag(tagKey, host),
          ),
        };
        wipe(itemKey);
        return entry;
      });
      const answer = await this.call<{
        id: string;
        key_version: number;
        pending: number[];
      }>('post', `vaults/${vaultId}/rotate/`, {
        key_version: version,
        name: encrypt(newKey, name, aad.vaultName(vaultId, version)),
        members,
        items: rewrapped,
      });
      this.known.delete(vaultId);
      return answer;
    } finally {
      wipe(newKey, tagKey);
    }
  }

  async vaultAudit(
    vaultId: string,
    filter: AuditFilter = {},
  ): Promise<AuditPage> {
    return this.call<AuditPage>(
      'get',
      `vaults/${vaultId}/audit/${auditQuery(filter)}`,
    );
  }

  // -- items -----------------------------------------------------------------

  private openItem(item: ItemAnswer, vaultKey: Bytes): Item {
    const opened: Item = {
      id: item.id,
      vaultId: item.vault_id,
      version: item.version,
      updatedAt: item.updated_at,
      updatedBy: item.updated_by,
      meta: null,
      problem: null,
    };
    try {
      const itemKey = decrypt(
        vaultKey,
        item.wrapped_item_key,
        aad.itemKey(item.vault_id, item.id, item.key_version),
      );
      const meta = decryptJson<ItemMeta>(
        itemKey,
        item.meta,
        aad.itemMeta(item.id, item.version),
      );
      const secret =
        item.secret === undefined
          ? undefined
          : decryptJson<ItemSecret>(
              itemKey,
              item.secret,
              aad.itemSecret(item.id, item.version),
            );
      wipe(itemKey);
      opened.meta = meta;
      if (secret !== undefined) {
        opened.secret = secret;
      }
    } catch (error) {
      opened.problem = asRefused(error);
    }
    return opened;
  }

  private itemBody(
    vault: VaultAnswer,
    id: string,
    version: number,
    meta: ItemMeta,
    secret: ItemSecret,
  ) {
    const vaultKey = this.vaultKey(vault);
    const itemKey = randomBytes(32);
    const tagKey = lookupKey(vaultKey);
    const stored = cleanMeta(meta);
    try {
      return {
        id,
        key_version: vault.key_version,
        version,
        wrapped_item_key: encrypt(
          vaultKey,
          itemKey,
          aad.itemKey(vault.id, id, vault.key_version),
        ),
        meta: encryptJson(itemKey, stored, aad.itemMeta(id, version)),
        secret: encryptJson(
          itemKey,
          cleanSecret(secret),
          aad.itemSecret(id, version),
        ),
        lookup_tags: hostsOf(stored.urls).map((host) =>
          lookupTag(tagKey, host),
        ),
      };
    } finally {
      wipe(itemKey, tagKey);
    }
  }

  /** The items of a vault: names, addresses, user names - no secret. */
  async items(vaultId: string): Promise<Item[]> {
    const answer = await this.call<{
      key_version: number;
      items: ItemAnswer[];
    }>('get', `vaults/${vaultId}/items/`);
    const vaultKey = this.vaultKey(
      await this.answerOf(vaultId, answer.key_version),
    );
    return answer.items.map((item) => this.openItem(item, vaultKey));
  }

  /** One item with its secret - the server notes the fetch in the audit log. */
  async item(itemId: string): Promise<Item> {
    const item = await this.call<ItemAnswer>('get', `items/${itemId}/`);
    return this.openItem(
      item,
      this.vaultKey(await this.answerOf(item.vault_id, item.key_version)),
    );
  }

  /**
   * A new item. `decoy`: an item nobody has a reason to open - whoever
   * fetches its secret raises an alarm on the server. The server tells no
   * client which items are decoys, this one included: from here on it looks
   * like any other.
   */
  async createItem(
    vaultId: string,
    meta: ItemMeta,
    secret: ItemSecret,
    decoy = false,
  ): Promise<string> {
    const id = randomUuid();
    await this.writing(vaultId, (vault) =>
      this.call<ItemAnswer>('post', `vaults/${vaultId}/items/`, {
        ...this.itemBody(vault, id, 1, meta, secret),
        ...(decoy ? { decoy: true } : {}),
      }),
    );
    return id;
  }

  /** The next version of an item - refused by the server if someone else saved meanwhile. */
  async updateItem(
    current: Pick<Item, 'id' | 'vaultId' | 'version'>,
    meta: ItemMeta,
    secret: ItemSecret,
  ) {
    await this.writing(current.vaultId, (vault) =>
      this.call(
        'put',
        `items/${current.id}/`,
        this.itemBody(vault, current.id, current.version + 1, meta, secret),
      ),
    );
  }

  async deleteItem(itemId: string) {
    await this.call('delete', `items/${itemId}/`);
  }

  /**
   * The items for a page: ask with tags of the page's host under every vault
   * key, decrypt what comes back and keep what really is for it - the server
   * learns neither the address nor which item fits. No secret is fetched.
   */
  async lookup(address: string): Promise<Item[]> {
    const above = hostsAbove(hostOf(address));
    if (!above.length) {
      return [];
    }
    const { vaults } = await this.call<{ vaults: VaultAnswer[] }>(
      'get',
      'vaults/',
    );
    const keys = new Map<string, Bytes>();
    const tags: string[] = [];
    for (const vault of vaults) {
      this.known.set(vault.id, vault);
      try {
        const vaultKey = this.vaultKey(vault);
        const tagKey = lookupKey(vaultKey);
        keys.set(vault.id, vaultKey);
        tags.push(...above.map((host) => lookupTag(tagKey, host)));
        wipe(tagKey);
      } catch {
        // Pending or not trusted: nothing to look up in it.
      }
    }
    const limit = this.policy?.limits.tags_per_lookup ?? 256;
    const found: ItemAnswer[] = [];
    for (let start = 0; start < tags.length; start += limit) {
      const page = await this.call<{ items: ItemAnswer[] }>('post', 'lookup/', {
        tags: tags.slice(start, start + limit),
      });
      found.push(...page.items);
    }
    return found
      .filter((item) => keys.has(item.vault_id))
      .map((item) => this.openItem(item, keys.get(item.vault_id)!))
      .filter((item) => item.meta !== null && isFor(item.meta.urls, address));
  }
}
