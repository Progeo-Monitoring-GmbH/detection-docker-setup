import type { TFunction } from 'i18next';

import { formatBytes, STATUS_COLORS } from './chartTheme';

/* Types and pure helpers of the database usage page (DatabaseUsageView.tsx, GET /v1/database-usage/). */

export type Status = keyof typeof STATUS_COLORS;

/** One project database of GET /v1/database-usage/ (helper/database_usage.py). */
export type DatabaseRow = {
  database: string;
  project: number | string | null;
  name: string | null;
  size_bytes: number | null;
  devices: number;
  measurements: number | null;
  stats_at: string | null;
  last_measurement_at: string | null;
  status: Status;
  error: string | null;
};

/** What a run (plan, cached or finished result) says besides the rows. */
export type Usage = {
  generated_at: string;
  stale_days: number;
  /** PROJECT_DB_SPLIT: off, the app still works in the main database. */
  split_enabled: boolean;
  default: { database: string; size_bytes: number | null };
};

/** The chunked build while it runs: chunks and databases done. */
export type BuildProgress = { chunks: number; chunksDone: number; databases: number; databasesDone: number };

export type Filter = 'all' | 'dead' | Status;

export const usageOf = (data: Record<string, unknown>): Usage => ({
  generated_at: String(data.generated_at ?? ''),
  stale_days: Number(data.stale_days) || 30,
  split_enabled: Boolean(data.split_enabled),
  default: (data.default ?? { database: '', size_bytes: null }) as Usage['default'],
});

export const STATUS_ORDER: Status[] = ['active', 'stale', 'no_measurements', 'no_devices', 'error'];
const DEAD: Status[] = ['no_measurements', 'no_devices'];
export const LARGEST = 15;

/** What wipe_project_databases takes: the project id ("unknown"), else the database name. */
export const scriptId = (row: DatabaseRow) => (row.project != null ? String(row.project) : row.database);

/** Statuses of databases in use - the wipe script refuses them without --allow-active. */
export const IN_USE: Status[] = ['active', 'stale'];

export const projectLabel = (row: DatabaseRow) =>
  row.project == null ? row.database : typeof row.project === 'number' ? `#${row.project}` : String(row.project);

export type StatusTotals = Record<Status, { databases: number; size_bytes: number }>;

/** Databases and storage per status - while a build runs, those of the chunks so far. */
export const totalsByStatus = (rows: DatabaseRow[]): StatusTotals => {
  const counts = Object.fromEntries(
    STATUS_ORDER.map((status) => [status, { databases: 0, size_bytes: 0 }]),
  ) as StatusTotals;
  rows.forEach((row) => {
    const total = counts[row.status] ?? counts.error;
    total.databases += 1;
    total.size_bytes += row.size_bytes ?? 0;
  });
  return counts;
};

/** The dead databases (no devices or never a measurement): count and storage. */
export const deadTotals = (totals: StatusTotals) => ({
  databases: DEAD.reduce((sum, status) => sum + totals[status].databases, 0),
  size_bytes: DEAD.reduce((sum, status) => sum + totals[status].size_bytes, 0),
});

export const filterRows = (rows: DatabaseRow[], filter: Filter) =>
  filter === 'all'
    ? rows
    : rows.filter((row) => (filter === 'dead' ? DEAD.includes(row.status) : row.status === filter));

/** The largest databases, largest on top - a dead one among them is storage to free. */
export const largestRows = (rows: DatabaseRow[]) =>
  [...rows].sort((a, b) => (b.size_bytes ?? 0) - (a.size_bytes ?? 0)).slice(0, LARGEST).reverse();

/** The KPI tiles - "–" until the plan answered. */
export const usageKpis = (
  t: TFunction,
  usage: Usage | null,
  rows: DatabaseRow[],
  totals: StatusTotals,
  progress: BuildProgress | null,
) => {
  const dead = deadTotals(totals);
  const projectSize = rows.reduce((sum, row) => sum + (row.size_bytes ?? 0), 0);
  const shown = (value: string) => (usage ? value : '–');
  return [
    {
      label: t('dbu_kpi_databases'),
      value: shown(String(rows.length)),
      note: progress ? t('dbu_kpi_scanned', { total: progress.databases }) : undefined,
    },
    {
      label: t('dbu_kpi_dead'),
      value: shown(String(dead.databases)),
      note: usage ? t('dbu_kpi_dead_note', { size: formatBytes(dead.size_bytes) }) : undefined,
      valueColor: dead.databases ? STATUS_COLORS.no_devices : undefined,
    },
    {
      label: t('dbu_kpi_stale'),
      value: shown(String(totals.stale.databases)),
      note: usage ? t('dbu_kpi_stale_note', { days: usage.stale_days }) : undefined,
    },
    { label: t('dbu_kpi_project_size'), value: shown(formatBytes(projectSize)) },
    {
      label: t('dbu_kpi_default_size'),
      value: shown(formatBytes(usage?.default.size_bytes)),
      note: usage?.default.database,
    },
  ];
};
