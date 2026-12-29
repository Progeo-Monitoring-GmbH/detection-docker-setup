import { describe, expect, it } from 'vitest';
import { oidcForwardUrl, oidcLoginHint, oidcUrlWithChatLogin } from './oidcForward';

const ORIGIN = 'https://dashboard.progeo.com';
const AUTHORIZE = '/auth/oidc/authorize/?client_id=progeo-matrix&login_hint=kai';

describe('oidcForwardUrl', () => {
  it('accepts the same-origin authorize URL, relative or absolute', () => {
    expect(oidcForwardUrl(AUTHORIZE, ORIGIN)).toBe(`${ORIGIN}${AUTHORIZE}`);
    expect(oidcForwardUrl(`${ORIGIN}${AUTHORIZE}`, ORIGIN)).toBe(`${ORIGIN}${AUTHORIZE}`);
  });

  it('ignores SPA routes and empty forwards', () => {
    expect(oidcForwardUrl('/v1/0/overview', ORIGIN)).toBeNull();
    expect(oidcForwardUrl(null, ORIGIN)).toBeNull();
    expect(oidcForwardUrl('', ORIGIN)).toBeNull();
  });

  it('never leaves the portal', () => {
    expect(oidcForwardUrl(`https://evil.example${AUTHORIZE}`, ORIGIN)).toBeNull();
    expect(oidcForwardUrl(`//evil.example${AUTHORIZE}`, ORIGIN)).toBeNull();
    expect(oidcForwardUrl('/auth/oidc/authorize/../../aadmin/', ORIGIN)).toBeNull();
  });
});

describe('oidcUrlWithChatLogin', () => {
  const link = 'https://mobile.element.io/element?account_provider=matrix.progeo.com&login_hint=progeo-qr%3Aabc';

  it('replaces the login hint by the one-time login and keeps the rest', () => {
    const url = new URL(oidcUrlWithChatLogin(`${ORIGIN}${AUTHORIZE}&state=s1`, link) ?? '');
    expect(url.origin + url.pathname).toBe(`${ORIGIN}/auth/oidc/authorize/`);
    expect(url.searchParams.getAll('login_hint')).toEqual(['progeo-qr:abc']);
    expect(url.searchParams.get('client_id')).toBe('progeo-matrix');
    expect(url.searchParams.get('state')).toBe('s1');
  });

  it('needs a one-time login', () => {
    expect(oidcUrlWithChatLogin(`${ORIGIN}${AUTHORIZE}`, undefined)).toBeNull();
    expect(oidcUrlWithChatLogin(`${ORIGIN}${AUTHORIZE}`, 'https://mobile.element.io/element?login_hint=kai')).toBeNull();
  });
});

describe('oidcLoginHint', () => {
  it('reads the user name of the chat login link', () => {
    expect(oidcLoginHint(AUTHORIZE, ORIGIN)).toBe('kai');
    expect(oidcLoginHint('/v1/0/overview?login_hint=kai', ORIGIN)).toBe('');
    // An expired QR code login token is no user name.
    expect(oidcLoginHint('/auth/oidc/authorize/?client_id=progeo-matrix&login_hint=progeo-qr%3Aabc', ORIGIN)).toBe('');
  });
});
