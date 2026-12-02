import { useEffect, useState } from 'react';
import { useAuth } from '../../hooks/CoreAuthProvider.tsx';
import { useLatestRef } from '../components/ui/useLatestRef';
import {
  createCheckSchedule,
  createKindTracker,
  createLocationSocket,
  type SessionLife,
} from './locationLiveRevisionSession';
import type { DeviceKind } from './locationTypes';

export {
  CLOSE_FORBIDDEN,
  CLOSE_UNAUTHENTICATED,
  LIVE_CHECK_MS,
  LIVE_COALESCE_MS,
  parseLocationStatusUpdate,
} from './locationLiveRevisionSession';

/** New measurements of one device kind since its last reload: `count`
 * announced by the socket (within LIVE_COALESCE_MS) - null when the
 * background check found newer data (how many is unknown); `alarm` if one
 * reported an alarm. */
export type LiveMeasurements = {
  count: number | null;
  alarm: boolean;
  kind: DeviceKind;
};

/** A reload counter per device kind. */
export type LiveRevisions = Record<DeviceKind, number>;

export const NO_LIVE_REVISIONS: LiveRevisions = { leak: 0, climate: 0 };

/**
 * Keeps an open status page up to date with little traffic: the page shows
 * what it loaded, and this says when there is something newer - a counter
 * per device kind that goes up then (the data hooks of that kind's tab
 * reload on it) and `onMeasurements` (for a toast), once per kind.
 *
 * - The socket announces every controller sample right away, with its kind.
 * - A cheap check (the id of the newest measurement, per kind) runs when
 *   the page opens, when the socket is back after it was down, when the
 *   tab is shown again, and every LIVE_CHECK_MS while the socket is down
 *   (LIVE_CHECK_SOCKET_MS while it is up). Only a newer id reloads. With a
 *   single kind it asks without ?kind= (as before the tabs), and every
 *   announcement counts for that kind.
 *
 * `kinds`: the kinds followed - empty: off (no socket, no checks). Every
 * revision starts at 0 and stays there without access.
 */
export const useLocationLiveRevision = (
  locationId: number,
  kinds: readonly DeviceKind[],
  onMeasurements?: (measurements: LiveMeasurements) => void,
): LiveRevisions => {
  const auth = useAuth();
  const [revisions, setRevisions] = useState<LiveRevisions>(NO_LIVE_REVISIONS);
  // The latest callback / auth, without opening the socket again when they change.
  const latest = useLatestRef({ onMeasurements, auth });
  // A new array with the same kinds is no reason to reconnect.
  const kindsKey = kinds.join(',');

  useEffect(() => {
    const followed = kindsKey ? (kindsKey.split(',') as DeviceKind[]) : [];
    if (followed.length === 0) {
      return undefined;
    }
    const perKind = followed.length > 1;
    const life: SessionLife = { disposed: false, stopped: false };
    const kinds = createKindTracker({
      locationId,
      followed,
      life,
      auth: () => latest.current.auth,
      onArrived: (arrived) => {
        setRevisions((value) => ({
          ...value,
          [arrived.kind]: value[arrived.kind] + 1,
        }));
        latest.current.onMeasurements?.(arrived);
      },
    });
    const socket = createLocationSocket({
      locationId,
      life,
      onReopened: () => checks.check(),
      onUpdate: (update) => {
        // A single kind followed: every announcement counts for it.
        const kind = perKind ? update.kind : followed[0];
        kinds.knowOf(kind, update.measurementId);
        kinds.newData(kind, 1, update.alarm);
      },
    });
    const checks = createCheckSchedule(life, kinds.checkAll, socket.isOpen);

    checks.start();
    socket.connect();

    return () => {
      life.disposed = true;
      checks.stop();
      socket.clearTimers();
      kinds.dispose();
      socket.close();
    };
  }, [kindsKey, locationId, latest]);

  return revisions;
};
