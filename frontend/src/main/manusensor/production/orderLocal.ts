/**
 * What this browser keeps of an opened order (localStorage), as the app keeps
 * it on the tablet: the rolls in use, where a lead roll was put in (the
 * Metrierung counts on from its marking), the roll changes, the entries not
 * sent yet and the sheets released here. The entries themselves live in the
 * backend (GET /eintraege/).
 */
import type { Entry, Roll, RollType } from './werkApi';

/** A lead roll put in before sensor `before` with the marking `startM`. */
export type LeadStart = { before: string; startM: number | null; roll: string };

/** A roll changed before sensor `before` (shown in its row). */
export type RollChange = { before: string; typ: RollType; from: string | null; to: string };

export type OrderLocal = {
  tape: Roll | null;
  lead: Roll | null;
  leadStarts: LeadStart[];
  rollChanges: RollChange[];
  /** Entries changed here and not yet confirmed by the backend. */
  pending: Entry[];
  /** Sheets released here (the backend's list may not have them yet). */
  released: number[];
};

const EMPTY_LOCAL: OrderLocal = {
  tape: null,
  lead: null,
  leadStarts: [],
  rollChanges: [],
  pending: [],
  released: [],
};

const key = (orderId: string) => `progeo_werk_auftrag_${orderId}`;

export const loadLocal = (orderId: string): OrderLocal => {
  try {
    const stored = JSON.parse(localStorage.getItem(key(orderId)) || 'null');
    return stored && typeof stored === 'object' ? { ...EMPTY_LOCAL, ...stored } : EMPTY_LOCAL;
  } catch {
    return EMPTY_LOCAL;
  }
};

export const saveLocal = (orderId: string, local: OrderLocal) => {
  try {
    localStorage.setItem(key(orderId), JSON.stringify(local));
  } catch {
    // Private window / full storage: kept while the page is open.
  }
};
