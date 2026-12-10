// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  assignable,
  assignmentCounts,
  type AssignmentsOverview,
} from './flasherAssignments';

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// DataTable follows the colour scheme; jsdom has no matchMedia.
window.matchMedia ??= (query: string) =>
  ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }) as MediaQueryList;

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

type Ok = (response: unknown) => void;
type Fail = (error: unknown) => void;

const api = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  snackbar: vi.fn(),
  translation: {
    t: (key: string, options?: Record<string, unknown>) =>
      options ? `${key} ${JSON.stringify(options)}` : key,
    i18n: { language: 'de' },
  },
}));

vi.mock('../../axiosConfig', () => ({
  default: {
    perform_get: (_auth: unknown, url: string, ok: Ok, fail: Fail) => {
      const data = api.get(url);
      return data && 'fail' in data ? fail(data.fail) : ok({ data });
    },
    perform_post: (
      _auth: unknown,
      url: string,
      body: unknown,
      ok: Ok,
      fail: Fail,
    ) => api.post(url, body, ok, fail),
  },
}));
const auth = vi.hoisted(() => ({}));
vi.mock('../../../hooks/CoreAuthProvider', () => ({ useAuth: () => auth }));
vi.mock('notistack', () => ({
  useSnackbar: () => ({ enqueueSnackbar: api.snackbar }),
}));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTranslation: () => api.translation,
}));

const { default: FlasherAssignmentsView } =
  await import('./FlasherAssignmentsView');

// Invented people and devices only.
const OVERVIEW: AssignmentsOverview = {
  users: [
    {
      id: 7,
      username: 'm.monteur',
      name: 'Mia Monteur',
      email: 'm.monteur@progeo.com',
      staff: false,
      superuser: false,
      flasher: true,
      credentials: false,
    },
    {
      id: 8,
      username: 'k.kollege',
      name: 'Karl Kollege',
      email: 'k.kollege@progeo.com',
      staff: false,
      superuser: false,
      flasher: false,
      credentials: false,
    },
  ],
  profiles: [
    {
      id: 'a04991f3-c76a-4388-a436-8f1ce5ab9fb9',
      name: '7011-01',
      kind: 'lua',
      project_id: '7011',
      device_hash: '7011-01',
      version: 3,
      updated_at: '2026-12-03T13:28:00+01:00',
    },
    {
      id: 'b15aa204-d87b-4499-b547-9a2bf6bc0aca',
      name: '7011-02',
      kind: 'm5',
      project_id: '7011',
      device_hash: '7011-02',
      version: 1,
      updated_at: '2026-12-02T10:00:00+01:00',
    },
  ],
  routers: [
    {
      serial: '6009511745',
      model: 'RUT901',
      ssid: 'smartex7011-1',
      note: null,
      last_seen: null,
      has_credentials: true,
    },
  ],
  assignments: [
    {
      id: 41,
      user: 7,
      username: 'm.monteur',
      kind: 'profile',
      profile_id: 'a04991f3-c76a-4388-a436-8f1ce5ab9fb9',
      profile_name: '7011-01',
      profile_kind: 'lua',
      project_id: '7011',
      profile_deleted: false,
      serial: null,
      router_model: null,
      include_credentials: false,
      assigned_at: '2026-12-03T14:00:00+01:00',
      assigned_by: 's.staff',
    },
    {
      id: 42,
      user: 7,
      username: 'm.monteur',
      kind: 'router',
      profile_id: null,
      profile_name: null,
      profile_kind: null,
      project_id: null,
      profile_deleted: false,
      serial: '6009511745',
      router_model: 'RUT901',
      include_credentials: false,
      assigned_at: '2026-12-03T14:00:00+01:00',
      assigned_by: 's.staff',
    },
  ],
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  api.get.mockReset();
  api.post.mockReset();
  api.snackbar.mockReset();
  api.get.mockImplementation(() => OVERVIEW);
  api.post.mockImplementation((_url: string, _body: unknown, ok: Ok) =>
    ok({ data: {} }),
  );
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const render = async (path = '/staff/flasher/') => {
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={[path]}>
        <FlasherAssignmentsView />
      </MemoryRouter>,
    );
  });
};

const byTestId = (id: string, key?: string) =>
  document.body.querySelector<HTMLElement>(
    `[data-testid="${id}"]${key ? `[data-test-key="${key}"]` : ''}`,
  );
