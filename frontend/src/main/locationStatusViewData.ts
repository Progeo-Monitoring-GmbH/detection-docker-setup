import { framesOf, seriesOf } from '../components/device/heatmapData';
import type {
  SensorHeatmapPoint,
  SensorHeatmapResponse,
} from '../components/device/sensorHeatmapTypes';
import {
  defaultStepForRange,
  type HeatmapStep,
  type HeatmapWindow,
} from '../components/device/heatmapSteps';
import {
  type AnlageState,
  finiteValue,
  highestOf,
  type VerdachtsstelleCluster,
  worstSeverityOf,
} from './locationStatusData';
import { isTimeRange, type StatusRange, TIME_RANGE_DAYS } from './timeRanges';
import type { LiveMeasurements } from './useLocationLiveRevision';
import { readingRatio } from '../components/device/readingUnit';
import type { DeviceKind } from './locationTypes';
import type { Severity } from '../components/ui/kit/SeverityBadge';

/**
 * The status page's (LocationStatusView.tsx) own calculations - its range,
 * the plan's step, the KPIs, the measurement request's devices and the
 * live-update toast. Pure, see locationStatusViewData.spec.ts.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/** The days of what goes with a period (computed suspicion points, battery
 * chart): the latest measurement goes with the last 24 h. */
export const rangeDaysOf = (range: StatusRange) =>
  isTimeRange(range) ? TIME_RANGE_DAYS[range] : TIME_RANGE_DAYS['24h'];

/** The last `days` up to `now`, in frames of `step` seconds. */
export const rangeWindow = (
  now: number,
  days: number,
  step: number,
): HeatmapWindow => ({ from: now - days * DAY_MS, to: now, step });

// Points per Zeitreihe range at most (30 days hourly), each the highest
// value of its part of the range.
const ZEITREIHE_LIMIT = 720;

/** The plan's frames: "Letzte Messung"'s ten as loaded, else the window's,
 * cut out of the history. */
export const planFramesOf = (
  history: SensorHeatmapResponse | null,
  isLatest: boolean,
  window: HeatmapWindow,
) => (isLatest ? history : framesOf(history, window));

/** The Zeitreihe: "Letzte Messung"'s ten frames (the same the plan and its
 * table show), else the window's series, at most ZEITREIHE_LIMIT points. */
export const zeitreiheOf = (
  history: SensorHeatmapResponse | null,
  isLatest: boolean,
  { from, to }: Pick<HeatmapWindow, 'from' | 'to'>,
  baseStep: number | null,
) =>
  isLatest
    ? history
    : seriesOf(history, from, to, ZEITREIHE_LIMIT, baseStep ?? 30 * 60);

/** The plan's step: the picked one while the range offers it, else the
 * range's default. */
export const heatmapStepOf = (
  picked: number | null,
  options: readonly HeatmapStep[],
  days: number,
  baseStep: number | null,
) =>
  picked != null && options.some((step) => step.seconds === picked)
    ? picked
    : defaultStepForRange(days, baseStep);

/** A device that can be asked for a measurement (GET
 * /v1/location/<pk>/request-measurement/devices/). Only devices with a
 * chip_id are offered - the backend refuses the others. */
export type RequestableDevice = {
  id: number;
  display_name: string | null;
  /** The full name: custom name · model · hash (device_overview.device_label). */
  label?: string | null;
  /** Its tab on the status page - missing (an older server): leak. */
  kind?: DeviceKind;
  chip_id: string | null;
  device_ip: string | null;
};

/** A measurement can only be requested from a device that identifies itself
 * (chip_id) and that has an address to reach (device_ip). */
export const requestableDevicesOf = (
  devices: readonly RequestableDevice[] | null | undefined,
): RequestableDevice[] =>
  (devices ?? []).filter(
    (device) => Boolean(device.chip_id) && Boolean(device.device_ip),
  );

/** The devices of the status tab of `kind` - those its request asks. */
export const devicesOfKind = (
  devices: readonly RequestableDevice[],
  kind: DeviceKind,
): RequestableDevice[] => devices.filter((device) => (device.kind ?? 'leak') === kind);

/** The name a device is listed under (the request button's tooltip). */
export const deviceLabelOf = (device: RequestableDevice) =>
  device.label || device.display_name || device.chip_id || `#${device.id}`;

/** The KPI strip's numbers: the worst open severity and the open
 * Verdachtsstellen (`openSuspicions` - the computed points - if given, else
 * one per open cluster). */
export const kpiSummaryOf = (
  clusters: readonly VerdachtsstelleCluster[],
  openSuspicions: number | null,
) => {
  const openClusters = clusters.filter(
    (cluster) => cluster.state !== 'geloest',
  );
  return {
    worstSeverity: worstSeverityOf(openClusters),
    openCount: openSuspicions ?? openClusters.length,
  };
};

type SensorReading = {
  value: number;
  threshold: number | null;
  pulldown: number | null;
  disabled: boolean;
};

