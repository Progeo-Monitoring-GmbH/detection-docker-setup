import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '../../../hooks/CoreAuthProvider';
import axiosConfig from '../../axiosConfig';
import { apiError, isRejected, type MeasurementAnswer, measurementsUrl } from './manusensorApi';
import { type LoggedMeasurement, loadLog, saveLog, storageKey, updateEntry } from './measurementLog';

/** Waiting measurements are tried again this often (the app's Sender: 30 s). */
const RETRY_MS = 30_000;

type Outcome = { ok: true; answer: MeasurementAnswer } | { ok: false; error: unknown };

/**
 * The measurements of this browser and their sending (the app's Sender): the
 * waiting ones oldest first - when one is added, when the network is back
 * and every 30 s. A refusal (400/404/409/422) marks it "abgelehnt" (to retry
 * by hand), any other error ends the round until the next try.
 */
export const useMeasurementLog = (user: string | null) => {
  const auth = useAuth();
  const key = storageKey(user);
  // Read once: the page is opened by one user (a new login opens it anew).
  const [initial] = useState<LoggedMeasurement[]>(() => loadLog(key));
  const [entries, setEntries] = useState(initial);
  /** The list as `change` left it - the send loop reads it between its awaits. */
  const entriesRef = useRef(initial);
  const sending = useRef(false);
  const [busy, setBusy] = useState(false);

  const change = useCallback(
    (update: (entries: LoggedMeasurement[]) => LoggedMeasurement[]) => {
      const next = update(entriesRef.current);
      entriesRef.current = next;
      setEntries(next);
      saveLog(key, next);
    },
    [key],
  );

  const post = useCallback(
    (entry: LoggedMeasurement) =>
      new Promise<Outcome>((resolve) => {
        axiosConfig.perform_post(
          auth,
          measurementsUrl(entry.request.projekt),
          entry.request,
          (response: { data: MeasurementAnswer }) => resolve({ ok: true, answer: response.data }),
          (error: unknown) => resolve({ ok: false, error }),
        );
      }),
    [auth],
  );

  const send = useCallback(async () => {
    if (sending.current) {
      return;
    }
    sending.current = true;
    setBusy(true);
    try {
      for (;;) {
        const next = [...entriesRef.current]
          .filter((entry) => entry.state === 'wartet')
          .sort((a, b) => a.request.zeit.localeCompare(b.request.zeit))[0];
        if (!next) {
          break;
        }
        const id = next.request.mess_id;
        const outcome = await post(next);
        if (outcome.ok) {
          change((list) => updateEntry(list, id, { state: 'gesendet', answer: outcome.answer, error: null }));
          continue;
        }
        const message = apiError(outcome.error)?.meldung ?? String((outcome.error as Error)?.message ?? outcome.error);
        if (isRejected(outcome.error)) {
          change((list) => updateEntry(list, id, { state: 'abgelehnt', error: message, attempts: next.attempts + 1 }));
          continue;
        }
        // Offline, 401, 5xx: it waits for the next try.
        change((list) => updateEntry(list, id, { error: message, attempts: next.attempts + 1 }));
        break;
      }
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }, [change, post]);

  const add = useCallback(
    (entry: LoggedMeasurement) => {
      change((list) => [...list, entry]);
      void send();
    },
    [change, send],
  );

  /** A refused one once more (after the factory values were fixed, say). */
  const retry = useCallback(
    (id: string) => {
      change((list) => updateEntry(list, id, { state: 'wartet', error: null }));
      void send();
    },
    [change, send],
  );

  const waiting = entries.filter((entry) => entry.state === 'wartet').length;

  useEffect(() => {
    const online = () => void send();
    window.addEventListener('online', online);
    return () => window.removeEventListener('online', online);
  }, [send]);

  // Restarted when there come to be waiting ones - not on every change of the count.
  const hasWaiting = waiting > 0;
  useEffect(() => {
    if (!hasWaiting) {
      return undefined;
    }
    void send();
    const timer = setInterval(() => void send(), RETRY_MS);
    return () => clearInterval(timer);
  }, [hasWaiting, send]);

  return { entries, waiting, busy, add, send, retry };
};
