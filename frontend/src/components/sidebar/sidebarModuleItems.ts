import type { TFunction } from 'i18next';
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
  Router,
  Sliders,
  Terminal,
} from 'react-bootstrap-icons';
import { type AccessRule, CUSTOMER_ADMIN, routeRule } from '../../main/access';

export type ModuleItem = {
  key: string;
  label: string;
  icon: typeof Geo;
  to: string;
  visible: boolean;
  /** The page selects a location by ?location= - the link carries the selected one. */
  carriesLocation?: boolean;
};

/** A module link shown exactly when its route's rule (access.ts) lets the user in. */
type ModuleDef = {
  key: string;
  labelKey: string;
  icon: typeof Geo;
  to: string;
  /** The route whose rule guards the page - `to` unless it differs. */
  route?: string;
  carriesLocation?: boolean;
  /** Customer admins: the caption for their own account's view of the page. */
  customerAdminLabelKey?: string;
};

type Can = (rule: AccessRule) => boolean;

// Cross-object modules, listed under "Alle Objekte" (after the location list).
const OBJECT_MODULES: ModuleDef[] = [
  {
    key: 'device',
    labelKey: 'sidebar_devices',
    icon: Hdd,
    to: '/device/overview',
    carriesLocation: true,
  },
  {
    // Staff tool: devices/locations in need of attention (type, chip ID,
    // 24 h activity, missing Lageplan, dead/unused).
    key: 'device-statistics',
    labelKey: 'sidebar_device_statistics',
    icon: GraphUp,
    to: '/device/statistics/',
  },
  {
    // Staff: "is the location ready?" - its checklist and score.
    key: 'checklist',
    labelKey: 'sidebar_checklist',
    icon: ListCheck,
    to: '/checklist/location/',
    carriesLocation: true,
  },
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
];

const ADMIN_MODULES: ModuleDef[] = [
  {
    key: 'staff',
    labelKey: 'sidebar_staff_admin',
    // Customer admins: the users of their own account.
    customerAdminLabelKey: 'staff_title_customer',
    icon: People,
    to: '/staff/',
  },
  {
    // The screenshots of a build (e2e_screenshots) and their review comments.
    key: 'screen-review',
    labelKey: 'sidebar_screen_review',
    icon: Images,
    to: '/review/screens/',
  },
  {
    // The findings of fine_tune_thresholds - pick and apply alarm thresholds.
    key: 'threshold-fine-tune',
    labelKey: 'sidebar_threshold_fine_tune',
    icon: Sliders,
    to: '/staff/thresholds/',
  },
  {
    // dm sensors: factory values (R_Werk) and the manuSensor site measurements.
    key: 'factory-sensors',
    labelKey: 'sidebar_factory_sensors',
    icon: Rulers,
    to: '/staff/sensors/',
  },
  {
    // The production record dm: progress, bad values, QS check, rolls.
    key: 'production',
    labelKey: 'sidebar_production',
    icon: ClipboardCheck,
    to: '/staff/production/',
  },
  {
    // The detected disturbance / leak events, rated by staff.
    key: 'measure_events',
    labelKey: 'sidebar_measure_events',
    // Potential events - not the Activity of the usage sessions below.
    icon: LightningCharge,
    to: '/staff/measure-events/',
  },
  {
    // The LUA Flasher app: which profiles and routers each user's app loads.
    key: 'flasher-assignments',
    labelKey: 'sidebar_flasher_assignments',
    icon: Router,
    to: '/staff/flasher/',
  },
  {
    // How the project databases are used - which are dead.
    key: 'database-usage',
    labelKey: 'sidebar_database_usage',
    icon: DatabaseCheck,
    to: '/insights/databases/',
  },
  {
    // The usage sessions of the (consenting) users.
    key: 'user-activity',
    labelKey: 'sidebar_user_activity',
    icon: Activity,
    to: '/insights/activity/',
  },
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
    key: 'admin-panel',
    labelKey: 'sidebar_admin_panel',
    icon: Gear,
    to: '/admin/panel/',
  },
];

const TOOL_MODULES: ModuleDef[] = [
  {
    key: 'lageplan',
    labelKey: 'sidebar_lageplan_wizard',
    icon: Layers,
    to: '/site-plan/wizard/',
    carriesLocation: true,
  },
  {
    key: 'map',
    labelKey: 'sidebar_map',
    icon: Geo,
    to: '/map/',
  },
  {
    // Docker, Legacy Import, WS Debug and Dev - tabs of DeveloperView.
    key: 'developer',
    labelKey: 'sidebar_developer',
    icon: Terminal,
    to: '/developer/',
    route: '/developer',
  },
];

const moduleItems = (defs: ModuleDef[], t: TFunction, can: Can): ModuleItem[] =>
  defs.map(({ labelKey, customerAdminLabelKey, route, ...def }) => ({
    ...def,
    label:
      customerAdminLabelKey && can(CUSTOMER_ADMIN)
        ? t(customerAdminLabelKey)
        : t(labelKey),
    visible: can(routeRule(route ?? def.to)),
  }));

/**
 * The module groups of the sidebar. The location list is only extra for
 * object managers - everyone else's "Verwaltung" link already leads there.
 */
export const sidebarModuleGroups = (
  t: TFunction,
  can: Can,
  canCreateLocation: boolean,
  locationCount: number | null,
) => ({
  objectItems: [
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
    ...moduleItems(OBJECT_MODULES, t, can),
  ],
  adminItems: moduleItems(ADMIN_MODULES, t, can),
  toolItems: moduleItems(TOOL_MODULES, t, can),
});
