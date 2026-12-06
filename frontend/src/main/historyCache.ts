import type { SensorHeatmapResponse } from '../components/device/sensorHeatmapTypes';

/**
 * The status page's last loaded whole history per location, kept in this
 * tab's memory: going back to a location (another tab of the portal, the
 * next location and back) shows it at once while the fresh one loads
 * (useLocationHistory) - instead of an empty plan.
 *
 * Only in memory - never written to the browser's storage - and per user:
 * the key holds the user (and "view as normal user", which sees fewer
 * measurements); a logout empties it (CoreAuthProvider). A request the
 * server refuses (403) drops the location's entry and hides it. It only
 * ever holds what the server sent this user in this tab.
 */

/** Whole histories are a few MB each: the last few locations only. */
const MAX_ENTRIES = 6;

export type CachedHistory = {
  history: SensorHeatmapResponse;
  loadedAt: number;
};

const entries = new Map<string, CachedHistory>();

/** The key of a location's history for `user` - null without a user (nothing kept). */
export const historyCacheKey = (
  user: { user_id?: unknown } | null | undefined,
  viewAsUser: boolean,
  demo: boolean,
  locationId: number,
  profile: string,
  kind: string | undefined,
): string | null => {
  const id = user?.user_id;
  if (id == null || id === '') {
    return null;
  }
  return [String(id), viewAsUser ? 'as-user' : '', demo ? 'demo' : '', locationId, profile, kind ?? ''].join('|');
};

export const cachedHistory = (key: string | null): CachedHistory | null => (key ? (entries.get(key) ?? null) : null);

export const keepHistory = (key: string | null, entry: CachedHistory) => {
  if (!key) {
    return;
  }
  // Newest last: the oldest goes first when there are too many.
  entries.delete(key);
  entries.set(key, entry);
  while (entries.size > MAX_ENTRIES) {
    entries.delete(entries.keys().next().value as string);
  }
};

export const forgetHistory = (key: string | null) => {
  if (key) {
    entries.delete(key);
  }
};

export const clearHistoryCache = () => entries.clear();
