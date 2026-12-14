import { describe, expect, it } from 'vitest';
import { internalPath, isLoginPath } from './internalPath';

describe('isLoginPath', () => {
  it('recognizes the login pages', () => {
    for (const value of ['/login', '/login/', '/login?forward=/x', '/login#a', '/login/link', '/login/pattern']) {
      expect(isLoginPath(value)).toBe(true);
    }
  });

  it('leaves every other path alone', () => {
    for (const value of ['/', '/loginx', '/v1/0/overview', '/demo/login/abc', '/account/login', '', null, undefined]) {
      expect(isLoginPath(value)).toBe(false);
    }
  });
});

describe('internalPath', () => {
  it('keeps paths of this site', () => {
    expect(internalPath('/location/1/status?view=zeitreihe')).toBe('/location/1/status?view=zeitreihe');
    expect(internalPath('/')).toBe('/');
  });

  it('refuses other origins and anything that is not a path', () => {
    for (const value of ['//evil.example/x', '/\\evil.example', 'https://evil.example', 'javascript:alert(1)', 'location/1', '', null, undefined, 42]) {
      expect(internalPath(value)).toBeNull();
    }
  });
});
