import type { TFunction } from 'i18next';
import { VaultApiError } from './vaultApi';
import { Refused } from './vaultCrypto';

/**
 * What the user reads when the server (VaultApiError) or the client itself
 * (Refused) says no: a text per code (vault_error_<code> in the locales),
 * the reason as sent for a code without one.
 */

const KNOWN = new Set([
  // the server (progeo/vault)
  'already_enrolled',
  'already_member',
  'impersonation',
  'items_changed',
  'key_version_mismatch',
  'last_manager',
  'login_throttled',
  'membership_pending',
  'network',
  'not_found',
  'not_orphaned',
  'permission_required',
  'personal_vault',
  'recipient_keys_changed',
  'recipient_not_enrolled',
  'role_required',
  'sole_keyholder',
  'two_factor_required',
  'unlock_failed',
  'unlock_throttled',
  'user_not_eligible',
  'vault_full',
  'vault_locked',
  'version_conflict',
  'wrong_password',
  // the client (vaultClient.ts, vaultCrypto.ts)
  'bad_ciphertext',
  'bad_grant',
  'bad_keys',
  'grant_unverifiable',
  'keys_changed',
  'keys_inconsistent',
  'keys_mismatch',
  'pending',
  'stale_key',
  'unsupported_suite',
  'weak_kdf',
]);

export const codeOf = (error: unknown): string | null =>
  error instanceof VaultApiError || error instanceof Refused
    ? error.code
    : null;

export const messageOf = (t: TFunction, error: unknown): string => {
  const code = codeOf(error);
  if (code && KNOWN.has(code)) {
    const seconds =
      error instanceof VaultApiError
        ? Number(error.data?.retry_after ?? 0) || 0
        : 0;
    return t(`vault_error_${code}`, {
      seconds,
      minutes: Math.max(1, Math.ceil(seconds / 60)),
    });
  }
  const reason = error instanceof Error ? error.message : '';
  return reason ? t('vault_error_other', { reason }) : t('vault_error_unknown');
};

/** A fingerprint in groups of four - easier to read out and compare. */
export const groupedFingerprint = (fingerprint: string | null | undefined) =>
  (fingerprint ?? '').replace(/(.{4})(?=.)/g, '$1 ');

/** A person's name - the user name or the number without one. */
export const nameOf = (person: { name: string; username: string; user_id: number }) =>
  person.name || person.username || `#${person.user_id}`;
