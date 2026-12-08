// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const api = vi.hoisted(() => ({
  answers: {} as Record<string, unknown>,
  urls: [] as string[],
  onOpenCount: undefined as ((count: number) => void) | undefined,
}));
const AUTH = {};

vi.mock('../axiosConfig', () => ({
  default: {
    perform_get: (
      _auth: unknown,
      url: string,
      ok: (response: unknown) => void,
    ) => {
      api.urls.push(url);
      ok({ data: api.answers[url] ?? {} });
    },
  },
}));
vi.mock('../../hooks/CoreAuthProvider', () => ({ useAuth: () => AUTH }));
// The panels fetch on their own - here only which of them a tab mounts counts.
vi.mock('./StaffAccessRequests', () => ({
  default: () => <div data-testid="staff-requests" />,
}));
vi.mock('./StaffMessaging', () => ({
  default: () => <div data-testid="staff-messaging" />,
}));
vi.mock('./StaffNotificationCases', () => ({
  default: ({ onOpenCount }: { onOpenCount?: (count: number) => void }) => {
    api.onOpenCount = onOpenCount;
    return <div data-testid="staff-notifications" />;
  },
}));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));

const { default: StaffAdminTabs, staffTabOf } =
  await import('./StaffAdminTabs');

describe('staffTabOf', () => {
  const tabOf = (query: string) => staffTabOf(new URLSearchParams(query));

  it('takes the tab of the URL', () => {
    expect(tabOf('')).toBe('users');
    expect(tabOf('tab=users')).toBe('users');
    expect(tabOf('tab=notifications')).toBe('notifications');
    expect(tabOf('tab=permissions')).toBe('permissions');
    expect(tabOf('tab=nonsense')).toBe('users');
  });

  it('opens the notifications for a linked case unless a tab is named', () => {
    expect(tabOf('case=7')).toBe('notifications');
    expect(tabOf('case=7&tab=users')).toBe('users');
  });
});

let container: HTMLDivElement;
let root: Root;
// The router's query, shown in the page (a render must not write outer variables).
const Search = () => <output data-testid="router-search">{useLocation().search}</output>;
const search = () => document.querySelector('[data-testid="router-search"]')?.textContent;

beforeEach(() => {
  api.answers = {};
  api.urls = [];
  api.onOpenCount = undefined;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const render = (entry: string, superuser = false) =>
  act(() =>
    root.render(
      <MemoryRouter initialEntries={[entry]}>
        <StaffAdminTabs
          users={<div data-testid="staff-users" />}
          permissions={
            superuser ? <div data-testid="staff-assign" /> : undefined
          }
          onRequestsChanged={() => {}}
        />
        <Search />
      </MemoryRouter>,
    ),
  );

const shown = (testId: string) =>
  container.querySelector(`[data-testid="${testId}"]`) !== null;

describe('StaffAdminTabs', () => {
  it('groups users with access requests, notifications with sending', () => {
    render('/staff/');
    expect(shown('staff-users')).toBe(true);
    expect(shown('staff-requests')).toBe(true);
    // Not opened yet: not mounted, nothing fetched.
    expect(shown('staff-notifications')).toBe(false);
    expect(shown('staff-messaging')).toBe(false);

    act(() =>
      (
        container.querySelector(
          '[data-testid="staff-tab-notifications"]',
        ) as HTMLElement
      ).click(),
    );
    expect(shown('staff-notifications')).toBe(true);
    expect(shown('staff-messaging')).toBe(true);
    expect(search()).toBe('?tab=notifications');
    // The users tab stays mounted (its filters and selection are kept).
    expect(shown('staff-users')).toBe(true);
  });

  it('opens the notifications tab for a linked case and keeps the case', () => {
    render('/staff/?case=7');
    expect(shown('staff-notifications')).toBe(true);
    expect(shown('staff-users')).toBe(false);

    act(() =>
      (
        container.querySelector(
          '[data-testid="staff-tab-users"]',
        ) as HTMLElement
      ).click(),
    );
    expect(search()).toBe('?case=7&tab=users');
    expect(shown('staff-users')).toBe(true);
  });

  it('shows the open cases on the notifications tab before it is opened', () => {
    api.answers['/v1/notification-case/open-count/'] = { open: 3 };
    render('/staff/');
    expect(api.urls).toEqual(['/v1/notification-case/open-count/']);
    expect(shown('staff-notifications')).toBe(false);
    const badge = container.querySelector(
      '[data-testid="staff-tab-notifications-count"]',
    );
    expect(badge?.textContent).toBe('3');
    expect(badge?.getAttribute('title')).toBe('staff_tab_open_cases');

    // Opened: the panel's summary keeps it current - a closed case lowers it.
    act(() =>
      (
        container.querySelector(
          '[data-testid="staff-tab-notifications"]',
        ) as HTMLElement
      ).click(),
    );
    act(() => api.onOpenCount?.(2));
    expect(badge?.textContent).toBe('2');
    act(() => api.onOpenCount?.(0));
    expect(shown('staff-tab-notifications-count')).toBe(false);
  });

  it('shows no badge without open cases', () => {
    api.answers['/v1/notification-case/open-count/'] = { open: 0 };
    render('/staff/');
    expect(shown('staff-tab-notifications-count')).toBe(false);
  });

  it('offers "Rechte vergeben" only with its panel (superusers)', () => {
    render('/staff/?tab=permissions', true);
    expect(shown('staff-tab-permissions')).toBe(true);
    expect(shown('staff-assign')).toBe(true);
    expect(shown('staff-users')).toBe(false);
  });

  it('opens the users for ?tab=permissions without the panel', () => {
    render('/staff/?tab=permissions');
    expect(shown('staff-tab-permissions')).toBe(false);
    expect(shown('staff-assign')).toBe(false);
    expect(shown('staff-users')).toBe(true);
  });
});
