/**
 * Payload of GET /v1/location/<pk>/heatmap/ (LocationViewSet.get_heatmap_data,
 * also /v1/demo/<pk>/heatmap/) and the Lageplan data it carries
 * (ProgeoLageplanSerializer) - shared by SensorHeatmap2D and the views that
 * load it.
 */

/**
 * The kinds of heat limitation: an area the heat field is limited to (each
 * area a field of its own), a cut-out (no heat in it) and a hard border (an
 * open line the heat doesn't cross).
 */
export type HeatLimitationKind = 'area' | 'cutout' | 'barrier';

/**
 * A heat limitation of a Lageplan (ProgeoLageplan.heat_limitations). Points
 * normalized to the plan image (0..1, y downwards) like the measure points.
 */
export type HeatLimitation = {
  id: string;
  name: string;
  points: Array<[number, number]>;
  /** Stored only when not an area. */
  kind?: HeatLimitationKind;
  /** An mx-va measuring field (mxFields.ts): its sensors and where their
   * boxes are (image fractions) - set by the PDF import only. */
  sensors?: Array<{ pos: number; at?: [number, number] | null }>;
};

/** One Lageplan of a location, as ProgeoLageplanSerializer sends it. */
export type SensorHeatmapLageplanData = {
  id?: number;
  name?: string | null;
  /** Media path of the plan image ("media/uploads/..."). */
  url?: string | null;
  offset_x?: number | null;
  offset_y?: number | null;
  scale_x?: number | null;
  scale_y?: number | null;
  flip_x?: boolean | null;
  flip_y?: boolean | null;
  offset_latitude?: number | null;
  offset_longitude?: number | null;
  /** Reference point of the positions in meters (image pixels). */
  reference_x?: number | null;
  reference_y?: number | null;
  meters_per_pixel?: number | null;
  /** Areas the heat field is limited to; none: not limited. */
  heat_limitations?: HeatLimitation[] | null;
  /** The heatmap's kernel width (σ) for this plan; null: "Auto σ". */
  heat_sigma?: number | null;
  /** The heatmap's "Potenzierungsfaktor" (staff, useHeatExponent) - null: 1. */
  heat_exponent?: number | null;
  is_active?: boolean;
  location_id?: number;
  location_name?: string | null;
  last_fetched?: string | null;
  last_updated?: string | null;
};

/**
 * The location of a heatmap (LocationSerializer, every model field) - plus
 * the alignment of the selected Lageplan, which SensorHeatmap2D merges in
 * (lageplan_url, offsets, scale, flip, reference point, meters per pixel).
 */
export type SensorHeatmapLocation = Omit<SensorHeatmapLageplanData, 'id' | 'name' | 'url'> & {
  id?: number;
  name?: string | null;
  project_id?: number | null;
  project_type?: number | null;
  alarm_threshold?: number | null;
  lageplan_url?: string | null;
  lageplans?: SensorHeatmapLageplanData[] | null;
  [field: string]: unknown;
};

/** A placed measure point of the heatmap (ProgeoMeasurePoint). */
export type SensorHeatmapPoint = {
  /** sensor_order - the key of its series in `data`. */
  pos: number;
  /** Normalized position on the plan (0..1, y downwards). */
  x: number;
  y: number;
  /** smartex® dm: the end of the sensor's band line (from x/y), like x/y; null otherwise. */
  x_end?: number | null;
  y_end?: number | null;
  /** Position in meters; null while the plan isn't calibrated. */
  x_m?: number | null;
  y_m?: number | null;
  name?: string | null;
  /** Id of the Lageplan (view) the point sits on; null: not assigned. */
  lageplan?: number | null;
  /** Column/row of the sensor grid (ProgeoMeasurePoint.grid_x/grid_y). */
  grid_x?: number | null;
  grid_y?: number | null;
  last_value?: number | null;
  threshold?: number | null;
  /** Switched off: triggers no alarm, drawn gray (disabledSensors.ts). */
  disabled?: boolean | null;
  /** The device measuring here; climate heatmap: also its name in the
   * climate charts (ProgeoDevice.display_name). */
  device?: number | null;
  /** That device's pulldown code (ProgeoDevice.pull_resistance) - readings in Ω (staff). */
  pulldown?: number | null;
  /** Which pair (1-based) of that device's measurements this sensor is -
   * a location's sensors can be split over devices; null without device. */
  pair?: number | null;
  label?: string | null;
};

/**
 * The value per sensor the heat shows (?profile=, HEAT_PROFILES in the
 * backend): |WP - EP| (the alarm value, the default), WP, EP or WP + EP.
 */
/**
 * How far a sensor's heat radiates (with the automatic kernel width):
 * - field: the kernel follows the sensor spacing - neighbours merge into one
 *   hot region.
 * - glow: a narrow kernel - the heat only glows along the sensor (smartex®
 *   dm: its band line's colour is the reading, the heat just lights it up).
 */
export type HeatSpread = 'field' | 'glow';

export type HeatProfile = 'diff' | 'wp' | 'ep' | 'sum';
export const HEAT_PROFILES: HeatProfile[] = ['diff', 'wp', 'ep', 'sum'];

/** The query parameter of a profile ("" for the default). */
export const heatProfileQuery = (profile: HeatProfile) => (profile === 'diff' ? '' : `&profile=${profile}`);

export type SensorHeatmapResponse = {
  location?: SensorHeatmapLocation | null;
  /** The value per sensor in `data` (absent: 'diff'). */
  profile?: HeatProfile;
  limit?: number;
  from?: string | null;
  to?: string | null;
  days?: number | null;
  /** Seconds per frame (?step=); null/absent: one frame per measurement. */
  step?: number | null;
  /** Measurements in the window, of which `timestamps` are the frames. */
  total?: number;
  /** Per sensor (1-based, = sensor_points[].pos) one value per timestamp. */
  data: Record<string, Array<number | null>>;
  /** Unix seconds, oldest first. */
  timestamps: number[];
  sensor_points?: SensorHeatmapPoint[];
  /** The Lageplan ?lageplan= limited the sensors to; null: all of the location. */
  lageplan?: number | null;
  /** ?latest=1: the location's newest 10 measurements, one frame each. */
  latest?: boolean;
  /** ?latest=1: per sensor when its newest value was measured (Unix seconds). */
  measured?: Record<string, number | null>;
};
