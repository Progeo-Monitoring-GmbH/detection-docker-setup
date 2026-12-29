// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** The login QR code in Mein Konto (module_profile_qr_code, /v1/user/qr-code/). */

const QR = 'data:image/png;base64,QQ==';
const NEW_QR = 'data:image/png;base64,Qg==';

// What the backend answers, and what the profile asked it.
const api = vi.hoisted(() => ({
  profile: { username: 'erika', email: 'erika@progeo.com', language: 'de' } as Record<string, unknown>,
  qrFails: false,
  posts: [] as string[],
  bodies: {} as Record<string, unknown>,
}));
vi.mock('../axiosConfig', () => ({
  default: {
    perform_get: (_auth: unknown, url: string, ok: (response: unknown) => void) => {
      if (url === '/v1/user/profile/') {
        ok({ data: api.profile });
      }
      return Promise.resolve();
    },
    perform_post: (
      _auth: unknown,
      url: string,
      data: unknown,
      ok: (response: unknown) => void,
      failed: (error: unknown) => void,
    ) => {
      api.posts.push(url);
      api.bodies[url] = data;
      if (url === '/v1/user/password/change/') {
        ok({ data: { access: 'a', refresh: 'r' } });
      }
      if (url === '/v1/user/matrix/qr/') {
        ok({
          data: {
            link: 'https://mobile.element.io/element',
            qr: QR,
            expires_at: new Date(Date.now() + 600_000).toISOString(),
            valid_seconds: 600,
          },
        });
      }
      if (url === '/v1/user/password/link/') {
        ok({ data: { success: true, email: api.profile.email } });
      }
      if (url === '/v1/user/qr-code/revoke/') {
        if (api.qrFails) {
          failed({ response: { status: 403, data: { reason: 'Missing required permissions' } } });
        } else {
          ok({ data: { success: true, qr: NEW_QR } });
        }
      }
      if (url === '/v1/user/qr-code/') {
        if (api.qrFails) {
          failed({ response: { status: 403, data: { reason: 'Missing required permissions' } } });
        } else {
          ok({ data: { success: true, qr: QR, created: true } });
        }
      }
      return Promise.resolve();
    },
  },
}));
// Stable objects, as the real hooks give: the profile reloads when `auth` changes.
const hooks = vi.hoisted(() => ({
  auth: { user: { username: 'erika' } } as Record<string, unknown>,
  held: new Set<string>(),
  snackbar: { enqueueSnackbar: () => undefined },
  translation: { t: (key: string) => key, i18n: { changeLanguage: () => Promise.resolve() } },
}));
vi.mock('../../hooks/CoreAuthProvider.tsx', () => ({ useAuth: () => hooks.auth }));
vi.mock('../../hooks/usePermissions', () => ({
  default: () => ({ hasPermission: (code: string) => hooks.held.has(code) }),
}));
vi.mock('notistack', () => ({ useSnackbar: () => hooks.snackbar }));
vi.mock('react-i18next', () => ({ useTranslation: () => hooks.translation }));
const errors = vi.hoisted(() => [] as string[]);
const successes = vi.hoisted(() => [] as string[]);
vi.mock('../components/ui/Snackbar.jsx', () => ({
  errorReason: (error: { response?: { data?: { reason?: string } } }) => error?.response?.data?.reason || '',
  showErrorBar: (_enqueue: unknown, message: string) => errors.push(message),
  showInfoBar: () => undefined,
  showSuccessBar: (_enqueue: unknown, message: string) => successes.push(message),
}));
// Not what this is about.
vi.mock('./TwoFactorSettings', () => ({ default: () => null }));
vi.mock('../components/ui/PhoneInput', () => ({ default: () => null }));

const { UserProfileModal } = await import('./UserProfile');

let container: HTMLDivElement;
let root: Root;

const byTestId = (id: string) => document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const button = () => byTestId('user-profile-qr-code-button') as HTMLButtonElement | null;
const image = () => byTestId('user-profile-qr-code-image') as HTMLImageElement | null;

const open = (profile: Record<string, unknown> = {}, permissions: string[] = ['module_profile_qr_code']) => {
  api.profile = { username: 'erika', email: 'erika@progeo.com', language: 'de', ...profile };
  hooks.held = new Set(permissions);
  act(() => root.render(<UserProfileModal show onHide={() => undefined} />));
};

const click = (element: HTMLElement | null) => {
  expect(element).not.toBeNull();
  act(() => element!.click());
};

