/**
 * Hosts of saved addresses and of the page a login is looked up for
 * (docs/specs/password_manager.md, "Einträge"). An item is offered where its
 * saved host is the page's host or a parent domain of it: saved for
 * example.com, offered on login.example.com - never the other way round and
 * never on a sibling (other.example.com for login.example.com).
 */

const WITH_SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;
const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

/** The host of an address as the browser reads it: lower case, ASCII (punycode), no trailing dot - "" if there is none. */
export const hostOf = (address: string): string => {
  const text = (address ?? '').trim();
  if (!text) {
    return '';
  }
  try {
    const url = new URL(WITH_SCHEME.test(text) ? text : `https://${text}`);
    return url.hostname.toLowerCase().replace(/\.$/, '');
  } catch {
    return '';
  }
};

/** The address with a scheme - https unless it names one. */
export const withScheme = (address: string): string => {
  const text = (address ?? '').trim();
  return !text || WITH_SCHEME.test(text) ? text : `https://${text}`;
};

/** Only these open from a link: an item's address is data, not code ("javascript:" never). */
export const isWebAddress = (address: string): boolean => {
  try {
    return ['https:', 'http:'].includes(new URL(withScheme(address)).protocol);
  } catch {
    return false;
  }
};

/** The host and its parent domains, down to two labels. An IP address has no parents. */
export const hostsAbove = (host: string): string[] => {
  if (!host) {
    return [];
  }
  if (IPV4.test(host) || host.includes(':')) {
    return [host];
  }
  const labels = host.split('.');
  return Array.from({ length: Math.max(1, labels.length - 1) }, (_, index) =>
    labels.slice(index).join('.'),
  );
};

/** The distinct hosts of an item's saved addresses - one lookup tag each. */
export const hostsOf = (addresses: readonly string[] | undefined): string[] => [
  ...new Set((addresses ?? []).map(hostOf).filter(Boolean)),
];

/** Is an item with these saved addresses one for the page at `address`? */
export const isFor = (
  saved: readonly string[] | undefined,
  address: string,
): boolean => {
  const above = hostsAbove(hostOf(address));
  return hostsOf(saved).some((host) => above.includes(host));
};
