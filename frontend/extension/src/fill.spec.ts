// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fillLogin } from './fill';

/**
 * The function that runs inside the page - here run from its source text,
 * as the browser runs it: anything it took from outside its own body would
 * be missing.
 */

const fill = new Function(
  `return (${fillLogin.toString()})`,
)() as typeof fillLogin;

const USER = 'technik@progeo.com';
const PASSWORD = 'Portal-Passwort-geheim-0815';

const page = (html: string) => {
  document.body.innerHTML = html;
};

const valueOf = (selector: string) =>
  document.querySelector<HTMLInputElement>(selector)!.value;

beforeEach(() => {
  // jsdom lays nothing out: every element gets a size, hidden ones are
  // hidden by their style.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    width: 120,
    height: 24,
  } as DOMRect);
});

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

describe('filling a login form', () => {
  it('writes user name and password and tells the page - without sending the form', () => {
    page(`
      <form>
        <input type="text" name="user" />
        <input type="password" name="pass" />
        <button type="submit">Login</button>
      </form>`);
    const events: string[] = [];
    document.addEventListener('input', () => events.push('input'));
    document.addEventListener('change', () => events.push('change'));
    const submitted = vi.fn();
    document.querySelector('form')!.addEventListener('submit', submitted);

    expect(fill(window.location.origin, USER, PASSWORD)).toEqual({
      ok: true,
      username: true,
      password: true,
    });
    expect(valueOf('[name=user]')).toBe(USER);
    expect(valueOf('[name=pass]')).toBe(PASSWORD);
    expect(events).toEqual(['input', 'change', 'input', 'change']);
    expect(submitted).not.toHaveBeenCalled();
  });

  it('writes nothing if the page is not the one the login was chosen for', () => {
    page(
      '<form><input name="user" /><input type="password" name="pass" /></form>',
    );
    expect(fill('https://portal.progeo.com', USER, PASSWORD)).toEqual({
      ok: false,
      reason: 'moved',
    });
    expect(valueOf('[name=user]')).toBe('');
    expect(valueOf('[name=pass]')).toBe('');
  });

  it('takes the text field of the password’s form, not one elsewhere on the page', () => {
    page(`
      <form><input type="text" name="search" /></form>
      <form>
        <input type="email" name="mail" />
        <input type="checkbox" name="remember" />
        <input type="password" name="pass" />
      </form>`);
    fill(window.location.origin, USER, PASSWORD);
    expect(valueOf('[name=search]')).toBe('');
    expect(valueOf('[name=mail]')).toBe(USER);
    expect(valueOf('[name=pass]')).toBe(PASSWORD);
  });

  it('leaves fields alone that the user cannot see or change', () => {
    page(`
      <input type="text" name="user" style="display: none" />
      <input type="password" name="hidden" style="visibility: hidden" />
      <input type="password" name="locked" readonly />
      <input type="password" name="off" disabled />`);
    expect(fill(window.location.origin, USER, PASSWORD)).toEqual({
      ok: false,
      reason: 'no_field',
    });
    for (const name of ['user', 'hidden', 'locked', 'off']) {
      expect(valueOf(`[name=${name}]`)).toBe('');
    }
  });

  it('does not put the password into a form for a new one', () => {
    page(`
      <form>
        <input type="password" name="new" autocomplete="new-password" />
        <input type="password" name="again" autocomplete="new-password" />
      </form>`);
    expect(fill(window.location.origin, USER, PASSWORD).ok).toBe(false);
    expect(valueOf('[name=new]')).toBe('');
  });

  it('fills the name alone where the password is asked for on the next page', () => {
    page('<form><input type="email" name="identifier" /></form>');
    expect(fill(window.location.origin, USER, PASSWORD)).toEqual({
      ok: true,
      username: true,
      password: false,
    });
    expect(valueOf('[name=identifier]')).toBe(USER);
  });

  it('finds a form inside a component’s shadow tree', () => {
    page('<div id="host"></div>');
    const shadow = document
      .getElementById('host')!
      .attachShadow({ mode: 'open' });
    shadow.innerHTML =
      '<input type="text" name="user" /><input type="password" name="pass" />';
    expect(fill(window.location.origin, USER, PASSWORD).ok).toBe(true);
    expect(shadow.querySelector<HTMLInputElement>('[name=pass]')!.value).toBe(
      PASSWORD,
    );
  });

  it('finds no login on a page without one', () => {
    page('<input type="text" name="search" /><textarea></textarea>');
    expect(fill(window.location.origin, USER, PASSWORD)).toEqual({
      ok: false,
      reason: 'no_field',
    });
    expect(valueOf('[name=search]')).toBe('');
  });
});
