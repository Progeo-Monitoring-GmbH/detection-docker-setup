import { readFileSync } from 'node:fs';

/**
 * The fixed values of the protocol, made by the backend's reference client
 * (progeo/vault/tests/make_vectors.py) - read from there, so both sides are
 * held to the same file. Only for specs.
 */

export type UserVector = {
  private_keys: string;
  enc_public_key: string;
  sig_public_key: string;
  fingerprint: string;
  key_binding_message: string;
  key_signature: string;
  protected_private_keys: string;
  sealed_vault_key: string;
  granter_sig_public_key: string;
  grant_message: string;
  grant_signature: string;
};

export type Vectors = {
  protocol: string;
  user_id: number;
  granter_id: number;
  kdf: {
    password: string;
    params: {
      alg: string;
      memory_kib: number;
      iterations: number;
      parallelism: number;
      salt: string;
    };
    master_key: string;
    auth_key: string;
    kek: string;
  };
  users: Record<string, UserVector>;
  vault: {
    id: string;
    key_version: number;
    key: string;
    hpke_info: string;
    name: string;
    name_encrypted: string;
    lookup_key: string;
  };
  item: {
    id: string;
    version: number;
    key: string;
    wrapped_item_key: string;
    meta: Record<string, unknown>;
    meta_encrypted: string;
    secret: Record<string, unknown>;
    secret_encrypted: string;
    lookup_host: string;
    lookup_tag: string;
  };
};

/** Where a vectors file of the backend's tests lies. */
export const vectorsFile = (name: string) =>
  new URL(`../../../../progeo/vault/tests/${name}`, import.meta.url);

const read = (name: string) =>
  JSON.parse(readFileSync(vectorsFile(name), 'utf-8'));

export const loadVectors = (): Vectors => read('vectors.json');

/** The same shape, made by the browser client (browserVectors.spec.ts). */
export const loadBrowserVectors = (): Vectors => read('browser_vectors.json');
