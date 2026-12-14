import type { TFunction } from 'i18next';
import {
  Activity,
  Bell,
  Bluetooth,
  Broadcast,
  Buildings,
  Calendar3,
  ClipboardCheck,
  Cpu,
  Database,
  DatabaseCheck,
  Images,
  Key,
  ExclamationTriangle,
  Gear,
  Geo,
  GraphUp,
  Hdd,
  Layers,
  LightningCharge,
  List,
  ListCheck,
  People,
  Rulers,
  Plug,
  Router,
  Server,
  ShieldLock,
  Sliders,
  Terminal,
} from 'react-bootstrap-icons';
import { type AccessRule, CUSTOMER_ADMIN, routeRule } from '../../main/access';

/**
 * The global pages of the sidebar, bundled into hubs: one sidebar link per
 * hub, its pages as tabs over the page (HubTabBar). The pages keep their own
 * URLs and route guards - a hub only groups them.
 *
 * A hub of which the user may open a single page stays that page's own link
 * (its former caption and icon, no tab bar) - customers and most staff see
 * the sidebar they knew; superusers get the hubs.
 */

/** What decides a page's visibility beyond its route rule. */
export type HubContext = {
  /** ProGeo-Admins: /management/ and /create/. */
  canCreateLocation: boolean;
  /** The user's locations - null while unknown (or not asked, see HubTabBar). */
  locationCount: number | null;
  /** Staff who may open /location/overview/ - they work across accounts. */
  staffOverview: boolean;
};

type Icon = typeof Geo;
type Can = (rule: AccessRule) => boolean;

type HubPageDef = {
  key: string;
  /** Caption of its sidebar link when it is the only page of its hub the user sees. */
  labelKey: string;
  /** Caption of its tab - labelKey without. */
  tabLabelKey?: string;
  /** Customer admins: the caption of their own account's view of the page. */
  customerAdminLabelKey?: string;
  icon: Icon;
  to: string;
  /** The route whose rule guards the page - `to` unless it differs. */
  route?: string;
  /** The page selects a location by ?location= - links carry the selected one. */
  carriesLocation?: boolean;
  /** A condition on top of the route rule. */
  shows?: (context: HubContext) => boolean;
};

type HubDef = {
  key: string;
  labelKey: string;
  icon: Icon;
  pages: HubPageDef[];
  /** A button beside the tabs (e.g. "Objekt anlegen") - its page belongs to the hub. */
  action?: HubPageDef;
};

type HubGroupDef = { key: string; labelKey: string; hubs: HubDef[] };

/** A page that keeps its own sidebar entry - a hub of one, without tabs. */
const single = (page: HubPageDef): HubDef => ({
  key: page.key,
  labelKey: page.labelKey,
  icon: page.icon,
  pages: [page],
});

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

const MANAGES_OBJECTS = ({ canCreateLocation }: HubContext) => canCreateLocation;

