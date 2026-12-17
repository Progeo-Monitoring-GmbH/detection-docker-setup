import { ed25519 } from '@noble/curves/ed25519.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { BundleError, checkBundle, signatureValid } from './firmwareBundle';

const base64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));

const secret = ed25519.utils.randomSecretKey();
const KEYS = { test: base64(ed25519.getPublicKey(secret)) };
const other = ed25519.utils.randomSecretKey();

const image = (length: number, fill: number) => new Uint8Array(length).fill(fill);
const IMAGES = {
  'bootloader.bin': image(64, 1),
  'partitions.bin': image(32, 2),
  'firmware.bin': image(256, 3),
};

const manifest = (changes: Record<string, unknown> = {}) => ({
  format: 1,
  device: 'esp32s3-lcd349',
  chip: 'esp32s3',
  bundle_id: 'lcd349-rx-2.3.0',
  firmware: '2.3.0',
  segments: [
    { name: 'bootloader', offset: 0, file: 'bootloader.bin' },
    { name: 'partitions', offset: 0x8000, file: 'partitions.bin' },
    { name: 'firmware', offset: 0x10000, file: 'firmware.bin' },
  ].map((segment) => ({
    ...segment,
    size: IMAGES[segment.file as keyof typeof IMAGES].length,
    sha256: bytesToHex(sha256(IMAGES[segment.file as keyof typeof IMAGES])),
  })),
  ...changes,
});

/** A zip as release_bundle.py builds it, with what the server lists for it. */
const bundle = (
  data: Record<string, unknown> = manifest(),
  files: Record<string, Uint8Array> = IMAGES,
  key = secret,
) => {
  const zip = zipSync({ 'bundle.json': new TextEncoder().encode(JSON.stringify(data)), ...files });
  return {
    zip,
    expected: { size: zip.length, sha256: bytesToHex(sha256(zip)), sig: `test:${base64(ed25519.sign(zip, key))}` },
  };
};

const problem = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(BundleError);
    return (error as BundleError).problem;
  }
  throw new Error('no BundleError');
};

describe('checkBundle', () => {
  it('returns the images at their addresses', () => {
    const { zip, expected } = bundle();
    const checked = checkBundle(zip, expected, KEYS);
    expect(checked.firmware).toBe('2.3.0');
    expect(checked.bundleId).toBe('lcd349-rx-2.3.0');
    expect(checked.segments.map((segment) => [segment.name, segment.address, segment.data.length])).toEqual([
      ['bootloader', 0, 64],
      ['partitions', 0x8000, 32],
      ['firmware', 0x10000, 256],
    ]);
  });

  it('refuses a bundle whose size or sha256 differ from the server list', () => {
    const { zip, expected } = bundle();
    expect(problem(() => checkBundle(zip, { ...expected, size: expected.size + 1 }, KEYS))).toBe('size');
    expect(problem(() => checkBundle(zip, { ...expected, sha256: '0'.repeat(64) }, KEYS))).toBe('sha256');
  });

  it('refuses a bundle not signed by a known key', () => {
    const { zip, expected } = bundle(manifest(), IMAGES, other);
    expect(problem(() => checkBundle(zip, expected, KEYS))).toBe('signature');
    const good = bundle();
    expect(
      problem(() => checkBundle(good.zip, { ...good.expected, sig: good.expected.sig.replace('test:', 'x:') }, KEYS)),
    ).toBe('signature');
  });

  it('refuses a bundle for another device or with a changed image', () => {
    const foreign = bundle(manifest({ device: 'm5stack' }));
    expect(problem(() => checkBundle(foreign.zip, foreign.expected, KEYS))).toBe('device');
    const changed = bundle(manifest(), { ...IMAGES, 'firmware.bin': image(256, 4) });
    expect(problem(() => checkBundle(changed.zip, changed.expected, KEYS))).toBe('image');
  });

  it('refuses a manifest without an application image', () => {
    const data = manifest();
    const { zip, expected } = bundle({ ...data, segments: (data.segments as { offset: number }[]).slice(0, 2) });
    expect(problem(() => checkBundle(zip, expected, KEYS))).toBe('manifest');
  });
});

describe('signatureValid', () => {
  it('needs the key id and a matching signature', () => {
    const data = new Uint8Array([1, 2, 3]);
    const sig = base64(ed25519.sign(data, secret));
    expect(signatureValid(data, `test:${sig}`, KEYS)).toBe(true);
    expect(signatureValid(new Uint8Array([1, 2, 4]), `test:${sig}`, KEYS)).toBe(false);
    expect(signatureValid(data, sig, KEYS)).toBe(false);
    expect(signatureValid(data, 'test:not-base64!', KEYS)).toBe(false);
  });
});
