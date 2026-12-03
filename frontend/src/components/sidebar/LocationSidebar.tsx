import { useTranslation } from 'react-i18next';
import { useLocation as useRouterLocation } from 'react-router';
import { portalItemRule, routeRule, useAccess } from '../../main/access';
import { useProgeoRole } from '../../main/roleModel';
import { PORTAL_NAV_ITEMS, locationPagePath, portalItemFits } from '../../main/portalNav';
import type { LocationDetail } from '../../main/locationTypes';
import SidebarShell from './SidebarShell';
import {
  SidebarGroupLabel,
  SidebarLink,
  SidebarModuleGroup,
  SidebarModuleItem,
  SidebarPathIcon,
} from './SidebarLinks';
import { type ModuleItem, sidebarModuleGroups } from './sidebarModuleItems';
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

/**
 * "Objektverwaltung": object managers always (it is their /management/);
 * staff who may open the overview always (they work across accounts - they
 * may see no location of their own); everyone else only with more than one
 * location - a list of one is no overview. Hidden until the count is known,
 * so it never flashes in.
 */
export const showsVerwaltungLink = (
  canCreateLocation: boolean,
  locationCount: number | null,
  staffOverview = false,
) => canCreateLocation || staffOverview || (locationCount ?? 0) > 1;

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

/** "Objektverwaltung" and, for object managers, "Anlegen". */
const ManagementLinks = ({
  showVerwaltung,
  canCreateLocation,
  collapsed,
}: {
  showVerwaltung: boolean;
  canCreateLocation: boolean;
  collapsed: boolean;
}) => {
  const { t } = useTranslation();
  const { pathname } = useRouterLocation();
  const verwaltungPath = canCreateLocation
    ? '/management/'
    : '/location/overview/';
  return (
    <>
      {showVerwaltung && (
        <SidebarLink
          linkKey="verwaltung"
          to={verwaltungPath}
          active={pathname === verwaltungPath}
          global
          icon={<SidebarPathIcon d="M4 6h16M4 12h16M4 18h16" />}
          label={t('nav_verwaltung')}
          collapsed={collapsed}
        />
      )}
      {canCreateLocation && (
        <SidebarLink
          linkKey="anlegen"
          to="/create/"
          active={pathname === '/create/'}
          global
          icon={<SidebarPathIcon d="M12 5v14M5 12h14" />}
          label={t('nav_anlegen')}
          collapsed={collapsed}
        />
      )}
    </>
  );
};

/** "Alle Objekte": the location management, "Anlegen" and the cross-object modules. */
const AllObjectsGroup = ({
  showVerwaltung,
  canCreateLocation,
  objectItems,
  carriedLocation,
  collapsed,
}: {
  showVerwaltung: boolean;
  canCreateLocation: boolean;
  objectItems: ModuleItem[];
  carriedLocation: string | null;
  collapsed: boolean;
}) => {
  const { t } = useTranslation();
  const { pathname } = useRouterLocation();
  return (
    <>
      {(showVerwaltung ||
        canCreateLocation ||
        objectItems.some((item) => item.visible)) && (
        <SidebarGroupLabel
          label={t('nav_alle_objekte')}
          separated
          collapsed={collapsed}
        />
      )}
      <ManagementLinks
        showVerwaltung={showVerwaltung}
        canCreateLocation={canCreateLocation}
        collapsed={collapsed}
      />
      {objectItems.map((item) => (
        <SidebarModuleItem
          key={item.key}
          item={item}
          pathname={pathname}
          carriedLocation={carriedLocation}
          collapsed={collapsed}
        />
      ))}
    </>
  );
};

/** What the sidebar shows: the location in use, its badge and every visible link. */
const useSidebarNav = (
  portalLocation: LocationDetail | null,
  portalLocationId: number | null,
) => {
  const { t } = useTranslation();
  const { can, hasPermission, isStaffOrSuperuser } = useAccess();
  const role = useProgeoRole();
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

  // ProGeo-Admins (superusers) manage objects.
  const canCreateLocation =
    role === 'progeo-admin' && can(routeRule('/management/'));
  const showVerwaltung = showsVerwaltungLink(
    canCreateLocation,
    locationCount,
    isStaffOrSuperuser && can(routeRule('/location/overview/')),
  );
  return {
    location,
    openClusterCount,
    canCreateLocation,
    showVerwaltung,
    ...sidebarModuleGroups(t, can, canCreateLocation, locationCount),
    carriedLocation: selectedLocationParam(routerLocation.search, locationId),
  };
};

const SidebarNav = ({
  nav,
  collapsed,
}: {
  nav: ReturnType<typeof useSidebarNav>;
  collapsed: boolean;
}) => {
  const { t } = useTranslation();
  const { pathname } = useRouterLocation();
  const linkProps = {
    pathname,
    carriedLocation: nav.carriedLocation,
    collapsed,
  };
  return (
    <nav className="progeo-sidebar-nav" data-testid="sidebar-nav">
      {nav.location && (
        <LocationLinks
          location={nav.location}
          openClusterCount={nav.openClusterCount}
          collapsed={collapsed}
        />
      )}
      <AllObjectsGroup
        showVerwaltung={nav.showVerwaltung}
        canCreateLocation={nav.canCreateLocation}
        objectItems={nav.objectItems}
        carriedLocation={nav.carriedLocation}
        collapsed={collapsed}
      />
      <SidebarModuleGroup
        label={t('sidebar_group_admin')}
        items={nav.adminItems}
        {...linkProps}
      />
      <SidebarModuleGroup
        label={t('sidebar_group_tools')}
        items={nav.toolItems}
        {...linkProps}
      />
    </nav>
  );
};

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
