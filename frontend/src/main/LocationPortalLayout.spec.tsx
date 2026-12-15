// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const state = vi.hoisted(() => ({
  location: {
    id: 5,
    project_id: 4711,
    name: 'Parkhaus Nord',
    address: 'Hauptstraße 1',
    plz: '12345',
    city: 'Musterstadt',
    project_type: 10,
  } as Record<string, unknown>,
  staff: true,
  // An HTTP status the location request fails with (null: it loads).
  errorStatus: null as number | null,
  enqueue: vi.fn(),
  // /project/4711/... by default; { id: '5' } is the pk URL /location/5/...
  params: { projectId: '4711' } as Record<string, string>,
  pathname: '/project/4711/status',
  navigate: vi.fn(),
  // The location ids the layout recorded as visited (useRecordVisit).
  visits: [] as number[],
}));

vi.mock('react-router', () => ({
  useParams: () => state.params,
  useLocation: () => ({ pathname: state.pathname, search: '?plan=3', hash: '' }),
  useNavigate: () => state.navigate,
  Outlet: () => <div data-testid="outlet" />,
  Link: ({ to, children, ...rest }: { to: string; children: unknown }) => (
    <a href={to} {...rest}>
      {children as never}
    </a>
  ),
}));
vi.mock('../../hooks/CoreAuthProvider.tsx', () => ({ useAuth: () => ({ user: {} }) }));
vi.mock('notistack', () => ({ useSnackbar: () => ({ enqueueSnackbar: state.enqueue }) }));
vi.mock('../axiosConfig', () => ({
  default: {
    perform_get: (
      _auth: unknown,
      url: string,
      ok: (response: unknown) => void,
      fail: (error: unknown) => void,
    ) =>
      // By its project number - or by pk.
      url !== (state.params.projectId ? '/v1/location/project/4711/' : '/v1/location/5/')
        ? fail({ message: 'unexpected url', response: { status: 500, data: {} } })
        : state.errorStatus == null
        ? ok({ data: state.location })
        : fail({ message: 'x', response: { status: state.errorStatus, data: {} } }),
  },
}));
vi.mock('./favorites', () => ({
  isStaffUser: () => state.staff,
  useRecordVisit: (locationId: number) => state.visits.push(locationId),
}));
// The shell's other parts don't matter here.
vi.mock('../components/sidebar/LocationSidebar', () => ({ default: () => null }));
vi.mock('../components/topbar/TopBar', () => ({ default: () => null }));
vi.mock('./EscalationBanner', () => ({ default: () => null }));
vi.mock('./FavoritesBar', () => ({ default: () => null }));
vi.mock('./LocationGroupBar', () => ({ default: () => null }));
vi.mock('./ImpersonationBanner', () => ({ default: () => null }));
vi.mock('./FavoriteStar', () => ({ default: () => <span data-testid="favorite-star" /> }));
vi.mock('./LocationAdminActions', () => ({ default: () => <span data-testid="admin-actions" /> }));

const { default: LocationPortalLayout } = await import('./LocationPortalLayout');

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  state.staff = true;
  state.errorStatus = null;
  state.enqueue.mockReset();
  state.params = { projectId: '4711' };
  state.pathname = '/project/4711/status';
  state.navigate.mockReset();
  state.visits = [];
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const title = () => container.querySelector('[data-testid="portal-location-title"]');

