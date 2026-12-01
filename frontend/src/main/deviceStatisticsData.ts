import type { TFunction } from 'i18next';

import { STATUS_COLORS } from '../styles/chartTheme';
import { addCounts, mergeTypeCounts } from './deviceStatisticsBuild';

/*
 * Types and pure helpers of the device statistics page (DeviceStatisticsView.tsx,
 * GET /v1/status/device_statistics/).
 */

/** A row of GET /v1/status/device_statistics/ - devices.* and by_type values. */
export type StatisticsDevice = {
  id: number;
  /** Database holding the row (ids are only unique per project database). */
  database: string;
  raw_hash: string;
  display_name: string | null;
  type: string | null;
  hardware: string | null;
  chip_id: string | null;
  device_ip: string | null;
  location_id: number | null;
  location_name: string | null;
  project_id: number | null;
  last_measurement_at: string | null;
  measured_24h: boolean;
  missing_points: boolean;
  dead: boolean;
};

/** A row of locations.* of GET /v1/status/device_statistics/. */
export type StatisticsLocation = {
  id: number;
  database: string;
  name: string | null;
  project_id: number | null;
  device_count: number;
  last_measurement_at: string | null;
  point_count: number;
  has_points: boolean;
  has_lageplan: boolean;
  unused: boolean;
  dead: boolean;
  /** Marked for the purge script (ProgeoLocation.purgeable): true, false = kept, null = not reviewed. */
  purgeable?: boolean | null;
};

type StatisticsTotals = {
  devices: number;
  locations: number;
  with_chip_id: number;
  without_chip_id: number;
  measured_24h: number;
  not_measured_24h: number;
  missing_points: number;
  dead: number;
  unused_locations: number;
  locations_missing_points: number;
  /** Locations without latitude and longitude - not on the map. */
  locations_without_gps: number;
};

type StatisticsTypeRow = {
  type: string;
  label: string;
  count: number;
};

/** One section response of GET /v1/status/device_statistics/?section=... */
export type DeviceStatisticsSection = {
  generated_at: string | null;
  totals: StatisticsTotals;
  by_type: StatisticsTypeRow[];
  devices: {
    by_type: Record<string, StatisticsDevice[]>;
    with_chip_id: StatisticsDevice[];
    without_chip_id: StatisticsDevice[];
    measured_24h: StatisticsDevice[];
    not_measured_24h: StatisticsDevice[];
    missing_points: StatisticsDevice[];
    dead: StatisticsDevice[];
  };
  locations: Record<string, StatisticsLocation[]>;
};

/** The API section a tab requests. `by_type` also carries the overview. */
export type StatisticsRequestSection =
  | 'overview'
  | 'by_type'
  | 'chip_id'
  | 'measured'
  | 'points'
  | 'dead'
  | 'unused_locations'
  | 'locations_missing_points'
  | 'dead_locations'
  | 'locations_without_gps';

export type StatsSection =
  | 'by_type'
  | 'chip_id'
  | 'measured'
  | 'points'
  | 'dead'
  | 'unused_locations'
  | 'locations_missing_points'
  | 'dead_locations'
  | 'locations_without_gps';

/** One selected table row; `database` addresses it for bulk deletion. */
export type SelectedRow = {
  kind: 'device' | 'location';
  id: number;
  database: string;
};

/** The chunked build while it runs: chunks/databases done, the counts so far. */
export type BuildProgress = {
  chunks: number;
  chunksDone: number;
  databases: number;
  databasesDone: number;
  totals: StatisticsTotals;
  byType: StatisticsTypeRow[];
};

export const EMPTY_TOTALS: StatisticsTotals = {
  devices: 0,
  locations: 0,
  with_chip_id: 0,
  without_chip_id: 0,
  measured_24h: 0,
  not_measured_24h: 0,
  missing_points: 0,
  dead: 0,
  unused_locations: 0,
  locations_missing_points: 0,
  locations_without_gps: 0,
};

/** Missing lists/keys become empty instead of crashing the page. */
export const normalizeSection = (raw: unknown): DeviceStatisticsSection => {
  const data = (raw || {}) as Partial<DeviceStatisticsSection>;
  const devices = (data.devices ?? {}) as Partial<
    DeviceStatisticsSection['devices']
  >;
  return {
    generated_at: data.generated_at ?? null,
    totals: { ...EMPTY_TOTALS, ...(data.totals ?? {}) },
    by_type: data.by_type ?? [],
    devices: {
      by_type: devices.by_type ?? {},
      with_chip_id: devices.with_chip_id ?? [],
      without_chip_id: devices.without_chip_id ?? [],
      measured_24h: devices.measured_24h ?? [],
      not_measured_24h: devices.not_measured_24h ?? [],
      missing_points: devices.missing_points ?? [],
      dead: devices.dead ?? [],
    },
    locations: data.locations ?? {},
  };
};