const HUB_GROUPS: HubGroupDef[] = [
  {
    key: 'objects',
    labelKey: 'nav_alle_objekte',
    hubs: [
      {
        key: 'objects',
        labelKey: 'sidebar_hub_objects',
        icon: Buildings,
        pages: [
          {
            // ProGeo-Admins: the object management.
            key: 'verwaltung',
            labelKey: 'nav_verwaltung',
            tabLabelKey: 'sidebar_tab_management',
            icon: List,
            to: '/management/',
            shows: MANAGES_OBJECTS,
          },
          {
            // Everyone else's "Objektverwaltung": the list of their locations.
            key: 'location',
            labelKey: 'nav_verwaltung',
            tabLabelKey: 'sidebar_locations',
            icon: List,
            to: '/location/overview/',
            shows: ({ locationCount, staffOverview }) =>
              showsVerwaltungLink(false, locationCount, staffOverview),
          },
          { key: 'map', labelKey: 'sidebar_map', icon: Geo, to: '/map/' },
        ],
        action: {
          key: 'anlegen',
          labelKey: 'nav_anlegen',
          icon: Buildings,
          to: '/create/',
          shows: MANAGES_OBJECTS,
        },
      },
      {
        key: 'devices',
        labelKey: 'sidebar_devices',
        icon: Hdd,
        pages: [
          {
            key: 'device',
            labelKey: 'sidebar_devices',
            tabLabelKey: 'sidebar_tab_overview',
            icon: Hdd,
            to: '/device/overview',
            carriesLocation: true,
          },
          {
            // Devices/locations in need of attention (type, chip ID, 24 h
            // activity, missing Lageplan, dead/unused).
            key: 'device-statistics',
            labelKey: 'sidebar_device_statistics',
            tabLabelKey: 'sidebar_tab_statistics',
            icon: GraphUp,
            to: '/device/statistics/',
          },
          {
            // The Dragino NB-IoT sensors of all projects, unassigned IMEIs.
            key: 'dragino-sensors',
            labelKey: 'sidebar_dragino_sensors',
            tabLabelKey: 'sidebar_tab_dragino',
            icon: Broadcast,
            to: '/staff/dragino/',
          },
        ],
      },
      {
        key: 'alarms',
        labelKey: 'sidebar_hub_alarms',
        icon: Bell,
        pages: [
          {
            key: 'alarm-report',
            labelKey: 'sidebar_reports',
            icon: Calendar3,
            to: '/alarms/report/',
          },
          {
            // Every staff user sees the escalations; only superusers open them.
            key: 'escalations',
            labelKey: 'sidebar_escalations',
            icon: ExclamationTriangle,
            to: '/escalations/',
          },
        ],
      },
      single({
        // The detected disturbance / leak events, rated by staff.
        key: 'measure_events',
        labelKey: 'sidebar_measure_events',
        icon: LightningCharge,
        to: '/staff/measure-events/',
      }),
      single({
        // The findings of fine_tune_thresholds - pick and apply alarm thresholds.
        key: 'threshold-fine-tune',
        labelKey: 'sidebar_threshold_fine_tune',
        icon: Sliders,
        to: '/staff/thresholds/',
      }),
    ],
  },
  {
    key: 'operations',
    labelKey: 'sidebar_group_operations',
    hubs: [
      single({
        // "Is the location ready?" - its checklist and score.
        key: 'checklist',
        labelKey: 'sidebar_checklist',
        icon: ListCheck,
        to: '/checklist/location/',
        carriesLocation: true,
      }),
      single({
        key: 'lageplan',
        labelKey: 'sidebar_lageplan_wizard',
        icon: Layers,
        to: '/site-plan/wizard/',
        carriesLocation: true,
      }),
      single({
        // The LUA Flasher app: which profiles and routers each user's app loads, and the installers' photos.
        key: 'flasher-assignments',
        labelKey: 'sidebar_flasher_assignments',
        icon: Router,
        to: '/staff/flasher/',
      }),
      {
        // The password manager: one link for most, with its administration a hub.
        key: 'vault',
        labelKey: 'sidebar_vault',
        icon: Key,
        pages: [
          {
            key: 'vault',
            labelKey: 'sidebar_vault',
            tabLabelKey: 'sidebar_tab_vault',
            icon: Key,
            to: '/vault/',
          },
          {
            // Members, users' keys and the audit log - no content.
            key: 'vault-admin',
            labelKey: 'sidebar_vault_admin',
            tabLabelKey: 'sidebar_tab_management',
            icon: ShieldLock,
            to: '/vault/admin/',
          },
        ],
      },
      {
        key: 'dm',
        labelKey: 'sidebar_hub_dm',
        icon: ClipboardCheck,
        pages: [
          {
            // The production record dm: progress, bad values, QS check, rolls.
            key: 'production',
            labelKey: 'sidebar_production',
            tabLabelKey: 'sidebar_tab_production',
            icon: ClipboardCheck,
            to: '/staff/production/',
          },
          {
            // dm sensors: factory values (R_Werk) and the manuSensor site measurements.
            key: 'factory-sensors',
            labelKey: 'sidebar_factory_sensors',
            tabLabelKey: 'sidebar_tab_sensors',
            icon: Rulers,
            to: '/staff/sensors/',
          },
          {
            // The measuring modules: their inventory and the QR codes on them.
            key: 'measuring-modules',
            labelKey: 'sidebar_measuring_modules',
            tabLabelKey: 'sidebar_tab_measuring_modules',
            icon: Cpu,
            to: '/staff/messmodule/',
          },
          {
            // The manuSensor app's Kontrollmessung in the browser (Web Bluetooth).
            key: 'manusensor',
            labelKey: 'sidebar_manusensor',
            tabLabelKey: 'sidebar_tab_manusensor',
            icon: Bluetooth,
            to: '/manusensor/',
          },
          {
            // The manuSensor app's Produktion: the production record dm, typed sheet by sheet.
            key: 'manusensor-production',
            labelKey: 'sidebar_manusensor_production',
            tabLabelKey: 'sidebar_tab_manusensor_production',
            icon: ListCheck,
            to: '/manusensor/produktion/',
          },
        ],
      },
    ],
  },
  {
    key: 'admin',
    labelKey: 'sidebar_group_admin',
    hubs: [
      {
        key: 'users',
        labelKey: 'sidebar_hub_users',
        icon: People,
        pages: [
          {
            key: 'staff',
            labelKey: 'sidebar_staff_admin',
            tabLabelKey: 'sidebar_tab_management',
            // Customer admins: the users of their own account.
            customerAdminLabelKey: 'staff_title_customer',
            icon: People,
            to: '/staff/',
          },
          {
            // The usage sessions of the (consenting) users.
            key: 'user-activity',
            labelKey: 'sidebar_user_activity',
            tabLabelKey: 'sidebar_tab_activity',
            icon: Activity,
            to: '/insights/activity/',
          },
        ],
      },
      {
        key: 'system',
        labelKey: 'sidebar_hub_system',
        icon: Server,
        pages: [
          {
            // SMTP/Modbus/SMS/messenger - system-wide, not per location.
            key: 'schnittstelle',
            labelKey: 'nav_schnittstelle',
            icon: Plug,
            to: '/interface/',
          },
          {
            key: 'backup',
            labelKey: 'sidebar_backup',
            icon: Database,
            to: '/backup/overview/',
          },
          {
            // How the project databases are used - which are dead.
            key: 'database-usage',
            labelKey: 'sidebar_database_usage',
            tabLabelKey: 'sidebar_tab_databases',
            icon: DatabaseCheck,
            to: '/insights/databases/',
          },
          {
            key: 'admin-panel',
            labelKey: 'sidebar_admin_panel',
            icon: Gear,
            to: '/admin/panel/',
          },
        ],
      },
      {
        // The developer tools (children of /developer, superusers) and the
        // screenshot review of a build.
        key: 'developer',
        labelKey: 'sidebar_developer',
        icon: Terminal,
        pages: [
          {
            key: 'docker',
            labelKey: 'sidebar_developer',
            tabLabelKey: 'sidebar_docker',
            icon: Terminal,
            to: '/developer/docker/',
            route: '/developer',
          },
          {
            key: 'legacy-import',
            labelKey: 'sidebar_developer',
            tabLabelKey: 'sidebar_legacy_import',
            icon: Terminal,
            to: '/developer/legacy-import/',
            route: '/developer',
          },
          {
            key: 'ws-debug',
            labelKey: 'sidebar_developer',
            tabLabelKey: 'sidebar_ws_debug',
            icon: Terminal,
            to: '/developer/ws-debug/',
            route: '/developer',
          },
          {
            // The screenshots of a build (e2e_screenshots) and their review comments.
            key: 'screen-review',
            labelKey: 'sidebar_screen_review',
            icon: Images,
            to: '/review/screens/',
          },
        ],
      },
    ],
  },
];

