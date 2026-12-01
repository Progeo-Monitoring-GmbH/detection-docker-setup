/** Rows, alarm summaries and the pure list helpers of the locations overview. */
import type { LocationFlags } from '../components/location/locationFlags';
import type { SelectedLocation } from './locationSelection';

/** Staff: the switched-off flags of a location (locationFlags.tsx) - null for everyone else. */
export type FlagsOf = (id: number | null | undefined) => LocationFlags | null;

export type LocationRow = {
  id: number;
  name?: string | null;
  city?: string | null;
  address?: string | null;
  plz?: string | null;
  project_id?: number | null;
  /** The customer's own project number - only staff and customer admins get it (searchable). */
  customer_project_nr?: string | null;
  /** ProgeoLocation.PROJECT_TYPE_CHOICES - the product (smartex® dm, ...). */
  project_type?: number | null;
  measurement_count?: number;
  /** Devices of the location (details) - the "only connected" switch. */
  device_count?: number | null;
  last_measurement_at?: string | null;
  /** Part of a merged project (helper/location_merge.py): its parent's id. */
  parent_location?: number | null;
  /** An older merged project (nothing moved): how many locations it groups. */
  part_count?: number;
  /** Merged into its parent_location - its devices moved there (staff only). */
  merged?: boolean;
  /** Staff: how many projects were merged into this one. */
  merged_count?: number;
};

export type LocationAlarmSummary = {
  count: number;
  active: number;
};

/** A row of GET /v1/alarm/active/: a not yet normalized alarm. */
export type ActiveAlarm = {
  id: number;
  triggered_at: string | null;
  still_active_at: string | null;
  status: string | null;
  sensor_id: number | null;
  max_value: number | null;
  threshold: number | null;
  device: { id: number; raw_hash: string; display_name: string };
  location: {
    id: number;
    name: string | null;
    project_id: number | null;
    city: string | null;
  };
};

/**
 * Alarm summaries with a new batch for `ids`: their old (maybe cached) entries
 * replaced. The backend only returns an entry for locations that actually have
 * alarms - the rest of `ids` get an explicit zero, so an absent key reliably
 * means "not loaded yet" (the loading spinner) rather than "confirmed no alarms".
 */
export const mergeAlarmSummary = (
  current: Record<string, LocationAlarmSummary>,
  loaded: Record<string, LocationAlarmSummary>,
  ids: number[],
) => {
  const next = { ...current };
  ids.forEach((id) => {
    next[String(id)] = loaded[String(id)] ?? { count: 0, active: 0 };
  });
  return next;
};

/** Rows with the detail fields of `details` merged in. */
export const mergeDetails = (rows: LocationRow[], details: LocationRow[]) => {
  const detailsById = new Map(details.map((detail) => [detail.id, detail]));
  return rows.map((row) => {
    const detail = detailsById.get(row.id);
    return detail ? { ...row, ...detail } : row;
  });
};

/**
 * A fresh /min list over the shown (cached) one: its rows and order, each row
 * keeping the details it had (state, last measurement) until they are
 * refreshed too - a reload shows no loading cells for rows it knows.
 */
export const refreshRows = (shown: LocationRow[], fresh: LocationRow[]) => {
  const byId = new Map(shown.map((row) => [row.id, row]));
  return fresh.map((row) => {
    const known = byId.get(row.id);
    return known ? { ...known, ...row } : row;
  });
};

/**
 * "Only objects with connected devices" - filtered here, not by the backend.
 * A merged project has no devices of its own: it counts when one of its parts
 * has some. Rows whose devices aren't loaded yet stay (the first load only -
 * after that the cache knows them), so the table never starts empty.
 */
export const connectedRowFilter = (rows: LocationRow[]) => {
  const partDevices = new Map<number, number>();
  // Merged projects with a part whose devices aren't loaded yet.
  const partsPending = new Set<number>();
  rows.forEach((row) => {
    if (row.parent_location == null) {
      return;
    }
    if (row.device_count === undefined) {
      partsPending.add(row.parent_location);
    } else {
      partDevices.set(row.parent_location, (partDevices.get(row.parent_location) ?? 0) + (row.device_count ?? 0));
    }
  });
  const ownDevices = (row: LocationRow) => row.device_count === undefined || (row.device_count ?? 0) > 0;
  return (row: LocationRow) =>
    ownDevices(row) || (partDevices.get(row.id) ?? 0) > 0 || partsPending.has(row.id);
};

/** A merged project is one row: its parts (when the project itself is listed) are hidden. */
export const listedLocationRows = (rows: LocationRow[]) => {
  const ids = new Set(rows.map((row) => row.id));
  return rows.filter(
    (row) => row.parent_location == null || !ids.has(row.parent_location),
  );
};

/**
 * The selected rows for the assign/merge dialogs. An older merged project
 * brings its parts (hidden behind its row) along.
 */
export const selectedLocationsOf = (
  rows: LocationRow[],
  selected: Set<number>,
): SelectedLocation[] =>
  rows
    .filter(
      (row) =>
        selected.has(row.id) ||
        (row.parent_location != null && !row.merged && selected.has(row.parent_location)),
    )
    .map((row) => ({
      id: row.id,
      name: row.name,
      project_id: row.project_id,
      parent_location: row.parent_location,
      part_count: row.part_count,
      merged: row.merged,
    }));
