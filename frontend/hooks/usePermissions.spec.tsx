// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Answer = (response: { data: unknown }) => void;

/** The permission requests on their way and the login the hooks see. */
const api = vi.hoisted(() => ({
  pending: [] as { url: string; answer: Answer; fail: (error: unknown) => void }[],
  auth: { token: '', user: null as unknown, viewAsUser: false, location: '/location/overview/', navigate: () => undefined },
}));
vi.mock('../src/axiosConfig', () => ({
  default: {
    perform_get: (_auth: unknown, url: string, answer: Answer, fail: (error: unknown) => void) => {
      api.pending.push({ url, answer, fail });
      return Promise.resolve();
    },
  },
}));
vi.mock('./CoreAuthProvider', () => ({ useAuth: () => api.auth }));
// A token that is no JWT stands for itself - one "user" per token.
vi.mock('../src/tokenRefresh', () => ({ tokenUserKey: (token: string) => (token ? `user:${token}` : '') }));

const { default: usePermissions } = await import('./usePermissions');

/** What each render of a probe saw: "loading" or its enabled permissions. */
const seen: Record<string, string[]> = {};

const note = (name: string, state: string) => {
  (seen[name] ??= []).push(state);
};

const Probe = ({ name }: { name: string }) => {
  const { enabledPermissions, isLoading } = usePermissions();
  note(name, isLoading ? 'loading' : enabledPermissions.join(',') || 'none');
  return null;
};

const login = (token: string) => {
  api.auth = { ...api.auth, token, user: token ? { username: token } : null };
};

const answer = async (enabled: string[]) => {
  const request = api.pending.shift();
  await act(async () => {
    request?.answer({ data: { permissions: Object.fromEntries(enabled.map((code) => [code, true])), enabled } });
    await Promise.resolve();
  });
};

let root: Root;

const render = (...names: string[]) =>
  act(() => root.render(<>{names.map((name) => <Probe key={name} name={name} />)}</>));

beforeEach(() => {
  root = createRoot(document.createElement('div'));
  api.pending = [];
  for (const name of Object.keys(seen)) {
    delete seen[name];
  }
});

afterEach(() => {
  act(() => root.unmount());
  // Logged out: the next test starts without anyone's permissions.
  login('');
  const reset = createRoot(document.createElement('div'));
  act(() => reset.render(<Probe name="reset" />));
  act(() => reset.unmount());
});

describe('usePermissions', () => {
  it('loads the permissions once for every hook', async () => {
    login('anna');
    render('sidebar', 'page');
    expect(api.pending.map((request) => request.url)).toEqual(['/api/auth-support/module-permissions/']);
    expect(seen.sidebar.at(-1)).toBe('loading');

    await answer(['module_locations_enabled', 'module_devices_enabled']);

    expect(seen.sidebar.at(-1)).toBe('module_locations_enabled,module_devices_enabled');
    expect(seen.page.at(-1)).toBe('module_locations_enabled,module_devices_enabled');
  });

  it('gives a component mounting later the permissions at its first render', async () => {
    login('anna');
    render('sidebar');
    await answer(['module_locations_enabled', 'module_devices_enabled']);

    render('sidebar', 'dialog');

    // No render as "loading" without permissions first, and no second request.
    expect(seen.dialog).toEqual(['module_locations_enabled,module_devices_enabled']);
    expect(api.pending).toEqual([]);
  });

  it('never shows another user the permissions of the one before', async () => {
    login('anna');
    render('page');
    await answer(['module_locations_enabled', 'module_devices_enabled']);

    login('berta');
    render('page', 'other');

    expect(seen.other.every((state) => state === 'loading')).toBe(true);
    expect(seen.page.at(-1)).toBe('loading');
    await answer(['module_backup_enabled', 'module_devices_enabled']);
    expect(seen.other.at(-1)).toBe('module_backup_enabled,module_devices_enabled');
  });

  it('has no permissions and nothing to load when logged out', () => {
    render('page');

    expect(seen.page).toEqual(['none']);
    expect(api.pending).toEqual([]);
  });

  it('reports a failed request and asks again on the next page', async () => {
    login('anna');
    render('page');
    const request = api.pending.shift();
    await act(async () => {
      request?.fail(new Error('offline'));
      await Promise.resolve();
    });
    expect(seen.page.at(-1)).toBe('none');

    api.auth = { ...api.auth, location: '/devices/' };
    render('page');

    expect(api.pending).toHaveLength(1);
    await answer(['module_devices_enabled', 'module_locations_enabled']);
    expect(seen.page.at(-1)).toBe('module_devices_enabled,module_locations_enabled');
  });
});
