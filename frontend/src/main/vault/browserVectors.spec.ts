import { existsSync, writeFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { b64u, b64uBytes, fromUtf8, randomBytes, utf8 } from './bytes';
import {
  aad,
  grantMessage,
  hpkeInfo,
  INFO_AUTH,
  INFO_KEK,
  keyBindingMessage,
  LABEL,
  SUITES,
} from './protocol';
import {
  decrypt,
  decryptJson,
  encrypt,
  encryptJson,
  KDF_FLOOR,
  Keys,
  lookupKey,
  lookupTag,
  masterKey,
  seal,
  subkey,
  verifySignature,
} from './vaultCrypto';
import {
  loadBrowserVectors,
  type UserVector,
  type Vectors,
  vectorsFile,
} from './vectors.fixtures';

// Key derivations take their time, more so when every spec file runs at once.
vi.setConfig({ testTimeout: 60_000 });

/**
 * The way back of vaultCrypto.spec.ts: values made by THIS client, in the
 * shape of the backend's vectors.json, which the backend's reference client
 * has to open (progeo/vault/tests/test_vault_protocol.py reads
 * browser_vectors.json). Together they show that browser and backend speak
 * the same protocol in both directions.
 *
 * The file is written on purpose only - when the protocol changes:
 *
 *     VAULT_WRITE_VECTORS=1 npx vitest run src/main/vault/browserVectors.spec.ts
 *
 * The keys in it are test data - they protect nothing.
 */

const USER_ID = 4711;
const GRANTER_ID = 4712;
const VAULT_ID = '3f8a1c5e-7b2d-4a9f-8c6e-1d3b5f7a9c2e';
const ITEM_ID = '9a4c6e8b-2d1f-4c7a-b5e3-f1a3c5e7b9d2';
const PASSWORD = 'Browser-Hauptpasswort-Übung-4711';
const META = {
  name: 'Lieferantenportal',
  username: 'einkauf@progeo.example',
  urls: ['https://lieferant.example.com/login'],
};
const SECRET = {
  password: 'Lieferant-Passwort-geheim-4711',
  notes: 'PIN 1357',
};

const build = async (): Promise<Vectors> => {
  const params = {
    alg: 'argon2id',
    ...KDF_FLOOR,
    salt: b64u(randomBytes(16)),
  };
  const master = await masterKey(PASSWORD, params);
  const kek = subkey(master, INFO_KEK);
  const vaultKey = randomBytes(32);
  const itemKey = randomBytes(32);
  const info = hpkeInfo(VAULT_ID, 1, USER_ID);
  const users: Record<string, UserVector> = {};
  for (const suite of SUITES) {
    const keys = Keys.generate(suite);
    const granter = Keys.generate(suite);
    const sealed = seal(suite, keys.encPublic, vaultKey, info);
    const binding = keyBindingMessage(USER_ID, suite, keys.encPublic);
    const message = grantMessage(
      VAULT_ID,
      1,
      GRANTER_ID,
      USER_ID,
      keys.fingerprint,
      sealed,
    );
    users[suite] = {
      private_keys: fromUtf8(keys.serialize()),
      enc_public_key: keys.encPublic,
      sig_public_key: keys.sigPublic,
      fingerprint: keys.fingerprint,
      key_binding_message: fromUtf8(binding),
      key_signature: keys.sign(binding),
      protected_private_keys: encrypt(
        kek,
        keys.serialize(),
        aad.privateKeys(USER_ID),
      ),
      sealed_vault_key: sealed,
      granter_sig_public_key: granter.sigPublic,
      grant_message: fromUtf8(message),
      grant_signature: granter.sign(message),
    };
  }
  const tagKey = lookupKey(vaultKey);
  return {
    protocol: LABEL,
    user_id: USER_ID,
    granter_id: GRANTER_ID,
    kdf: {
      password: PASSWORD,
      params,
      master_key: b64u(master),
      auth_key: b64u(subkey(master, INFO_AUTH)),
      kek: b64u(kek),
    },
    users,
    vault: {
      id: VAULT_ID,
      key_version: 1,
      key: b64u(vaultKey),
      hpke_info: fromUtf8(info),
      name: 'Einkauf',
      name_encrypted: encrypt(
        vaultKey,
        utf8('Einkauf'),
        aad.vaultName(VAULT_ID, 1),
      ),
      lookup_key: b64u(tagKey),
    },
    item: {
      id: ITEM_ID,
      version: 1,
      key: b64u(itemKey),
      wrapped_item_key: encrypt(
        vaultKey,
        itemKey,
        aad.itemKey(VAULT_ID, ITEM_ID, 1),
      ),
      meta: META,
      meta_encrypted: encryptJson(itemKey, META, aad.itemMeta(ITEM_ID, 1)),
      secret: SECRET,
      secret_encrypted: encryptJson(
        itemKey,
        SECRET,
        aad.itemSecret(ITEM_ID, 1),
      ),
      lookup_host: 'lieferant.example.com',
      lookup_tag: lookupTag(tagKey, 'lieferant.example.com'),
    },
  };
};

/** What holds for vectors of either side: the deterministic values again, the others opened. */
const holds = async (vectors: Vectors) => {
  const { kdf, vault, item } = vectors;
  expect(vectors.protocol).toBe(LABEL);
  const master = await masterKey(kdf.password, kdf.params);
  expect(b64u(master)).toBe(kdf.master_key);
  expect(b64u(subkey(master, INFO_AUTH))).toBe(kdf.auth_key);
  const kek = subkey(master, INFO_KEK);
  expect(b64u(kek)).toBe(kdf.kek);

  const info = hpkeInfo(vault.id, vault.key_version, vectors.user_id);
  for (const suite of SUITES) {
    const user = vectors.users[suite];
    const keys = Keys.deserialize(
      decrypt(
        kek,
        user.protected_private_keys,
        aad.privateKeys(vectors.user_id),
      ),
    );
    expect([keys.encPublic, keys.sigPublic, keys.fingerprint]).toEqual([
      user.enc_public_key,
      user.sig_public_key,
      user.fingerprint,
    ]);
    const binding = keyBindingMessage(
      vectors.user_id,
      suite,
      user.enc_public_key,
    );
    expect(keys.sign(binding)).toBe(user.key_signature);
    const message = grantMessage(
      vault.id,
      vault.key_version,
      vectors.granter_id,
      vectors.user_id,
      user.fingerprint,
      user.sealed_vault_key,
    );
    expect(fromUtf8(message)).toBe(user.grant_message);
    expect(
      verifySignature(
        user.granter_sig_public_key,
        message,
        user.grant_signature,
      ),
    ).toBe(true);
    expect(b64u(keys.open(user.sealed_vault_key, info))).toBe(vault.key);
  }

  const vaultKey = b64uBytes(vault.key);
  expect(
    fromUtf8(
      decrypt(
        vaultKey,
        vault.name_encrypted,
        aad.vaultName(vault.id, vault.key_version),
      ),
    ),
  ).toBe(vault.name);
  const itemKey = decrypt(
    vaultKey,
    item.wrapped_item_key,
    aad.itemKey(vault.id, item.id, vault.key_version),
  );
  expect(b64u(itemKey)).toBe(item.key);
  expect(
    decryptJson(itemKey, item.meta_encrypted, aad.itemMeta(item.id, 1)),
  ).toEqual(item.meta);
  expect(
    decryptJson(itemKey, item.secret_encrypted, aad.itemSecret(item.id, 1)),
  ).toEqual(item.secret);
  expect(lookupTag(lookupKey(vaultKey), item.lookup_host)).toBe(
    item.lookup_tag,
  );
};

describe('the vectors of the browser client', () => {
  const file = vectorsFile('browser_vectors.json');

  it.runIf(process.env.VAULT_WRITE_VECTORS === '1')(
    'are written anew (asked for with VAULT_WRITE_VECTORS=1)',
    async () => {
      writeFileSync(
        file,
        `${JSON.stringify(await build(), null, 1)}\n`,
        'utf-8',
      );
    },
  );

  it('exist for the backend to open', () => {
    expect(existsSync(file)).toBe(true);
  });

  it('are still what this client makes and opens', async () => {
    await holds(loadBrowserVectors());
  });

  it('are made the same way today', async () => {
    // What the file was written from, run again: new keys and nonces, the same checks.
    await holds(await build());
  });
});
