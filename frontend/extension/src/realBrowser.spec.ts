import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  type BrowserContext,
  chromium,
  type Page,
  type Worker,
} from '@playwright/test';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { memoryPins } from '../../src/main/vault/pins';
import { type Method, VaultApiError } from '../../src/main/vault/vaultApi';
import { VaultClient } from '../../src/main/vault/vaultClient';
import { KDF_FLOOR } from '../../src/main/vault/vaultCrypto';
import { FakeVaultServer } from '../../src/main/vault/vaultServer.fixtures';
import { fakeToken } from './fakeBrowser.fixtures';

/**
 * The extension as built (extension/dist/chromium), loaded into a real
 * Chromium: its manifest, its content security policy, its storage and the
 * script it puts into a page - what the other specs can only stand in for.
 * The portal is the stand-in server of the vault's specs, answered from
 * here for the portal address the build names.
 *
 * Only on request, and only with a build:
 *
 *   npm run build:extension
 *   VAULT_EXTENSION_E2E=1 npx vitest run extension/src/realBrowser.spec.ts
 *
 * One thing differs from a user's click on the toolbar button, which a test
 * cannot make: the popup is opened as a tab beside the page, and that
 * grants no activeTab. The page to fill is therefore one of the portal's
 * own address, which the extension may reach anyway.
 */

const DIST = path.resolve(import.meta.dirname, '../dist/chromium');
const MANIFEST = path.join(DIST, 'manifest.json');
const RUN = process.env.VAULT_EXTENSION_E2E === '1' && existsSync(MANIFEST);

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const MASTER = 'Tresor-Hauptpasswort-Äpfel-4711';
const USER = 'technik@progeo.com';
const PASSWORD = 'Portal-Passwort-geheim-0815';
const LOGIN_PAGE = `<!doctype html>
<title>Kundenportal</title>
<form>
  <input type="text" name="user" />
  <input type="password" name="pass" />
  <button type="submit">Login</button>
</form>`;

describe.skipIf(!RUN)('the built extension in Chromium', () => {
  let portal: string;
  let profile: string;
  let context: BrowserContext;
  let worker: Worker;
  let site: Page;
  let server: FakeVaultServer;
  const logins: unknown[] = [];
  const problems: string[] = [];

  const openPopup = async (): Promise<Page> => {
    const popup = await context.newPage();
    popup.on('console', (message) => {
      if (message.type() === 'error') {
        problems.push(message.text());
      }
    });
    popup.on('pageerror', (error) => problems.push(error.message));
    await popup.goto(
      `chrome-extension://${new URL(worker.url()).host}/popup.html`,
    );
    // The page stays the window's active tab, as under a real popup.
    await site.bringToFront();
    return popup;
  };

  beforeAll(async () => {
    const manifest = JSON.parse(readFileSync(MANIFEST, 'utf8'));
    portal = String(manifest.host_permissions[0]).replace(/\/\*$/, '');

    server = new FakeVaultServer();
    server.addUser(1, 'anna');
    const inPortal = new VaultClient(
      server.transportFor(1),
      1,
      memoryPins(),
      KDF_FLOOR,
    );
    await inPortal.enroll(MASTER);
    const personal = (await inPortal.vaults())[0].id;
    await inPortal.createItem(
      personal,
      { name: 'Kundenportal', username: USER, urls: [`${portal}/e2e/login`] },
      { password: PASSWORD },
    );
    const send = server.transportFor(1);

    profile = mkdtempSync(path.join(tmpdir(), 'vault-extension-'));
    context = await chromium.launchPersistentContext(profile, {
      channel: 'chromium',
      headless: true,
      args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`],
    });
    await context.route(`${portal}/**`, async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      const json = (status: number, data: unknown) =>
        route.fulfill({
          status,
          contentType: 'application/json',
          body: JSON.stringify(data),
        });
      if (url.pathname === '/e2e/login') {
        return route.fulfill({
          status: 200,
          contentType: 'text/html',
          body: LOGIN_PAGE,
        });
      }
      if (url.pathname === '/api/token/') {
        logins.push(request.postDataJSON());
        return json(200, {
          access: fakeToken(1, 'anna'),
          refresh: 'refresh-1',
        });
      }
      if (url.pathname.startsWith('/v1/vault/')) {
        try {
          return await json(
            200,
            await send(
              request.method().toLowerCase() as Method,
              url.pathname.slice('/v1/vault/'.length) + url.search,
              request.postDataJSON() ?? undefined,
              request.headers()['x-vault-session'] ?? null,
            ),
          );
        } catch (error) {
          if (error instanceof VaultApiError) {
            return json(error.status, {
              success: false,
              code: error.code,
              reason: error.message,
              ...error.data,
            });
          }
          throw error;
        }
      }
      return route.fulfill({ status: 404 });
    });

    worker =
      context.serviceWorkers()[0] ??
      (await context.waitForEvent('serviceworker'));
    site = await context.newPage();
    await site.goto(`${portal}/e2e/login`);
  });

  afterAll(async () => {
    await context?.close();
    if (profile) {
      rmSync(profile, { recursive: true, force: true });
    }
  });

  it('logs in, unlocks and fills the login of the page - then goes on unlocked', async () => {
    const popup = await openPopup();
    await popup.locator('#vault-popup-username').fill('anna');
    await popup.locator('#vault-popup-password').fill('Login-Passwort-1');
    await popup
      .locator('[data-testid=vault-popup-login] [type=submit]')
      .click();
    expect(logins).toEqual([
      { username: 'anna', password: 'Login-Passwort-1' },
    ]);

    await popup.locator('#vault-popup-master').fill(MASTER);
    await popup
      .locator('[data-testid=vault-popup-locked] [type=submit]')
      .click();
    const offer = popup.locator('[data-testid=vault-popup-offer]');
    await offer.waitFor({ timeout: 60_000 });
    expect(await offer.innerText()).toContain('Kundenportal');
    expect(await popup.content()).not.toContain(PASSWORD);
    expect(server.audit.some(([action]) => action === 'item_secret_read')).toBe(
      false,
    );

    const closed = popup.waitForEvent('close');
    await offer.getByRole('button').click();
    // Filled: the popup closes itself.
    await closed;
    expect(await site.inputValue('[name=user]')).toBe(USER);
    expect(await site.inputValue('[name=pass]')).toBe(PASSWORD);

    // The unlocked vault is in the browser's memory, the login on disk - no key there.
    const stored = await worker.evaluate(async () => {
      const { storage } = (
        globalThis as unknown as {
          chrome: {
            storage: Record<
              'local' | 'session',
              { get: (keys: null) => Promise<Record<string, unknown>> }
            >;
          };
        }
      ).chrome;
      return {
        local: Object.keys(await storage.local.get(null)).sort(),
        session: Object.keys(await storage.session.get(null)),
      };
    });
    expect(stored).toEqual({
      local: ['vaultKeyPins:1', 'vaultLogin'],
      session: ['vaultUnlocked'],
    });

    // The next popup: no master password asked for.
    const next = await openPopup();
    await next.locator('[data-testid=vault-popup-unlocked]').waitFor();
    await next.locator('[data-testid=vault-popup-lock]').click();
    await next.locator('#vault-popup-master').waitFor();
    expect(server.sessions.size).toBe(1);

    // Nothing the browser objected to - a refused script, style or request.
    expect(problems).toEqual([]);
  });
});
