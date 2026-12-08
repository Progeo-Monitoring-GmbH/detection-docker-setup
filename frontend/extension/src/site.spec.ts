import { describe, expect, it } from 'vitest';
import { isFor } from '../../src/main/vault/hosts';
import { fillableOn, hostsFor, pageOf } from './site';

/** Which page a login may be filled into: https, and no further up than the registrable domain. */

describe('the page of a tab', () => {
  it('is a page to fill only with https', () => {
    expect(pageOf('https://Portal.Progeo.com:8443/login?next=1')).toEqual({
      url: 'https://portal.progeo.com:8443/login?next=1',
      origin: 'https://portal.progeo.com:8443',
      host: 'portal.progeo.com',
    });
    expect(pageOf('http://portal.progeo.com/login')).toBeNull();
    expect(pageOf('chrome://extensions/')).toBeNull();
    expect(pageOf('about:blank')).toBeNull();
    expect(pageOf('file:///C:/login.html')).toBeNull();
    expect(pageOf(undefined)).toBeNull();
  });
});

describe('the hosts a saved address may name', () => {
  it('goes up to the registrable domain and stops there', () => {
    expect(hostsFor('login.portal.progeo.com')).toEqual([
      'login.portal.progeo.com',
      'portal.progeo.com',
      'progeo.com',
    ]);
    expect(hostsFor('shop.firma.co.uk')).toEqual([
      'shop.firma.co.uk',
      'firma.co.uk',
    ]);
  });

  it('treats a suffix anyone can register under as public', () => {
    expect(hostsFor('kunde.github.io')).toEqual(['kunde.github.io']);
    expect(hostsFor('a.kunde.github.io')).toEqual([
      'a.kunde.github.io',
      'kunde.github.io',
    ]);
  });

  it('knows no parents of an address without a domain', () => {
    expect(hostsFor('192.168.0.10')).toEqual(['192.168.0.10']);
    expect(hostsFor('localhost')).toEqual(['localhost']);
    expect(hostsFor('co.uk')).toEqual(['co.uk']);
    expect(hostsFor('')).toEqual([]);
  });
});

describe('filling', () => {
  it('offers an item on its host and below it', () => {
    expect(
      fillableOn(['https://progeo.com/login'], 'https://progeo.com/'),
    ).toBe(true);
    expect(
      fillableOn(['progeo.com'], 'https://login.portal.progeo.com/start'),
    ).toBe(true);
  });

  it('never offers it above, beside or on a lookalike', () => {
    expect(fillableOn(['login.progeo.com'], 'https://progeo.com/')).toBe(false);
    expect(fillableOn(['login.progeo.com'], 'https://other.progeo.com/')).toBe(
      false,
    );
    expect(fillableOn(['progeo.com'], 'https://evil-progeo.com/')).toBe(false);
    expect(fillableOn(['progeo.com'], 'https://progeo.com.evil.test/')).toBe(
      false,
    );
    expect(fillableOn([], 'https://progeo.com/')).toBe(false);
    expect(fillableOn(undefined, 'https://progeo.com/')).toBe(false);
  });

  it('does not follow an item saved for a public suffix - the portal’s list would', () => {
    for (const [saved, page] of [
      ['co.uk', 'https://bank.co.uk/login'],
      ['github.io', 'https://fremd.github.io/'],
    ]) {
      // The portal's rule (parents down to two labels) lets it through ...
      expect(isFor([saved], page)).toBe(true);
      // ... the extension's does not.
      expect(fillableOn([saved], page)).toBe(false);
    }
  });
});
