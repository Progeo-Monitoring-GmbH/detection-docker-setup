import type { TFunction } from 'i18next';
import type { StatTileProps } from '../components/ui/kit/StatTile';

/** Types and pure rules of the device overview (DeviceListView). */

type HashKind = 'project' | 'mac' | 'legacy';

/** A row of /v1/status/location_devices/ (DeviceSerializer + overview fields). */
export type OverviewDevice = {
  id: number;
  location: number | null;
  raw_hash: string;
  display_name?: string;
  /** Technical class (smartbox, node, smartex io, ...). */
  type?: string | null;
  /** The precise model ("smartex dm") - null if hardware names no known one. */
  model: string | null;
  hardware?: string | null;
  version?: string | null;
  mac?: string | null;
  data_interval?: number;
  last_measurement_at: string | null;
  last_seen_at: string | null;
  online: boolean;
  /** Newest battery reading (V) - a Dragino's, for one. */
  battery_v?: number | null;
  /** Below its sensor's limit (a Dragino: DRAGINO_BATTERY_LOW_V). */
  battery_low?: boolean;
  hash_kind: HashKind;
  ip: string | null;
  /** null: not pinged, or no private IPv4 to ping. */
  ping: boolean | null;
  /** Staff get one mail when the device's next measurement arrives; cleared by the server then. */
  notify_on_measurements?: boolean;
  /** M5 AIN4 controller (its own config format and command set). */
  is_m5?: boolean;
  /** Read by the config editor (DeviceConfigDialog). */
  project_id?: number | string | null;
  device_ip?: string | null;
  pull_resistance?: number | null;
  /** Legacy GPRS controller: configured through its answer (LegacyGprsConfigPanel). */
  legacy_gprs?: { script: string; role: string } | null;
};

type OverviewStats = {
  total: number;
  online: number;
  offline: number;
  never_seen: number;
  hash_kinds: Record<HashKind, number>;
  ping: { reachable: number; unreachable: number; no_ip: number } | null;
};

export type Overview = {
  /** pe_geschaltet: ProgeoLocation.pe_geschaltet, shown in the config editor. */
  location: { id: number; project_id: number | null; name: string | null; pe_geschaltet?: boolean };
  devices: OverviewDevice[];
  stats: OverviewStats;
  pinged: boolean;
};

export type Filter = 'all' | 'online' | 'offline' | 'project';

const GREEN = '#3F7A1C';

const FILTERS: Record<Filter, (device: OverviewDevice) => boolean> = {
  all: () => true,
  online: (device) => device.online,
  offline: (device) => !device.online,
  project: (device) => device.hash_kind === 'project',
};

/** The devices the filter shows. */
export const filterDevices = (devices: OverviewDevice[], filter: Filter) => devices.filter(FILTERS[filter]);

/** Online, offline (seen before) or never seen. */
type DeviceStatus = 'online' | 'offline' | 'never';

export const deviceStatus = (device: OverviewDevice): DeviceStatus => {
  if (device.online) {
    return 'online';
  }
  return device.last_seen_at ? 'offline' : 'never';
};

/** The i18n key of a status. */
export const STATUS_KEY: Record<DeviceStatus, string> = {
  online: 'devices_status_online',
  offline: 'devices_status_offline',
  never: 'devices_status_never',
};

/** Sort order of the status column: online, offline, never seen. */
export const STATUS_RANK: Record<DeviceStatus, number> = { online: 2, offline: 1, never: 0 };

/** An example of the new hash schema ("<project_id>-01") for the location's project. */
export const projectExampleOf = (overview: Overview | null) => `${overview?.location.project_id ?? 1312}-01`;

/** The ping KPI: reachable devices - "…" while pinging, "–" before. */
const pingTile = (t: TFunction, ping: OverviewStats['ping'], pinging: boolean): StatTileProps => {
  if (ping) {
    return {
      label: t('devices_kpi_ping'),
      value: String(ping.reachable),
      unit: `/ ${ping.reachable + ping.unreachable}`,
      note: t('devices_kpi_ping_note', { count: ping.no_ip }),
    };
  }
  return {
    label: t('devices_kpi_ping'),
    value: pinging ? '…' : '–',
    unit: undefined,
    note: pinging ? t('devices_pinging') : t('devices_kpi_ping_unchecked'),
  };
};

/** The KPI tiles of the location's devices (the ping one for staff). */
export const kpiTiles = (
  t: TFunction,
  stats: OverviewStats,
  { isStaff, pinging, projectExample }: { isStaff: boolean; pinging: boolean; projectExample: string },
): StatTileProps[] => [
  {
    label: t('devices_kpi_total'),
    value: String(stats.total),
    note: stats.never_seen ? t('devices_kpi_never_seen', { count: stats.never_seen }) : undefined,
  },
  {
    label: t('devices_kpi_online'),
    value: String(stats.online),
    unit: `/ ${stats.total}`,
    note: t('devices_kpi_offline', { count: stats.offline }),
    valueColor: stats.total && stats.online === stats.total ? GREEN : undefined,
  },
  ...(isStaff ? [pingTile(t, stats.ping, pinging)] : []),
  {
    label: t('devices_kpi_project_hash'),
    value: String(stats.hash_kinds.project),
    unit: `/ ${stats.total}`,
    note: t('devices_kpi_project_hash_note', { example: projectExample }),
  },
];

/** The filter choices with their counts. */
export const filterOptions = (t: TFunction, stats: OverviewStats) => [
  { value: 'all', label: `${t('devices_filter_all')} · ${stats.total}` },
  { value: 'online', label: `${t('devices_filter_online')} · ${stats.online}` },
  { value: 'offline', label: `${t('devices_filter_offline')} · ${stats.offline}` },
  { value: 'project', label: `${t('devices_filter_project')} · ${stats.hash_kinds.project}` },
];

/** ?location= of a device request: device ids are only unique within one project database. */
export const locationQuery = (location: number | null | undefined) => (location ? `?location=${location}` : '');
