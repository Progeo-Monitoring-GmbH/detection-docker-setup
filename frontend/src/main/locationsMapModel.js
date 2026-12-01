/** The pure helpers of the location map (LocationsMapView): ages, states, labels, the live flash. */

export const FLASH_DURATION_MS = 30000;
/** Flash strength in steps: a marker re-renders a few times while fading, not every tick. */
const FLASH_STEPS = 20;
// Per browser: whether the live measurement messages are muted.
const TOASTS_MUTED_KEY = 'locmap.toasts-muted';

/**
 * GET: the locations at once and how many chunks of project databases to
 * scan; ?chunk=k: the device count and last measurement of the k-th chunk's
 * locations - like the device statistics' chunked build.
 */
export const MAP_URL = '/v1/location/map/';
/** Chunk requests at a time - each one already queries its databases in parallel on the server. */
export const CHUNK_CONCURRENCY = 2;

/**
 * The rows with a chunk's activity ({id: [device count, last measurement]})
 * - a live update newer than the chunk's last measurement is kept.
 */
export const withActivity = (rows, activity) => {
  if (!activity || !Object.keys(activity).length) {
    return rows;
  }
  return rows.map((row) => {
    const entry = activity[row.id];
    if (!entry) {
      return row;
    }
    const [deviceCount, last] = entry;
    const newest =
      row.last_measurement_at && (!last || Date.parse(row.last_measurement_at) > Date.parse(last))
        ? row.last_measurement_at
        : last;
    return { ...row, device_count: deviceCount, last_measurement_at: newest };
  });
};

/** Muted unless this browser switched the messages on ("0"). */
export const readToastsMuted = () => {
  try {
    return window.localStorage.getItem(TOASTS_MUTED_KEY) !== '0';
  } catch {
    return true;
  }
};

export const storeToastsMuted = (muted) => {
  try {
    window.localStorage.setItem(TOASTS_MUTED_KEY, muted ? '1' : '0');
  } catch {
    // Storage unavailable (private mode): the choice holds for this visit only.
  }
};

export const hasCoordinates = (location) =>
  typeof location.latitude === 'number' &&
  Number.isFinite(location.latitude) &&
  typeof location.longitude === 'number' &&
  Number.isFinite(location.longitude);

export const ageInfoFromDate = (value) => {
  if (!value) {
    return {
      ageHours: null,
      state: 'no_data',
      label: 'No measurement yet',
      markerFill: '#a0a4ab',
      markerStroke: '#6c757d',
      badge: 'secondary',
    };
  }

  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return {
      ageHours: null,
      state: 'no_data',
      label: String(value),
      markerFill: '#a0a4ab',
      markerStroke: '#6c757d',
      badge: 'secondary',
    };
  }

  const ageHours = Math.max(
    0,
    (Date.now() - parsed.getTime()) / (1000 * 60 * 60),
  );
  if (ageHours <= 1) {
    return {
      ageHours,
      state: 'fresh_1h',
      label: '<= 1h',
      markerFill: '#2dc653',
      markerStroke: '#1b9e43',
      badge: 'success',
    };
  }

  if (ageHours <= 24) {
    return {
      ageHours,
      state: 'fresh_24h',
      label: `${Math.round(ageHours)}h`,
      markerFill: '#f7b801',
      markerStroke: '#d48e00',
      badge: 'warning',
    };
  }

  if (ageHours <= 72) {
    return {
      ageHours,
      state: 'late_72h',
      label: `${(ageHours / 24).toFixed(1)}d`,
      markerFill: '#f18701',
      markerStroke: '#c86d00',
      badge: 'warning',
    };
  }

  return {
    ageHours,
    state: 'stale',
    label: `${(ageHours / 24).toFixed(1)}d`,
    markerFill: '#d00000',
    markerStroke: '#9d0208',
    badge: 'danger',
  };
};

/** The state badges - each one filters the map and the list to its state. */
export const STATE_BADGES = [
  { state: 'all', bg: 'dark' },
  { state: 'fresh_1h', bg: 'success' },
  { state: 'fresh_24h', bg: 'warning', text: 'dark' },
  { state: 'late_72h', bg: 'warning' },
  { state: 'stale', bg: 'danger' },
  { state: 'no_data', bg: 'secondary' },
  // Not an age: the locations staff marked for the purge script.
  { state: 'purgeable', bg: 'light', text: 'dark' },
];

/** Staff may mark these states as purgeable (ProgeoLocation.purgeable). */
export const PURGE_CANDIDATE_STATES = new Set(['stale', 'no_data']);

export const isPurgeable = (location) => location.purgeable === true;

/** A purgeable location looks switched off: grey, dashed, see-through. */
export const PURGEABLE_MARKER = { fill: '#dee2e6', stroke: '#6c757d' };

export const matchesStateFilter = (location, stateFilter) => {
  if (stateFilter === 'all') {
    return true;
  }
  if (stateFilter === 'purgeable') {
    return isPurgeable(location);
  }
  return ageInfoFromDate(location.last_measurement_at).state === stateFilter;
};

export const STATE_TITLES = {
  fresh_1h: 'Fresh (<=1h)',
  fresh_24h: 'Recent (<=24h)',
  late_72h: 'Late (<=72h)',
  stale: 'Stale (>72h)',
  no_data: 'No data yet',
  purgeable: 'Purgeable',
};

export const buildLocationLabel = (location) => {
  const name = location.name || 'Unknown location';
  const project = location.project_id
    ? `#${location.project_id}`
    : 'No project';
  return `${project} - ${name}`;
};

export const buildLocationMeta = (location) =>
  [location.address, location.plz, location.city].filter(Boolean).join(', ');

export const blendHexColor = (fromHex, toHex, t) => {
  const clampT = Math.min(1, Math.max(0, t));
  const from = fromHex.replace('#', '');
  const to = toHex.replace('#', '');
  const channel = (offset) => {
    const a = parseInt(from.slice(offset, offset + 2), 16);
    const b = parseInt(to.slice(offset, offset + 2), 16);
    return Math.round(a + (b - a) * clampT)
      .toString(16)
      .padStart(2, '0');
  };
  return `#${channel(0)}${channel(2)}${channel(4)}`;
};

/** How many locations are in each state - and how many are marked purgeable. */
export const stateStatsOf = (rows) => {
  const counts = { fresh_1h: 0, fresh_24h: 0, late_72h: 0, stale: 0, no_data: 0, purgeable: 0 };
  rows.forEach((location) => {
    counts[ageInfoFromDate(location.last_measurement_at).state] += 1;
    if (isPurgeable(location)) {
      counts.purgeable += 1;
    }
  });
  return counts;
};

/** A marker's flash (1 right after a live measurement, fading to 0) - in FLASH_STEPS steps. */
export const flashStrength = (flashUntil, now) => {
  const remaining = (flashUntil || 0) - now;
  return remaining > 0 ? Math.ceil((remaining / FLASH_DURATION_MS) * FLASH_STEPS) / FLASH_STEPS : 0;
};
