// @vitest-environment jsdom
// The root server card of /interface/ (a node server only, staff only): the
// registration of an empty node, afterwards the last sync run and "Sync now".
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NodeLinkStatus } from './NodeLinkPanel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const UNREGISTERED: NodeLinkStatus = {
  is_node_server: true,
  root_server: 'root.progeo.com',
  linked: false,
  can_register: true,
  locations: 0,
  account_name: null,
  registered_at: null,
  last_sync: null,
};
const REGISTERED: NodeLinkStatus = {
  ...UNREGISTERED,
  linked: true,
  can_register: false,
  locations: 2,
  account_name: 'Stadtwerke Musterhausen',
  registered_at: '2026-11-30T08:00:00',
  last_sync: {
    ok: true, at: '2026-11-30T09:23:04', trigger: 'hourly', pulled: 4, pushed: 1, conflicts: 0, removed: 0,
    measurements: 12, problems: [],
  },
};

const api = vi.hoisted(() => ({
  gets: [] as string[],
  posts: [] as { url: string; data: unknown }[],
  user: { is_staff: true } as Record<string, unknown>,
  status: null as unknown,
  /** What a POST answers, or the error it fails with. */
  answer: null as unknown,
  failure: null as unknown,
  snackbars: [] as string[],
}));

vi.mock('../axiosConfig', () => ({
  default: {
    perform_get: (_auth: unknown, url: string, ok: (response: unknown) => void) => {
      api.gets.push(url);
      ok({ data: api.status });
    },
    perform_post: (
      _auth: unknown, url: string, data: unknown, ok: (response: unknown) => void, failed: (error: unknown) => void,
    ) => {
      api.posts.push({ url, data });
      if (api.failure) {
        failed(api.failure);
      } else {
        ok({ data: api.answer });
      }
    },
  },
}));
vi.mock('../../hooks/CoreAuthProvider', () => ({ useAuth: () => ({ user: api.user }) }));
vi.mock('notistack', () => ({
  useSnackbar: () => ({ enqueueSnackbar: (message: string) => api.snackbars.push(String(message)) }),
}));

const { default: NodeLinkPanel } = await import('./NodeLinkPanel');

let container: HTMLDivElement;
let root: Root;

const byId = <T extends HTMLElement = HTMLElement>(testId: string) =>
  container.querySelector<T>(`[data-testid="${testId}"]`);
const render = () => act(async () => root.render(<NodeLinkPanel />));
const click = (testId: string) =>
  act(async () => {
    byId(testId)!.click();
  });
const type = (testId: string, value: string) =>
  act(async () => {
    const input = byId<HTMLInputElement>(testId)!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });

beforeEach(() => {
  api.gets = [];
  api.posts = [];
  api.user = { is_staff: true };
  api.status = UNREGISTERED;
  api.answer = null;
  api.failure = null;
  api.snackbars = [];
  // The Collapse ends its slide on a timer - run here, it would fire after jsdom is gone.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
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
  act(() => vi.runOnlyPendingTimers());
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

describe('NodeLinkPanel', () => {
  it('is not shown on a server that is no node server', async () => {
    api.status = { ...UNREGISTERED, is_node_server: false, can_register: false };

    await render();

    expect(api.gets).toEqual(['/v1/node/link/']);
    expect(byId('interface-node-link')).toBeNull();
  });

  it('asks nothing for users who are not staff', async () => {
    api.user = { is_staff: false };

    await render();

    expect(api.gets).toEqual([]);
    expect(byId('interface-node-link')).toBeNull();
  });

  it('registers an empty node with token and account name', async () => {
    api.answer = REGISTERED;
    await render();

    expect(byId('node-link-state')?.textContent).toBe('Not registered');
    expect(byId<HTMLButtonElement>('node-link-register-button')?.disabled).toBe(true);
    await type('node-link-token', '  token-from-root ');
    await type('node-link-account', 'Stadtwerke Musterhausen');
    await click('node-link-register-button');

    expect(api.posts).toEqual([
      { url: '/v1/node/link/register/', data: { token: 'token-from-root', account_name: 'Stadtwerke Musterhausen' } },
    ]);
    expect(byId('node-link-state')?.textContent).toBe('Registered');
    expect(byId('node-link-register')).toBeNull();
    expect(byId('node-link-summary')?.textContent).toContain('Stadtwerke Musterhausen');
    expect(byId('node-link-last-sync-counts')?.textContent).toContain('4 taken from the root');
  });

  it('keeps the form and shows the reason when the root refuses', async () => {
    api.failure = { response: { status: 502, data: { reason: 'The registration token has expired.', code: 'token_expired' } } };
    await render();

    await type('node-link-token', 'old-token');
    await type('node-link-account', 'Stadtwerke Musterhausen');
    await click('node-link-register-button');

    expect(api.snackbars.join(' ')).toContain('The registration token has expired.');
    expect(byId('node-link-register')).not.toBeNull();
    expect(byId('node-link-state')?.textContent).toBe('Not registered');
  });

  it('says why a node cannot register', async () => {
    api.status = { ...UNREGISTERED, can_register: false, locations: 3 };
    await render();

    expect(byId('node-link-blocked')?.textContent).toContain('3 projects');
    expect(byId('node-link-register')).toBeNull();

    api.status = { ...UNREGISTERED, can_register: false, root_server: '' };
    act(() => root.unmount());
    root = createRoot(container);
    await render();

    expect(byId('node-link-blocked')?.textContent).toContain('PROGEO_CONFIG_HAS_ROOT_SERVER');
  });

  it('syncs on request and lists what could not be brought in step', async () => {
    api.status = REGISTERED;
    api.answer = {
      ...REGISTERED,
      last_sync: {
        ok: true, at: '2026-11-30T10:02:11', trigger: 'manual', pulled: 0, pushed: 2, removed: 1, measurements: 0,
        problems: [
          { kind: 'device', uid: 'abc', name: 'smartex dm 7', code: 'device_taken', reason: 'the root server knows this device outside of the node\'s account - assign it there' },
        ],
      },
    };
    await render();
    expect(byId('node-link-problems')).toBeNull();

    await click('node-link-sync');

    expect(api.posts).toEqual([{ url: '/v1/node/link/sync/', data: {} }]);
    expect(byId('node-link-last-sync-counts')?.textContent).toContain('2 sent');
    expect(byId('node-link-problems')?.textContent).toContain('smartex dm 7');
    expect(byId('node-link-problems')?.textContent).toContain('Device');
  });

  it('shows a failed run and reads the link again', async () => {
    api.status = REGISTERED;
    await render();
    api.failure = { response: { status: 502, data: { reason: 'The root server is not reachable (ConnectTimeout).' } } };
    api.status = {
      ...REGISTERED,
      last_sync: { ok: false, at: '2026-11-30T10:05:00', trigger: 'manual', code: 'root_unreachable', error: 'The root server is not reachable (ConnectTimeout).' },
    };

    await click('node-link-sync');

    expect(api.gets).toEqual(['/v1/node/link/', '/v1/node/link/']);
    expect(byId('node-link-last-sync')?.dataset.state).toBe('failed');
    expect(byId('node-link-last-sync-error')?.textContent).toContain('not reachable');
  });
});
