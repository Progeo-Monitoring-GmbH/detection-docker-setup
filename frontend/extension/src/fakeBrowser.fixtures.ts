import { vi } from 'vitest';

/**
 * A stand-in for the browser's extension API in the specs: the two storage
 * areas and the alarms, in memory - and a login token as the portal signs
 * them (not signed here: the extension only reads who and until when).
 */

const area = () => {
  const values = new Map<string, unknown>();
  return {
    values,
    get: async (key: string) =>
      values.has(key) ? { [key]: structuredClone(values.get(key)) } : {},
    set: async (items: Record<string, unknown>) => {
      for (const [key, value] of Object.entries(items)) {
        values.set(key, structuredClone(value));
      }
    },
    remove: async (key: string) => {
      values.delete(key);
    },
  };
};

export const fakeBrowser = () => {
  const alarms = new Map<string, number>();
  const browser = {
    storage: { local: area(), session: area() },
    alarms: {
      at: alarms,
      create: (name: string, info: { when: number }) => {
        alarms.set(name, info.when);
      },
      clear: async (name: string) => alarms.delete(name),
    },
  };
  vi.stubGlobal('chrome', browser);
  return browser;
};

const b64url = (value: unknown) =>
  btoa(JSON.stringify(value))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

/** An access token for `userId`, valid for `seconds` from now. */
export const fakeToken = (userId: number, username: string, seconds = 3600) =>
  [
    b64url({ alg: 'HS256', typ: 'JWT' }),
    b64url({
      token_type: 'access',
      user_id: userId,
      username,
      exp: Math.floor(Date.now() / 1000) + seconds,
    }),
    'signature',
  ].join('.');
