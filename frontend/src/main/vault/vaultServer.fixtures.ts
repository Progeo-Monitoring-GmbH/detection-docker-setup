import { sha256 } from '@noble/hashes/sha2.js';
import { b64u, b64uBytes, hex, randomBytes, utf8 } from './bytes';
import {
  fingerprint,
  grantMessage,
  isSuite,
  keyBindingMessage,
  type PublicKeys,
} from './protocol';
import {
  type ItemAnswer,
  type MemberAnswer,
  type Method,
  type Policy,
  type Role,
  ROLES,
  type Transport,
  type VaultAnswer,
  VaultApiError,
} from './vaultApi';
import { KDF_FLOOR, type KdfParams, verifySignature } from './vaultCrypto';

/**
 * A stand-in for the backend's /v1/vault/ in the specs: it stores what a
 * client sends and answers in the backend's shapes, with the backend's
 * checks a client can run into (formats, signatures, roles, versions,
 * sessions) - progeo/vault/{keys,vaults,items}.py. It holds no key: like the
 * real server it only ever sees ciphertext, so the specs can also play a
 * server that lies (its state is public for that).
 */

export type Keyset = PublicKeys & {
  kdf: KdfParams;
  authVerifier: string;
  protected_private_keys: string;
};

export type FakeUser = {
  id: number;
  username: string;
  name: string;
  share: boolean;
  admin: boolean;
  loginPassword: string;
  keyset: Keyset | null;
};

export type FakeMember = {
  role: Role;
  wrapped_key: string;
  key_version: number;
  key_fingerprint: string;
  granted_by: number | null;
  granted_by_fingerprint: string;
  grant_signature: string;
};

export type FakeVault = {
  id: string;
  kind: 'personal' | 'shared';
  name: string;
  key_version: number;
  rotation_required: boolean;
  members: Map<number, FakeMember>;
};

export type FakeItem = ItemAnswer & { secret: string; tags: string[] };

const ENCRYPTED = /^pgv1\.a256gcm\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22,}$/;
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const NO_KEY = {
  wrapped_key: '',
  key_version: 0,
  key_fingerprint: '',
  granted_by: null,
  granted_by_fingerprint: '',
  grant_signature: '',
};

const refuse = (
  status: number,
  code: string,
  extra: Record<string, unknown> = {},
) => new VaultApiError(status, code, code, extra);

const POLICY: Policy = {
  suites: [
    'mlkem768x25519-hkdf-sha256-aes256gcm',
    'x25519-hkdf-sha256-aes256gcm',
  ],
  kdf: {
    minimum: { alg: 'argon2id', ...KDF_FLOOR },
    // The floor, so the specs do not wait for 64 MiB derivations.
    recommended: { alg: 'argon2id', ...KDF_FLOOR },
  },
  session: { idle_seconds: 900, max_seconds: 28800 },
  two_factor_required: true,
  limits: { tags_per_item: 24, tags_per_lookup: 256, items_per_vault: 5000 },
};

export class FakeVaultServer {
  users = new Map<number, FakeUser>();
  sessions = new Map<string, number>();
  vaults = new Map<string, FakeVault>();
  items = new Map<string, FakeItem>();
  /** [action, user id, vault or item id] in the order written. */
  audit: [string, number, string][] = [];
  /** Per user: the device ids that unlocked their vault (activity.py). */
  devices = new Map<number, Set<string>>();
  /** Per user: the last unlock, and the wrong master passwords since. */
  lastUnlock = new Map<
    number,
    { time: number; device: string | null; client: string | null }
  >();
  failedUnlocks = new Map<number, number>();
  /** The items that are decoys - told to no client. */
  decoys = new Set<string>();
  /** Seconds since the epoch for what the server writes down. */
  now = 1_800_000_000;
  /** Every request as sent: method, path, session header, body. */
  requests: {
    user: number;
    method: Method;
    path: string;
    session: string | null;
    body: unknown;
  }[] = [];
  policy: Policy = structuredClone(POLICY);

  addUser(
    id: number,
    username: string,
    options: Partial<Pick<FakeUser, 'share' | 'admin' | 'loginPassword'>> = {},
  ): FakeUser {
    const user: FakeUser = {
      id,
      username,
      name: username,
      share: true,
      admin: false,
      loginPassword: `login-${username}`,
      keyset: null,
      ...options,
    };
    this.users.set(id, user);
    return user;
  }

