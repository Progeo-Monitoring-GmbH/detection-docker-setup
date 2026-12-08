import { gcm } from '@noble/ciphers/aes.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { argon2idAsync } from '@noble/hashes/argon2.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import {
  type Bytes,
  b64u,
  b64uBytes,
  fromUtf8,
  randomBytes,
  utf8,
  wipe,
} from './bytes';
import { hpkeOpen, hpkeSeal, KEMS } from './hpke';
import {
  fingerprint,
  INFO_LOOKUP,
  isSuite,
  KEY_BYTES,
  NONCE_BYTES,
  type Suite,
  SYM_ALG,
  VERSION,
} from './protocol';

/**
 * Everything secret of the password manager happens here, in the browser:
 * the master password and the keys derived from it, the private keys, the
 * vault and item keys, every plaintext (docs/specs/password_manager.md).
 * The server only ever gets ciphertext, public keys and signatures.
 */

/** The client does not go on: what the server sent cannot be trusted. */
export class Refused extends Error {
  code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'Refused';
    this.code = code;
  }
}

export type KdfParams = {
  alg: string;
  memory_kib: number;
  iterations: number;
  parallelism: number;
  salt: string;
};

/**
 * The least a key derivation must cost - the client's own floor, whatever
 * the server says (a server that hands out weaker parameters wants to guess
 * the master password). OWASP: 19 MiB, 2 passes.
 */
export const KDF_FLOOR = { memory_kib: 19456, iterations: 2, parallelism: 1 };
/** The most it may cost - parameters come from the server, a tab must survive them. */
export const KDF_CEILING = {
  memory_kib: 1024 * 1024,
  iterations: 20,
  parallelism: 16,
};
/** What new master passwords use unless the policy asks for more. */
export const KDF_DEFAULT = { memory_kib: 65536, iterations: 3, parallelism: 4 };

const whole = (value: unknown): value is number => Number.isSafeInteger(value);

const checkedKdf = (kdf: KdfParams) => {
  const numbers = [kdf?.memory_kib, kdf?.iterations, kdf?.parallelism];
  if (kdf?.alg !== 'argon2id' || !numbers.every(whole)) {
    throw new Refused('weak_kdf', 'unknown key derivation');
  }
  if (
    kdf.memory_kib < KDF_FLOOR.memory_kib ||
    kdf.iterations < KDF_FLOOR.iterations ||
    kdf.parallelism < KDF_FLOOR.parallelism
  ) {
    throw new Refused('weak_kdf', 'key derivation below the minimum');
  }
  if (
    kdf.memory_kib > KDF_CEILING.memory_kib ||
    kdf.iterations > KDF_CEILING.iterations ||
    kdf.parallelism > KDF_CEILING.parallelism
  ) {
    throw new Refused('weak_kdf', 'key derivation out of range');
  }
  const salt = b64uBytes(kdf.salt);
  if (salt.length < 16 || salt.length > 64) {
    throw new Refused('weak_kdf', 'key derivation salt of the wrong size');
  }
  return salt;
};

/**
 * New parameters for a new master password: the policy's recommendation,
 * never below `least` (the default; the specs pass the floor).
 */
export const newKdf = (
  recommended?: Partial<KdfParams>,
  least: typeof KDF_FLOOR = KDF_DEFAULT,
): KdfParams => {
  const pick = (name: 'memory_kib' | 'iterations' | 'parallelism') => {
    const asked = recommended?.[name];
    return Math.min(
      KDF_CEILING[name],
      Math.max(KDF_FLOOR[name], least[name], whole(asked) ? asked : 0),
    );
  };
  return {
    alg: 'argon2id',
    memory_kib: pick('memory_kib'),
    iterations: pick('iterations'),
    parallelism: pick('parallelism'),
    salt: b64u(randomBytes(16)),
  };
};

/**
 * Argon2id of the master password (NFKC, UTF-8) - refused below the floor.
 * Takes a second or more: it yields to the page meanwhile and reports its
 * progress (0..1).
 */
export const masterKey = async (
  password: string,
  kdf: KdfParams,
  onProgress?: (progress: number) => void,
): Promise<Bytes> => {
  const salt = checkedKdf(kdf);
  const secret = utf8(password.normalize('NFKC'));
  try {
    return await argon2idAsync(secret, salt, {
      t: kdf.iterations,
      m: kdf.memory_kib,
      p: kdf.parallelism,
      dkLen: KEY_BYTES,
      maxmem: (KDF_CEILING.memory_kib + 1024) * 1024,
      asyncTick: 16,
      onProgress,
    });
  } finally {
    wipe(secret);
  }
};

/** One key per use: HKDF-SHA256 with a label of protocol.ts. */
export const subkey = (key: Bytes, info: Bytes): Bytes =>
  hkdf(sha256, key, undefined, info, KEY_BYTES);

/** AES-256-GCM with a random nonce: "pgv1.a256gcm.<nonce>.<ciphertext>". */
export const encrypt = (key: Bytes, plaintext: Bytes, aad: Bytes): string => {
  const nonce = randomBytes(NONCE_BYTES);
  return [
    VERSION,
    SYM_ALG,
    b64u(nonce),
    b64u(gcm(key, nonce, aad).encrypt(plaintext)),
  ].join('.');
};

