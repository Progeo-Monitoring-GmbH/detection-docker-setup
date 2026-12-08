import { describe, expect, it, vi } from 'vitest';
import {
  b64u,
  b64uBytes,
  fromUtf8,
  randomBytes,
  randomUuid,
  utf8,
} from './bytes';
import {
  aad,
  fingerprint,
  grantMessage,
  hpkeInfo,
  INFO_AUTH,
  INFO_KEK,
  keyBindingMessage,
  LABEL,
  SUITE_HYBRID,
  SUITE_X25519,
  SUITES,
  type Suite,
} from './protocol';
import {
  decrypt,
  decryptJson,
  encrypt,
  encryptJson,
  KDF_DEFAULT,
  KDF_FLOOR,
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
import { loadVectors } from './vectors.fixtures';

// Key derivations take their time, more so when every spec file runs at once.
vi.setConfig({ testTimeout: 60_000 });

/**
 * The browser's cryptography against the fixed vectors the backend's
 * reference client made with the `cryptography` library: what is
 * deterministic is reproduced byte for byte, what is not is opened.
 */
const vectors = loadVectors();
const refusal = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    return error instanceof Refused ? error.code : `other: ${error}`;
  }
  return 'accepted';
};

describe('base64url', () => {
  it('has one spelling - as the server', () => {
    expect(b64u(utf8('ab'))).toBe('YWI');
    expect(fromUtf8(b64uBytes('YWI'))).toBe('ab');
    for (const wrong of [
      '',
      'YWI=',
      'YW I',
      'YWI\n',
      'YWJ+',
      'YWJ/',
      'A',
      12,
      null,
    ]) {
      expect(() => b64uBytes(wrong), String(wrong)).toThrow();
    }
    // Spare bits set: the same bytes as "YWI" would have a second spelling.
    expect(() => b64uBytes('YWJ')).toThrow('not canonical');
  });

  it('makes version 4 UUIDs in lower case', () => {
    const ids = new Set(Array.from({ length: 50 }, randomUuid));
    expect(ids.size).toBe(50);
    for (const id of ids) {
      expect(id).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
    }
  });
});

describe('the master password', () => {
  it('derives the keys of the vectors', async () => {
    expect(vectors.protocol).toBe(LABEL);
    const steps: number[] = [];
    const key = await masterKey(
      vectors.kdf.password,
      vectors.kdf.params,
      (progress) => steps.push(progress),
    );
    expect(b64u(key)).toBe(vectors.kdf.master_key);
    expect(b64u(subkey(key, INFO_AUTH))).toBe(vectors.kdf.auth_key);
    expect(b64u(subkey(key, INFO_KEK))).toBe(vectors.kdf.kek);
    expect(steps[steps.length - 1]).toBe(1);
  });

  it('is normalised (NFKC) before it is hashed', async () => {
    const composed = await masterKey('Äpfel', vectors.kdf.params);
    const decomposed = await masterKey('A\u0308pfel', vectors.kdf.params);
    expect(b64u(decomposed)).toBe(b64u(composed));
  });

  it('refuses a derivation below the floor, whatever the server says', async () => {
    const { params } = vectors.kdf;
    const weak = [
      { ...params, memory_kib: KDF_FLOOR.memory_kib - 1 },
      { ...params, iterations: 1 },
      { ...params, parallelism: 0 },
      { ...params, alg: 'pbkdf2' },
      { ...params, memory_kib: 8 },
      { ...params, memory_kib: 4 * 1024 * 1024 },
      { ...params, iterations: 1000 },
      { ...params, memory_kib: '19456' as unknown as number },
      { ...params, salt: b64u(randomBytes(8)) },
    ];
    for (const kdf of weak) {
      await expect(
        masterKey('x', kdf),
        JSON.stringify(kdf),
      ).rejects.toMatchObject({ code: 'weak_kdf' });
    }
  });

  it('gets new parameters at least as strong as the default', () => {
    expect(newKdf()).toMatchObject({ alg: 'argon2id', ...KDF_DEFAULT });
    expect(
      newKdf({ memory_kib: 8, iterations: 1, parallelism: 1 }),
    ).toMatchObject(KDF_DEFAULT);
    expect(
      newKdf({ memory_kib: 131072, iterations: 4, parallelism: 4 }),
    ).toMatchObject({
      memory_kib: 131072,
      iterations: 4,
    });
    expect(newKdf({ memory_kib: 2 ** 40 }).memory_kib).toBe(1024 * 1024);
    expect(newKdf().salt).not.toBe(newKdf().salt);
    expect(b64uBytes(newKdf().salt)).toHaveLength(16);
    // Never below the floor, whatever is asked for.
    expect(
      newKdf(
        { memory_kib: 8 },
        { memory_kib: 1, iterations: 1, parallelism: 1 },
      ),
    ).toMatchObject(KDF_FLOOR);
  });
});