  /** Everything the server ever got or stores, as one text - to search for what must not be in it. */
  everything(): string {
    return JSON.stringify([
      this.requests,
      [...this.users.values()],
      [...this.vaults.values()].map((vault) => ({
        ...vault,
        members: [...vault.members],
      })),
      [...this.items.values()],
    ]);
  }

  /** The transport of one logged-in user. */
  transportFor(userId: number): Transport {
    return async (method, path, body, session) => {
      // As sent over the wire: a copy, and only what JSON carries.
      const sent =
        body === undefined ? undefined : JSON.parse(JSON.stringify(body));
      this.requests.push({
        user: userId,
        method,
        path,
        session: session ?? null,
        body: sent,
      });
      const user = this.users.get(userId);
      if (!user) {
        throw refuse(401, 'not_authenticated');
      }
      const answer = this.route(
        user,
        method,
        path,
        (sent ?? {}) as Record<string, any>,
        session ?? null,
      );
      return JSON.parse(JSON.stringify(answer));
    };
  }

  // -- helpers ---------------------------------------------------------------

  private publicKeys(keyset: Keyset): PublicKeys {
    return {
      suite: keyset.suite,
      enc_public_key: keyset.enc_public_key,
      sig_public_key: keyset.sig_public_key,
      key_signature: keyset.key_signature,
      fingerprint: keyset.fingerprint,
    };
  }

  private verifier(authKey: unknown): string {
    if (typeof authKey !== 'string' || b64uBytes(authKey).length !== 32) {
      throw refuse(400, 'invalid_format');
    }
    return hex(sha256(utf8(`verifier:${authKey}`)));
  }

  private encrypted(value: unknown): string {
    if (typeof value !== 'string' || !ENCRYPTED.test(value)) {
      throw refuse(400, 'invalid_format');
    }
    return value;
  }

  private kdf(value: any): KdfParams {
    if (
      value?.alg !== 'argon2id' ||
      value.memory_kib < this.policy.kdf.minimum.memory_kib ||
      value.iterations < this.policy.kdf.minimum.iterations
    ) {
      throw refuse(400, 'weak_kdf');
    }
    return value;
  }

  /** The device a client names: 32 bytes, or none. */
  private device(value: unknown): string | null {
    if (value === undefined || value === null) {
      return null;
    }
    if (typeof value !== 'string' || b64uBytes(value).length !== 32) {
      throw refuse(400, 'invalid_format');
    }
    return value;
  }

  /** An alarm: the user's unlocked sessions end. */
  private alarm(user: FakeUser, action: string, about: string) {
    this.audit.push([action, user.id, about]);
    for (const [token, owner] of [...this.sessions]) {
      if (owner === user.id) {
        this.sessions.delete(token);
      }
    }
  }

  private unlocked(user: FakeUser, session: string | null) {
    if (!session || this.sessions.get(session) !== user.id) {
      throw refuse(403, 'vault_locked');
    }
  }

  private hasKey(member: FakeMember, vault: FakeVault, keyset: Keyset | null) {
    return (
      member.wrapped_key !== '' &&
      member.key_version === vault.key_version &&
      member.key_fingerprint === keyset?.fingerprint
    );
  }

  private membership(user: FakeUser, vaultId: string) {
    const vault = this.vaults.get(vaultId);
    const member = vault?.members.get(user.id);
    if (!vault || !member) {
      // No word on whether the vault exists.
      throw refuse(404, 'not_found');
    }
    return { vault, member };
  }

  private requireRole(member: FakeMember, role: Role) {
    if (ROLES.indexOf(member.role) < ROLES.indexOf(role)) {
      throw refuse(403, 'role_required');
    }
  }

  private requireKey(user: FakeUser, vault: FakeVault, member: FakeMember) {
    if (!this.hasKey(member, vault, user.keyset)) {
      throw refuse(403, 'membership_pending');
    }
  }

