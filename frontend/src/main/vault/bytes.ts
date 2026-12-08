/**
 * Bytes and their one spelling on the wire of the password manager
 * (progeo/vault/protocol.py): base64url without padding, canonical only.
 */

export type Bytes = Uint8Array;

const B64 = /^[A-Za-z0-9_-]+$/;
const encoder = new TextEncoder();
// fatal: bytes that are no UTF-8 are an error, not a replacement character.
const decoder = new TextDecoder('utf-8', { fatal: true });

export const utf8 = (text: string): Bytes => encoder.encode(text);

export const fromUtf8 = (data: Bytes): string => decoder.decode(data);

export const b64u = (data: Bytes): string => {
  let binary = '';
  for (const byte of data) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
};

/** The bytes of a canonical base64url text without padding - an Error otherwise. */
export const b64uBytes = (text: unknown): Bytes => {
  if (typeof text !== 'string' || !B64.test(text)) {
    throw new Error('not base64url');
  }
  let binary: string;
  try {
    binary = atob(
      text.replace(/-/g, '+').replace(/_/g, '/') +
        '='.repeat((4 - (text.length % 4)) % 4),
    );
  } catch {
    throw new Error('not base64url');
  }
  const data = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    data[index] = binary.charCodeAt(index);
  }
  if (b64u(data) !== text) {
    // One value, one spelling - as the server's check.
    throw new Error('not canonical');
  }
  return data;
};

export const concat = (...parts: Bytes[]): Bytes => {
  const joined = new Uint8Array(
    parts.reduce((length, part) => length + part.length, 0),
  );
  let offset = 0;
  for (const part of parts) {
    joined.set(part, offset);
    offset += part.length;
  }
  return joined;
};

export const hex = (data: Bytes): string =>
  Array.from(data, (byte) => byte.toString(16).padStart(2, '0')).join('');

/** Random bytes of the browser's CSPRNG. */
export const randomBytes = (length: number): Bytes =>
  crypto.getRandomValues(new Uint8Array(length));

/** A random UUID (version 4, lower case) - ids are chosen by the client. */
export const randomUuid = (): string => {
  const bytes = randomBytes(16);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const text = hex(bytes);
  return `${text.slice(0, 8)}-${text.slice(8, 12)}-${text.slice(12, 16)}-${text.slice(16, 20)}-${text.slice(20)}`;
};

/** Overwrite key material that is no longer needed. */
export const wipe = (...arrays: (Bytes | null | undefined)[]) => {
  for (const array of arrays) {
    array?.fill(0);
  }
};