/** The API section a tab needs (the overview - totals, type counts - comes with the build). */
export const REQUEST_SECTION: Record<StatsSection, StatisticsRequestSection> = {
  by_type: 'by_type',
  chip_id: 'chip_id',
  measured: 'measured',
  points: 'points',
  dead: 'dead',
  unused_locations: 'unused_locations',
  locations_missing_points: 'locations_missing_points',
  dead_locations: 'dead_locations',
  locations_without_gps: 'locations_without_gps',
};

const RED = '#B42318';
const AMBER = '#B54708';

/** The tabs of the list card, in order. */
export const sectionOptions = (t: TFunction) => [
  { value: 'by_type', label: t('device_stats_by_type_title') },
  { value: 'chip_id', label: t('device_stats_view_chip_id') },
  { value: 'measured', label: t('device_stats_view_measured') },
  { value: 'points', label: t('device_stats_missing_points') },
  { value: 'dead', label: t('device_stats_dead_devices') },
  { value: 'unused_locations', label: t('device_stats_unused_locations') },
  {
    value: 'locations_missing_points',
    label: t('device_stats_locations_missing_points'),
  },
  { value: 'dead_locations', label: t('device_stats_dead_locations') },
  {
    value: 'locations_without_gps',
    label: t('device_stats_locations_without_gps'),
  },
];

/** A colour for counts that need attention (above 0), else none. */
const attention = (count: number, color: string) =>
  count > 0 ? color : undefined;

/** The KPI tiles - "–" until the first counts are there. */
export const kpiTiles = (
  t: TFunction,
  totals: StatisticsTotals,
  hasTotals: boolean,
) => {
  const value = (count: number) => (hasTotals ? String(count) : '–');
  const note = (key: string, count: number) =>
    hasTotals ? t(key, { count }) : undefined;
  return [
    {
      label: t('device_stats_kpi_devices'),
      value: value(totals.devices),
      note: note('device_stats_kpi_locations_note', totals.locations),
    },
    {
      label: t('device_stats_with_chip_id'),
      value: value(totals.with_chip_id),
      note: note('device_stats_kpi_without_chip_id_note', totals.without_chip_id),
    },
    {
      label: t('device_stats_measured_24h'),
      value: value(totals.measured_24h),
      note: note('device_stats_kpi_not_measured_24h_note', totals.not_measured_24h),
    },
    {
      label: t('device_stats_missing_points'),
      value: value(totals.missing_points),
    },
    {
      label: t('device_stats_dead_devices'),
      value: value(totals.dead),
      valueColor: attention(totals.dead, RED),
    },
    {
      label: t('device_stats_unused_locations'),
      value: value(totals.unused_locations),
      valueColor: attention(totals.unused_locations, AMBER),
    },
    {
      label: t('device_stats_locations_missing_points'),
      value: value(totals.locations_missing_points),
      valueColor: attention(totals.locations_missing_points, AMBER),
    },
    {
      label: t('device_stats_locations_without_gps'),
      value: value(totals.locations_without_gps),
      valueColor: attention(totals.locations_without_gps, AMBER),
      testId: 'device-stats-kpi-without-gps',
    },
  ];
};

/**
 * Every device is exactly one of these: measured within 24 h, measured
 * within 30 days (offline), or dead (older or never - device_inventory).
 */
export const statusSlices = (t: TFunction, totals: StatisticsTotals) => [
  {
    key: 'online',
    label: t('device_stats_status_online'),
    count: totals.measured_24h,
    color: STATUS_COLORS.active,
  },
  {
    key: 'offline',
    label: t('device_stats_status_offline'),
    count: Math.max(0, totals.devices - totals.measured_24h - totals.dead),
    color: STATUS_COLORS.stale,
  },
  {
    key: 'dead',
    label: t('device_stats_status_dead'),
    count: totals.dead,
    color: RED,
  },
];

/**
 * What the page shows: the current tab's response, else the overview, else
 * the counts of the chunks scanned so far (while a build runs).
 */
export const displayedCounts = (
  current: DeviceStatisticsSection | null,
  overview: DeviceStatisticsSection | null,
  progress: BuildProgress | null,
) => {
  const live = progress && progress.chunksDone > 0 ? progress : null;
  return {
    totals: current?.totals ?? overview?.totals ?? live?.totals ?? EMPTY_TOTALS,
    hasTotals: current != null || overview != null || live != null,
    generatedAt: current?.generated_at ?? overview?.generated_at ?? null,
    typeRows: overview?.by_type ?? live?.byType ?? [],
    hasCounts: overview != null || live != null,
  };
};

/** The running build after one more chunk: its databases and counts added. */
export const addChunkProgress = (
  current: BuildProgress,
  chunk: Record<string, unknown>,
): BuildProgress => ({
  ...current,
  chunksDone: current.chunksDone + 1,
  databasesDone: current.databasesDone + (Number(chunk.databases) || 0),
  totals: addCounts(
    current.totals,
    (chunk.totals ?? {}) as Partial<StatisticsTotals>,
  ),
  byType: mergeTypeCounts(
    current.byType,
    (chunk.by_type ?? []) as StatisticsTypeRow[],
  ),
});