describe.each(SUITES)('a user of the suite %s', (suite: Suite) => {
  const user = vectors.users[suite];
  const kek = b64uBytes(vectors.kdf.kek);
  const keys = Keys.deserialize(
    decrypt(kek, user.protected_private_keys, aad.privateKeys(vectors.user_id)),
  );

  it('gets the private keys the reference client stored - and they are the public ones shown', () => {
    expect(keys.suite).toBe(suite);
    expect(keys.encPublic).toBe(user.enc_public_key);
    expect(keys.sigPublic).toBe(user.sig_public_key);
    expect(keys.fingerprint).toBe(user.fingerprint);
    expect(fingerprint(suite, user.sig_public_key, user.enc_public_key)).toBe(
      user.fingerprint,
    );
    expect(JSON.parse(fromUtf8(keys.serialize()))).toEqual(
      JSON.parse(user.private_keys),
    );
  });

  it('signs what the backend verifies', () => {
    const binding = keyBindingMessage(
      vectors.user_id,
      suite,
      user.enc_public_key,
    );
    expect(fromUtf8(binding)).toBe(user.key_binding_message);
    // Ed25519 is deterministic: the same signature as Python's.
    expect(keys.sign(binding)).toBe(user.key_signature);
    expect(
      verifySignature(user.sig_public_key, binding, user.key_signature),
    ).toBe(true);

    const grant = grantMessage(
      vectors.vault.id,
      vectors.vault.key_version,
      vectors.granter_id,
      vectors.user_id,
      user.fingerprint,
      user.sealed_vault_key,
    );
    expect(fromUtf8(grant)).toBe(user.grant_message);
    expect(
      verifySignature(user.granter_sig_public_key, grant, user.grant_signature),
    ).toBe(true);
    // Not for another recipient, vault, version or key.
    const others = [
      grantMessage(
        vectors.vault.id,
        1,
        vectors.granter_id,
        vectors.user_id + 1,
        user.fingerprint,
        user.sealed_vault_key,
      ),
      grantMessage(
        randomUuid(),
        1,
        vectors.granter_id,
        vectors.user_id,
        user.fingerprint,
        user.sealed_vault_key,
      ),
      grantMessage(
        vectors.vault.id,
        2,
        vectors.granter_id,
        vectors.user_id,
        user.fingerprint,
        user.sealed_vault_key,
      ),
      grantMessage(
        vectors.vault.id,
        1,
        vectors.granter_id,
        vectors.user_id,
        user.fingerprint,
        `${user.sealed_vault_key}A`,
      ),
    ];
    for (const other of others) {
      expect(
        verifySignature(
          user.granter_sig_public_key,
          other,
          user.grant_signature,
        ),
      ).toBe(false);
    }
    expect(
      verifySignature(user.sig_public_key, grant, user.grant_signature),
    ).toBe(false);
    expect(verifySignature('not a key', grant, user.grant_signature)).toBe(
      false,
    );
  });

  it('opens the vault key the reference client sealed', () => {
    const info = hpkeInfo(
      vectors.vault.id,
      vectors.vault.key_version,
      vectors.user_id,
    );
    expect(fromUtf8(info)).toBe(vectors.vault.hpke_info);
    expect(b64u(keys.open(user.sealed_vault_key, info))).toBe(
      vectors.vault.key,
    );
  });

  it('opens a sealed key only as this vault key of this version for this user', () => {
    const key = randomBytes(32);
    const vaultId = randomUuid();
    const sealed = seal(suite, keys.encPublic, key, hpkeInfo(vaultId, 3, 7));
    expect(sealed.split('.').slice(0, 2)).toEqual(['pgv1', suite]);
    expect(b64uBytes(sealed.split('.')[2])).toHaveLength(
      suite === SUITE_HYBRID ? 1168 : 80,
    );
    expect(b64u(keys.open(sealed, hpkeInfo(vaultId, 3, 7)))).toBe(b64u(key));
    // Sealing is randomised.
    expect(seal(suite, keys.encPublic, key, hpkeInfo(vaultId, 3, 7))).not.toBe(
      sealed,
    );

    expect(refusal(() => keys.open(sealed, hpkeInfo(vaultId, 4, 7)))).toBe(
      'bad_ciphertext',
    );
    expect(refusal(() => keys.open(sealed, hpkeInfo(vaultId, 3, 8)))).toBe(
      'bad_ciphertext',
    );
    expect(refusal(() => keys.open(sealed, hpkeInfo(randomUuid(), 3, 7)))).toBe(
      'bad_ciphertext',
    );
    expect(
      refusal(() => Keys.generate(suite).open(sealed, hpkeInfo(vaultId, 3, 7))),
    ).toBe('bad_ciphertext');
    const other = suite === SUITE_HYBRID ? SUITE_X25519 : SUITE_HYBRID;
    expect(
      refusal(() =>
        keys.open(sealed.replace(suite, other), hpkeInfo(vaultId, 3, 7)),
      ),
    ).toBe('bad_ciphertext');
    const bytes = b64uBytes(sealed.split('.')[2]);
    for (const index of [0, bytes.length - 40, bytes.length - 1]) {
      const changed = bytes.slice();
      changed[index] ^= 1;
      expect(
        refusal(() =>
          keys.open(`pgv1.${suite}.${b64u(changed)}`, hpkeInfo(vaultId, 3, 7)),
        ),
      ).toBe('bad_ciphertext');
    }
    for (const wrong of [
      null,
      '',
      'pgv1',
      `pgv1.${suite}`,
      `pgv1.${suite}.AAAA`,
      `pgv2.${suite}.${sealed.split('.')[2]}`,
    ]) {
      expect(refusal(() => keys.open(wrong, hpkeInfo(vaultId, 3, 7)))).toBe(
        'bad_ciphertext',
      );
    }
  });

  it('makes new keys of the sizes the server takes', () => {
    const made = Keys.generate(suite);
    expect(b64uBytes(made.encPublic)).toHaveLength(
      suite === SUITE_HYBRID ? 1216 : 32,
    );
    expect(b64uBytes(made.sigPublic)).toHaveLength(32);
    expect(made.fingerprint).not.toBe(Keys.generate(suite).fingerprint);
    const again = Keys.deserialize(made.serialize());
    expect([again.suite, again.encPublic, again.sigPublic]).toEqual([
      made.suite,
      made.encPublic,
      made.sigPublic,
    ]);
    const binding = keyBindingMessage(5, suite, made.encPublic);
    expect(verifySignature(made.sigPublic, binding, made.sign(binding))).toBe(
      true,
    );
  });

  it('refuses private keys that are not what it wrote', () => {
    const stored = JSON.parse(fromUtf8(keys.serialize()));
    const broken = [
      'no json',
      JSON.stringify({ ...stored, suite: 'rsa' }),
      JSON.stringify({ ...stored, sig: 'AAAA' }),
      JSON.stringify({ ...stored, enc: 'AAAA' }),
      JSON.stringify({ ...stored, enc: `${stored.enc}=` }),
      JSON.stringify({ suite }),
    ];
    for (const text of broken) {
      expect(
        refusal(() => Keys.deserialize(utf8(text))),
        text.slice(0, 40),
      ).toBe('bad_keys');
    }
  });
});