/** Refused for a wrong key, a changed ciphertext or another place (aad). */
export const decrypt = (key: Bytes, value: unknown, aad: Bytes): Bytes => {
  const parts = typeof value === 'string' ? value.split('.') : [];
  if (parts.length !== 4 || parts[0] !== VERSION || parts[1] !== SYM_ALG) {
    throw new Refused('bad_ciphertext', 'unknown format');
  }
  try {
    const nonce = b64uBytes(parts[2]);
    if (nonce.length !== NONCE_BYTES) {
      throw new Error('nonce');
    }
    return gcm(key, nonce, aad).decrypt(b64uBytes(parts[3]));
  } catch {
    throw new Refused('bad_ciphertext', 'does not decrypt');
  }
};

export const encryptJson = (key: Bytes, value: unknown, aad: Bytes): string =>
  encrypt(key, utf8(JSON.stringify(value)), aad);

export const decryptJson = <T>(key: Bytes, value: unknown, aad: Bytes): T => {
  try {
    return JSON.parse(fromUtf8(decrypt(key, value, aad))) as T;
  } catch (error) {
    if (error instanceof Refused) {
      throw error;
    }
    throw new Refused('bad_ciphertext', 'not the expected content');
  }
};

/** A vault key for one recipient (HPKE, base mode): "pgv1.<suite>.<sealed>". */
export const seal = (
  suite: Suite,
  encPublic: string,
  key: Bytes,
  info: Bytes,
): string =>
  [VERSION, suite, b64u(hpkeSeal(suite, b64uBytes(encPublic), key, info))].join(
    '.',
  );

/** An Ed25519 signature over public data. */
export const verifySignature = (
  sigPublic: string,
  message: Bytes,
  signature: string,
): boolean => {
  try {
    return ed25519.verify(b64uBytes(signature), message, b64uBytes(sigPublic));
  } catch {
    return false;
  }
};

/** A user's private keys: Ed25519 to sign, and the suite's key to open what was sealed to the user. */
export class Keys {
  readonly suite: Suite;
  private sig: Bytes;
  private enc: Bytes;
  readonly sigPublic: string;
  readonly encPublic: string;
  readonly fingerprint: string;

  private constructor(suite: Suite, sig: Bytes, enc: Bytes) {
    this.suite = suite;
    this.sig = sig;
    this.enc = enc;
    this.sigPublic = b64u(ed25519.getPublicKey(sig));
    this.encPublic = b64u(KEMS[suite].publicOf(enc));
    this.fingerprint = fingerprint(suite, this.sigPublic, this.encPublic);
  }

  static generate(suite: Suite): Keys {
    return new Keys(suite, randomBytes(32), KEMS[suite].generate());
  }

  /** From what serialize() wrote - also the reference client's (Python). */
  static deserialize(data: Bytes): Keys {
    let fields: { suite?: unknown; sig?: unknown; enc?: unknown };
    try {
      fields = JSON.parse(fromUtf8(data));
    } catch {
      throw new Refused('bad_keys', 'the private keys are not readable');
    }
    if (!isSuite(fields?.suite)) {
      throw new Refused('bad_keys', 'private keys of an unknown suite');
    }
    let sig: Bytes;
    let enc: Bytes;
    try {
      sig = b64uBytes(fields.sig);
      enc = b64uBytes(fields.enc);
    } catch {
      throw new Refused('bad_keys', 'the private keys are not readable');
    }
    if (sig.length !== 32 || enc.length !== KEMS[fields.suite].privateLength) {
      throw new Refused('bad_keys', 'private keys of the wrong size');
    }
    return new Keys(fields.suite, sig, enc);
  }

  serialize(): Bytes {
    return utf8(
      JSON.stringify({
        enc: b64u(this.enc),
        sig: b64u(this.sig),
        suite: this.suite,
      }),
    );
  }

  sign(message: Bytes): string {
    return b64u(ed25519.sign(message, this.sig));
  }

  /** The key sealed to these keys with `info` - Refused otherwise. */
  open(sealed: unknown, info: Bytes): Bytes {
    const parts = typeof sealed === 'string' ? sealed.split('.') : [];
    if (parts.length !== 3 || parts[0] !== VERSION || parts[1] !== this.suite) {
      throw new Refused('bad_ciphertext', 'sealed for another suite');
    }
    try {
      return hpkeOpen(this.suite, this.enc, b64uBytes(parts[2]), info);
    } catch {
      throw new Refused('bad_ciphertext', 'the sealed key does not open');
    }
  }

  /** Forget the private keys (locking). */
  wipe() {
    wipe(this.sig, this.enc);
  }
}

/** The key of a vault's lookup tags. */
export const lookupKey = (vaultKey: Bytes): Bytes =>
  subkey(vaultKey, INFO_LOOKUP);

/** The tag of a host (ASCII, lower case - hosts.ts) under a vault's lookup key. */
export const lookupTag = (key: Bytes, host: string): string =>
  b64u(hmac(sha256, key, utf8(host)));
