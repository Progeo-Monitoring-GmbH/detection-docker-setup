import { useTranslation } from 'react-i18next';
import { useLocation as useRouterLocation } from 'react-router';
import { portalItemRule, useAccess } from '../../main/access';
import { PORTAL_NAV_ITEMS, locationPagePath, portalItemFits } from '../../main/portalNav';
import type { LocationDetail } from '../../main/locationTypes';
import SidebarShell from './SidebarShell';
import {
  SidebarGroupLabel,
  SidebarHubGroup,
  SidebarLink,
  SidebarPathIcon,
} from './SidebarLinks';
import { hubPathOf, useHubGroups } from './useHubGroups';
import {
  useLocationCount,
  useOpenClusterCount,
  useSidebarLocation,
} from './useLocationSidebarData';

type LocationSidebarProps = {
  /** The open location (portal routes) - null everywhere else. */
  location?: LocationDetail | null;
  locationId?: number | null;
};

/**
 * The selected location to carry along: ?location=<pk> of the current URL
 * (device overview, Lageplan wizard, ...), else the open portal location.
 */
export const selectedLocationParam = (
  search: string,
  locationId: number | null,
) => {
  const param = new URLSearchParams(search).get('location');
  if (param && /^\d+$/.test(param)) {
    return param;
  }
  // NaN while the portal's location loads.
  return locationId != null && Number.isFinite(locationId)
    ? String(locationId)
    : null;
};

/** The open location's own pages, captioned with its name. */
const LocationLinks = ({
  location,
  openClusterCount,
  collapsed,
}: {
  location: LocationDetail;
  openClusterCount: number | null;
  collapsed: boolean;
}) => {
  const { t } = useTranslation();
  const { can } = useAccess();
  const { pathname } = useRouterLocation();
  // The routes are guarded by the same rules (access.ts) - an item shows
  // exactly when its page opens; a product's own page only for its locations.
  const visibleItems = PORTAL_NAV_ITEMS.filter(
    (item) =>
      can(portalItemRule(item)) &&
      portalItemFits(item, location.project_type),
  );
  return (
    <>
      <SidebarGroupLabel
        label={location.name ?? ''}
        separated={false}
        collapsed={collapsed}
      />
      {visibleItems.map((item) => {
        // /project/<project_id>/<segment> - the location is loaded here.
        const path = locationPagePath(location, item.segment);
        return (
          <SidebarLink
            key={item.key}
            linkKey={item.key}
            to={path}
            active={pathname === path}
            global={false}
            icon={<SidebarPathIcon d={item.icon} />}
            label={t(item.labelKey)}
            badge={item.key === 'status' ? openClusterCount : null}
            collapsed={collapsed}
          />
        );
      })}
    </>
  );
};

/** What the sidebar shows: the location in use, its badge and the hubs. */
const useSidebarNav = (
  portalLocation: LocationDetail | null,
  portalLocationId: number | null,
) => {
  const { hasPermission } = useAccess();
  const routerLocation = useRouterLocation();
  const { location, locationId } = useSidebarLocation(
    portalLocation,
    portalLocationId,
  );
  const openClusterCount = useOpenClusterCount(
    locationId,
    hasPermission('module_measurements_enabled'),
  );
  const locationCount = useLocationCount(
    hasPermission('module_locations_enabled'),
  );
  return {
    location,
    openClusterCount,
    hubGroups: useHubGroups(locationCount),
    hubPath: hubPathOf(routerLocation.pathname),
    carriedLocation: selectedLocationParam(routerLocation.search, locationId),
  };
};

const SidebarNav = ({
  nav,
  collapsed,
}: {
  nav: ReturnType<typeof useSidebarNav>;
  collapsed: boolean;
}) => (
  <nav className="progeo-sidebar-nav" data-testid="sidebar-nav">
    {nav.location && (
      <LocationLinks
        location={nav.location}
        openClusterCount={nav.openClusterCount}
        collapsed={collapsed}
      />
    )}
    {nav.hubGroups.map((group) => (
      <SidebarHubGroup
        key={group.key}
        group={group}
        separated
        hubPath={nav.hubPath}
        carriedLocation={nav.carriedLocation}
        collapsed={collapsed}
      />
    ))}
  </nav>
);

/**
 * The app's sidebar, ported from the "Portal v2" mockup's <aside> (ProGeo
 * Portal v2.dc.html, ~line 40-66 for markup, ~line 1499 for the navDefs data
 * this is built from). Mounted by LocationPortalLayout (with the open
 * location's tabs on top) and by AppLayout for every other route (without).
 *
 * Visibility of every item is its route's rule in access.ts - the same rule
 * guards the page itself.
 */
const LocationSidebar = ({
  location: portalLocation = null,
  locationId: portalLocationId = null,
}: LocationSidebarProps) => {
  const { t } = useTranslation();
  const nav = useSidebarNav(portalLocation, portalLocationId);
  return (
    <SidebarShell
      width={248}
      subtitle={t('nav_portal_title')}
      toggleLabel={t('nav_menu_toggle')}
      closeLabel={t('nav_menu_close')}
      collapseLabel={t('nav_sidebar_collapse')}
      expandLabel={t('nav_sidebar_expand')}
    >
      {({ collapsed }) => <SidebarNav nav={nav} collapsed={collapsed} />}
    </SidebarShell>
  );
};

export default LocationSidebar;
