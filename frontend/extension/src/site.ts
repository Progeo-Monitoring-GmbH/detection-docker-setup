import { getDomain } from 'tldts';
import { hostOf, hostsAbove, hostsOf } from '../../src/main/vault/hosts';

/**
 * Which page a login may be filled into.
 *
 * The portal offers an item where its saved host is the page's host or a
 * parent domain (hosts.ts) - parents down to two labels, which is fine for
 * a list the user copies from. Filling is stricter: a parent only counts
 * down to the registrable domain of the public-suffix list. An item saved
 * for "co.uk" or "github.io" is offered nowhere below it, because whoever
 * registers a name there is someone else.
 */

export type Page = {
  /** The address as the browser reports it for the tab. */
  url: string;
  origin: string;
  host: string;
};

/** The page of a tab if a login may be filled there at all: https only. */
export const pageOf = (url: string | undefined): Page | null => {
  try {
    const parsed = new URL(url ?? '');
    const host = hostOf(parsed.href);
    return parsed.protocol === 'https:' && host
      ? { url: parsed.href, origin: parsed.origin, host }
      : null;
  } catch {
    return null;
  }
};

/** The page's host and the parents a saved address may name. */
export const hostsFor = (pageHost: string): string[] => {
  // Private suffixes count too: "github.io" is no site, "name.github.io" is one.
  const registrable = getDomain(pageHost, { allowPrivateDomains: true });
  if (!registrable) {
    // An IP address, a name without a dot, a public suffix itself: this host only.
    return pageHost ? [pageHost] : [];
  }
  return hostsAbove(pageHost).filter(
    (host) => host === registrable || host.endsWith(`.${registrable}`),
  );
};

/** May an item with these saved addresses be filled into the page at `address`? */
export const fillableOn = (
  saved: readonly string[] | undefined,
  address: string,
): boolean => {
  const allowed = hostsFor(hostOf(address));
  return hostsOf(saved).some((host) => allowed.includes(host));
};
