import { ed25519 } from '@noble/curves/ed25519.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { unzipSync } from 'fflate';

/**
 * The firmware bundle of a display measuring module (ESP32S3_LCD349_Rx,
 * tools/release_bundle.py of its repo): a zip with bundle.json and the flash
 * images. Checked before a single byte is written: size and sha256 as the
 * server lists them, the Ed25519 signature of the release key (the same keys
 * the Flasher app trusts, keys/firmware-signing.pub.json), and every image
 * against the manifest.
 */

/** keys/firmware-signing.pub.json: key id -> raw Ed25519 public key (base64). */
export const FIRMWARE_KEYS: Record<string, string> = {
  main: 'qZlg89CISTd0k3E9u196j+qjdMeCZXpMKYUBmGtkEGc=',
  '2026-a': 'XaiDjd5/m9ZaUdIzgTeLedm1qemt93qnm86OLmpX36Y=',
  'mstack-2026': 'hgXkZ+lLYVGNCHYf1T+RgJcoVC05cObQq/G0Uzjqnt4=',
};

export const BUNDLE_DEVICE = 'esp32s3-lcd349';
export const BUNDLE_CHIP = 'esp32s3';

/** Why a bundle is refused - the dialog names it in the user's language (mf_bundle_<code>). */
export type BundleProblem = 'size' | 'sha256' | 'signature' | 'zip' | 'manifest' | 'device' | 'image';

export class BundleError extends Error {
  constructor(
    readonly problem: BundleProblem,
    detail = '',
  ) {
    super(`bundle ${problem}${detail ? `: ${detail}` : ''}`);
  }
}

export type FlashSegment = { name: string; address: number; data: Uint8Array };

export type CheckedBundle = { bundleId: string; firmware: string; segments: FlashSegment[] };

type Expected = { size: number; sha256: string; sig: string };

type ManifestSegment = { name: string; offset: number; file: string; size: number; sha256: string };

const base64Bytes = (text: string): Uint8Array => Uint8Array.from(atob(text), (char) => char.charCodeAt(0));

/** "<key id>:<base64>" checked against the keys - false for an unknown key or a bad signature. */
export const signatureValid = (
  data: Uint8Array,
  signature: string,
  keys: Record<string, string> = FIRMWARE_KEYS,
): boolean => {
  const separator = signature.indexOf(':');
  const key = keys[signature.slice(0, separator).trim()];
  if (separator < 1 || !key) {
    return false;
  }
  try {
    return ed25519.verify(base64Bytes(signature.slice(separator + 1).trim()), data, base64Bytes(key));
  } catch {
    return false;
  }
};

const isSegment = (value: unknown): value is ManifestSegment => {
  const segment = value as ManifestSegment;
  return (
    typeof segment?.name === 'string' &&
    Number.isInteger(segment.offset) &&
    segment.offset >= 0 &&
    typeof segment.file === 'string' &&
    Number.isInteger(segment.size) &&
    typeof segment.sha256 === 'string'
  );
};

/** The images to write - or a BundleError naming what is wrong. */
export const checkBundle = (
  zip: Uint8Array,
  expected: Expected,
  keys: Record<string, string> = FIRMWARE_KEYS,
): CheckedBundle => {
  if (zip.length !== expected.size) {
    throw new BundleError('size', `${zip.length} != ${expected.size}`);
  }
  if (bytesToHex(sha256(zip)) !== expected.sha256.toLowerCase()) {
    throw new BundleError('sha256');
  }
  if (!signatureValid(zip, expected.sig, keys)) {
    throw new BundleError('signature');
  }
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(zip);
  } catch (error) {
    throw new BundleError('zip', String(error));
  }
  let manifest: {
    format?: unknown;
    device?: unknown;
    chip?: unknown;
    bundle_id?: unknown;
    firmware?: unknown;
    segments?: unknown;
  };
  try {
    manifest = JSON.parse(new TextDecoder().decode(files['bundle.json']));
  } catch {
    throw new BundleError('manifest');
  }
  if (manifest.format !== 1 || !Array.isArray(manifest.segments) || !manifest.segments.every(isSegment)) {
    throw new BundleError('manifest');
  }
  if (manifest.device !== BUNDLE_DEVICE || manifest.chip !== BUNDLE_CHIP) {
    throw new BundleError('device', `${String(manifest.device)}/${String(manifest.chip)}`);
  }
  const segments = (manifest.segments as ManifestSegment[]).map((segment) => {
    const data = files[segment.file];
    if (!data || data.length !== segment.size || bytesToHex(sha256(data)) !== segment.sha256.toLowerCase()) {
      throw new BundleError('image', segment.file);
    }
    return { name: segment.name, address: segment.offset, data };
  });
  if (!segments.some((segment) => segment.address === 0x10000) || segments.length === 0) {
    throw new BundleError('manifest', 'no application image');
  }
  return { bundleId: String(manifest.bundle_id), firmware: String(manifest.firmware ?? ''), segments };
};