beforeEach(() => {
  api.qrFails = false;
  api.posts.length = 0;
  errors.length = 0;
  successes.length = 0;
  hooks.auth = { user: { username: 'erika' } };
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe('login QR code in the user profile', () => {
  it('is hidden without module_profile_qr_code', () => {
    open({ qr_code_exists: true }, ['module_profile_mail_edit']);

    expect(byTestId('user-profile-contact')).not.toBeNull(); // the profile itself is there
    expect(byTestId('user-profile-qr-code')).toBeNull();
    expect(button()).toBeNull();
  });

  it('offers "generieren" without a token, shows the code and then offers "zeigen"', () => {
    open({ qr_code_exists: false });

    expect(button()?.textContent).toContain('profile_qr_code_generate');
    expect(image()).toBeNull();
    expect(api.posts).toEqual([]); // nothing is created before the click

    click(button());

    expect(api.posts).toEqual(['/v1/user/qr-code/']);
    expect(image()?.getAttribute('src')).toBe(QR);
    expect(image()?.getAttribute('alt')).toBe('profile_qr_code_alt');
    expect(byTestId('user-profile-qr-code')?.textContent).toContain('profile_qr_code_hint');
    expect(button()?.textContent).toContain('profile_qr_code_hide');

    click(button()); // hide: no request, the token exists now

    expect(image()).toBeNull();
    expect(api.posts).toEqual(['/v1/user/qr-code/']);
    expect(button()?.textContent).toContain('profile_qr_code_show');
  });

  it('offers "zeigen" when the user already has a token', () => {
    open({ qr_code_exists: true });

    expect(button()?.textContent).toContain('profile_qr_code_show');
    expect(image()).toBeNull();

    click(button());

    expect(image()?.getAttribute('src')).toBe(QR);
  });

  it('shows an error and no code when the backend refuses', () => {
    api.qrFails = true;
    open({ qr_code_exists: false });

    click(button());

    expect(image()).toBeNull();
    expect(errors).toEqual(['profile_qr_code_error: Missing required permissions']);
    expect(button()?.textContent).toContain('profile_qr_code_generate');
    expect(button()?.disabled).toBe(false);
  });

  it('offers no revoke without a token', () => {
    open({ qr_code_exists: false });

    expect(byTestId('user-profile-qr-code-revoke')).toBeNull();
  });

  it('revokes only after the confirmation and shows the new code', () => {
    open({ qr_code_exists: true });
    click(button());
    expect(image()?.getAttribute('src')).toBe(QR);

    click(byTestId('user-profile-qr-code-revoke'));

    // The dialog explains the consequences; nothing is sent yet.
    expect(byTestId('user-profile-qr-code-revoke-dialog')?.textContent).toContain('profile_qr_code_revoke_text');
    expect(api.posts).toEqual(['/v1/user/qr-code/']);

    click(byTestId('user-profile-qr-code-revoke-dialog-cancel'));

    expect(byTestId('user-profile-qr-code-revoke-dialog')).toBeNull();
    expect(api.posts).toEqual(['/v1/user/qr-code/']);
    expect(image()?.getAttribute('src')).toBe(QR);

    click(byTestId('user-profile-qr-code-revoke'));
    click(byTestId('user-profile-qr-code-revoke-dialog-confirm'));

    expect(api.posts).toEqual(['/v1/user/qr-code/', '/v1/user/qr-code/revoke/']);
    expect(byTestId('user-profile-qr-code-revoke-dialog')).toBeNull();
    expect(image()?.getAttribute('src')).toBe(NEW_QR);
    expect(successes).toEqual(['profile_qr_code_revoked']);
  });

  it('keeps the shown code and says so when the revoke fails', () => {
    open({ qr_code_exists: true });
    click(button());
    api.qrFails = true;

    click(byTestId('user-profile-qr-code-revoke'));
    click(byTestId('user-profile-qr-code-revoke-dialog-confirm'));

    expect(image()?.getAttribute('src')).toBe(QR);
    expect(errors).toEqual(['profile_qr_code_revoke_error: Missing required permissions']);
    expect(byTestId('user-profile-qr-code-revoke-dialog')).toBeNull();
  });

  it('is hidden for the demo user', () => {
    hooks.auth = { user: { username: 'demo', is_demo: true } as { username: string } };
    open({ qr_code_exists: true });

    expect(byTestId('user-profile-contact')).not.toBeNull();
    expect(byTestId('user-profile-qr-code')).toBeNull();
  });
});

describe('changing the password in the user profile', () => {
  it('mails a normal user a link instead of asking for the current password', () => {
    open({}, []);

    expect(byTestId('user-profile-change-password')).toBeNull();
    expect(byTestId('user-profile-current-password')).toBeNull();
    expect(byTestId('user-profile-password-link-hint')!.textContent).toBe('profile_password_link_hint');

    click(byTestId('user-profile-password-link'));

    expect(api.posts).toContain('/v1/user/password/link/');
    expect(successes).toEqual(['profile_password_link_sent']);
    expect(byTestId('user-profile-password-link-sent')).not.toBeNull();
  });

  it('lets staff change it with the current password - also while viewing as a normal user', () => {
    hooks.auth = { user: { username: 'staff' }, canViewAsUser: true };
    open({}, []);

    expect(byTestId('user-profile-password-link')).toBeNull();
    click(byTestId('user-profile-change-password'));
    expect(byTestId('user-profile-current-password')).not.toBeNull();
  });

  describe("and the browser's saved password", () => {
    const loginWithTokens = vi.fn();
    const input = (id: string) => byTestId(id) as HTMLInputElement;
    const type = (id: string, value: string) =>
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(id), value);
        input(id).dispatchEvent(new Event('input', { bubbles: true }));
      });
    const openForm = () => {
      hooks.auth = { user: { username: 'staff' }, canViewAsUser: true, loginWithTokens };
      open({}, ['module_profile_mail_edit']);
      click(byTestId('user-profile-change-password'));
    };
    const NEW_PASSWORD = 'Neu-Geheim-4711!x';
    const save = () => {
      type('user-profile-current-password', 'alt');
      type('user-profile-new-password', NEW_PASSWORD);
      type('user-profile-confirm-password', NEW_PASSWORD);
      click(byTestId('user-profile-save-password'));
    };

    it('is a form that names the account and tells old and new password apart', () => {
      openForm();
      type('user-profile-email', 'getippt@progeo.com'); // not saved - not the login yet

      const form = byTestId('user-profile-password-panel') as HTMLFormElement;
      expect(form.tagName).toBe('FORM');
      expect(input('user-profile-password-username').form).toBe(form);
      expect(input('user-profile-password-username').autocomplete).toBe('username');
      expect(input('user-profile-password-username').value).toBe('erika@progeo.com');
      expect(input('user-profile-current-password').autocomplete).toBe('current-password');
      expect(input('user-profile-new-password').autocomplete).toBe('new-password');
      expect(input('user-profile-confirm-password').autocomplete).toBe('new-password');
      expect((byTestId('user-profile-save-password') as HTMLButtonElement).type).toBe('submit');
    });

    it('offers the new password to the browser once it is saved', () => {
      const store = vi.fn(() => Promise.resolve());
      vi.stubGlobal('PasswordCredential', class { constructor(data: object) { Object.assign(this, data); } });
      vi.stubGlobal('navigator', { credentials: { store } });
      openForm();
      expect(store).not.toHaveBeenCalled();
      save();

      expect(api.bodies['/v1/user/password/change/']).toEqual({ current_password: 'alt', new_password: NEW_PASSWORD });
      expect(store).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ id: 'erika@progeo.com', password: NEW_PASSWORD }),
      );
      expect(successes).toEqual(['profile_password_saved']);
      expect(byTestId('user-profile-password-panel')).toBeNull();
    });

    it('saves it in browsers without PasswordCredential, too', () => {
      openForm();
      save();

      expect(successes).toEqual(['profile_password_saved']);
    });
  });
});

