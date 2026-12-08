/**
 * The portal this build belongs to - its origin, e.g. "https://portal.progeo.com".
 * Fixed when the extension is built (extension/build.mjs), not a setting:
 * nobody can be talked into pointing an installed extension at another
 * server, and the manifest allows requests to this origin only.
 */

declare const __VAULT_PORTAL__: string | undefined;

/** At every use, not at import: the specs set it. */
export const portal = (): string => {
  const origin = typeof __VAULT_PORTAL__ === 'string' ? __VAULT_PORTAL__ : '';
  if (!origin) {
    throw new Error('built without a portal');
  }
  return origin;
};

/** The portal's page of the password manager - where vaults and items are edited. */
export const portalVaultPage = (): string => `${portal()}/vault/`;
