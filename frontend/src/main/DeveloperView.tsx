import { Outlet } from 'react-router';

/**
 * "Entwickler" (sidebar hub, sidebarHubs.ts): the superuser tooling - Docker,
 * Legacy Import and WS Debug - one route each below /developer (CoreRoutes).
 * Their tabs, with the screen review, are the hub's (HubTabBar in AppLayout);
 * the old standalone paths redirect here.
 */
const DeveloperView = () => (
  <div data-testid="page-developer">
    <Outlet />
  </div>
);

export default DeveloperView;
