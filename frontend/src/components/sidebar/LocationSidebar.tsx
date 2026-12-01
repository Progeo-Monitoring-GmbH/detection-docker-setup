import {
  type ReactNode,
  useEffect,
  useState,
} from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation as useRouterLocation } from 'react-router';
import {
  Activity,
  Calendar3,
  ClipboardCheck,
  Database,
  DatabaseCheck,
  Images,
  ExclamationTriangle,
  Gear,
  Geo,
  GraphUp,
  Hdd,
  Layers,
  LightningCharge,
  ListCheck,
  People,
  Rulers,
  Plug,
  Sliders,
  Terminal,
} from 'react-bootstrap-icons';
import { useAuth } from '../../../hooks/CoreAuthProvider.tsx';
import axiosConfig from '../../axiosConfig';
import { CUSTOMER_ADMIN, portalItemRule, routeRule, useAccess } from '../../main/access';
import { useProgeoRole } from '../../main/roleModel';
import { PORTAL_NAV_ITEMS, locationPagePath, openLocationId } from '../../main/portalNav';
import type { LocationDetail } from '../../main/locationTypes';
import { repeatedTestId } from '../../testIds';
import SidebarShell from './SidebarShell';
import { useLatestRef } from '../ui/useLatestRef';

type LocationSidebarProps = {
  /** The open location (portal routes) - null everywhere else. */
  location?: LocationDetail | null;
  locationId?: number | null;
};

