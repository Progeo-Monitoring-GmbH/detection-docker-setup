import { useTranslation } from 'react-i18next';
import { routeRule, useAccess } from '../../main/access';
import { useProgeoRole } from '../../main/roleModel';
import { type Hub, hubPathOf, resolveHubGroups } from './sidebarHubs';

/**
 * The sidebar's hubs with the pages this user may open. `locationCount`
 * decides only the customers' "Objektverwaltung" (sidebarHubs.ts).
 */
export const useHubGroups = (locationCount: number | null) => {
  const { t } = useTranslation();
  const { can, isStaffOrSuperuser } = useAccess();
  const role = useProgeoRole();
  // ProGeo-Admins (superusers) manage objects.
  const canCreateLocation =
    role === 'progeo-admin' && can(routeRule('/management/'));
  return resolveHubGroups(t, can, {
    canCreateLocation,
    locationCount,
    staffOverview: isStaffOrSuperuser && can(routeRule('/location/overview/')),
  });
};

/** The hub of the page at `hubPath` (hubPathOf) - its pages or its action. */
export const hubOfPath = (hubs: Hub[], hubPath: string | null) =>
  hubPath == null
    ? null
    : (hubs.find(
        (hub) =>
          hub.pages.some((page) => page.to === hubPath) ||
          hub.action?.to === hubPath,
      ) ?? null);

export { hubPathOf };
