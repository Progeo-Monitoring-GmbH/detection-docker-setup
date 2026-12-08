import {
  apiErrorOf,
  type Method,
  SESSION_HEADER,
  type Transport,
  VAULT_BASE,
  VaultApiError,
} from '../../src/main/vault/vaultApi';
import { ext } from './browserApi';
import { portal } from './config';

/**
 * The extension's own login at the portal and its requests to it.
 *
 * The extension does not share the portal page's login: it asks for user
 * name, password and second factor itself (POST /api/token/, as the portal's
 * login form does) and keeps the two tokens in its own storage, which no web
 * page can read. Every request goes to the one origin the build names
 * (config.ts), without cookies and without following a redirect - a request
 * of the extension never carries the browser's portal session, and its
 * tokens never travel anywhere else.
 */

export type Login = { access: string; refresh: string };

export type LoginOutcome =
  | { ok: true }
  | {
      ok: false;
      reason:
        | 'otp_required'
        | 'otp_invalid'
        | 'credentials'
        | 'throttled'
        | 'network'
        | 'error';
      /** throttled: how long to wait. */
      seconds?: number;
    };

type Answer = { status: number; data: unknown };

const LOGIN_KEY = 'vaultLogin';
/** Renewed this long before it runs out - a request under way must not meet the end. */
const RENEW_MARGIN_MS = 60_000;

/**
 * Where the login tokens are kept: storage.local, as the portal keeps its
 * own in localStorage - a browser restart does not ask for the login again
 * while the refresh token lives. The unlocked vault is never kept here
 * (store.ts): with the tokens alone nobody reads a vault.
 */
const loginArea = () => ext().storage.local;

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

/** A token's claims, unverified - the server checks tokens, the extension only reads who and until when. */
const claimsOf = (token: string): Record<string, unknown> => {
  try {
    const payload = token.split('.')[1] ?? '';
    const base64 = payload.replace(/-/g, '+').replace(/_/g, '/');
    const binary = atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4));
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    return record(JSON.parse(new TextDecoder().decode(bytes)));
  } catch {
    return {};
  }
};

/** The user a login belongs to - null if the token names none. */
export const userIdOf = (login: Login): number | null => {
  const claim = claimsOf(login.access).user_id;
  const id = typeof claim === 'string' && claim !== '' ? Number(claim) : claim;
  return typeof id === 'number' && Number.isSafeInteger(id) ? id : null;
};

/** The name the user logged in with, for the popup's header. */
export const usernameOf = (login: Login): string => {
  const name = claimsOf(login.access).username;
  return typeof name === 'string' ? name : '';
};

const endsSoon = (access: string): boolean => {
  const exp = claimsOf(access).exp;
  return typeof exp === 'number' && exp * 1000 - Date.now() < RENEW_MARGIN_MS;
};

export const readLogin = async (): Promise<Login | null> => {
  const stored = record((await loginArea().get(LOGIN_KEY))[LOGIN_KEY]);
  return typeof stored.access === 'string' && typeof stored.refresh === 'string'
    ? { access: stored.access, refresh: stored.refresh }
    : null;
};

const writeLogin = (login: Login) => loginArea().set({ [LOGIN_KEY]: login });

const clearLogin = () => loginArea().remove(LOGIN_KEY);

