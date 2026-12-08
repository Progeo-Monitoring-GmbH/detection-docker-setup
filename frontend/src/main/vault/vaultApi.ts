import type { KdfParams } from './vaultCrypto';
import type { PublicKeys } from './protocol';

/**
 * The endpoints of the password manager under /v1/vault/
 * (progeo/vault/views.py, docs/specs/password_manager.md) - how they are
 * called and what they answer. Everything that carries a secret is
 * ciphertext here already (vaultClient.ts).
 */

export const VAULT_BASE = '/v1/vault/';
export const SESSION_HEADER = 'X-Vault-Session';

export type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';

/**
 * Sends one request, with the token of the unlocked vault if there is one,
 * and resolves with the answer's body - or rejects with a VaultApiError.
 */
export type Transport = (
  method: Method,
  path: string,
  body?: unknown,
  session?: string | null,
) => Promise<unknown>;

/** A refusal of the server: {"success": false, "code", "reason"} - clients act on the code. */
export class VaultApiError extends Error {
  status: number;
  code: string;
  data: Record<string, unknown>;

  constructor(
    status: number,
    code: string,
    reason: string,
    data: Record<string, unknown> = {},
  ) {
    super(reason);
    this.name = 'VaultApiError';
    this.status = status;
    this.code = code;
    this.data = data;
  }
}

export const apiErrorOf = (error: unknown): VaultApiError => {
  if (error instanceof VaultApiError) {
    return error;
  }
  const response = (error as { response?: { status?: number; data?: unknown } })
    ?.response;
  const data = (
    response?.data && typeof response.data === 'object' ? response.data : {}
  ) as Record<string, unknown>;
  const status = response?.status ?? 0;
  const code =
    typeof data.code === 'string'
      ? data.code
      : status === 401
        ? 'not_authenticated'
        : status
          ? 'error'
          : 'network';
  const reason =
    (typeof data.reason === 'string' && data.reason) ||
    (typeof data.detail === 'string' && data.detail) ||
    (error as { message?: string })?.message ||
    'Request failed';
  return new VaultApiError(status, code, reason, data);
};

// ---------------------------------------------------------------------------- answers

export type Role = 'reader' | 'editor' | 'manager';
export const ROLES: readonly Role[] = ['reader', 'editor', 'manager'];

export type Policy = {
  suites: string[];
  kdf: {
    minimum: Omit<KdfParams, 'salt'>;
    recommended: Omit<KdfParams, 'salt'>;
  };
  session: { idle_seconds: number; max_seconds: number };
  two_factor_required: boolean;
  limits: {
    tags_per_item: number;
    tags_per_lookup: number;
    items_per_vault: number;
  };
};

export type StatusAnswer = {
  enrolled: boolean;
  unlocked: boolean;
  two_factor_enabled: boolean;
  permissions: { share: boolean; admin: boolean };
  fingerprint: string | null;
  policy: Policy;
};

/** The kinds of client that unlock a vault: the portal's pages, the browser extension. */
export type ClientKind = 'portal' | 'extension';

/**
 * What a client says about itself when it enrolls and unlocks (device.ts):
 * a random id it keeps, so that the server knows this browser again - an
 * unlock from any other is mailed to the user.
 */
export type Browser = { device?: string; client?: ClientKind };

/** Where an unlock or an audit entry came from, as the user recognizes it. */
export type Origin = {
  client: ClientKind | null;
  /** "Firefox 133 · Windows" - null if the server does not know the browser. */
  browser: string | null;
  /** From the browser that asks. */
  this_device: boolean;
};

/** What an unlock tells about the ones before it. */
export type UnlockActivity = {
  /** This browser never unlocked this vault before - the user got a mail. */
  new_device: boolean;
  /** Wrong master passwords since the last unlock. */
  failed_unlocks: number;
  last_unlock: (Origin & { time: number; ip: string }) | null;
};

export type UnlockAnswer = PublicKeys & {
  session: string;
  idle_seconds: number;
  expires_in: number;
  user_id: number;
  kdf: KdfParams;
  protected_private_keys: string;
  activity?: UnlockActivity;
};

export type VaultKeyAnswer = {
  wrapped_key: string;
  key_version: number;
  grant_signature: string;
  granted_by: { user_id: number; fingerprint: string; keys: PublicKeys | null };
};

