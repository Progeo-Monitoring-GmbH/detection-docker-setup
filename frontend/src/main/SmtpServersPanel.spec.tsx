// @vitest-environment jsdom
// The SMTP servers panel of /interface/: every server with its automatic
// reachability icon, a test per server, the default server and the
// project / user assignments.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const api = vi.hoisted(() => ({
  gets: [] as string[],
  posts: [] as { url: string; data: unknown }[],
  canEdit: true,
}));

const SERVERS = {
  servers: [
    { key: '', label: 'Main SMTP server', main: true, default: true, projects: 0, users: 0,
      server: 'smtp.progeo.com', port: 587, sender: 'noreply@progeo.com', username: 'mailer@progeo.com',
      password: '********' },
    { key: 'partner', label: 'partner', main: false, default: false, projects: 1, users: 1,
      server: 'smtp.partner.test', port: 587, sender: 'partner@progeo.com', sender_name: 'Partnerportal',
      username: 'login@progeo.com', password: '********', company: 'Testfirma GmbH', domain: 'portal.progeo.com' },
    { key: 'empty', label: 'empty', main: false, default: false, projects: 0, users: 0, server: '', port: 587 },
  ],
  routing: {
    default: '',
    projects: [{ project_id: '4711', server: 'partner', locations: [{ id: 3, name: 'Halle Nord' }] }],
    users: [{ user_id: '9', server: 'partner', email: 'kai@progeo.com', name: 'Kai Beispiel', exists: true }],
  },
};
const PING = {
  '': { ok: true, ms: 12, error: null },
  partner: { ok: false, ms: null, error: 'connection refused' },
  empty: { ok: false, ms: null, error: 'No server configured.' },
};

vi.mock('../axiosConfig', () => ({
  default: {
    perform_get: (_auth: unknown, url: string, ok: (response: unknown) => void) => {
      api.gets.push(url);
      ok({ data: url.includes('/ping/') ? { ping: PING } : SERVERS });
    },
    perform_post: (_auth: unknown, url: string, data: unknown, ok: (response: unknown) => void) => {
      api.posts.push({ url, data });
      ok({ data: { test: { ok: true, steps: ['Connected'] } } });
    },
  },
}));
vi.mock('../../hooks/CoreAuthProvider', () => ({ useAuth: () => ({}) }));
vi.mock('../../hooks/usePermissions', () => ({
  default: () => ({ hasPermission: (code: string) => code !== 'module_interface_smtp_edit' || api.canEdit }),
}));
vi.mock('notistack', () => ({ useSnackbar: () => ({ enqueueSnackbar: vi.fn() }) }));

const { default: SmtpServersPanel } = await import('./SmtpServersPanel');

let container: HTMLDivElement;
let root: Root;

const render = () => {
  act(() => root.render(<SmtpServersPanel />));
};
const byKey = (testId: string, key: string) =>
  container.querySelector(`[data-testid="${testId}"][data-test-key="${key}"]`) as HTMLElement | null;
const byId = (testId: string) => container.querySelector(`[data-testid="${testId}"]`) as HTMLElement | null;

beforeEach(() => {
  api.gets = [];
  api.posts = [];
  api.canEdit = true;
  // DataTable asks for the colour scheme; jsdom has no matchMedia.
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as typeof window.matchMedia;
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('SmtpServersPanel', () => {
  it('pings every server on its own when shown and shows the result as an icon', () => {
    render();

    expect(api.gets).toContain('/v1/interface/smtp/ping/');
    expect(byKey('smtp-server-ping', 'main')?.dataset.state).toBe('ok');
    expect(byKey('smtp-server-ping', 'partner')?.dataset.state).toBe('failed');
    expect(byKey('smtp-server-ping', 'partner')?.getAttribute('title')).toContain('connection refused');
    // No server configured: no verdict.
    expect(byKey('smtp-server-ping', 'empty')?.dataset.state).toBe('none');
  });

  it('pings again on request', () => {
    render();
    const before = api.gets.filter((url) => url.includes('/ping/')).length;

    act(() => byId('smtp-servers-ping')?.click());

    expect(api.gets.filter((url) => url.includes('/ping/')).length).toBe(before + 1);
  });

  it('tests each server on its own', () => {
    render();

    act(() => byId('smtp-server-partner-test')?.click());
    act(() => byId('smtp-server-main-test')?.click());

    expect(api.posts.map((post) => post.url)).toEqual([
      '/v1/interface/smtp/servers/partner/test/',
      '/v1/interface/smtp/test/',
    ]);
    expect(byId('smtp-server-partner-test-result')?.textContent).toContain('Test successful');
  });

  it('chooses another default server', () => {
    render();
    const select = byId('smtp-default-server') as HTMLSelectElement;

    act(() => {
      select.value = 'partner';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });

    expect(api.posts).toContainEqual({ url: '/v1/interface/smtp/routing/', data: { default: 'partner' } });
  });

  it('lists the assignments and removes one', () => {
    render();

    expect(byId('smtp-assignments-table')?.textContent).toContain('Project 4711');
    expect(byId('smtp-assignments-table')?.textContent).toContain('Halle Nord');
    expect(byId('smtp-assignments-table')?.textContent).toContain('kai@progeo.com');

    act(() => byKey('smtp-assignment-remove', 'project-4711')?.click());

    expect(api.posts).toContainEqual({ url: '/v1/interface/smtp/routing/', data: { projects: { '4711': '' } } });
  });

  it('assigns a user to a server', () => {
    render();
    const kind = byId('smtp-assignment-add-kind') as HTMLSelectElement;
    const target = byId('smtp-assignment-add-target') as HTMLInputElement;

    act(() => {
      kind.value = 'user';
      kind.dispatchEvent(new Event('change', { bubbles: true }));
    });
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(target, 'lena@progeo.com');
      target.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => byId('smtp-assignment-add-button')?.click());

    expect(api.posts).toContainEqual({
      url: '/v1/interface/smtp/routing/',
      data: { users: { 'lena@progeo.com': 'partner' } },
    });
  });

  it('is read-only without smtp_edit', () => {
    api.canEdit = false;
    render();

    expect(byId('smtp-server-partner-save')).toBeNull();
    expect(byId('smtp-assignment-add')).toBeNull();
    expect((byId('smtp-default-server') as HTMLSelectElement).disabled).toBe(true);
    // Testing stays possible.
    expect(byId('smtp-server-partner-test')).not.toBeNull();
  });
});
