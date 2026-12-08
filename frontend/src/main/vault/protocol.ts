import { sha256 } from '@noble/hashes/sha2.js';
import { type Bytes, hex, utf8 } from './bytes';

/**
 * The wire formats of the password manager - the browser's copy of
 * progeo/vault/protocol.py (docs/specs/password_manager.md, "Kryptographie").
 * The exact bytes that are signed and the labels that separate one use of a
 * key from another must match the backend's; protocol.spec.ts holds them to
 * the fixed vectors of progeo/vault/tests/vectors.json.
 *
 * - encrypted value:  "pgv1.a256gcm.<nonce>.<ciphertext>"   AES-256-GCM
 * - sealed vault key: "pgv1.<suite>.<encapsulation + ciphertext>"   HPKE base mode
 * - keys, signatures, salts, tags: base64url without padding
 */

export const VERSION = 'pgv1';
export const SYM_ALG = 'a256gcm';
export const NONCE_BYTES = 12;
export const KEY_BYTES = 32;

export const LABEL = 'progeo-vault/v1';
/** HKDF: master key -> what the server checks. */
export const INFO_AUTH = utf8(`${LABEL}/auth`);
/** HKDF: master key -> wraps the private keys. */
export const INFO_KEK = utf8(`${LABEL}/kek`);
/** HKDF: vault key -> key of the lookup tags. */
export const INFO_LOOKUP = utf8(`${LABEL}/lookup`);

/** Hybrid post-quantum first; X25519 alone is the fallback. */
export const SUITE_HYBRID = 'mlkem768x25519-hkdf-sha256-aes256gcm';
export const SUITE_X25519 = 'x25519-hkdf-sha256-aes256gcm';
export type Suite = typeof SUITE_HYBRID | typeof SUITE_X25519;
export const SUITES: readonly Suite[] = [SUITE_HYBRID, SUITE_X25519];

export const isSuite = (value: unknown): value is Suite =>
  SUITES.includes(value as Suite);

/** A user's public keys as the server hands them out. */
export type PublicKeys = {
  suite: Suite;
  enc_public_key: string;
  sig_public_key: string;
  key_signature: string;
  fingerprint: string;
};

/** An id as it is written into what is signed - never a float or "NaN". */
const whole = (value: number): string => {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error('not an id');
  }
  return String(value);
};

/**
 * The identity of a user's keys: SHA-256 over the suite and both public
 * keys, hex. Users compare it out of band; a wrapped key and a grant name
 * the fingerprint they were made for.
 */
export const fingerprint = (
  suite: string,
  sigPublic: string,
  encPublic: string,
): string => {
  const digest = sha256.create();
  for (const part of [LABEL, 'fingerprint', suite, sigPublic, encPublic]) {
    digest.update(utf8(`${part}\n`));
  }
  return hex(digest.digest());
};

/** Signed with the user's signing key: this encryption key is mine. */
export const keyBindingMessage = (
  userId: number,
  suite: string,
  encPublic: string,
): Bytes =>
  utf8([LABEL, 'key-binding', whole(userId), suite, encPublic].join('\n'));

/**
 * Signed by who hands a vault key to a member: this key of this vault, in
 * this version, sealed by me for exactly this user's keys.
 */
export const grantMessage = (
  vaultId: string,
  keyVersion: number,
  granterId: number,
  recipientId: number,
  recipientFingerprint: string,
  wrappedKey: string,
): Bytes =>
  utf8(
    [
      LABEL,
      'grant',
      vaultId,
      whole(keyVersion),
      whole(granterId),
      whole(recipientId),
      recipientFingerprint,
      hex(sha256(utf8(wrappedKey))),
    ].join('\n'),
  );

/** HPKE `info` of a sealed vault key - it opens only as this vault's key of this version for this user. */
export const hpkeInfo = (
  vaultId: string,
  keyVersion: number,
  recipientId: number,
): Bytes =>
  utf8(
    [
      LABEL,
      'vault-key',
      vaultId,
      `kv${whole(keyVersion)}`,
      `u${whole(recipientId)}`,
    ].join('|'),
  );

/**
 * Additional data of an encrypted value: where it belongs. A ciphertext
 * moved to another field, item, vault or version does not decrypt.
 */
export const aad = {
  privateKeys: (userId: number): Bytes =>
    utf8(`${LABEL}|private-keys|u${whole(userId)}`),
  vaultName: (vaultId: string, keyVersion: number): Bytes =>
    utf8(`${LABEL}|vault-name|${vaultId}|kv${whole(keyVersion)}`),
  itemKey: (vaultId: string, itemId: string, keyVersion: number): Bytes =>
    utf8(`${LABEL}|item-key|${vaultId}|${itemId}|kv${whole(keyVersion)}`),
  itemMeta: (itemId: string, version: number): Bytes =>
    utf8(`${LABEL}|item-meta|${itemId}|v${whole(version)}`),
  itemSecret: (itemId: string, version: number): Bytes =>
    utf8(`${LABEL}|item-secret|${itemId}|v${whole(version)}`),
};
