// Builds the browser extension of the password manager
// (docs/specs/password_manager.md, "Browser-Erweiterung"):
//
//   bash:        VAULT_PORTAL_URL=https://portal.progeo.com npm run build:extension
//   PowerShell:  $env:VAULT_PORTAL_URL = 'https://portal.progeo.com'; npm run build:extension
//
//   extension/dist/chromium/   Chrome and Edge (load unpacked)
//   extension/dist/firefox/    Firefox (about:debugging, temporary add-on)
//   extension/dist/progeo-vault-<version>-<browser>.zip
//                              the same folders packed, for the stores
//                              (Firefox installs for good only what Mozilla signed)
//
// The two differ only in manifest.json. The portal's origin is fixed here:
// it is the only host the extension may send requests to.

import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import react from '@vitejs/plugin-react';
import { build } from 'vite';
import { zipFolder } from './zip.mjs';

const VERSION = '0.1.0';
/** Firefox identifies an extension by this - never change it once it is installed anywhere. */
const GECKO_ID = 'vault@progeo.com';

const here = import.meta.dirname;
const source = path.join(here, 'src');
const dist = path.join(here, 'dist');
const chromium = path.join(dist, 'chromium');
const firefox = path.join(dist, 'firefox');

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1']);

/** The portal's origin - https, or a local server for a build to try things with. */
const portalOrigin = async () => {
  const fallback = JSON.parse(
    await readFile(path.join(here, '..', 'package.json'), 'utf8'),
  ).homepage;
  const given = process.env.VAULT_PORTAL_URL || fallback;
  let url;
  try {
    url = new URL(given);
  } catch {
    throw new Error(`VAULT_PORTAL_URL is no address: ${given}`);
  }
  const local = LOCAL_HOSTS.has(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    throw new Error(
      `The portal must be reached by https (http only on localhost): ${given}`,
    );
  }
  return { origin: url.origin, local };
};

const manifest = (portal, browser) => {
  const name = portal.local ? 'ProGeo Vault (local)' : 'ProGeo Vault';
  const icons = { 16: 'icons/icon-16.png', 32: 'icons/icon-32.png', 48: 'icons/icon-48.png', 128: 'icons/icon-128.png' };
  return {
    manifest_version: 3,
    name,
    version: VERSION,
    description:
      'Fills logins from the ProGeo password manager into the page you are on. Zero knowledge: everything is decrypted in this browser.',
    icons,
    action: { default_popup: 'popup.html', default_title: name, default_icon: icons },
    // activeTab: a page is only touched after the user opened the popup on
    // it. No content script, no access to pages otherwise.
    permissions: ['activeTab', 'scripting', 'storage', 'alarms'],
    // The portal, and nothing else.
    host_permissions: [`${portal.origin}/*`],
    content_security_policy: {
      extension_pages: [
        "default-src 'none'",
        "script-src 'self'",
        "style-src 'self'",
        "img-src 'self' data:",
        `connect-src ${portal.origin}`,
        "base-uri 'none'",
        "form-action 'none'",
        "frame-ancestors 'none'",
      ].join('; '),
    },
    ...(browser === 'firefox'
      ? {
          background: { scripts: ['background.js'] },
          browser_specific_settings: {
            gecko: {
              id: GECKO_ID,
              // 127: host permissions are granted at installation; 128 is the ESR.
              strict_min_version: '128.0',
              // What leaves the browser, and only to the portal: the login
              // and what the vault's protocol sends (ciphertext, tags).
              data_collection_permissions: { required: ['authenticationInfo'] },
            },
          },
        }
      : {
          background: { service_worker: 'background.js' },
          // storage.session
          minimum_chrome_version: '102',
        }),
  };
};

const shared = (portal) => ({
  // Not the portal's vite.config.ts: nothing of it applies here.
  configFile: false,
  publicDir: false,
  logLevel: 'warn',
  define: { __VAULT_PORTAL__: JSON.stringify(portal.origin) },
});

const output = {
  outDir: chromium,
  emptyOutDir: false,
  // Readable as built: an extension's code is what its reviewers and its
  // users' administrators look at, and fill.ts is sent to pages as text.
  minify: false,
  sourcemap: false,
  // No inline script in popup.html - the extension's CSP would refuse it.
  modulePreload: false,
};

const portal = await portalOrigin();
await rm(dist, { recursive: true, force: true });
await mkdir(chromium, { recursive: true });

// The popup: popup.html with its script and styles.
await build({
  ...shared(portal),
  root: path.join(source, 'popup'),
  base: './',
  plugins: [react()],
  build: {
    ...output,
    rolldownOptions: { input: path.join(source, 'popup', 'popup.html') },
  },
});

// The background script: one classic script, for Chrome's service worker and
// Firefox's event page alike.
await build({
  ...shared(portal),
  build: {
    ...output,
    lib: {
      entry: path.join(source, 'background.ts'),
      formats: ['iife'],
      name: 'vaultBackground',
      fileName: () => 'background.js',
    },
  },
});

await cp(path.join(here, 'icons'), path.join(chromium, 'icons'), { recursive: true });
await cp(chromium, firefox, { recursive: true });
const built = [];
for (const [browser, folder] of [['chromium', chromium], ['firefox', firefox]]) {
  await writeFile(
    path.join(folder, 'manifest.json'),
    `${JSON.stringify(manifest(portal, browser), null, 2)}\n`,
  );
  // manifest.json is at the top of the zip, not in a folder: the stores insist on that.
  const zip = path.join(dist, `progeo-vault-${VERSION}-${browser}.zip`);
  await zipFolder(folder, zip);
  built.push(folder, zip);
}

console.log(`Extension ${VERSION} for ${portal.origin}:\n  ${built.join('\n  ')}`);
