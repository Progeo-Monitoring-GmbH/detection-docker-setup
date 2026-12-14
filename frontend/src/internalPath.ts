/**
 * `value` if it is a path of this site ("/location/1/status"), else null -
 * never another origin: no "//host" or "/\host" (browsers read both as a
 * protocol-relative URL), no "https:" or "javascript:". For the redirect
 * after a login and for links that come from an API answer.
 */
export const internalPath = (value: unknown): string | null => {
  const path = typeof value === 'string' ? value : '';
  return path.startsWith('/') && !path.startsWith('//') && !path.startsWith('/\\') ? path : null;
};

/**
 * A login page (/login, /login/link, /login/pattern, ...) - no place to
 * continue after a login: "forward" there shows the login form again, as if
 * the login (e.g. its 2FA code) had failed. A request answered 401 on the
 * login page itself (stale tokens of an expired session) used to build
 * /login?forward=/login.
 */
export const isLoginPath = (value: unknown): boolean =>
  typeof value === 'string' && /^\/login(?:[/?#]|$)/.test(value);