describe('ProGeo chat in the user profile', () => {
  const matrix = {
    user_id: '@erika:matrix.progeo.com', homeserver: 'matrix.progeo.com', apps: {}, connected_at: null, primary: false,
  };
  const loginQr = () => byTestId('matrix-setup-login-qr') as HTMLImageElement | null;
  const asStaff = () => {
    hooks.auth = { user: { username: 'staff', is_staff: true }, canViewAsUser: true };
  };

  it('shows the login QR code for Element X - also when the chat is the primary channel already', () => {
    asStaff();
    open({ matrix: { ...matrix, connected_at: '2026-12-01T10:00:00Z', primary: true } }, []);
    expect(byTestId('user-profile-chat-open')?.textContent).toContain('profile_chat_show_qr');
    expect(api.posts).toEqual([]); // no code before the click

    click(byTestId('user-profile-chat-open'));

    expect(api.posts).toEqual(['/v1/user/matrix/qr/']);
    expect(loginQr()?.getAttribute('src')).toBe(QR);
  });

  it('starts a new user with the app installation', () => {
    asStaff();
    open({ matrix }, []);
    expect(byTestId('user-profile-chat-open')?.textContent).toContain('matrix_setup_open');

    click(byTestId('user-profile-chat-open'));

    expect(byTestId('matrix-setup-content-1')).not.toBeNull();
    click(byTestId('matrix-setup-next-1'));
    expect(loginQr()?.getAttribute('src')).toBe(QR);
  });

  it('is not offered to staff without a chat account (no chat server)', () => {
    asStaff();
    open({ matrix: null }, []);

    expect(byTestId('user-profile-contact')).not.toBeNull();
    expect(byTestId('user-profile-chat')).toBeNull();
  });

  it.each([
    ['a customer admin', {}],
    ['a customer who uses the chat already', { connected_at: '2026-12-01T10:00:00Z', primary: true }],
  ])('is not offered to %s', (_who, state) => {
    open({ matrix: { ...matrix, ...state } }, ['module_customer_admin_enabled']);

    expect(byTestId('user-profile-contact')).not.toBeNull();
    expect(byTestId('user-profile-chat')).toBeNull();
  });
});