export type HubPage = {
  key: string;
  /** Its caption as a sidebar link of its own. */
  label: string;
  /** Its caption as a tab. */
  tabLabel: string;
  icon: Icon;
  to: string;
  carriesLocation: boolean;
};

export type Hub = {
  key: string;
  label: string;
  icon: Icon;
  /** The pages the user may open - empty hides the hub. */
  pages: HubPage[];
  action: HubPage | null;
};

export type HubGroup = { key: string; label: string; hubs: Hub[] };

const resolvePage = (
  def: HubPageDef,
  t: TFunction,
  can: Can,
  context: HubContext,
): HubPage | null => {
  const allowed =
    can(routeRule(def.route ?? def.to)) && (def.shows?.(context) ?? true);
  if (!allowed) {
    return null;
  }
  const label =
    def.customerAdminLabelKey && can(CUSTOMER_ADMIN)
      ? t(def.customerAdminLabelKey)
      : t(def.labelKey);
  return {
    key: def.key,
    label,
    tabLabel: def.tabLabelKey ? t(def.tabLabelKey) : label,
    icon: def.icon,
    to: def.to,
    carriesLocation: Boolean(def.carriesLocation),
  };
};

/** The hubs with the pages this user may open, grouped as in the sidebar. */
export const resolveHubGroups = (
  t: TFunction,
  can: Can,
  context: HubContext,
): HubGroup[] =>
  HUB_GROUPS.map((group) => ({
    key: group.key,
    label: t(group.labelKey),
    hubs: group.hubs.map((hub) => ({
      key: hub.key,
      label: t(hub.labelKey),
      icon: hub.icon,
      pages: hub.pages
        .map((page) => resolvePage(page, t, can, context))
        .filter((page): page is HubPage => page !== null),
      action: hub.action ? resolvePage(hub.action, t, can, context) : null,
    })),
  }));

/** Whether `pathname` is `to` or below it. */
const isAtOrBelow = (pathname: string, to: string) => {
  const prefix = to.endsWith('/') ? to : `${to}/`;
  return pathname === to || pathname.startsWith(prefix);
};

/** Every page (and action) path of every hub. */
const ALL_HUB_PATHS = HUB_GROUPS.flatMap((group) =>
  group.hubs.flatMap((hub) => [
    ...hub.pages.map((page) => page.to),
    ...(hub.action ? [hub.action.to] : []),
  ]),
);

/**
 * The hub page `pathname` belongs to: the longest matching path, so
 * /staff/production/ is not also /staff/ (Benutzer).
 */
export const hubPathOf = (pathname: string): string | null =>
  ALL_HUB_PATHS.filter((to) => isAtOrBelow(pathname, to)).sort(
    (a, b) => b.length - a.length,
  )[0] ?? null;

/** `to` with the selected location, for pages that select one by ?location=. */
export const withLocation = (
  to: string,
  carriesLocation: boolean,
  carriedLocation: string | null,
) =>
  carriesLocation && carriedLocation
    ? `${to}?location=${encodeURIComponent(carriedLocation)}`
    : to;
