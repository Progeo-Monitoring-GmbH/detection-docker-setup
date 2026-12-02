/**
 * The parts of one live session of useLocationLiveRevision.ts (one effect
 * run): the per-kind bookkeeping with its background check, and the socket
 * with its watchdog and reconnects. Both share a SessionLife - the effect's
 * cleanup ends it, a forbidden socket stops it.
 */
import type { AuthContextType } from '../../hooks/CoreAuthProvider.tsx';
import axiosConfig from '../axiosConfig';
import { getWsBaseUrl } from '../backendUrl';
import type { DeviceKind } from './locationTypes';
import type { LiveMeasurements } from './useLocationLiveRevision';

/** The socket of a location's status pages (backend LocationStatusConsumer). */
const locationStatusSocketPath = (locationId: number) =>
  `/ws/location/${locationId}/status/`;

/** The cheap "is there new data?" check of a location - of one device kind
 * (a location with leak devices and climate sensors), else of all of them. */
const latestMeasurementUrl = (locationId: number, kind: DeviceKind | null) =>
  `/v1/location/${locationId}/latest-measurement/${kind ? `?kind=${kind}` : ''}`;

/** The backend's heartbeat comes every 20 s - silence this long: reconnect. */
const SOCKET_WATCHDOG_MS = 60_000;
const RECONNECT_MIN_MS = 5_000;
const RECONNECT_MAX_MS = 120_000;

/** Messages this close together (several devices at once) reload once. */
export const LIVE_COALESCE_MS = 1_000;
/** Closed by the backend: no access to the location - no reconnect, no
 * checks (the backend accepts and then closes, so this code reaches the
 * browser). */
export const CLOSE_FORBIDDEN = 4403;
/** Closed by the backend: no valid login (yet) - tried again later, with
 * the token the page has then. */
export const CLOSE_UNAUTHENTICATED = 4401;
/** The check runs this often while the socket is down... */
export const LIVE_CHECK_MS = 60_000;
/** ...and this often while it is up - in case an announcement got lost. */
const LIVE_CHECK_SOCKET_MS = 5 * 60_000;

/** The SPA's login (a JWT): the socket's first message - a browser can't
 * send headers with a websocket, and magic-link logins have no session. */
const authToken = () => {
  try {
    return localStorage.getItem('authToken');
  } catch {
    return null;
  }
};

/** A new measurement of the location, as the backend announces it. */
type LocationStatusUpdate = {
  alarm: boolean;
  measurementId: number | null;
  /** The device's kind - "leak" when the message names none (older backend). */
  kind: DeviceKind;
};

const KIND_NAMES: readonly DeviceKind[] = ['leak', 'climate'];

/** The announcement of new data of `locationId` in a socket message - null
 * for anything else (heartbeats, another location, no JSON). */
export const parseLocationStatusUpdate = (
  data: unknown,
  locationId: number,
): LocationStatusUpdate | null => {
  if (typeof data !== 'string') {
    return null;
  }
  try {
    const message = JSON.parse(data) as {
      type?: string;
      location_id?: number;
      alarm?: boolean;
      measurement_id?: number | null;
      kind?: string;
    };
    if (
      message?.type !== 'location_status' ||
      Number(message.location_id) !== locationId
    ) {
      return null;
    }
    return {
      alarm: Boolean(message.alarm),
      measurementId:
        typeof message.measurement_id === 'number'
          ? message.measurement_id
          : null,
      kind: KIND_NAMES.find((kind) => kind === message.kind) ?? 'leak',
    };
  } catch {
    return null;
  }
};

export type SessionLife = {
  disposed: boolean;
  /** No access: neither the socket nor the checks go on. */
  stopped: boolean;
};

/** What one kind keeps between the socket's messages and its checks. */
type KindState = {
  /** The newest measurement the page knows of; undefined until the first check. */
  known: number | null | undefined;
  checking: boolean;
  /** No access: no further checks of this kind. */
  stopped: boolean;
  /** What arrived since the last reload. */
  pending: { count: number | null; alarm: boolean } | null;
  coalesceTimer: number | undefined;
};

