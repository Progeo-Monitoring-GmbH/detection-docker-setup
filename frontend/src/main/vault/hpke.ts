import { gcm } from '@noble/ciphers/aes.js';
import { x25519 } from '@noble/curves/ed25519.js';
import { expand, extract } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { sha3_256 } from '@noble/hashes/sha3.js';
import { ml_kem768 } from '@noble/post-quantum/ml-kem.js';
import { type Bytes, concat, randomBytes, utf8, wipe } from './bytes';
import { SUITE_HYBRID, SUITE_X25519, type Suite } from './protocol';

/**
 * HPKE (RFC 9180), base mode, single shot: a vault key sealed to one
 * recipient's public key. HKDF-SHA256 and AES-256-GCM, with one of two KEMs:
 *
 * - DHKEM(X25519, HKDF-SHA256), KEM id 0x0020;
 * - ML-KEM-768 + X25519 ("X-Wing" combiner), KEM id 0x647a - post-quantum.
 *   The keys are the two parts side by side: public = ML-KEM key (1184 bytes)
 *   then X25519 key (32), private = ML-KEM seed (64) then X25519 key (32).
 *
 * The primitives are @noble's; only the key schedule is written out here.
 * hpke.spec.ts opens what the backend's reference client sealed with the
 * `cryptography` library (progeo/vault/tests/vectors.json), and
 * test_vault_protocol.py opens what this file sealed (browser_vectors.json).
 */

const KDF_HKDF_SHA256 = 0x0001;
const AEAD_AES_256_GCM = 0x0002;
const KEM_X25519 = 0x0020;
const KEM_MLKEM768_X25519 = 0x647a;

const MLKEM_PUBLIC = 1184;
const MLKEM_SEED = 64;
const MLKEM_CIPHERTEXT = 1088;
const X25519_KEY = 32;
// "\.//^\" - the X-Wing label.
const XWING_LABEL = utf8('\\.//^\\');

const i2osp = (value: number, length: number): Bytes => {
  const out = new Uint8Array(length);
  for (let index = length - 1, rest = value; index >= 0; index -= 1) {
    out[index] = rest & 0xff;
    rest >>>= 8;
  }
  return out;
};

const HPKE_V1 = utf8('HPKE-v1');
const EMPTY = new Uint8Array(0);

const labeledExtract = (
  suiteId: Bytes,
  salt: Bytes,
  label: string,
  ikm: Bytes,
): Bytes => extract(sha256, concat(HPKE_V1, suiteId, utf8(label), ikm), salt);

const labeledExpand = (
  suiteId: Bytes,
  prk: Bytes,
  label: string,
  info: Bytes,
  length: number,
): Bytes =>
  expand(
    sha256,
    prk,
    concat(i2osp(length, 2), HPKE_V1, suiteId, utf8(label), info),
    length,
  );

type Kem = {
  id: number;
  publicLength: number;
  privateLength: number;
  encLength: number;
  /** A new private key (as stored) - its public key comes from publicOf. */
  generate: () => Bytes;
  publicOf: (privateKey: Bytes) => Bytes;
  encap: (publicKey: Bytes) => { enc: Bytes; secret: Bytes };
  decap: (enc: Bytes, privateKey: Bytes) => Bytes;
};

const dhkemX25519: Kem = (() => {
  const suiteId = concat(utf8('KEM'), i2osp(KEM_X25519, 2));
  const extractAndExpand = (dh: Bytes, context: Bytes): Bytes => {
    const prk = labeledExtract(suiteId, EMPTY, 'eae_prk', dh);
    const secret = labeledExpand(suiteId, prk, 'shared_secret', context, 32);
    wipe(prk, dh);
    return secret;
  };
  return {
    id: KEM_X25519,
    publicLength: X25519_KEY,
    privateLength: X25519_KEY,
    encLength: X25519_KEY,
    generate: () => randomBytes(X25519_KEY),
    publicOf: (privateKey) => x25519.getPublicKey(privateKey),
    encap: (publicKey) => {
      const ephemeral = randomBytes(X25519_KEY);
      const enc = x25519.getPublicKey(ephemeral);
      // getSharedSecret refuses a result of all zeros (a low-order point).
      const dh = x25519.getSharedSecret(ephemeral, publicKey);
      wipe(ephemeral);
      return { enc, secret: extractAndExpand(dh, concat(enc, publicKey)) };
    },
    decap: (enc, privateKey) =>
      extractAndExpand(
        x25519.getSharedSecret(privateKey, enc),
        concat(enc, x25519.getPublicKey(privateKey)),
      ),
  };
})();