/** Per sensor of the history its newest value ("Letzte Messung", `window`
 * null) or its highest of the window's measurements. */
const sensorReadingsOf = (
  history: SensorHeatmapResponse,
  window: Pick<HeatmapWindow, 'from' | 'to'> | null,
  threshold: number | null,
): SensorReading[] => {
  const timestamps = history.timestamps ?? [];
  const counted = timestamps.map(
    (seconds) => window == null || (seconds * 1000 >= window.from && seconds * 1000 <= window.to),
  );
  const pointOf = new Map<string, SensorHeatmapPoint>();
  (history.sensor_points ?? []).forEach((point) => {
    const key = String(point.pos);
    if (!pointOf.has(key)) {
      pointOf.set(key, point);
    }
  });
  return Object.entries(history.data ?? {}).flatMap(([key, series]) => {
    const values = (Array.isArray(series) ? series : [])
      .filter((_, index) => counted[index])
      .map(finiteValue)
      .filter((value): value is number => value != null);
    const value = window == null ? (values[values.length - 1] ?? null) : highestOf(values);
    if (value == null) {
      return [];
    }
    const point = pointOf.get(key);
    return [
      {
        value,
        threshold: point?.threshold ?? threshold,
        pulldown: point?.pulldown ?? null,
        disabled: Boolean(point?.disabled),
      },
    ];
  });
};

/**
 * The KPI strip's highest reading - of the shown range's measurements
 * (`window`; null: "Letzte Messung", the newest value per sensor): the
 * highest value, the highest ratio to a sensor's threshold (what customers
 * see), and that sensor's pulldown and threshold (staff: Ω, the note).
 * Disabled sensors count only when all are.
 */
export const highestReadingOf = (
  history: SensorHeatmapResponse | null,
  window: Pick<HeatmapWindow, 'from' | 'to'> | null,
  /** The location's threshold - for sensors without their own. */
  threshold: number | null,
) => {
  const readings = history ? sensorReadingsOf(history, window, threshold) : [];
  const enabled = readings.filter((reading) => !reading.disabled);
  const counted = enabled.length ? enabled : readings;
  const highest = counted.reduce<SensorReading | null>(
    (best, reading) => (best == null || reading.value > best.value ? reading : best),
    null,
  );
  return {
    highestReading: highest?.value ?? null,
    highestRatio: highestOf(counted.map((reading) => readingRatio(reading.value, reading.threshold))),
    highestPulldown: highest?.pulldown ?? null,
    highestThreshold: highest?.threshold ?? threshold,
  };
};

/** The number of the points still open (not "geloest"). */
export const openCountOf = (points: readonly { state: string }[]) =>
  points.filter((point) => point.state !== 'geloest').length;

const ANLAGE_COLOR: Record<AnlageState, string> = {
  online: '#3F7A1C',
  mostly: '#9A7208',
  partial: '#9A7208',
  offline: '#C44D26',
  unknown: '#8B8383',
  loading: '#8B8383',
};

/** Colour of the Anlage tile's value. */
export const anlageColor = (state: AnlageState) => ANLAGE_COLOR[state];

/**
 * The Objektstatus tile: the worst open severity; without one "OK" - but only
 * once the installation is known to have measured. Without any measurement
 * (or when the range could not be loaded) nothing is known, so not "OK";
 * while the range loads a dash.
 */
export const objektstatusOf = (
  worstSeverity: Severity | null,
  openCount: number,
  anlage: AnlageState,
): {
  /** i18n key of the value; null: a dash. */
  valueKey: string | null;
  noteKey: string | null;
  noteOptions?: { count: number };
  /** null: the severity's own colour (severityColor). */
  color: string | null;
} => {
  const note = openCount
    ? { noteKey: 'status_kpi_note_open', noteOptions: { count: openCount } }
    : { noteKey: 'status_kpi_note_none' };
  if (worstSeverity) {
    return { valueKey: `ui_severity_${worstSeverity}`, ...note, color: null };
  }
  if (anlage === 'unknown') {
    return { valueKey: 'status_kpi_objektstatus_unknown', noteKey: 'status_kpi_note_no_data', color: ANLAGE_COLOR.unknown };
  }
  if (anlage === 'loading') {
    return { valueKey: null, noteKey: null, color: ANLAGE_COLOR.loading };
  }
  return { valueKey: 'status_kpi_ok', ...note, color: null };
};

/** The toast for new measurements: its i18n key and options, and variant. */
export const liveMeasurementToast = ({
  count,
  alarm,
}: Pick<LiveMeasurements, 'count' | 'alarm'>): {
  key: string;
  options?: { count: number };
  variant: 'warning' | 'info';
} => {
  const variant = alarm ? 'warning' : 'info';
  if (count === null) {
    // Found by the background check: how many is unknown.
    return { key: 'status_live_measurement_new', variant };
  }
  return {
    key: alarm ? 'status_live_measurement_alarm' : 'status_live_measurement',
    options: { count },
    variant,
  };
};