type KindTrackerOptions = {
  locationId: number;
  followed: readonly DeviceKind[];
  life: SessionLife;
  /** The login the check asks with (the latest one). */
  auth: () => AuthContextType;
  /** New data of a kind arrived (coalesced): reload it. */
  onArrived: (measurements: LiveMeasurements) => void;
};

/** The pending news per kind, reloaded at most once per LIVE_COALESCE_MS. */
const kindPending = (
  states: Map<DeviceKind, KindState>,
  { life, onArrived }: KindTrackerOptions,
) => {
  const reload = (kind: DeviceKind, state: KindState) => {
    if (state.coalesceTimer !== undefined) {
      return;
    }
    state.coalesceTimer = window.setTimeout(() => {
      state.coalesceTimer = undefined;
      const arrived = state.pending;
      state.pending = null;
      if (life.disposed || !arrived) {
        return;
      }
      onArrived({ ...arrived, kind });
    }, LIVE_COALESCE_MS);
  };
  /** `count` new measurements of `kind` (null: some, found by the check). */
  return (kind: DeviceKind, count: number | null, alarm: boolean) => {
    const state = states.get(kind);
    if (!state) {
      return;
    }
    const { pending } = state;
    const counted =
      count === null || (pending !== null && pending.count === null)
        ? null
        : (pending?.count ?? 0) + count;
    state.pending = { count: counted, alarm: Boolean(pending?.alarm) || alarm };
    reload(kind, state);
  };
};

/** The background check of one kind: only a newer id than known is news. */
const kindChecker = (
  options: KindTrackerOptions,
  newData: (kind: DeviceKind, count: number | null, alarm: boolean) => void,
) => {
  const { locationId, followed, life } = options;
  const perKind = followed.length > 1;
  return (kind: DeviceKind, state: KindState) => {
    if (state.checking || state.stopped) {
      return;
    }
    state.checking = true;
    void axiosConfig.perform_get(
      options.auth(),
      latestMeasurementUrl(locationId, perKind ? kind : null),
      (response: { data?: { id?: unknown } }) => {
        state.checking = false;
        if (life.disposed) {
          return;
        }
        const raw = response?.data?.id;
        const id = typeof raw === 'number' ? raw : null;
        if (state.known === undefined) {
          // The first check: what the page is loading right now.
          state.known = id;
        } else if (id !== null && (state.known === null || id > state.known)) {
          state.known = id;
          newData(kind, null, false);
        }
      },
      (error: { response?: { status?: number } }) => {
        state.checking = false;
        const status = error?.response?.status;
        // No access (any more) / no such location: no further checks.
        if (status === 403 || status === 404) {
          state.stopped = true;
        }
      },
    );
  };
};

/** The followed kinds' state: news from the socket or the checks. */
export const createKindTracker = (options: KindTrackerOptions) => {
  const states = new Map<DeviceKind, KindState>(
    options.followed.map((kind) => [
      kind,
      {
        known: undefined,
        checking: false,
        stopped: false,
        pending: null,
        coalesceTimer: undefined,
      },
    ]),
  );
  const newData = kindPending(states, options);
  const checkKind = kindChecker(options, newData);

  return {
    newData,
    knowOf: (kind: DeviceKind, id: number | null) => {
      const state = states.get(kind);
      if (state && id !== null && (state.known == null || id > state.known)) {
        state.known = id;
      }
    },
    checkAll: () => states.forEach((state, kind) => checkKind(kind, state)),
    dispose: () =>
      states.forEach((state) => window.clearTimeout(state.coalesceTimer)),
  };
};

/** Silence this long (no heartbeat) runs `onSilence`; every message rearms it. */
const socketWatchdog = (onSilence: () => void) => {
  let timer: number | undefined;
  return {
    arm: () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(onSilence, SOCKET_WATCHDOG_MS);
    },
    clear: () => window.clearTimeout(timer),
  };
};