  /** A grant as the backend stores it - after verifying the granter's signature. */
  private grant(
    vaultId: string,
    keyVersion: number,
    granter: FakeUser,
    recipientId: number,
    recipient: Keyset,
    data: any,
  ): Omit<FakeMember, 'role'> {
    if (data.recipient_fingerprint !== recipient.fingerprint) {
      throw refuse(409, 'recipient_keys_changed');
    }
    const [version, suite, sealed] = String(data.wrapped_key).split('.');
    if (version !== 'pgv1' || suite !== recipient.suite || !sealed) {
      throw refuse(400, 'invalid_format');
    }
    const message = grantMessage(
      vaultId,
      keyVersion,
      granter.id,
      recipientId,
      recipient.fingerprint,
      data.wrapped_key,
    );
    if (
      !granter.keyset ||
      !verifySignature(
        granter.keyset.sig_public_key,
        message,
        data.grant_signature,
      )
    ) {
      throw refuse(400, 'invalid_signature');
    }
    return {
      wrapped_key: data.wrapped_key,
      key_version: keyVersion,
      key_fingerprint: recipient.fingerprint,
      granted_by: granter.id,
      granted_by_fingerprint: granter.keyset.fingerprint,
      grant_signature: data.grant_signature,
    };
  }

  private vaultJson(user: FakeUser, vault: FakeVault): VaultAnswer {
    const member = vault.members.get(user.id)!;
    const held = this.hasKey(member, vault, user.keyset);
    const granter =
      held && member.granted_by !== null
        ? (this.users.get(member.granted_by)?.keyset ?? null)
        : null;
    return {
      id: vault.id,
      kind: vault.kind,
      name: vault.name,
      key_version: vault.key_version,
      rotation_required: vault.rotation_required,
      role: member.role,
      has_key: held,
      key: held
        ? {
            wrapped_key: member.wrapped_key,
            key_version: member.key_version,
            grant_signature: member.grant_signature,
            granted_by: {
              user_id: member.granted_by!,
              fingerprint: member.granted_by_fingerprint,
              keys:
                granter && granter.fingerprint === member.granted_by_fingerprint
                  ? this.publicKeys(granter)
                  : null,
            },
          }
        : null,
    };
  }

  private memberJson(vault: FakeVault, userId: number): MemberAnswer {
    const member = vault.members.get(userId)!;
    const user = this.users.get(userId);
    const keyset = user?.keyset ?? null;
    return {
      user_id: userId,
      username: user?.username ?? '',
      name: user?.name ?? '',
      active: Boolean(user),
      role: member.role,
      has_key: this.hasKey(member, vault, keyset),
      enrolled: keyset !== null,
      keys: keyset ? this.publicKeys(keyset) : null,
    };
  }

  private itemJson(item: FakeItem, secret: boolean): ItemAnswer {
    const { tags: _tags, secret: stored, ...rest } = item;
    return secret ? { ...rest, secret: stored } : rest;
  }

  private createVault(user: FakeUser, data: any, kind: FakeVault['kind']) {
    if (typeof data?.id !== 'string' || !UUID.test(data.id)) {
      throw refuse(400, 'invalid_format');
    }
    if (this.vaults.has(data.id)) {
      throw refuse(409, 'id_taken');
    }
    const name = this.encrypted(data.name);
    const grant = this.grant(data.id, 1, user, user.id, user.keyset!, data);
    const vault: FakeVault = {
      id: data.id,
      kind,
      name,
      key_version: 1,
      rotation_required: false,
      members: new Map([[user.id, { role: 'manager', ...grant }]]),
    };
    this.vaults.set(vault.id, vault);
    this.audit.push(['vault_created', user.id, vault.id]);
    return vault;
  }

  private itemContent(vault: FakeVault, data: any) {
    if (data.key_version !== vault.key_version) {
      throw refuse(409, 'key_version_mismatch');
    }
    const tags = data.lookup_tags ?? [];
    if (
      !Array.isArray(tags) ||
      tags.length > this.policy.limits.tags_per_item ||
      tags.some((tag) => b64uBytes(tag).length !== 32)
    ) {
      throw refuse(400, 'invalid_format');
    }
    return {
      key_version: vault.key_version,
      wrapped_item_key: this.encrypted(data.wrapped_item_key),
      meta: this.encrypted(data.meta),
      secret: this.encrypted(data.secret),
      tags: [...new Set<string>(tags)],
    };
  }

  // -- routes ----------------------------------------------------------------

