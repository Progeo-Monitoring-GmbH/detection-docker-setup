/**
 * The measurements of this browser (the app's MeasurementStore): each is kept
 * in localStorage before it is sent, so a measurement made without network
 * waits and is sent later - the server takes it once by its mess_id, a resend
 * is answered the same. Sent ones are kept 30 days, waiting ones until sent.
 */
import type { MeasurementAnswer, MeasurementRequest } from './manusensorApi';
import type { Warning } from './moduleProtocol';

export type SendState = 'wartet' | 'gesendet' | 'abgelehnt';

export type LoggedMeasurement = {
  request: MeasurementRequest;
  warnings: Warning[];
  state: SendState;
  answer: MeasurementAnswer | null;
  /** The server's message of a refusal (or the last failed try). */
  error: string | null;
  attempts: number;
};

const KEEP_SENT_MS = 30 * 24 * 3600 * 1000;
const MAX_ENTRIES = 1000;

/** One list per user - a shared browser keeps the users' measurements apart. */
export const storageKey = (user: string | null) => `progeo.manusensor.messungen.${user || 'anonym'}`;

export const loadLog = (key: string, storage: Storage = localStorage): LoggedMeasurement[] => {
  try {
    const parsed = JSON.parse(storage.getItem(key) || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

/** Drops sent ones older than 30 days (and beyond MAX_ENTRIES the oldest sent). */
export const pruneLog = (entries: LoggedMeasurement[], now = Date.now()) => {
  const kept = entries.filter(
    (entry) => entry.state === 'wartet' || now - Date.parse(entry.request.zeit) < KEEP_SENT_MS,
  );
  while (kept.length > MAX_ENTRIES) {
    const oldestSent = kept.findIndex((entry) => entry.state !== 'wartet');
    if (oldestSent < 0) {
      break;
    }
    kept.splice(oldestSent, 1);
  }
  return kept;
};

export const saveLog = (key: string, entries: LoggedMeasurement[], storage: Storage = localStorage) => {
  try {
    storage.setItem(key, JSON.stringify(pruneLog(entries)));
  } catch {
    // Storage full or blocked (private mode): the list lives on in memory.
  }
};

export const updateEntry = (
  entries: LoggedMeasurement[],
  id: string,
  change: Partial<LoggedMeasurement>,
): LoggedMeasurement[] => entries.map((entry) => (entry.request.mess_id === id ? { ...entry, ...change } : entry));

/** The local day of an ISO time ("2026-12-14"). */
const localDay = (iso: string) => {
  const date = new Date(iso);
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
};

export const todaysEntries = (entries: LoggedMeasurement[], now = new Date()) =>
  entries
    .filter((entry) => localDay(entry.request.zeit) === localDay(now.toISOString()))
    .sort((a, b) => b.request.zeit.localeCompare(a.request.zeit));

/** The verdict to show: the server's, else "defekt" for an open / short (as the app). */
export const shownVerdict = (entry: LoggedMeasurement) =>
  entry.answer?.status ?? (entry.request.r_status !== 'ok' ? 'defekt' : null);