type ModuleItem = {
  key: string;
  label: string;
  icon: typeof Geo;
  to: string;
  visible: boolean;
  /** The page selects a location by ?location= - the link carries the selected one. */
  carriesLocation?: boolean;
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
  return locationId != null && Number.isFinite(locationId) ? String(locationId) : null;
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
  const auth = useAuth();
  const { can, hasPermission, isStaffOrSuperuser } = useAccess();
  const role = useProgeoRole();
  const routerLocation = useRouterLocation();
  // The requests below run per location - `auth` changes with the path.
  const authRef = useLatestRef(auth);

  // Outside the portal a page may still show one location by ?location=
  // (/device/overview?location=12, the checklist, the Lageplan wizard): its
  // links (Status, Objektinfos, ...) are there too. Shown once the location
  // has loaded - a location the user can't open gets no links.
  const queryLocationId =
    portalLocationId == null
      ? openLocationId(routerLocation.pathname, routerLocation.search)
      : null;
  const [queryLocation, setQueryLocation] = useState<LocationDetail | null>(null);
  useEffect(() => {
    if (queryLocationId == null) {
      return;
    }
    void axiosConfig.perform_get(
      authRef.current,
      `/v1/location/${queryLocationId}/`,
      (response) => setQueryLocation((response?.data || null) as LocationDetail | null),
      () => setQueryLocation(null),
    );
  }, [queryLocationId, authRef]);
  const location =
    portalLocation ??
    (queryLocationId != null && queryLocation?.id === queryLocationId ? queryLocation : null);
  const locationId = portalLocationId ?? (location ? queryLocationId : null);

  // The open alarm clusters of the location they were counted for.
  const [clusterCount, setClusterCount] = useState<{
    locationId: number;
    count: number | null;
  } | null>(null);

  // Once per location: hasPermission is a new function on every render, and
  // `auth` changes with the path - neither is a reason to ask again.
  const canSeeMeasurements = hasPermission('module_measurements_enabled');
  const openClusterCount =
    locationId && canSeeMeasurements && clusterCount?.locationId === locationId
      ? clusterCount.count
      : null;
  useEffect(() => {
    if (!locationId || !canSeeMeasurements) {
      return;
    }
    void axiosConfig.perform_get(
      authRef.current,
      `/v1/alarm/clusters/?location=${locationId}&days=90`,
      (response) => {
        const clusters = (response?.data?.clusters || []) as {
          state: string;
        }[];
        setClusterCount({
          locationId,
          count: clusters.filter((cluster) => cluster.state !== 'geloest')
            .length,
        });
      },
      () => setClusterCount({ locationId, count: null }),
    );
  }, [canSeeMeasurements, locationId, authRef]);

  // The routes are guarded by the same rules (access.ts) - an item shows
  // exactly when its page opens.
  const visibleItems = PORTAL_NAV_ITEMS.filter((item) =>
    can(portalItemRule(item)),
  );
  // ProGeo-Admins (superusers) manage objects.
  const canCreateLocation =
    role === 'progeo-admin' && can(routeRule('/management/'));
  const verwaltungPath = canCreateLocation
    ? '/management/'
    : '/location/overview/';

  const [fetchedLocationCount, setLocationCount] = useState<number | null>(
    null,
  );

  // Everyone's location count: the "Objektverwaltung" list is pointless for
  // a single location. Once per login - not on every path change.
  const canListLocations = hasPermission('module_locations_enabled');
  const locationCount = canListLocations ? fetchedLocationCount : null;
  useEffect(() => {
    if (!canListLocations) {
      return;
    }
    void axiosConfig.perform_get(
      authRef.current,
      '/v1/location/min/',
      (response) =>
        setLocationCount(((response?.data || []) as unknown[]).length),
      () => setLocationCount(null),
    );
  }, [canListLocations, authRef]);
  const showVerwaltung = showsVerwaltungLink(
    canCreateLocation,
    locationCount,
    isStaffOrSuperuser && can(routeRule('/location/overview/')),
  );

  // Cross-object modules, listed under "Alle Objekte". The location list is
  // only extra for object managers - everyone else's "Verwaltung" link above
  // already leads there.
  const objectItems: ModuleItem[] = [
    {
      key: 'location',
      label: t('sidebar_locations'),
      icon: Geo,
      to: '/location/overview/',
      visible:
        canCreateLocation &&
        can(routeRule('/location/overview/')) &&
        (locationCount ?? 0) > 1,
    },
    {
      key: 'device',
      label: t('sidebar_devices'),
      icon: Hdd,
      to: '/device/overview',
      visible: can(routeRule('/device/overview')),
      carriesLocation: true,
    },
    {
      // Staff tool: devices/locations in need of attention (type, chip ID,
      // 24 h activity, missing Lageplan, dead/unused).
      key: 'device-statistics',
      label: t('sidebar_device_statistics'),
      icon: GraphUp,
      to: '/device/statistics/',
      visible: can(routeRule('/device/statistics/')),
    },
    {
      // Staff: "is the location ready?" - its checklist and score.
      key: 'checklist',
      label: t('sidebar_checklist'),
      icon: ListCheck,
      to: '/checklist/location/',
      visible: can(routeRule('/checklist/location/')),
      carriesLocation: true,
    },
    {
      key: 'alarm-report',
      label: t('sidebar_reports'),
      icon: Calendar3,
      to: '/alarms/report/',
      visible: can(routeRule('/alarms/report/')),
    },
    {
      // Every staff user sees the escalations; only superusers open them.
      key: 'escalations',
      label: t('sidebar_escalations'),
      icon: ExclamationTriangle,
      to: '/escalations/',
      visible: can(routeRule('/escalations/')),
    },
  ];

  const adminItems: ModuleItem[] = [
    {
      key: 'staff',
      // Customer admins: the users of their own account.
      label: can(CUSTOMER_ADMIN) ? t('staff_title_customer') : t('sidebar_staff_admin'),
      icon: People,
      to: '/staff/',
      visible: can(routeRule('/staff/')),
    },
    {
      // The screenshots of a build (e2e_screenshots) and their review comments.
      key: 'screen-review',
      label: t('sidebar_screen_review'),
      icon: Images,
      to: '/review/screens/',
      visible: can(routeRule('/review/screens/')),
    },
    {
      // The findings of fine_tune_thresholds - pick and apply alarm thresholds.
      key: 'threshold-fine-tune',
      label: t('sidebar_threshold_fine_tune'),
      icon: Sliders,
      to: '/staff/thresholds/',
      visible: can(routeRule('/staff/thresholds/')),
    },
    {
      // dm sensors: factory values (R_Werk) and the manuSensor site measurements.
      key: 'factory-sensors',
      label: t('sidebar_factory_sensors'),
      icon: Rulers,
      to: '/staff/sensors/',
      visible: can(routeRule('/staff/sensors/')),
    },
    {
      // The production record dm: progress, bad values, QS check, rolls.
      key: 'production',
      label: t('sidebar_production'),
      icon: ClipboardCheck,
      to: '/staff/production/',
      visible: can(routeRule('/staff/production/')),
    },
    {
      // The detected disturbance / leak events, rated by staff.
      key: 'measure_events',
      label: t('sidebar_measure_events'),
      // Potential events - not the Activity of the usage sessions below.
      icon: LightningCharge,
      to: '/staff/measure-events/',
      visible: can(routeRule('/staff/measure-events/')),
    },
    {
      // How the project databases are used - which are dead.
      key: 'database-usage',
      label: t('sidebar_database_usage'),
      icon: DatabaseCheck,
      to: '/insights/databases/',
      visible: can(routeRule('/insights/databases/')),
    },
    {
      // The usage sessions of the (consenting) users.
      key: 'user-activity',
      label: t('sidebar_user_activity'),
      icon: Activity,
      to: '/insights/activity/',
      visible: can(routeRule('/insights/activity/')),
    },
    {
      // SMTP/Modbus/SMS/messenger - system-wide, not per location.
      key: 'schnittstelle',
      label: t('nav_schnittstelle'),
      icon: Plug,
      to: '/interface/',
      visible: can(routeRule('/interface/')),
    },
    {
      key: 'backup',
      label: t('sidebar_backup'),
      icon: Database,
      to: '/backup/overview/',
      visible: can(routeRule('/backup/overview/')),
    },
    {
      key: 'admin-panel',
      label: t('sidebar_admin_panel'),
      icon: Gear,
      to: '/admin/panel/',
      visible: can(routeRule('/admin/panel/')),
    },
  ];

  const toolItems: ModuleItem[] = [
    {
      key: 'lageplan',
      label: t('sidebar_lageplan_wizard'),
      icon: Layers,
      to: '/site-plan/wizard/',
      visible: can(routeRule('/site-plan/wizard/')),
      carriesLocation: true,
    },
    {
      key: 'map',
      label: t('sidebar_map'),
      icon: Geo,
      to: '/map/',
      visible: can(routeRule('/map/')),
    },
    {
      // Docker, Legacy Import, WS Debug and Dev - tabs of DeveloperView.
      key: 'developer',
      label: t('sidebar_developer'),
      icon: Terminal,
      to: '/developer/',
      visible: can(routeRule('/developer')),
    },
  ];

  const carriedLocation = selectedLocationParam(
    routerLocation.search,
    locationId,
  );

  const isActivePrefix = (to: string) => {
    const prefix = to.endsWith('/') ? to : `${to}/`;
    return (
      routerLocation.pathname === to ||
      routerLocation.pathname.startsWith(prefix)
    );
  };

  const renderIcon = (d: string) => (
    <svg
      width="17"
      height="17"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="progeo-sidebar-svg"
    >
      <path d={d} />
    </svg>
  );

  /**
   * A nav link: icon and label - folded only the icon, the label as its
   * tooltip and accessible name; a badge becomes a dot on the icon. Its look,
   * hover and active state: .progeo-sidebar-item (Sidebar.css).
   */
  const renderLink = ({
    key,
    to,
    active,
    global,
    icon,
    label,
    badge,
    collapsed,
  }: {
    key: string;
    to: string;
    active: boolean;
    global: boolean;
    icon: ReactNode;
    label: string;
    badge?: number | null;
    collapsed: boolean;
  }) => (
    <Link
      key={key}
      to={to}
      className="progeo-sidebar-item"
      data-global={global ? 'true' : 'false'}
      data-collapsed={collapsed ? 'true' : 'false'}
      aria-current={active ? 'page' : undefined}
      title={collapsed ? label : undefined}
      aria-label={collapsed ? label : undefined}
      {...repeatedTestId('sidebar-link', key)}
    >
      <span className="progeo-sidebar-item-main">
        <span className="progeo-sidebar-item-icon">{icon}</span>
        {!collapsed && (
          <span className="progeo-sidebar-item-label">{label}</span>
        )}
      </span>
      {badge != null &&
        badge > 0 &&
        (collapsed ? (
          <span
            aria-hidden="true"
            className="progeo-sidebar-badge-dot"
            {...repeatedTestId('sidebar-link-badge', key)}
          />
        ) : (
          <span
            className="progeo-sidebar-badge"
            {...repeatedTestId('sidebar-link-badge', key)}
          >
            {badge}
          </span>
        ))}
    </Link>
  );

  const renderModuleItem = (item: ModuleItem, collapsed: boolean) => {
    if (!item.visible) {
      return null;
    }
    const Icon = item.icon;
    return renderLink({
      key: item.key,
      to:
        item.carriesLocation && carriedLocation
          ? `${item.to}?location=${encodeURIComponent(carriedLocation)}`
          : item.to,
      active: isActivePrefix(item.to),
      global: true,
      icon: <Icon size={17} className="progeo-sidebar-svg" />,
      label: item.label,
      collapsed,
    });
  };

  /** A group caption - folded a plain divider. */
  const renderGroupLabel = (
    label: string,
    separated: boolean,
    collapsed: boolean,
  ) =>
    collapsed ? (
      separated && (
        <div aria-hidden="true" className="progeo-sidebar-group-divider" />
      )
    ) : (
      <div
        className={
          separated
            ? 'progeo-sidebar-group-label progeo-sidebar-group-label--separated'
            : 'progeo-sidebar-group-label'
        }
      >
        {label}
      </div>
    );

  const renderModuleGroup = (
    label: string,
    items: ModuleItem[],
    collapsed: boolean,
  ) =>
    items.some((item) => item.visible) && (
      <>
        {renderGroupLabel(label, true, collapsed)}
        {items.map((item) => renderModuleItem(item, collapsed))}
      </>
    );

  const renderNav = (collapsed: boolean) => (
    <nav className="progeo-sidebar-nav" data-testid="sidebar-nav">
      {location && (
        <>
          {renderGroupLabel(location.name ?? '', false, collapsed)}
          {visibleItems.map((item) => {
            // /project/<project_id>/<segment> - the location is loaded here.
            const path = locationPagePath(location, item.segment);
            return renderLink({
              key: item.key,
              to: path,
              active: routerLocation.pathname === path,
              global: false,
              icon: renderIcon(item.icon),
              label: t(item.labelKey),
              badge: item.key === 'status' ? openClusterCount : null,
              collapsed,
            });
          })}
        </>
      )}

      {(showVerwaltung ||
        canCreateLocation ||
        objectItems.some((item) => item.visible)) &&
        renderGroupLabel(t('nav_alle_objekte'), true, collapsed)}
      {showVerwaltung &&
        renderLink({
          key: 'verwaltung',
          to: verwaltungPath,
          active: routerLocation.pathname === verwaltungPath,
          global: true,
          icon: renderIcon('M4 6h16M4 12h16M4 18h16'),
          label: t('nav_verwaltung'),
          collapsed,
        })}
      {canCreateLocation &&
        renderLink({
          key: 'anlegen',
          to: '/create/',
          active: routerLocation.pathname === '/create/',
          global: true,
          icon: renderIcon('M12 5v14M5 12h14'),
          label: t('nav_anlegen'),
          collapsed,
        })}
      {objectItems.map((item) => renderModuleItem(item, collapsed))}

      {renderModuleGroup(t('sidebar_group_admin'), adminItems, collapsed)}
      {renderModuleGroup(t('sidebar_group_tools'), toolItems, collapsed)}
    </nav>
  );

  return (
    <SidebarShell
      width={248}
      subtitle={t('nav_portal_title')}
      toggleLabel={t('nav_menu_toggle')}
      closeLabel={t('nav_menu_close')}
      collapseLabel={t('nav_sidebar_collapse')}
      expandLabel={t('nav_sidebar_expand')}
    >
      {({ collapsed }) => renderNav(collapsed)}
    </SidebarShell>
  );
};

export default LocationSidebar;