describe('what is stored', () => {
  const vaultKey = b64uBytes(vectors.vault.key);
  const { item, vault } = vectors;

  it('decrypts as the reference client wrote it', () => {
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
      decryptJson(
        itemKey,
        item.meta_encrypted,
        aad.itemMeta(item.id, item.version),
      ),
    ).toEqual(item.meta);
    expect(
      decryptJson(
        itemKey,
        item.secret_encrypted,
        aad.itemSecret(item.id, item.version),
      ),
    ).toEqual(item.secret);
  });

  it('is bound to its place: another field, item, vault or version does not decrypt', () => {
    const itemKey = b64uBytes(item.key);
    const wrong: [Uint8Array, string, Uint8Array][] = [
      // The secret in the place of the meta, and the other way round.
      [itemKey, item.secret_encrypted, aad.itemMeta(item.id, item.version)],
      [itemKey, item.meta_encrypted, aad.itemSecret(item.id, item.version)],
      // An old version passed off as the next one.
      [
        itemKey,
        item.secret_encrypted,
        aad.itemSecret(item.id, item.version + 1),
      ],
      // Another item.
      [
        itemKey,
        item.secret_encrypted,
        aad.itemSecret(randomUuid(), item.version),
      ],
      // The item key in another vault, or after a rotation.
      [
        vaultKey,
        item.wrapped_item_key,
        aad.itemKey(randomUuid(), item.id, vault.key_version),
      ],
      [
        vaultKey,
        item.wrapped_item_key,
        aad.itemKey(vault.id, item.id, vault.key_version + 1),
      ],
      [
        vaultKey,
        vault.name_encrypted,
        aad.vaultName(vault.id, vault.key_version + 1),
      ],
      // Another key.
      [vaultKey, item.secret_encrypted, aad.itemSecret(item.id, item.version)],
    ];
    for (const [key, value, place] of wrong) {
      expect(refusal(() => decrypt(key, value, place))).toBe('bad_ciphertext');
    }
  });

  it('is encrypted with a new nonce every time, in the format the server takes', () => {
    const key = randomBytes(32);
    const place = aad.itemSecret(randomUuid(), 1);
    const first = encryptJson(key, { password: 'geheim' }, place);
    const second = encryptJson(key, { password: 'geheim' }, place);
    expect(first).not.toBe(second);
    expect(first).toMatch(/^pgv1\.a256gcm\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+$/);
    expect(first).not.toContain('geheim');
    expect(decryptJson(key, first, place)).toEqual({ password: 'geheim' });
    // 12 bytes of nonce, the plaintext and 16 bytes of tag.
    const [, , nonce, ciphertext] = encrypt(key, utf8('abc'), place).split('.');
    expect([b64uBytes(nonce).length, b64uBytes(ciphertext).length]).toEqual([
      12,
      3 + 16,
    ]);
  });

  it('refuses anything that is not such a value', () => {
    const key = randomBytes(32);
    const place = aad.vaultName(randomUuid(), 1);
    const value = encrypt(key, utf8('Technik'), place);
    const [version, alg, nonce, ciphertext] = value.split('.');
    const broken = [
      null,
      42,
      'Technik',
      `${version}.${alg}.${nonce}`,
      `pgv2.${alg}.${nonce}.${ciphertext}`,
      `${version}.a128gcm.${nonce}.${ciphertext}`,
      `${version}.${alg}.${nonce.slice(4)}.${ciphertext}`,
      `${version}.${alg}.${nonce}.${ciphertext.slice(0, -4)}`,
      `${version}.${alg}.${nonce}.${ciphertext}=`,
      `${value}.x`,
    ];
    for (const wrong of broken) {
      expect(
        refusal(() => decrypt(key, wrong, place)),
        String(wrong),
      ).toBe('bad_ciphertext');
    }
    // Decrypts, but is no JSON.
    expect(refusal(() => decryptJson(key, value, place))).toBe(
      'bad_ciphertext',
    );
  });
});

describe('lookup tags', () => {
  it("are the reference client's", () => {
    const key = lookupKey(b64uBytes(vectors.vault.key));
    expect(b64u(key)).toBe(vectors.vault.lookup_key);
    expect(lookupTag(key, vectors.item.lookup_host)).toBe(
      vectors.item.lookup_tag,
    );
  });

  it('differ by vault: the server cannot join two vaults by a host', () => {
    const host = 'portal.example.com';
    expect(lookupTag(lookupKey(randomBytes(32)), host)).not.toBe(
      lookupTag(lookupKey(randomBytes(32)), host),
    );
  });
});