const send = async (
  method: Method,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<Answer> => {
  const response = await fetch(`${portal()}${path}`, {
    method: method.toUpperCase(),
    headers: {
      Accept: 'application/json',
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    // No cookie of the portal is sent or kept: the login is the header alone.
    credentials: 'omit',
    cache: 'no-store',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
  });
  let data: unknown = null;
  try {
    data = await response.json();
  } catch {
    // No body (204) or no JSON: the status says enough.
  }
  return { status: response.status, data };
};

/** Log in as the portal's form does: the second factor's code in the same request. */
export const login = async (
  username: string,
  password: string,
  otp = '',
): Promise<LoginOutcome> => {
  let answer: Answer;
  try {
    answer = await send('post', '/api/token/', {
      username,
      password,
      ...(otp.trim() ? { otp: otp.trim() } : {}),
    });
  } catch {
    return { ok: false, reason: 'network' };
  }
  const data = record(answer.data);
  if (
    answer.status === 200 &&
    typeof data.access === 'string' &&
    typeof data.refresh === 'string'
  ) {
    const tokens = { access: data.access, refresh: data.refresh };
    if (userIdOf(tokens) === null) {
      return { ok: false, reason: 'error' };
    }
    await writeLogin(tokens);
    return { ok: true };
  }
  if (data.otp_required) {
    // The password was right; the code is missing or wrong.
    return {
      ok: false,
      reason: data.reason === 'otp_invalid' ? 'otp_invalid' : 'otp_required',
    };
  }
  if (answer.status === 429) {
    return {
      ok: false,
      reason: 'throttled',
      seconds: Number(data.retry_after) || 0,
    };
  }
  return {
    ok: false,
    reason:
      answer.status === 401 || answer.status === 400 ? 'credentials' : 'error',
  };
};

let renewing: Promise<Login | null> | null = null;

/**
 * New tokens for a login that ran out - null if the portal refuses (then the
 * login is gone). The portal hands out a new refresh token each time and
 * blocks the old one, so both are stored; popup and background may ask at
 * the same moment, the one that comes second takes what the first stored.
 */
const renew = (stale: Login): Promise<Login | null> => {
  renewing ??= (async () => {
    try {
      const answer = await send('post', '/api/token/refresh/', {
        refresh: stale.refresh,
      });
      const data = record(answer.data);
      if (answer.status === 200 && typeof data.access === 'string') {
        const next = {
          access: data.access,
          refresh:
            typeof data.refresh === 'string' ? data.refresh : stale.refresh,
        };
        await writeLogin(next);
        return next;
      }
      const latest = await readLogin();
      if (latest && latest.refresh !== stale.refresh) {
        return latest;
      }
      await clearLogin();
      return null;
    } finally {
      renewing = null;
    }
  })();
  return renewing;
};

const loggedOut = () =>
  new VaultApiError(401, 'not_authenticated', 'Please log in.');

const authorized = async (
  method: Method,
  path: string,
  body: unknown,
  headers: Record<string, string>,
): Promise<Answer> => {
  let current = await readLogin();
  if (current && endsSoon(current.access)) {
    current = await renew(current);
  }
  if (!current) {
    throw loggedOut();
  }
  const withLogin = (tokens: Login) =>
    send(method, path, body, {
      ...headers,
      Authorization: `Bearer ${tokens.access}`,
    });
  let answer = await withLogin(current);
  if (answer.status === 401) {
    const renewed = await renew(current);
    if (!renewed) {
      throw loggedOut();
    }
    answer = await withLogin(renewed);
    if (answer.status === 401) {
      // Refused with tokens just handed out: this user may not log in any more.
      await clearLogin();
      throw loggedOut();
    }
  }
  return answer;
};

/** The vault client's requests (vaultApi.Transport) with the extension's login. */
export const transport: Transport = async (method, path, body, session) => {
  let answer: Answer;
  try {
    answer = await authorized(
      method,
      `${VAULT_BASE}${path}`,
      method === 'get' ? undefined : (body ?? {}),
      session ? { [SESSION_HEADER]: session } : {},
    );
  } catch (error) {
    // A request that never arrived (TypeError of fetch) becomes "network".
    throw apiErrorOf(error);
  }
  if (answer.status >= 200 && answer.status < 300) {
    return answer.data;
  }
  throw apiErrorOf({ response: answer });
};

/** Forget the login here and have the portal block its refresh token. */
export const logout = async () => {
  const current = await readLogin();
  await clearLogin();
  if (current) {
    await send('post', '/api/token/logout/', {
      refresh: current.refresh,
    }).catch(() => undefined);
  }
};
