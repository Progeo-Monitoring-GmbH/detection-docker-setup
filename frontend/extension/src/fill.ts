/**
 * The one function the extension runs inside a web page: put a user name
 * and a password into the login form the user is looking at.
 *
 * It is handed to scripting.executeScript, which sends its source text to
 * the page - so it must stand alone: no import, nothing from outside its
 * body (fill.spec.ts runs it from its text). It runs in the extension's
 * isolated world: the page's scripts cannot replace what it calls. What it
 * writes into the fields the page can read, as it reads what a user types.
 *
 * It fills and does nothing else: no submit, no click, no hidden field.
 */

export type FillResult =
  | { ok: true; username: boolean; password: boolean }
  | {
      ok: false;
      /** moved: no longer the page the login was chosen for. no_field: no login form found. */
      reason: 'moved' | 'no_field';
    };

export function fillLogin(
  expectedOrigin: string,
  username: string,
  password: string,
): FillResult {
  // The tab may have gone elsewhere between the user's click and now.
  if (window.top !== window || window.location.origin !== expectedOrigin) {
    return { ok: false, reason: 'moved' };
  }

  const inputs: HTMLInputElement[] = [];
  const collect = (root: Document | ShadowRoot) => {
    for (const element of Array.from(root.querySelectorAll('*'))) {
      if (element instanceof HTMLInputElement) {
        inputs.push(element);
      }
      if (element.shadowRoot) {
        collect(element.shadowRoot);
      }
    }
  };
  collect(document);

  const usable = (input: HTMLInputElement): boolean => {
    if (input.disabled || input.readOnly) {
      return false;
    }
    const style = window.getComputedStyle(input);
    if (
      style.display === 'none' ||
      style.visibility === 'hidden' ||
      style.visibility === 'collapse'
    ) {
      return false;
    }
    const box = input.getBoundingClientRect();
    return box.width > 0 && box.height > 0;
  };
  const hint = (input: HTMLInputElement) =>
    `${input.autocomplete} ${input.name} ${input.id}`.toLowerCase();
  const isText = (input: HTMLInputElement) =>
    ['text', 'email', 'tel', ''].includes(input.type.toLowerCase());

  const candidates = inputs.filter(usable);
  const passwords = candidates.filter(
    (input) => input.type.toLowerCase() === 'password',
  );
  // A form to set a new password is not a login: its fields stay as they are.
  const passwordField =
    passwords.find((input) => input.autocomplete === 'current-password') ??
    passwords.find((input) => input.autocomplete !== 'new-password') ??
    null;

  const findUsername = (): HTMLInputElement | null => {
    if (!passwordField) {
      // A login in two steps: the first page asks for the name only.
      return (
        candidates.find(
          (input) =>
            isText(input) &&
            (input.type.toLowerCase() === 'email' ||
              /user|login|email|e-mail|benutzer|kennung|account/.test(
                hint(input),
              )),
        ) ?? null
      );
    }
    // The text field before the password - in its form, if it has one.
    const before = candidates
      .slice(0, candidates.indexOf(passwordField))
      .filter(isText);
    const sameForm = before.filter(
      (input) => input.form === passwordField.form,
    );
    return (passwordField.form ? sameForm : before).slice(-1)[0] ?? null;
  };
  const usernameField = findUsername();

  const write = (input: HTMLInputElement, value: string) => {
    // The prototype's setter: pages built with React and the like replace
    // the element's own and would not notice the change otherwise.
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value',
    )?.set;
    if (setter) {
      setter.call(input, value);
    } else {
      input.value = value;
    }
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  };

  const filledUsername = Boolean(usernameField && username);
  const filledPassword = Boolean(passwordField && password);
  if (!filledUsername && !filledPassword) {
    return { ok: false, reason: 'no_field' };
  }
  if (usernameField && filledUsername) {
    write(usernameField, username);
  }
  if (passwordField && filledPassword) {
    write(passwordField, password);
  }
  return { ok: true, username: filledUsername, password: filledPassword };
}