  private route(
    user: FakeUser,
    method: Method,
    path: string,
    data: Record<string, any>,
    session: string | null,
  ): unknown {
    const at = `${method} ${path}`;
    let match: RegExpMatchArray | null;

    if (at === 'get status/') {
      return {
        enrolled: user.keyset !== null,
        unlocked: Boolean(session && this.sessions.get(session) === user.id),
        two_factor_enabled: true,
        permissions: { share: user.share, admin: user.admin },
        fingerprint: user.keyset?.fingerprint ?? null,
        policy: this.policy,
      };
    }
    if (at === 'post keys/enroll/') {
      if (user.keyset) {
        throw refuse(409, 'already_enrolled');
      }
      const kdf = this.kdf(data.kdf);
      const device = this.device(data.device);
      if (!isSuite(data.suite) || !this.policy.suites.includes(data.suite)) {
        throw refuse(400, 'unsupported_suite');
      }
      const binding = keyBindingMessage(
        user.id,
        data.suite,
        data.enc_public_key,
      );
      if (!verifySignature(data.sig_public_key, binding, data.key_signature)) {
        throw refuse(400, 'invalid_signature');
      }
      user.keyset = {
        kdf,
        authVerifier: this.verifier(data.auth_key),
        suite: data.suite,
        enc_public_key: data.enc_public_key,
        sig_public_key: data.sig_public_key,
        key_signature: data.key_signature,
        fingerprint: fingerprint(
          data.suite,
          data.sig_public_key,
          data.enc_public_key,
        ),
        protected_private_keys: this.encrypted(data.protected_private_keys),
      };
      try {
        this.createVault(user, data.personal_vault, 'personal');
      } catch (error) {
        user.keyset = null;
        throw error;
      }
      // The browser the vault was set up in is known from the start.
      this.devices.set(user.id, new Set(device ? [device] : []));
      return { enrolled: true, ...this.publicKeys(user.keyset) };
    }
    if (at === 'get keys/kdf/') {
      if (!user.keyset) {
        throw refuse(404, 'not_enrolled');
      }
      return { kdf: user.keyset.kdf };
    }
    if (at === 'post keys/unlock/') {
      if (!user.keyset) {
        throw refuse(404, 'not_enrolled');
      }
      const device = this.device(data.device);
      if (this.verifier(data.auth_key) !== user.keyset.authVerifier) {
        this.audit.push(['unlock_failed', user.id, '']);
        this.failedUnlocks.set(
          user.id,
          (this.failedUnlocks.get(user.id) ?? 0) + 1,
        );
        throw refuse(403, 'unlock_failed');
      }
      const known = this.devices.get(user.id) ?? new Set<string>();
      // No device named: new every time.
      const newDevice = device === null || !known.has(device);
      if (device) {
        this.devices.set(user.id, known.add(device));
      }
      const last = this.lastUnlock.get(user.id);
      const activity = {
        new_device: newDevice,
        failed_unlocks: this.failedUnlocks.get(user.id) ?? 0,
        last_unlock: last
          ? {
              time: last.time,
              ip: '192.0.2.7',
              client: last.client,
              browser: 'Firefox 133 · Windows',
              this_device: last.device !== null && last.device === device,
            }
          : null,
      };
      this.failedUnlocks.set(user.id, 0);
      this.lastUnlock.set(user.id, {
        time: this.now,
        device,
        client: data.client ?? null,
      });
      const token = b64u(randomBytes(32));
      this.sessions.set(token, user.id);
      this.audit.push(['unlocked', user.id, '']);
      return {
        activity,
        session: token,
        idle_seconds: 900,
        expires_in: 28800,
        user_id: user.id,
        kdf: user.keyset.kdf,
        protected_private_keys: user.keyset.protected_private_keys,
        ...this.publicKeys(user.keyset),
      };
    }
    if (method === 'get' && /^activity\/(\?.*)?$/.test(path)) {
      this.unlocked(user, session);
      const origin = {
        ip: '192.0.2.7',
        client: 'portal',
        browser: 'Firefox 133 · Windows',
      };
      return {
        sessions: [...this.sessions]
          .filter(([, owner]) => owner === user.id)
          .map(([token], index) => ({
            id: index + 1,
            created_at: this.now,
            last_used_at: this.now,
            expires_at: this.now + 28800,
            ...origin,
            current: token === session,
          })),
        entries: this.audit
          .map(([action, by, about], index) => ({
            id: index + 1,
            time: this.now,
            user_id: by,
            username: this.users.get(by)?.username ?? '',
            action,
            vault_id: null,
            item_id: UUID.test(about) && this.items.has(about) ? about : null,
            target_user_id: null,
            detail: action.startsWith('unlock') ? { device: 'known' } : {},
            ...origin,
            this_device: true,
          }))
          .filter((entry) => entry.user_id === user.id)
          .reverse(),
        next_before: null,
      };
    }
    if (at === 'post keys/lock/') {
      let count = 0;
      for (const [token, owner] of [...this.sessions]) {
        if (owner === user.id && (data.all === true || token === session)) {
          this.sessions.delete(token);
          count += 1;
        }
      }
      return { locked: true, sessions: count };
    }
    if (at === 'post keys/reset/') {
      if (data.password !== user.loginPassword) {
        throw refuse(403, 'wrong_password');
      }
      if (!user.keyset) {
        throw refuse(404, 'not_enrolled');
      }
      const lost: string[] = [];
      const pending: string[] = [];
      for (const vault of [...this.vaults.values()]) {
        const member = vault.members.get(user.id);
        if (!member) {
          continue;
        }
        const others = [...vault.members].some(
          ([id, row]) =>
            id !== user.id &&
            this.hasKey(row, vault, this.users.get(id)?.keyset ?? null),
        );
        if (
          vault.kind === 'personal' ||
          (!others && this.hasKey(member, vault, user.keyset))
        ) {
          if (vault.kind === 'shared' && data.confirm_lost_vaults !== true) {
            throw refuse(409, 'sole_keyholder');
          }
          lost.push(vault.id);
        } else {
          pending.push(vault.id);
        }
      }
      for (const id of lost) {
        this.vaults.delete(id);
        for (const item of [...this.items.values()]) {
          if (item.vault_id === id) {
            this.items.delete(item.id);
          }
        }
      }
      for (const id of pending) {
        const vault = this.vaults.get(id)!;
        vault.members.set(user.id, {
          role: vault.members.get(user.id)!.role,
          ...NO_KEY,
        });
        vault.rotation_required = true;
      }
      user.keyset = null;
      for (const [token, owner] of [...this.sessions]) {
        if (owner === user.id) {
          this.sessions.delete(token);
        }
      }
      return {
        reset: true,
        vaults_lost: lost.filter((id) => !pending.includes(id)),
        vaults_pending: pending,
      };
    }

    // Everything below needs the unlocked vault.
    this.unlocked(user, session);

    if (at === 'post keys/password/') {
      const keyset = user.keyset!;
      if (this.verifier(data.auth_key) !== keyset.authVerifier) {
        throw refuse(403, 'unlock_failed');
      }
      const kdf = this.kdf(data.kdf);
      if (kdf.salt === keyset.kdf.salt) {
        throw refuse(400, 'invalid_format');
      }
      keyset.kdf = kdf;
      keyset.authVerifier = this.verifier(data.new_auth_key);
      keyset.protected_private_keys = this.encrypted(
        data.protected_private_keys,
      );
      let ended = 0;
      for (const [token, owner] of [...this.sessions]) {
        if (owner === user.id && token !== session) {
          this.sessions.delete(token);
          ended += 1;
        }
      }
      return { changed: true, sessions_ended: ended };
    }
    if (at === 'get users/') {
      return {
        users: [...this.users.values()].map((person) => ({
          user_id: person.id,
          username: person.username,
          name: person.name,
          enrolled: person.keyset !== null,
          keys: person.keyset ? this.publicKeys(person.keyset) : null,
        })),
      };
    }
    if (at === 'get vaults/') {
      return {
        vaults: [...this.vaults.values()]
          .filter((vault) => vault.members.has(user.id))
          .map((vault) => this.vaultJson(user, vault)),
      };
    }
    if (at === 'post vaults/') {
      if (!user.share) {
        throw refuse(403, 'permission_required');
      }
      return this.vaultJson(user, this.createVault(user, data, 'shared'));
    }
    if ((match = path.match(/^vaults\/([^/]+)\/$/))) {
      const { vault, member } = this.membership(user, match[1]);
      if (method === 'get') {
        return {
          ...this.vaultJson(user, vault),
          members: vault.members.size,
          items: [...this.items.values()].filter(
            (item) => item.vault_id === vault.id,
          ).length,
          member_list: [...vault.members.keys()].map((id) =>
            this.memberJson(vault, id),
          ),
        };
      }
      this.requireRole(member, 'manager');
      if (method === 'patch') {
        this.requireKey(user, vault, member);
        vault.name = this.encrypted(data.name);
        return { id: vault.id, name: vault.name };
      }
      if (method === 'delete') {
        if (vault.kind === 'personal') {
          throw refuse(400, 'personal_vault');
        }
        this.vaults.delete(vault.id);
        for (const item of [...this.items.values()]) {
          if (item.vault_id === vault.id) {
            this.items.delete(item.id);
          }
        }
        return { deleted: true };
      }
    }
    if (
      (match = path.match(/^vaults\/([^/]+)\/members\/$/)) &&
      method === 'post'
    ) {
      const { vault, member } = this.membership(user, match[1]);
      this.requireRole(member, 'manager');
      if (vault.kind === 'personal') {
        throw refuse(400, 'personal_vault');
      }
      const target = this.users.get(data.user_id);
      if (!target || !ROLES.includes(data.role)) {
        throw refuse(400, 'user_not_eligible');
      }
      if (vault.members.has(target.id)) {
        throw refuse(409, 'already_member');
      }
      let grant: Omit<FakeMember, 'role'> = NO_KEY;
      if (data.wrapped_key != null) {
        this.requireKey(user, vault, member);
        if (!target.keyset) {
          throw refuse(409, 'recipient_not_enrolled');
        }
        grant = this.grant(
          vault.id,
          vault.key_version,
          user,
          target.id,
          target.keyset,
          data,
        );
      }
      vault.members.set(target.id, { role: data.role, ...grant });
      this.audit.push(['member_added', user.id, vault.id]);
      return this.memberJson(vault, target.id);
    }
    if ((match = path.match(/^vaults\/([^/]+)\/members\/(\d+)\/$/))) {
      const { vault, member } = this.membership(user, match[1]);
      const targetId = Number(match[2]);
      const row = vault.members.get(targetId);
      if (method === 'delete' && targetId !== user.id) {
        this.requireRole(member, 'manager');
      }
      if (method === 'patch') {
        this.requireRole(member, 'manager');
      }
      if (!row) {
        throw refuse(404, 'not_found');
      }
      const managers = [...vault.members.values()].filter(
        (entry) => entry.role === 'manager',
      ).length;
      if (method === 'patch') {
        if (data.role !== undefined) {
          if (!ROLES.includes(data.role)) {
            throw refuse(400, 'invalid_format');
          }
          if (
            row.role === 'manager' &&
            data.role !== 'manager' &&
            managers === 1
          ) {
            throw refuse(409, 'last_manager');
          }
          row.role = data.role;
        }
        if (data.wrapped_key != null) {
          this.requireKey(user, vault, member);
          const target = this.users.get(targetId);
          if (!target?.keyset) {
            throw refuse(409, 'recipient_not_enrolled');
          }
          Object.assign(
            row,
            this.grant(
              vault.id,
              vault.key_version,
              user,
              targetId,
              target.keyset,
              data,
            ),
          );
          this.audit.push(['member_key_granted', user.id, vault.id]);
        }
        return this.memberJson(vault, targetId);
      }
      if (method === 'delete') {
        if (row.role === 'manager' && managers === 1) {
          throw refuse(409, 'last_manager');
        }
        vault.members.delete(targetId);
        vault.rotation_required = true;
        return { removed: true, rotation_required: true };
      }
    }
    if (
      (match = path.match(/^vaults\/([^/]+)\/rotate\/$/)) &&
      method === 'post'
    ) {
      const { vault, member } = this.membership(user, match[1]);
      this.requireRole(member, 'manager');
      this.requireKey(user, vault, member);
      const version = vault.key_version + 1;
      if (data.key_version !== version) {
        throw refuse(409, 'key_version_mismatch');
      }
      const name = this.encrypted(data.name);
      const granted = new Map<number, Omit<FakeMember, 'role'>>();
      for (const entry of data.members ?? []) {
        const target = this.users.get(entry.user_id);
        if (
          !target?.keyset ||
          !vault.members.has(target.id) ||
          granted.has(target.id)
        ) {
          throw refuse(400, 'invalid_members');
        }
        granted.set(
          target.id,
          this.grant(vault.id, version, user, target.id, target.keyset, entry),
        );
      }
      if (!granted.has(user.id)) {
        throw refuse(400, 'invalid_members');
      }
      const mine = [...this.items.values()].filter(
        (item) => item.vault_id === vault.id,
      );
      const sent = new Map<string, any>(
        (data.items ?? []).map((entry: any) => [entry.id, entry]),
      );
      if (
        sent.size !== mine.length ||
        mine.some((item) => sent.get(item.id)?.version !== item.version)
      ) {
        throw refuse(409, 'items_changed');
      }
      for (const item of mine) {
        const entry = sent.get(item.id);
        item.wrapped_item_key = this.encrypted(entry.wrapped_item_key);
        item.key_version = version;
        item.tags = [...new Set<string>(entry.lookup_tags ?? [])];
      }
      for (const [id, row] of vault.members) {
        vault.members.set(id, {
          role: row.role,
          ...(granted.get(id) ?? NO_KEY),
        });
      }
      vault.key_version = version;
      vault.name = name;
      vault.rotation_required = false;
      this.audit.push(['vault_rotated', user.id, vault.id]);
      return {
        id: vault.id,
        key_version: version,
        pending: [...vault.members.keys()]
          .filter((id) => !granted.has(id))
          .sort(),
      };
    }
    if (
      (match = path.match(/^vaults\/([^/]+)\/audit\/(\?.*)?$/)) &&
      method === 'get'
    ) {
      const { vault, member } = this.membership(user, match[1]);
      this.requireRole(member, 'manager');
      return {
        entries: this.audit
          .filter(([, , id]) => id === vault.id)
          .map(([action, by], index) => ({
            id: index + 1,
            action,
            user_id: by,
          })),
        next_before: null,
      };
    }
    if ((match = path.match(/^vaults\/([^/]+)\/items\/$/))) {
      const { vault, member } = this.membership(user, match[1]);
      this.requireRole(member, method === 'get' ? 'reader' : 'editor');
      this.requireKey(user, vault, member);
      if (method === 'get') {
        return {
          vault_id: vault.id,
          key_version: vault.key_version,
          items: [...this.items.values()]
            .filter((item) => item.vault_id === vault.id)
            .map((item) => this.itemJson(item, false)),
        };
      }
      if (method === 'post') {
        if (typeof data.id !== 'string' || !UUID.test(data.id)) {
          throw refuse(400, 'invalid_format');
        }
        if (this.items.has(data.id)) {
          throw refuse(409, 'id_taken');
        }
        const item: FakeItem = {
          id: data.id,
          vault_id: vault.id,
          version: 1,
          created_at: 1_800_000_000,
          updated_at: 1_800_000_000,
          updated_by: user.id,
          ...this.itemContent(vault, data),
        };
        if (data.decoy !== undefined && typeof data.decoy !== 'boolean') {
          throw refuse(400, 'invalid_format');
        }
        this.items.set(item.id, item);
        if (data.decoy === true) {
          this.decoys.add(item.id);
        }
        this.audit.push(['item_created', user.id, item.id]);
        return this.itemJson(item, false);
      }
    }
    if ((match = path.match(/^items\/([^/]+)\/$/))) {
      const item = this.items.get(match[1]);
      if (!item) {
        throw refuse(404, 'not_found');
      }
      const { vault, member } = this.membership(user, item.vault_id);
      this.requireRole(member, method === 'get' ? 'reader' : 'editor');
      this.requireKey(user, vault, member);
      if (method === 'get') {
        this.audit.push(['item_secret_read', user.id, item.id]);
        if (this.decoys.has(item.id)) {
          // Answered all the same: a refusal would tell.
          this.alarm(user, 'alert_decoy_read', item.id);
        }
        return this.itemJson(item, true);
      }
      if (method === 'put') {
        if (data.version !== item.version + 1) {
          throw refuse(409, 'version_conflict', { version: item.version });
        }
        Object.assign(item, this.itemContent(vault, data), {
          version: data.version,
          updated_by: user.id,
        });
        this.audit.push(['item_updated', user.id, item.id]);
        return this.itemJson(item, false);
      }
      if (method === 'delete') {
        this.items.delete(item.id);
        return { deleted: true };
      }
    }
    if (at === 'post lookup/') {
      const tags: string[] = data.tags ?? [];
      if (
        !Array.isArray(tags) ||
        tags.length > this.policy.limits.tags_per_lookup
      ) {
        throw refuse(400, 'invalid_format');
      }
      return {
        items: [...this.items.values()]
          .filter((item) => {
            const vault = this.vaults.get(item.vault_id);
            const member = vault?.members.get(user.id);
            return (
              vault &&
              member &&
              this.hasKey(member, vault, user.keyset) &&
              item.tags.some((tag) => tags.includes(tag))
            );
          })
          .map((item) => this.itemJson(item, false)),
      };
    }
    throw refuse(404, 'not_found');
  }
}
