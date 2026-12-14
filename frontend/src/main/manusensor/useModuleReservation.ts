import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useAuth } from '../../../hooks/CoreAuthProvider';
import axiosConfig from '../../axiosConfig';
import { getBackendBaseUrl } from '../../backendUrl';
import { readStoredTokens } from '../../tokenRefresh';
import {
  HEARTBEAT_MS,
  type Reservation,
  type ReservationAction,
  reservationOfError,
  reservationUrl,
} from './moduleAccess';

/**
 * Who holds the page's module:
 * - pending: asked, no answer yet
 * - own: reserved for the page's user (renewed every HEARTBEAT_MS)
 * - taken: a colleague holds it - the page may take it over
 * - error: the backend didn't answer (the next heartbeat asks again)
 */
export type ReservationState =
  | { phase: 'idle' }
  | { phase: 'pending'; modul: string }
  | { phase: 'own'; modul: string; reservation: Reservation }
  | { phase: 'taken'; modul: string; reservation: Reservation }
  | { phase: 'error'; modul: string };

type Stored = Exclude<ReservationState, { phase: 'idle' }>;

/** Gives the module back - a request that survives the tab being closed (pagehide). */
const releaseModule = (modul: string) => {
  const token = readStoredTokens().access;
  if (!token) {
    return;
  }
  void fetch(`${getBackendBaseUrl()}${reservationUrl(modul)}`, {
    method: 'POST',
    keepalive: true,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ aktion: 'freigeben' }),
  }).catch(() => {
    // Best effort - a reservation not given back goes stale on its own (10 min).
  });
};

/**
 * Reserves `modul` (the connected module, else the one of the QR code) for
 * the page's user while the page shows it: asks once, then renews it every
 * HEARTBEAT_MS - a module held by a colleague is reserved as soon as it is
 * free. `refresh` asks again at once (the socket says the module changed
 * hands); `takeOver` takes it from the colleague. Given back when the page
 * lets go of the module, is left or closed.
 */
export const useModuleReservation = (modul: string | null) => {
  const auth = useAuth();
  const [stored, setStored] = useState<Stored | null>(null);
  const modulRef = useRef(modul);
  useLayoutEffect(() => {
    modulRef.current = modul;
  });
  /** The module the page holds - given back when it lets go of it. */
  const heldRef = useRef<string | null>(null);

  const send = useCallback(
    (target: string, action: ReservationAction) => {
      void axiosConfig.perform_post(
        auth,
        reservationUrl(target),
        { aktion: action },
        (response: { data: Reservation }) => {
          if (modulRef.current !== target) {
            return;
          }
          const reservation = response.data;
          heldRef.current = reservation.eigene ? target : null;
          setStored({ phase: reservation.eigene ? 'own' : 'taken', modul: target, reservation });
        },
        (error: unknown) => {
          if (modulRef.current !== target) {
            return;
          }
          const holder = reservationOfError(error);
          if (holder) {
            heldRef.current = null;
            setStored({ phase: 'taken', modul: target, reservation: holder });
            return;
          }
          // A heartbeat lost on a weak network: still held until it is stale.
          setStored((current) =>
            current?.modul === target && current.phase === 'own' ? current : { phase: 'error', modul: target },
          );
        },
      );
    },
    [auth],
  );

  useEffect(() => {
    if (!modul) {
      return undefined;
    }
    send(modul, 'reservieren');
    const timer = window.setInterval(() => send(modul, 'reservieren'), HEARTBEAT_MS);
    const onPageHide = () => {
      if (heldRef.current === modul) {
        releaseModule(modul);
      }
    };
    window.addEventListener('pagehide', onPageHide);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('pagehide', onPageHide);
      if (heldRef.current === modul) {
        heldRef.current = null;
        releaseModule(modul);
      }
    };
  }, [modul, send]);

  const refresh = useCallback(() => {
    if (modulRef.current) {
      send(modulRef.current, 'reservieren');
    }
  }, [send]);

  const takeOver = useCallback(() => {
    if (modulRef.current) {
      send(modulRef.current, 'uebernehmen');
    }
  }, [send]);

  // An answer for a module the page no longer shows doesn't count.
  const state: ReservationState = !modul
    ? { phase: 'idle' }
    : stored?.modul === modul
      ? stored
      : { phase: 'pending', modul };
  return { state, refresh, takeOver };
};
