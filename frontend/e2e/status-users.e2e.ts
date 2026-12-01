import fs from 'node:fs';
import type { APIRequestContext, Browser, Page, Request } from '@playwright/test';
import { expect, test, toasts, unfoldAll } from './fixtures';
import { apiUrl, AUTH_DIR, LOGGED_OUT, logIn, STAFF_STATE, tokenOf } from './roles';

/**
 * Quick look at the status page as real, normal users (staging, with the
 * imported live data): a superuser "logs in as" each picked user
 * (StaffUserImpersonateView - no password, no 2FA, last_login untouched),
 * opens /location/<id>/status for some of the user's locations and attaches
 * a pc and a phone screenshot to the report. Checks along the way:
 *
 *   - the page renders (page-location-status) and finishes loading,
 *   - no script error, no error toast, no 5xx and no 401/403 from the API,
 *   - it is the user's session (impersonation banner), and the staff-only
 *     escalation banner is not shown.
 *
 * Read only: writes (POST/PUT/PATCH/DELETE to the API) are blocked and listed.
 * Who: E2E_STATUS_USERS (ids, user names or emails, comma-separated), else
 * the active non-staff users who logged in most recently (no demo people).
 * The test titles carry slot numbers, the annotations user and location ids -
 * no names. The report holds real customer data: keep it local (e2e/README.md).
 *
 *   E2E_SUPERUSER_USERNAME / E2E_SUPERUSER_PASSWORD  the superuser (else E2E_USERNAME, if it is one)
 *   E2E_STATUS_USERS            who, instead of the automatic pick
 *   E2E_STATUS_USER_COUNT       how many users (default 5)
 *   E2E_STATUS_LOCATIONS        locations per user (default 2)
 *
 *   npm run e2e:status
 */

const USER_COUNT = Number(process.env.E2E_STATUS_USER_COUNT || 5);
const LOCATIONS_PER_USER = Number(process.env.E2E_STATUS_LOCATIONS || 2);
const EXPLICIT = (process.env.E2E_STATUS_USERS || '')
  .split(',')
  .map((entry) => entry.trim().toLowerCase())
  .filter(Boolean);
const SLOTS = EXPLICIT.length || USER_COUNT;
const SUPERUSER_STATE = `${AUTH_DIR}/superuser.json`;
const PC = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
// Demo people (demo.erika..., demo-kundenadmin, the public "demo") are no real users.
const DEMO_USER = /^demo([.\-_]|$)/i;

type ListedUser = {
  id: number;
  username: string;
  email: string;
  is_staff: boolean;
  is_superuser: boolean;
  is_active: boolean;
  last_login: string | null;
};
type MinLocation = { id: number; project_id: number; merged?: boolean };
type Picked = { user: ListedUser; locations: MinLocation[] };

