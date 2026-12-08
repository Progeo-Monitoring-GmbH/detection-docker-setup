import { hmac } from '@noble/hashes/hmac.js';
import { sha1 } from '@noble/hashes/legacy.js';
import { sha256, sha512 } from '@noble/hashes/sha2.js';
import type { Bytes } from './bytes';

/**
 * The one-time codes of an item's second factor (TOTP, RFC 6238) - computed
 * here from the secret stored in the item, so the secret itself need not be
 * shown. Takes the plain base32 secret or an otpauth:// address as the QR
 * codes carry it.
 */

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const HASHES = { SHA1: sha1, SHA256: sha256, SHA512: sha512 } as const;

type Totp = {
  secret: Bytes;
  digits: number;
  period: number;
  hash: keyof typeof HASHES;
};

const base32 = (text: string): Bytes | null => {
  const clean = text.replace(/[\s-]/g, '').replace(/=+$/, '').toUpperCase();
  if (!clean || /[^A-Z2-7]/.test(clean)) {
    return null;
  }
  const bytes: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const char of clean) {
    buffer = (buffer << 5) | BASE32.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 0xff);
    }
  }
  return bytes.length ? Uint8Array.from(bytes) : null;
};

const whole = (value: string | null, fallback: number, allowed: number[]) => {
  const number = value === null ? fallback : Number(value);
  return allowed.includes(number) ? number : null;
};

/** What a stored value says - null if it is no TOTP secret. */
export const parseTotp = (value: string): Totp | null => {
  const text = (value ?? '').trim();
  if (!/^otpauth:\/\//i.test(text)) {
    const secret = base32(text);
    return secret && { secret, digits: 6, period: 30, hash: 'SHA1' };
  }
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  // Chrome reads the kind as the host, others as the path's start.
  if (!/^otpauth:\/\/totp\//i.test(text)) {
    return null;
  }
  const params = url.searchParams;
  const secret = base32(params.get('secret') ?? '');
  const digits = whole(params.get('digits'), 6, [6, 7, 8]);
  const period = whole(params.get('period'), 30, [15, 30, 60]);
  const hash = (params.get('algorithm') ?? 'SHA1').toUpperCase();
  if (!secret || digits === null || period === null || !(hash in HASHES)) {
    return null;
  }
  return { secret, digits, period, hash: hash as Totp['hash'] };
};

/** The code valid at `now` and the seconds it still is - null without a usable secret. */
export const totpCode = (
  value: string,
  now: number = Date.now(),
): { code: string; remaining: number } | null => {
  const totp = parseTotp(value);
  if (!totp) {
    return null;
  }
  const seconds = Math.floor(now / 1000);
  let counter = Math.floor(seconds / totp.period);
  const message = new Uint8Array(8);
  for (let index = 7; index >= 0; index -= 1) {
    message[index] = counter % 256;
    counter = Math.floor(counter / 256);
  }
  const mac = hmac(HASHES[totp.hash], totp.secret, message);
  const offset = mac[mac.length - 1] & 0x0f;
  const binary =
    (mac[offset] & 0x7f) * 2 ** 24 +
    mac[offset + 1] * 2 ** 16 +
    mac[offset + 2] * 2 ** 8 +
    mac[offset + 3];
  return {
    code: String(binary % 10 ** totp.digits).padStart(totp.digits, '0'),
    remaining: totp.period - (seconds % totp.period),
  };
};