describe('LocationPortalLayout', () => {
  it('names the object next to its star - with project number, product and address', () => {
    act(() => root.render(<LocationPortalLayout />));
    expect(container.querySelector('[data-testid="favorite-star"]')).not.toBeNull();
    const lines = [...title()!.children].map((line) => line.textContent);
    expect(lines[0]).toBe('Parkhaus Nord');
    expect(lines[1]).toMatch(/^#4711 · \S/);
    expect(lines[2]).toBe('Hauptstraße 1, 12345 Musterstadt');
  });

  it('names the object for customers too - with their own star', () => {
    state.staff = false;
    act(() => root.render(<LocationPortalLayout />));
    expect(container.querySelector('[data-testid="favorite-star"]')).not.toBeNull();
    expect(title()!.textContent).toContain('Parkhaus Nord');
  });

  it('falls back to the project number without a name, and leaves out what is missing', () => {
    state.location = { id: 5, project_id: 4711, name: null };
    act(() => root.render(<LocationPortalLayout />));
    expect([...title()!.children].map((line) => line.textContent)).toEqual(['4711', '#4711']);
  });

  it('shows the outlet, not the no-access notice, for a location the user may see', () => {
    act(() => root.render(<LocationPortalLayout />));
    expect(container.querySelector('[data-testid="outlet"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="location-no-access"]')).toBeNull();
  });

  it.each([403, 404])('shows the no-access notice instead of the tabs on %i', (status) => {
    state.errorStatus = status;
    act(() => root.render(<LocationPortalLayout />));
    expect(container.querySelector('[data-testid="location-no-access"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="outlet"]')).toBeNull();
    expect(container.querySelector('[data-testid="location-portal-loading"]')).toBeNull();
    expect(container.querySelector('[data-testid="portal-location-title"]')).toBeNull();
    expect(container.querySelector('[data-testid="location-no-access-home"]')?.getAttribute('href')).toBe('/');
  });

  it('toasts a 404 itself - a 403 gets its toast from axiosConfig', () => {
    state.errorStatus = 404;
    act(() => root.render(<LocationPortalLayout />));
    expect(state.enqueue).toHaveBeenCalledTimes(1);
    expect(state.enqueue.mock.calls[0][1]).toEqual({ variant: 'error' });
  });

  it('shows no tabs for other errors either - without a pk they would ask for /v1/location/NaN/...', () => {
    state.errorStatus = 500;
    act(() => root.render(<LocationPortalLayout />));
    expect(container.querySelector('[data-testid="location-no-access"]')).toBeNull();
    expect(container.querySelector('[data-testid="location-load-failed"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="outlet"]')).toBeNull();
    expect(state.enqueue).toHaveBeenCalledTimes(1);
  });

  it('loads the location again on "Erneut versuchen"', () => {
    state.errorStatus = 502;
    act(() => root.render(<LocationPortalLayout />));
    state.errorStatus = null;
    act(() =>
      container.querySelector<HTMLButtonElement>('[data-testid="location-load-retry"]')!.click(),
    );
    expect(container.querySelector('[data-testid="location-load-failed"]')).toBeNull();
    expect(container.querySelector('[data-testid="outlet"]')).not.toBeNull();
    expect(title()!.textContent).toContain('#4711');
  });

  it('forwards the pk URL of the main location to its project number, same page', () => {
    state.params = { id: '5' };
    state.pathname = '/location/5/analysis';
    state.location = { ...state.location, project_main: true };
    act(() => root.render(<LocationPortalLayout />));
    expect(state.navigate).toHaveBeenCalledWith('/project/4711/analysis?plan=3', { replace: true });
  });

  it('opens a location its number does not lead to (a duplicate) by pk', () => {
    state.params = { id: '5' };
    state.pathname = '/location/5/status';
    state.location = { ...state.location, project_main: false };
    act(() => root.render(<LocationPortalLayout />));
    expect(state.navigate).not.toHaveBeenCalled();
    expect(container.querySelector('[data-testid="outlet"]')).not.toBeNull();
    expect(title()!.textContent).toContain('#4711');
  });

  it('records the visit once the location is loaded - not before, not without access', () => {
    act(() => root.render(<LocationPortalLayout />));
    expect(state.visits[0]).toBeNaN();
    expect(state.visits[state.visits.length - 1]).toBe(5);

    state.visits = [];
    state.errorStatus = 404;
    act(() => root.render(<LocationPortalLayout key="other" />));
    expect(state.visits.every((id) => Number.isNaN(id))).toBe(true);
  });

  it('stacks sidebar and content once the window gets narrow - together with the sidebar, not only on the first render', () => {
    const setWidth = (value: number) =>
      Object.defineProperty(window, 'innerWidth', { configurable: true, value });
    const layout = () => container.querySelector('[data-testid="location-portal"]')!;
    setWidth(1280);
    try {
      act(() => root.render(<LocationPortalLayout />));
      expect(layout().classList.contains('portal-layout--mobile')).toBe(false);
      // A phone turned upright / a narrower window: the sidebar is a top bar now.
      setWidth(400);
      act(() => window.dispatchEvent(new Event('resize')));
      expect(layout().classList.contains('portal-layout--mobile')).toBe(true);
      setWidth(1280);
      act(() => window.dispatchEvent(new Event('resize')));
      expect(layout().classList.contains('portal-layout--mobile')).toBe(false);
    } finally {
      setWidth(1024);
    }
  });
});