export type VaultAnswer = {
  id: string;
  kind: 'personal' | 'shared';
  name: string;
  key_version: number;
  rotation_required: boolean;
  role: Role;
  has_key: boolean;
  key: VaultKeyAnswer | null;
  members?: number;
  items?: number;
};

export type MemberAnswer = {
  user_id: number;
  username: string;
  name: string;
  active: boolean;
  role: Role;
  has_key: boolean;
  enrolled: boolean;
  keys: PublicKeys | null;
};

export type VaultDetailAnswer = VaultAnswer & { member_list: MemberAnswer[] };

export type DirectoryUser = {
  user_id: number;
  username: string;
  name: string;
  enrolled: boolean;
  keys: PublicKeys | null;
};

export type ItemAnswer = {
  id: string;
  vault_id: string;
  key_version: number;
  wrapped_item_key: string;
  meta: string;
  secret?: string;
  version: number;
  created_at: number | null;
  updated_at: number | null;
  updated_by: number | null;
};

export type ResetAnswer = {
  reset: boolean;
  vaults_lost: string[];
  vaults_pending: string[];
};

export type AuditEntry = {
  id: number;
  time: number;
  user_id: number | null;
  username: string;
  action: string;
  vault_id: string | null;
  item_id: string | null;
  target_user_id: number | null;
  detail: Record<string, unknown>;
  ip: string;
};

export type AuditPage = { entries: AuditEntry[]; next_before: number | null };

/** An unlocked session of the user - here or in another browser. */
export type SessionAnswer = {
  id: number;
  created_at: number;
  last_used_at: number;
  expires_at: number;
  ip: string;
  client: ClientKind | null;
  browser: string | null;
  /** The session that asks. */
  current: boolean;
};

export type ActivityEntry = AuditEntry & Origin;

/** GET activity/: the user's unlocked sessions and the audit entries about them. */
export type ActivityPage = {
  sessions: SessionAnswer[];
  entries: ActivityEntry[];
  next_before: number | null;
};

export type AdminMember = Omit<MemberAnswer, 'keys'>;

export type AdminVault = {
  id: string;
  key_version: number;
  rotation_required: boolean;
  items: number;
  member_list: AdminMember[];
  keyholders: number;
  single_keyholder: boolean;
  orphaned: boolean;
};

export type AuditVerification = {
  ok: boolean;
  entries: number;
  broken_at: number | null;
  reason: string;
  head: string;
};

export type AuditFilter = {
  vault?: string;
  user?: string;
  action?: string;
  before?: number;
  limit?: number;
};

const query = (filter: AuditFilter) => {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(filter)) {
    if (value !== undefined && value !== '' && value !== null) {
      params.set(name, String(value));
    }
  }
  const text = params.toString();
  return text ? `?${text}` : '';
};

/**
 * The administration (module_vault_admin): members, roles and the audit log
 * of every shared vault - never a name or content, the administrator holds
 * no key. Needs no unlocked vault.
 */
export const adminApi = (transport: Transport) => ({
  vaults: () =>
    transport('get', 'admin/vaults/') as Promise<{ vaults: AdminVault[] }>,
  deleteOrphan: (vaultId: string) =>
    transport('delete', `admin/vaults/${vaultId}/`),
  setRole: (vaultId: string, userId: number, role: Role) =>
    transport('patch', `admin/vaults/${vaultId}/members/${userId}/`, { role }),
  removeMember: (vaultId: string, userId: number) =>
    transport('delete', `admin/vaults/${vaultId}/members/${userId}/`),
  resetUser: (userId: number, confirmLost: boolean) =>
    transport('post', `admin/users/${userId}/reset/`, {
      confirm_lost_vaults: confirmLost,
    }) as Promise<ResetAnswer>,
  revokeSessions: (userId: number) =>
    transport('delete', `admin/users/${userId}/sessions/`) as Promise<{
      revoked: number;
    }>,
  audit: (filter: AuditFilter = {}) =>
    transport('get', `admin/audit/${query(filter)}`) as Promise<AuditPage>,
  verifyAudit: () =>
    transport('get', 'admin/audit/verify/') as Promise<AuditVerification>,
});

export const auditQuery = query;
