/**
 * The chat login (Matrix -> MAS -> the portal as OpenID Connect provider,
 * progeo/oidc.py) sends users without a portal session to
 * /login?forward=<the backend's /auth/oidc/authorize/ URL>. After the login
 * that URL needs a full page load - it is a backend route, not an SPA one.
 * Only same-origin authorize URLs count, so `forward` can't redirect
 * anywhere else.
 */
const OIDC_AUTHORIZE_PATH = '/auth/oidc/authorize/';

const parse = (forward: string | null | undefined, origin: string): URL | null => {
  if (!forward) {
    return null;
  }
  try {
    const url = new URL(forward, origin);
    return url.origin === origin && url.pathname === OIDC_AUTHORIZE_PATH ? url : null;
  } catch {
    return null;
  }
};

/** The authorize URL to load after the login, or null for a normal SPA forward. */
export const oidcForwardUrl = (
  forward: string | null | undefined,
  origin: string = window.location.origin,
): string | null => parse(forward, origin)?.toString() ?? null;

/** One-time chat login tokens travel in login_hint too (QR code, backend
 * matrix_accounts.QR_LOGIN_PREFIX) - an expired one lands on the login page
 * and must not be shown as the user name. */
const QR_LOGIN_PREFIX = 'progeo-qr:';

/**
 * `authorizeUrl` with the one-time chat login of `link` (the provisioning link
 * of /v1/user/matrix/qr/) as its login_hint, or null without one. For logins
 * that create no portal session (pattern): the token stands in for it, for
 * this one chat login only.
 */
export const oidcUrlWithChatLogin = (authorizeUrl: string, link: unknown): string | null => {
  try {
    const hint = new URL(String(link)).searchParams.get('login_hint') ?? '';
    if (!hint.startsWith(QR_LOGIN_PREFIX)) {
      return null;
    }
    const url = new URL(authorizeUrl);
    url.searchParams.set('login_hint', hint);
    return url.toString();
  } catch {
    return null;
  }
};

/** The user name the chat app passed along (Element X provisioning link), or ''. */
export const oidcLoginHint = (
  forward: string | null | undefined,
  origin: string = window.location.origin,
): string => {
  const hint = parse(forward, origin)?.searchParams.get('login_hint') ?? '';
  return hint.startsWith(QR_LOGIN_PREFIX) ? '' : hint;
};
