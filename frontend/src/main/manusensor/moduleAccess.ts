/**
 * The measuring modules on site (backend werk/module_access.py, werk/live.py):
 * the QR code on a module that logs its user in and reserves the module, who
 * holds which module, the staff page's codes - and the live news of
 * /manusensor/ (/ws/manusensor/): new measurements (toasts) and modules that
 * changed hands.
 */
import { apiError } from './manusensorApi';

export const MODULE_LOGIN_URL = '/v1/werk/modul-login/';
export const reservationUrl = (modul: string) => `/v1/werk/module/${encodeURIComponent(modul)}/reservierung/`;
export const MODULE_CODES_URL = '/v1/werk/modul-codes/';
export const revokeCodeUrl = (id: number) => `${MODULE_CODES_URL}${id}/widerrufen/`;
export const MANUSENSOR_SOCKET_PATH = '/ws/manusensor/';
/** The page of a module, after its QR code logged in. */
export const modulePagePath = (modul: string) => `/manusensor/?modul=${encodeURIComponent(modul)}`;

/** The reservation is renewed this often (backend HEARTBEAT; stale after 10 min). */
export const HEARTBEAT_MS = 60_000;

/** Who holds a module (backend module_access.state). */
export type Reservation = {
  modul: string;
  frei: boolean;
  /** Held by the user of the page. */
  eigene: boolean;
  benutzer: string | null;
  seit: string | null;
  gueltig_bis: string | null;
};

export type ReservationAction = 'reservieren' | 'uebernehmen' | 'freigeben';

/** POST /v1/werk/modul-login/ */
export type ModuleLoginAnswer = {
  access: string;
  refresh: string;
  modul: string;
  reservierung: Reservation;
};

/** A row of GET /v1/werk/modul-codes/ (never the token). */
export type ModuleCode = {
  id: number;
  modul: string;
  benutzer_id: number;
  benutzer: string | null;
  login: string;
  bezeichnung: string;
  angelegt_am: string | null;
  angelegt_von: string | null;
  zuletzt_benutzt: string | null;
  /** Why its account may no longer log in with it (inaktiv, mitarbeiter, ...) - null: fine. */
  problem: string | null;
};

export type CodeCandidate = { id: number; name: string | null; login: string };

export type ModuleCodes = { codes: ModuleCode[]; benutzer: CodeCandidate[] };

/** POST /v1/werk/modul-codes/ - the only answer with the URL and the QR image. */
export type CreatedCode = ModuleCode & { url: string; qr: string };

const NAME_PREFIX = 'XIAO-R-';

/** "xiao-r-a1b2c3" / "a1b2c3" -> "A1B2C3"; null if it is no module ID (as the backend). */
export const normalizeModuleId = (value: string | null | undefined): string | null => {
  let text = (value ?? '').trim().toUpperCase();
  if (text.startsWith(NAME_PREFIX)) {
    text = text.slice(NAME_PREFIX.length);
  }
  // Hex as the firmware writes it (the last 3 bytes of the MAC).
  return /^[0-9A-F]{4,16}$/.test(text) ? text : null;
};

/** The holder named in a 409 modul_belegt - null for any other failure. */
export const reservationOfError = (error: unknown): Reservation | null => {
  const data = apiError(error) as (ReturnType<typeof apiError> & { reservierung?: Reservation }) | null;
  return data?.fehler === 'modul_belegt' && data.reservierung ? data.reservierung : null;
};

type LiveMeasurement = {
  kind: 'measurement';
  projekt: string;
  sensor: string;
  status: string | null;
  benutzer: string | null;
  /** Measured by the page's own user. */
  eigene: boolean;
};

export type LiveMessage = LiveMeasurement | { kind: 'module'; modul: string };

/** A message of /ws/manusensor/ - null for anything else (heartbeat, pong, no JSON). */
export const parseLiveMessage = (data: unknown): LiveMessage | null => {
  if (typeof data !== 'string') {
    return null;
  }
  let message: Record<string, unknown>;
  try {
    message = JSON.parse(data);
  } catch {
    return null;
  }
  if (message?.type === 'manusensor_measurement' && message.projekt != null && message.sensor != null) {
    return {
      kind: 'measurement',
      projekt: String(message.projekt),
      sensor: String(message.sensor),
      status: typeof message.status === 'string' ? message.status : null,
      benutzer: typeof message.benutzer === 'string' ? message.benutzer : null,
      eigene: message.eigene === true,
    };
  }
  if (message?.type === 'manusensor_module' && typeof message.modul === 'string') {
    return { kind: 'module', modul: message.modul };
  }
  return null;
};

/** The toast's colour of a measurement's verdict. */
export const toastVariant = (status: string | null) => {
  if (status === 'ok') {
    return 'success' as const;
  }
  return status === 'pruefen' || status === 'defekt' ? ('warning' as const) : ('info' as const);
};
