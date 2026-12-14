// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// Which routes the user may open (by path) - all unless listed in `denied`.
const access = vi.hoisted(() => ({
  denied: new Set<string>(),
  superuser: true,
}));
vi.mock('../../main/access', () => ({
  useAccess: () => ({
    can: (rule: string) => !access.denied.has(rule),
    isStaffOrSuperuser: true,
  }),
  routeRule: (route: string) => route,
  CUSTOMER_ADMIN: 'customer-admin',
}));
vi.mock('../../main/roleModel', () => ({
  useProgeoRole: () => (access.superuser ? 'progeo-admin' : 'staff'),
}));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));

const { default: HubTabBar } = await import('./HubTabBar');

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  access.denied = new Set(['customer-admin']);
  access.superuser = true;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const render = (url: string) =>
  act(() => {
    root.render(
      <MemoryRouter initialEntries={[url]}>
        <HubTabBar />
      </MemoryRouter>,
    );
  });

const tabs = () =>
  Array.from(
    container.querySelectorAll('[data-testid="hub-tabs-option"]'),
  ).map((option) => option.getAttribute('data-test-key'));

describe('HubTabBar', () => {
  it("shows the tabs of the current page's hub", () => {
    render('/staff/production/');

    expect(tabs()).toEqual([
      'production',
      'factory-sensors',
      'measuring-modules',
      'manusensor',
      'manusensor-production',
    ]);
    expect(
      container.querySelector('[data-testid="hub-tab-bar"]')?.getAttribute('data-test-key'),
    ).toBe('dm');
  });

  it('shows only the pages the user may open', () => {
    access.denied.add('/insights/databases/');
    render('/escalations/12');

    expect(tabs()).toEqual(['alarm-report', 'escalations']);
  });

  it('shows nothing on a page with its own sidebar entry', () => {
    render('/staff/thresholds/');

    expect(container.querySelector('[data-testid="hub-tab-bar"]')).toBeNull();
  });

  it('shows nothing where the user may open a single page of the hub', () => {
    access.denied.add('/insights/activity/');
    render('/staff/');

    expect(container.querySelector('[data-testid="hub-tab-bar"]')).toBeNull();
  });

  it('shows nothing outside the hubs', () => {
    render('/location/12/status');

    expect(container.innerHTML).toBe('');
  });

  it("offers object managers the hub's action", () => {
    render('/management/');

    expect(tabs()).toEqual(['verwaltung', 'location', 'map']);
    expect(
      container.querySelector('[data-testid="hub-action"]')?.getAttribute('href'),
    ).toBe('/create/');
  });

  it('offers no action to anyone else', () => {
    access.superuser = false;
    render('/map/');

    expect(tabs()).toEqual(['location', 'map']);
    expect(container.querySelector('[data-testid="hub-action"]')).toBeNull();
  });
});