/** Reconnects with a growing delay - back to the shortest once open. */
const reconnectBackoff = () => {
  let timer: number | undefined;
  let delay = RECONNECT_MIN_MS;
  return {
    reset: () => {
      delay = RECONNECT_MIN_MS;
    },
    schedule: (connect: () => void) => {
      timer = window.setTimeout(connect, delay);
      delay = Math.min(delay * 2, RECONNECT_MAX_MS);
    },
    clear: () => window.clearTimeout(timer),
  };
};

type LocationSocketOptions = {
  locationId: number;
  life: SessionLife;
  /** Open again after it was down (or never up): what arrived meanwhile
   * wasn't announced. */
  onReopened: () => void;
  onUpdate: (update: LocationStatusUpdate) => void;
};

/** The location's status socket, reconnected with a growing delay. */
export const createLocationSocket = (options: LocationSocketOptions) => {
  const { locationId, life } = options;
  let socket: WebSocket | null = null;
  let socketOpen = false;
  let attempts = 0;
  const watchdog = socketWatchdog(() => socket?.close());
  const backoff = reconnectBackoff();

  const connect = () => {
    if (life.disposed || life.stopped || typeof WebSocket === 'undefined') {
      return;
    }
    attempts += 1;
    const ws = new WebSocket(
      `${getWsBaseUrl()}${locationStatusSocketPath(locationId)}`,
    );
    socket = ws;
    ws.onopen = () => {
      socketOpen = true;
      backoff.reset();
      watchdog.arm();
      ws.send(JSON.stringify({ type: 'auth', token: authToken() }));
      // Not the first try: the socket was down (or never up).
      if (attempts > 1) {
        options.onReopened();
      }
    };
    ws.onmessage = (event) => {
      watchdog.arm();
      const update = parseLocationStatusUpdate(event.data, locationId);
      if (update) {
        options.onUpdate(update);
      }
    };
    ws.onclose = (event) => {
      socketOpen = false;
      watchdog.clear();
      if (life.disposed) {
        return;
      }
      if (event.code === CLOSE_FORBIDDEN) {
        life.stopped = true;
        return;
      }
      // Dropped, or not logged in yet (CLOSE_UNAUTHENTICATED): again later.
      backoff.schedule(connect);
    };
  };

  return {
    connect,
    isOpen: () => socketOpen,
    clearTimers: () => {
      watchdog.clear();
      backoff.clear();
    },
    close: () => socket?.close(),
  };
};

/** The background checks of all kinds: `check` right away (page opened,
 * socket back, tab shown again) and on a timer - every LIVE_CHECK_MS while
 * the socket is down, LIVE_CHECK_SOCKET_MS while it is up. */
export const createCheckSchedule = (
  life: SessionLife,
  checkAll: () => void,
  socketOpen: () => boolean,
) => {
  let lastCheck = 0;
  let timer: number | undefined;
  const check = () => {
    if (life.disposed || life.stopped) {
      return;
    }
    lastCheck = Date.now();
    checkAll();
  };
  const onVisible = () => {
    if (document.visibilityState === 'visible') {
      check();
    }
  };
  const tick = () => {
    if (document.visibilityState === 'hidden') {
      return;
    }
    const every = socketOpen() ? LIVE_CHECK_SOCKET_MS : LIVE_CHECK_MS;
    // A check that ran meanwhile (tab shown, reconnect) counts.
    if (Date.now() - lastCheck >= every - LIVE_CHECK_MS / 2) {
      check();
    }
  };

  return {
    check,
    /** The timer and the tab's visibility - then the first check. */
    start: () => {
      timer = window.setInterval(tick, LIVE_CHECK_MS);
      document.addEventListener('visibilitychange', onVisible);
      check();
    },
    stop: () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    },
  };
};
