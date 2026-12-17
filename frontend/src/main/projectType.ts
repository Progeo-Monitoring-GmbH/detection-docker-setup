import type { HeatSpread } from '../components/device/sensorHeatmapTypes';
import type { DeviceKind, LocationDetail } from './locationTypes';

// Mirrors ProgeoLocation.PROJECT_TYPE_CHOICES (progeo/v1/models.py) - a fixed
// Django IntegerChoices enum, safe to hardcode client-side for display.
// Brand/product names (smartex® dm/is/..., geologger) stay literal; the generic
// terms go through i18n. Shared by LocationObjektTab (editable dropdown,
// backed by GET /v1/location/project-types/) and LocationStatusView (a
// read-only label in the page header).
export const PROJECT_TYPE_LABEL_KEYS: Record<number, string> = {
  0: 'objekt_project_type_unknown',
  4: 'objekt_project_type_development',
  5: 'objekt_project_type_versuchsprojekte',
  99: 'objekt_project_type_sonstige',
};

export const PROJECT_TYPE_BRAND_LABELS: Record<number, string> = {
  1: 'smartex® dm',
  2: 'geologger',
  3: 'smartex® is',
  7: 'smartex® mx-PEEL',
  8: 'smartex® mx-va',
  9: 'smartex® mx-al',
  10: 'smartex® io',
  11: 'smartex® vt',
};

// smartex io objects (LoRaWAN radio and RS485 climate sensors - formerly the
// project type 6 "LoRaWan") report humidity/temperature per device instead
// of samples, so they get climate charts instead of the heatmap.
const PROJECT_TYPE_SMARTEX_IO = 10;

export const isSmartexIoProject = (value: number | null | undefined): boolean =>
  value === PROJECT_TYPE_SMARTEX_IO;

// smartex mx-va: sensors in measuring fields read from the plan PDF - its own
// Auto-Repair (MxVaRepairStep, backend helper/mx_va_plan.py).
const PROJECT_TYPE_SMARTEX_MX_VA = 8;

export const isSmartexMxVaProject = (value: number | null | undefined): boolean =>
  value === PROJECT_TYPE_SMARTEX_MX_VA;

const LEAK_ONLY: readonly DeviceKind[] = ['leak'];
const CLIMATE_ONLY: readonly DeviceKind[] = ['climate'];

/** The device kinds of a location - the tabs of its status and analysis
 * pages: what the detail answer says (device_kinds), else by the product
 * (smartex io: climate, everything else leak). */
export const deviceKindsOf = (
  location: Pick<LocationDetail, 'device_kinds' | 'project_type'> | null | undefined,
): readonly DeviceKind[] => {
  if (location?.device_kinds?.length) {
    return location.device_kinds;
  }
  return isSmartexIoProject(location?.project_type) ? CLIMATE_ONLY : LEAK_ONLY;
};

/**
 * How the Status tab draws a product's sensors on the Lageplan: the
 * Gaussian heat field (SensorHeatmap2D) or one of LageplanZoneOverlay's
 * modes - lines (one run of sensors per grid row), segments (one filled
 * area per named zone) or points - or, without a plan, one status tile per
 * sensor (SensorStatusTiles, the "Sensoransicht" - also every product's
 * view while its location has no Lageplan).
 */
export type PlanVisualization = 'heatmap' | 'lines' | 'segments' | 'points' | 'tiles';

/**
 * How the Status tab shows a product - the one place deciding it. What every
 * plan view does alike (frame slider, clicking a sensor, the suspicion
 * markers, the highlighted sensor) is not part of it.
 */
export type ProductStatusProfile = {
  /** How the sensors are drawn on the Lageplan. */
  visualization: PlanVisualization;
  /** Every sensor (with its optional name) listed below the plan. */
  sensorTable: boolean;
  /** The heat views ('heatmap', 'lines'): how far the heat radiates - 'glow'
   * keeps it to a halo along the sensors. */
  heatSpread: HeatSpread;
  /** Resolved Verdachtsstellen stay in the list (smartex mx-PEEL / mx-va /
   * mx-al): a hole in the sealing only shows while it rains - once it is dry
   * the alarm resolves, the leak doesn't (backend keeps_resolved). */
  keepsResolved: boolean;
};

/** Every product without its own profile (geologger, unknown, development,
 * test projects, other): the plain heatmap. */
const DEFAULT_STATUS_PROFILE: ProductStatusProfile = {
  visualization: 'heatmap',
  sensorTable: false,
  heatSpread: 'field',
  keepsResolved: false,
};

const PRODUCT_STATUS_PROFILES: Record<number, ProductStatusProfile> = {
  // smartex® dm: the band lines' colour is the reading - the heat only glows along them.
  1: { visualization: 'lines', sensorTable: true, heatSpread: 'glow', keepsResolved: false },
  3: { visualization: 'tiles', sensorTable: false, heatSpread: 'field', keepsResolved: false }, // smartex® is
  7: { visualization: 'heatmap', sensorTable: false, heatSpread: 'field', keepsResolved: true }, // smartex® mx-PEEL
  8: { visualization: 'segments', sensorTable: false, heatSpread: 'field', keepsResolved: true }, // smartex® mx-va
  // smartex® mx-al: the heatmap as on /analyse - one field per heat
  // limitation (one sensor each), none shining into the next (heatAreas.ts).
  9: { visualization: 'heatmap', sensorTable: false, heatSpread: 'field', keepsResolved: true },
  11: { visualization: 'points', sensorTable: true, heatSpread: 'field', keepsResolved: false }, // smartex® vt
  // smartex® io has no samples - its status page shows climate charts
  // (LocationClimatePanels), no plan.
};

export const productStatusProfile = (value: number | null | undefined): ProductStatusProfile =>
  (value != null && PRODUCT_STATUS_PROFILES[value]) || DEFAULT_STATUS_PROFILE;

export const planVisualization = (value: number | null | undefined): PlanVisualization =>
  productStatusProfile(value).visualization;

export const getProjectTypeLabel = (
  t: (key: string) => string,
  value: number | null | undefined,
  fallbackLabel?: string | null,
): string => {
  if (value == null) {
    return '–';
  }
  return (
    PROJECT_TYPE_BRAND_LABELS[value] ??
    (PROJECT_TYPE_LABEL_KEYS[value] ? t(PROJECT_TYPE_LABEL_KEYS[value]) : (fallbackLabel ?? String(value)))
  );
};
