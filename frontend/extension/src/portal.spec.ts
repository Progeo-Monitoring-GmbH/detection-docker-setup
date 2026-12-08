import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VaultApiError } from '../../src/main/vault/vaultApi';
import { fakeBrowser, fakeToken } from './fakeBrowser.fixtures';
import { login, logout, readLogin, transport, userIdOf } from './portal';

/**
 * The extension's login at the portal and its requests: only to the portal
 * of the build, without cookies, with tokens that are renewed - and gone
 * when the portal no longer takes them.
 */

const PORTAL = 'https://portal.progeo.com';

type Sent = { url: string; init: RequestInit; body: any };

let browser: ReturnType<typeof fakeBrowser>;
let sent: Sent[];
/** The answers of the portal, in the order asked for. */
let answers: { status: number; data?: unknown }[];

const failure = async (run: Promise<unknown>): Promise<string> => {
  try {
    await run;
  } catch (error) {
    if (error instanceof VaultApiError) {
      return error.code;
    }
    throw error;
  }
  return 'accepted';
};

const loggedIn = async (
  access = fakeToken(7, 'anna'),
  refresh = 'refresh-1',
) => {
  await browser.storage.local.set({ vaultLogin: { access, refresh } });
};

beforeEach(() => {
  browser = fakeBrowser();
  vi.stubGlobal('__VAULT_PORTAL__', PORTAL);
  sent = [];
  answers = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      sent.push({
        url,
        init,
        body: init.body ? JSON.parse(String(init.body)) : undefined,
      });
      const answer = answers.shift();
      if (!answer) {
        throw new TypeError('Failed to fetch');
      }
      return new Response(
        answer.data === undefined ? null : JSON.stringify(answer.data),
        { status: answer.status },
      );
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('logging in', () => {
  it('sends name, password and code to the portal and keeps the tokens', async () => {
    const access = fakeToken(7, 'anna');
    answers.push({ status: 200, data: { access, refresh: 'refresh-1' } });

    expect(await login('anna', 'Login-Passwort-1', ' 123456 ')).toEqual({
      ok: true,
    });
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe(`${PORTAL}/api/token/`);
    expect(sent[0].body).toEqual({
      username: 'anna',
      password: 'Login-Passwort-1',
      otp: '123456',
    });
    const stored = await readLogin();
    expect(stored).toEqual({ access, refresh: 'refresh-1' });
    expect(userIdOf(stored!)).toBe(7);
  });

  it('never sends or keeps a cookie and follows no redirect', async () => {
    answers.push({ status: 401, data: { detail: 'No active account' } });
    await login('anna', 'falsch');
    expect(sent[0].init).toMatchObject({
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
    });
  });

  it('says what the form is to ask for', async () => {
    answers.push(
      { status: 401, data: { otp_required: 'True', reason: 'otp_required' } },
      { status: 401, data: { otp_required: 'True', reason: 'otp_invalid' } },
      { status: 401, data: { detail: 'No active account' } },
      { status: 429, data: { code: 'login_throttled', retry_after: 120 } },
      { status: 500 },
    );
    expect(await login('anna', 'x')).toEqual({
      ok: false,
      reason: 'otp_required',
    });
    expect(await login('anna', 'x', '000000')).toEqual({
      ok: false,
      reason: 'otp_invalid',
    });
    expect(await login('anna', 'x')).toEqual({
      ok: false,
      reason: 'credentials',
    });
    expect(await login('anna', 'x')).toEqual({
      ok: false,
      reason: 'throttled',
      seconds: 120,
    });
    expect(await login('anna', 'x')).toEqual({ ok: false, reason: 'error' });
    expect(await login('anna', 'x')).toEqual({ ok: false, reason: 'network' });
    expect(await readLogin()).toBeNull();
  });

  it('keeps no tokens that name no user', async () => {
    answers.push({ status: 200, data: { access: 'kein.jwt', refresh: 'r' } });
    expect(await login('anna', 'x')).toEqual({ ok: false, reason: 'error' });
    expect(await readLogin()).toBeNull();
  });
});

describe('requests of the vault client', () => {
  it('carry the login and the unlocked session, to the portal’s vault only', async () => {
    const access = fakeToken(7, 'anna');
    await loggedIn(access);
    answers.push({ status: 200, data: { items: [] } });

    expect(
      await transport('post', 'lookup/', { tags: ['t'] }, 'session-1'),
    ).toEqual({ items: [] });
    expect(sent[0].url).toBe(`${PORTAL}/v1/vault/lookup/`);
    expect(sent[0].init.method).toBe('POST');
    expect(sent[0].init.headers).toMatchObject({
      Authorization: `Bearer ${access}`,
      'X-Vault-Session': 'session-1',
    });
    expect(sent[0].body).toEqual({ tags: ['t'] });
  });

  it('turn a refusal into its code', async () => {
    await loggedIn();
    answers.push(
      {
        status: 403,
        data: { success: false, code: 'vault_locked', reason: 'locked' },
      },
      {
        status: 429,
        data: { code: 'unlock_throttled', reason: 'wait', retry_after: 8 },
      },
    );
    expect(await failure(transport('get', 'vaults/', undefined, 's'))).toBe(
      'vault_locked',
    );
    expect(await failure(transport('post', 'keys/unlock/', {}))).toBe(
      'unlock_throttled',
    );
    // The portal does not answer.
    expect(await failure(transport('get', 'status/'))).toBe('network');
  });

  it('are not sent without a login', async () => {
    expect(await failure(transport('get', 'status/'))).toBe(
      'not_authenticated',
    );
    expect(sent).toHaveLength(0);
  });

  it('renew a login about to run out first, and keep the new refresh token', async () => {
    await loggedIn(fakeToken(7, 'anna', 20), 'refresh-1');
    const renewed = fakeToken(7, 'anna');
    answers.push(
      { status: 200, data: { access: renewed, refresh: 'refresh-2' } },
      { status: 200, data: { enrolled: true } },
    );

    await transport('get', 'status/');
    expect(sent.map((request) => request.url)).toEqual([
      `${PORTAL}/api/token/refresh/`,
      `${PORTAL}/v1/vault/status/`,
    ]);
    expect(sent[0].body).toEqual({ refresh: 'refresh-1' });
    expect(sent[1].init.headers).toMatchObject({
      Authorization: `Bearer ${renewed}`,
    });
    expect(await readLogin()).toEqual({
      access: renewed,
      refresh: 'refresh-2',
    });
  });

  it('renew once when the portal no longer takes the token', async () => {
    await loggedIn();
    const renewed = fakeToken(7, 'anna');
    answers.push(
      { status: 401, data: { code: 'token_not_valid' } },
      { status: 200, data: { access: renewed, refresh: 'refresh-2' } },
      { status: 200, data: { vaults: [] } },
    );
    expect(await transport('get', 'vaults/', undefined, 's')).toEqual({
      vaults: [],
    });
    expect(sent).toHaveLength(3);
  });

  it('forget a login the portal refuses to renew', async () => {
    await loggedIn();
    answers.push(
      { status: 401, data: { code: 'token_not_valid' } },
      { status: 401, data: { code: 'token_not_valid' } },
    );
    expect(await failure(transport('get', 'vaults/', undefined, 's'))).toBe(
      'not_authenticated',
    );
    expect(await readLogin()).toBeNull();
  });

  it('take the tokens another part of the extension renewed a moment ago', async () => {
    await loggedIn(fakeToken(7, 'anna', 20), 'refresh-1');
    const theirs = fakeToken(7, 'anna');
    vi.mocked(fetch).mockImplementationOnce(async () => {
      // The background script was faster: refresh-1 is blocked by now.
      await loggedIn(theirs, 'refresh-2');
      return new Response(JSON.stringify({ code: 'token_not_valid' }), {
        status: 401,
      });
    });
    answers.push({ status: 200, data: { enrolled: true } });

    await transport('get', 'status/');
    expect(sent).toHaveLength(1);
    expect(sent[0].init.headers).toMatchObject({
      Authorization: `Bearer ${theirs}`,
    });
    expect(await readLogin()).toEqual({ access: theirs, refresh: 'refresh-2' });
  });
});

describe('logging out', () => {
  it('forgets the tokens and has the portal block the refresh token', async () => {
    await loggedIn(fakeToken(7, 'anna'), 'refresh-1');
    answers.push({ status: 200, data: {} });
    await logout();
    expect(await readLogin()).toBeNull();
    expect(sent[0].url).toBe(`${PORTAL}/api/token/logout/`);
    expect(sent[0].body).toEqual({ refresh: 'refresh-1' });
  });

  it('forgets them even if the portal does not answer', async () => {
    await loggedIn();
    await logout();
    expect(await readLogin()).toBeNull();
  });
});