const keysOf = (id: string) =>
  [...document.body.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)].map(
    (element) => element.dataset.testKey,
  );
const click = (id: string, key?: string) =>
  act(async () => {
    byTestId(id, key)!.click();
  });

describe('flasherAssignments', () => {
  it('counts per user and offers only what is not assigned yet', () => {
    expect(assignmentCounts(OVERVIEW.assignments).get(7)).toBe(2);
    const open = assignable(OVERVIEW, 7);
    expect(open.profiles.map((row) => row.name)).toEqual(['7011-02']);
    expect(open.routers).toEqual([]);
    expect(assignable(OVERVIEW, 8).routers).toHaveLength(1);
  });
});

describe('FlasherAssignmentsView', () => {
  it('opens the photos only with their tab - also from the URL', async () => {
    api.get.mockImplementation((url: string) =>
      url.startsWith('/v1/flasher/photos/')
        ? { photos: [], total: 0, offset: 0, limit: 48 }
        : OVERVIEW,
    );
    await render();

    expect(byTestId('flasher-photos-panel')).toBeNull();
    expect(api.get).toHaveBeenCalledTimes(1);

    await click('flasher-tab-photos');

    expect(byTestId('flasher-photos-panel')).not.toBeNull();
    expect(api.get).toHaveBeenLastCalledWith(
      '/v1/flasher/photos/?offset=0&limit=48',
    );

    act(() => root.unmount());
    root = createRoot(container);
    api.get.mockClear();
    await render('/staff/flasher/?tab=photos');

    expect(byTestId('flasher-photos-panel')).not.toBeNull();
    expect(api.get).toHaveBeenCalledTimes(1);
  });

  it('lists the users and shows the assignments of the one picked', async () => {
    await render();

    expect(api.get).toHaveBeenCalledWith('/v1/flasher/assignments/');
    expect(keysOf('flasher-user').sort()).toEqual(['7', '8']);
    expect(byTestId('flasher-user-assignments')).toBeNull();

    await click('flasher-user', '7');

    expect(keysOf('flasher-assignment').sort()).toEqual(['41', '42']);
    // m.monteur holds the module - no hint.
    expect(byTestId('flasher-user-no-module')).toBeNull();
  });

  it('hints that a user without the module can only load', async () => {
    await render();
    await click('flasher-user', '8');

    expect(byTestId('flasher-user-no-module')).not.toBeNull();
    expect(keysOf('flasher-assignment')).toEqual([]);
  });

  it('removes an assignment and reloads', async () => {
    await render();
    await click('flasher-user', '7');
    await click('flasher-assignment-remove', '41');

    expect(api.post).toHaveBeenCalledWith(
      '/v1/flasher/assignments/remove/',
      { ids: [41] },
      expect.any(Function),
      expect.any(Function),
    );
    expect(api.get).toHaveBeenCalledTimes(2);
  });

  it("switches a router's credentials by assigning it again", async () => {
    await render();
    await click('flasher-user', '7');
    await click('flasher-assignment-credentials', '42');

    expect(api.post).toHaveBeenCalledWith(
      '/v1/flasher/assignments/',
      {
        user: 7,
        profiles: [],
        routers: ['6009511745'],
        include_credentials: true,
      },
      expect.any(Function),
      expect.any(Function),
    );
  });

  it('assigns the picked profiles and routers with credentials', async () => {
    await render();
    await click('flasher-user', '8');
    await click('flasher-assign-open');

    expect(byTestId('flasher-assign-submit')).toHaveProperty('disabled', true);
    await click('flasher-pick-profile', 'b15aa204-d87b-4499-b547-9a2bf6bc0aca');
    await click('flasher-assign-tab-option', 'routers');
    await click('flasher-pick-router', '6009511745');
    await click('flasher-assign-submit');

    expect(api.post).toHaveBeenCalledWith(
      '/v1/flasher/assignments/',
      {
        user: 8,
        profiles: ['b15aa204-d87b-4499-b547-9a2bf6bc0aca'],
        routers: ['6009511745'],
        include_credentials: true,
      },
      expect.any(Function),
      expect.any(Function),
    );
    // Closed after saving.
    expect(byTestId('flasher-assign-modal')).toBeNull();
  });
});