/** A JWT's claims (no check of the signature - only to read is_superuser). */
const claimsOf = (token: string | null): Record<string, unknown> => {
  try {
    const payload = (token || '').split('.')[1] || '';
    return JSON.parse(Buffer.from(payload.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf-8'));
  } catch {
    return {};
  }
};

const call = (request: APIRequestContext, baseURL: string | undefined, method: 'GET' | 'POST', path: string, token: string) =>
  request.fetch(apiUrl(baseURL, path), {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    failOnStatusCode: false,
    maxRedirects: 0,
  });

/**
 * The superuser's stored session: a login with E2E_SUPERUSER_*, else the
 * staff session when E2E_USERNAME is a superuser. null: none - the set skips.
 */
const superuserState = async (browser: Browser): Promise<string | null> => {
  const username = process.env.E2E_SUPERUSER_USERNAME;
  const password = process.env.E2E_SUPERUSER_PASSWORD;
  if (username && password) {
    const context = await browser.newContext({ storageState: LOGGED_OUT });
    const page = await context.newPage();
    await logIn(page, username, password);
    await context.storageState({ path: SUPERUSER_STATE });
    await context.close();
    return SUPERUSER_STATE;
  }
  return claimsOf(tokenOf(STAFF_STATE)).is_superuser === true ? STAFF_STATE : null;
};

/** An access token of `user` ("log in as"); throws with the server's reason. */
const impersonate = async (request: APIRequestContext, baseURL: string | undefined, token: string, userId: number) => {
  const response = await call(request, baseURL, 'POST', `/api/auth-support/staff/users/${userId}/impersonate/`, token);
  const body = await response.json().catch(() => ({}));
  if (!response.ok() || !body.access) {
    throw new Error(`log in as user ${userId}: ${response.status()} ${body.reason || ''}`.trim());
  }
  return body.access as string;
};

/** The locations the user's status pages are opened for (merged parts left out). */
const locationsOf = async (request: APIRequestContext, baseURL: string | undefined, access: string) => {
  const response = await call(request, baseURL, 'GET', '/v1/location/min/', access);
  if (!response.ok()) {
    return [];
  }
  const rows = ((await response.json()) as MinLocation[]).filter((row) => !row.merged);
  return rows.slice(0, LOCATIONS_PER_USER);
};

/**
 * The users of the run, in a fixed order (last login, newest first; ties by
 * id - impersonating leaves last_login alone, so a rerun picks the same).
 * Users without a location they can open are passed over.
 */
const pickUsers = async (request: APIRequestContext, baseURL: string | undefined, token: string): Promise<Picked[]> => {
  const response = await call(request, baseURL, 'GET', '/api/auth-support/staff/users/', token);
  expect(response.ok(), `the user list (${response.status()})`).toBe(true);
  const users = ((await response.json()).users || []) as ListedUser[];
  const candidates = EXPLICIT.length
    ? EXPLICIT.map((wanted) =>
        users.find((user) => [String(user.id), user.username.toLowerCase(), (user.email || '').toLowerCase()].includes(wanted)),
      ).filter((user): user is ListedUser => Boolean(user))
    : users
        .filter((user) => user.is_active && !user.is_staff && !user.is_superuser && !DEMO_USER.test(user.username))
        .sort((a, b) => (b.last_login || '').localeCompare(a.last_login || '') || a.id - b.id);
  if (EXPLICIT.length && candidates.length < EXPLICIT.length) {
    console.warn(`E2E_STATUS_USERS: ${EXPLICIT.length - candidates.length} of them not found in the user list`);
  }
  const picked: Picked[] = [];
  for (const user of candidates) {
    if (picked.length >= SLOTS) {
      break;
    }
    const locations = await impersonate(request, baseURL, token, user.id)
      .then((access) => locationsOf(request, baseURL, access))
      .catch(() => []);
    if (locations.length || EXPLICIT.length) {
      picked.push({ user, locations });
    }
  }
  return picked;
};

/** The superuser's session with the user's access token instead (as "log in as" does). */
const impersonatedState = (baseState: string, access: string, baseURL: string | undefined) => {
  const state = JSON.parse(fs.readFileSync(baseState, 'utf-8'));
  const origin = new URL(baseURL || 'http://localhost:3000').origin;
  const origins = (state.origins || []).length ? state.origins : [{ origin, localStorage: [] }];
  return {
    cookies: state.cookies || [],
    origins: origins.map((entry: { origin: string; localStorage: Array<{ name: string; value: string }> }) => ({
      ...entry,
      localStorage: [
        ...(entry.localStorage || []).filter(
          (item) => !['authToken', 'refreshToken', 'impersonatorTokens'].includes(item.name),
        ),
        { name: 'authToken', value: access },
        // No refresh token - the access token is all a "log in as" gets.
        { name: 'refreshToken', value: '' },
      ],
    })),
  };
};

const isApi = (url: string) => /\/(v1|api)\//.test(url);

/** Records what the page does wrong; writes to the API are blocked (staging holds real data). */
const watch = async (page: Page) => {
  const found = { pageErrors: [] as string[], failed: [] as string[], refused: [] as string[], other: [] as string[], writes: [] as string[] };
  page.on('pageerror', (error) => found.pageErrors.push(error.message));
  page.on('response', (response) => {
    const url = response.url();
    if (!isApi(url) || response.status() < 400) {
      return;
    }
    const entry = `${response.status()} ${response.request().method()} ${new URL(url).pathname}`;
    if (response.status() >= 500) {
      found.failed.push(entry);
    } else if (response.status() === 401 || response.status() === 403) {
      found.refused.push(entry);
    } else if (response.status() !== 418) {
      found.other.push(entry);
    }
  });
  await page.route('**/*', async (route) => {
    const request: Request = route.request();
    if (request.method() !== 'GET' && request.method() !== 'HEAD' && request.method() !== 'OPTIONS' && isApi(request.url())) {
      found.writes.push(`${request.method()} ${new URL(request.url()).pathname}`);
      await route.fulfill({ status: 418, contentType: 'application/json', body: JSON.stringify({ detail: 'blocked by the e2e status check' }) });
      return;
    }
    await route.fallback();
  });
  return found;
};

/** Waits until the status page has loaded its data, with every panel unfolded. */
const settle = async (page: Page) => {
  await expect(page.getByTestId('page-location-status')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('status-loading')).toHaveCount(0, { timeout: 30_000 });
  await unfoldAll(page);
};

test.describe('status as a normal user', () => {
  // One worker, in order: the pick is made once (beforeAll) and every slot reads it.
  test.describe.configure({ mode: 'default' });

  let baseState: string | null = null;
  let token: string | null = null;
  let picked: Picked[] = [];

  test.beforeAll(async ({ browser, playwright, baseURL }) => {
    test.setTimeout(120_000);
    baseState = await superuserState(browser);
    token = baseState ? tokenOf(baseState) : null;
    if (token) {
      const request = await playwright.request.newContext();
      try {
        picked = await pickUsers(request, baseURL, token);
      } finally {
        await request.dispose();
      }
    }
  });

  for (let slot = 0; slot < SLOTS; slot += 1) {
    test(`user #${slot + 1}`, async ({ browser, request, baseURL }, testInfo) => {
      test.skip(!token || !baseState, 'needs a superuser: E2E_SUPERUSER_USERNAME / E2E_SUPERUSER_PASSWORD (e2e/README.md)');
      const entry = picked[slot];
      if (!entry || !entry.locations.length) {
        test.skip(true, entry ? `user ${entry.user.id} has no location to open` : `only ${picked.length} matching user(s) with a location`);
        return;
      }
      test.setTimeout(30_000 + entry.locations.length * 90_000);

      const { user, locations } = entry;
      testInfo.annotations.push({
        type: 'user',
        description: `id ${user.id}${user.is_staff ? ' (staff!)' : ''}, locations ${locations.map((location) => location.id).join(', ')}`,
      });
      const access = await impersonate(request, baseURL, token as string, user.id);
      const context = await browser.newContext({
        storageState: impersonatedState(baseState as string, access, baseURL),
        viewport: PC,
      });
      const page = await context.newPage();
      const found = await watch(page);
      try {
        for (const location of locations) {
          await test.step(`location ${location.id}`, async () => {
            await page.setViewportSize(PC);
            await page.goto(`/location/${location.id}/status`);
            const banner = page.getByTestId('cookie-banner');
            if (await banner.isVisible().catch(() => false)) {
              await page.getByTestId('cookie-banner-reject').click();
            }
            await settle(page);
            await expect.soft(page.getByTestId('impersonation-banner'), 'the session is the user\'s').toBeVisible();
            if (!user.is_staff) {
              await expect.soft(page.getByTestId('escalation-banner'), 'staff only').toHaveCount(0);
            }
            await expect.soft(toasts(page, 'error'), 'no error toast').toHaveCount(0);
            await testInfo.attach(`user-${user.id}-location-${location.id}-pc.png`, {
              body: await page.screenshot({ fullPage: true }),
              contentType: 'image/png',
            });

            await page.setViewportSize(PHONE);
            // The phone layout (useMobileColumns, FullscreenFrame) follows the resize.
            await page.waitForTimeout(500);
            await testInfo.attach(`user-${user.id}-location-${location.id}-phone.png`, {
              body: await page.screenshot({ fullPage: true }),
              contentType: 'image/png',
            });
          });
        }
      } finally {
        await context.close();
      }

      for (const [type, list] of [['refused', found.refused], ['other 4xx', found.other], ['blocked writes', found.writes]] as const) {
        if (list.length) {
          testInfo.annotations.push({ type, description: Array.from(new Set(list)).join('; ') });
        }
      }
      expect.soft(found.pageErrors, 'script errors').toEqual([]);
      expect.soft(found.failed, 'server errors (5xx)').toEqual([]);
      expect.soft(found.refused, 'requests the user may not make (401/403)').toEqual([]);
    });
  }
});