const mlkem768X25519: Kem = (() => {
  const combine = (
    pqSecret: Bytes,
    dh: Bytes,
    dhCiphertext: Bytes,
    dhPublic: Bytes,
  ): Bytes => {
    const secret = sha3_256(
      concat(pqSecret, dh, dhCiphertext, dhPublic, XWING_LABEL),
    );
    wipe(pqSecret, dh);
    return secret;
  };
  return {
    id: KEM_MLKEM768_X25519,
    publicLength: MLKEM_PUBLIC + X25519_KEY,
    privateLength: MLKEM_SEED + X25519_KEY,
    encLength: MLKEM_CIPHERTEXT + X25519_KEY,
    generate: () => randomBytes(MLKEM_SEED + X25519_KEY),
    publicOf: (privateKey) =>
      concat(
        ml_kem768.keygen(privateKey.slice(0, MLKEM_SEED)).publicKey,
        x25519.getPublicKey(privateKey.slice(MLKEM_SEED)),
      ),
    encap: (publicKey) => {
      const dhPublic = publicKey.slice(MLKEM_PUBLIC);
      const pq = ml_kem768.encapsulate(publicKey.slice(0, MLKEM_PUBLIC));
      const ephemeral = randomBytes(X25519_KEY);
      const dhCiphertext = x25519.getPublicKey(ephemeral);
      const dh = x25519.getSharedSecret(ephemeral, dhPublic);
      wipe(ephemeral);
      return {
        enc: concat(pq.cipherText, dhCiphertext),
        secret: combine(pq.sharedSecret, dh, dhCiphertext, dhPublic),
      };
    },
    decap: (enc, privateKey) => {
      const dhPrivate = privateKey.slice(MLKEM_SEED);
      const dhCiphertext = enc.slice(MLKEM_CIPHERTEXT);
      const pq = ml_kem768.keygen(privateKey.slice(0, MLKEM_SEED));
      const pqSecret = ml_kem768.decapsulate(
        enc.slice(0, MLKEM_CIPHERTEXT),
        pq.secretKey,
      );
      const secret = combine(
        pqSecret,
        x25519.getSharedSecret(dhPrivate, dhCiphertext),
        dhCiphertext,
        x25519.getPublicKey(dhPrivate),
      );
      wipe(dhPrivate, pq.secretKey);
      return secret;
    },
  };
})();

export const KEMS: Record<Suite, Kem> = {
  [SUITE_HYBRID]: mlkem768X25519,
  [SUITE_X25519]: dhkemX25519,
};

/** Key and nonce of the one message of a base-mode context (RFC 9180, 5.1). */
const keySchedule = (kem: Kem, secret: Bytes, info: Bytes) => {
  const suiteId = concat(
    utf8('HPKE'),
    i2osp(kem.id, 2),
    i2osp(KDF_HKDF_SHA256, 2),
    i2osp(AEAD_AES_256_GCM, 2),
  );
  const context = concat(
    new Uint8Array([0]), // mode_base
    labeledExtract(suiteId, EMPTY, 'psk_id_hash', EMPTY),
    labeledExtract(suiteId, EMPTY, 'info_hash', info),
  );
  const prk = labeledExtract(suiteId, secret, 'secret', EMPTY);
  const key = labeledExpand(suiteId, prk, 'key', context, 32);
  const nonce = labeledExpand(suiteId, prk, 'base_nonce', context, 12);
  wipe(prk, secret);
  return { key, nonce };
};

const sized = (data: Bytes, length: number, what: string): Bytes => {
  if (data.length !== length) {
    throw new Error(`${what}: wrong length`);
  }
  return data;
};

/** `plaintext` for the holder of `publicKey`: encapsulation, then ciphertext. */
export const hpkeSeal = (
  suite: Suite,
  publicKey: Bytes,
  plaintext: Bytes,
  info: Bytes,
): Bytes => {
  const kem = KEMS[suite];
  const { enc, secret } = kem.encap(
    sized(publicKey, kem.publicLength, 'public key'),
  );
  const { key, nonce } = keySchedule(kem, secret, info);
  const sealed = concat(enc, gcm(key, nonce).encrypt(plaintext));
  wipe(key);
  return sealed;
};

/** What was sealed to the holder of `privateKey` with this `info` - an Error otherwise. */
export const hpkeOpen = (
  suite: Suite,
  privateKey: Bytes,
  sealed: Bytes,
  info: Bytes,
): Bytes => {
  const kem = KEMS[suite];
  sized(privateKey, kem.privateLength, 'private key');
  if (sealed.length < kem.encLength + 16) {
    throw new Error('sealed value: too short');
  }
  const secret = kem.decap(sealed.slice(0, kem.encLength), privateKey);
  const { key, nonce } = keySchedule(kem, secret, info);
  try {
    return gcm(key, nonce).decrypt(sealed.slice(kem.encLength));
  } finally {
    wipe(key);
  }
};
