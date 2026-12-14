/**
 * The manuSensor endpoints the page uses (progeo/werk/manusensor_views.py) -
 * the same as the app: the project picker, the sensors of a project, one
 * sensor's factory values and the upload of a site measurement. Errors come
 * as {"fehler", "meldung"[, "feld"]}.
 */
import type { Identification, RawMeasurement } from './moduleProtocol';

export const PROJECTS_URL = '/v1/werk/projekte/';
const site = (projekt: string) => `/v1/werk/baustelle/${encodeURIComponent(projekt)}`;
export const sensorsUrl = (projekt: string) => `${site(projekt)}/sensor/`;
const sensorUrl = (projekt: string, sensor: string) => `${site(projekt)}/sensor/${encodeURIComponent(sensor)}/`;
/** Without the slash, as the app sends it (the route takes both). */
export const measurementsUrl = (projekt: string) => `${site(projekt)}/messungen`;

export type Verdict = 'ok' | 'pruefen' | 'defekt' | 'unbekannt';

/** GET /v1/werk/projekte/ */
export type ProjectChoice = {
  projekt: string;
  name: string | null;
  sensoren: number;
  gemessen: number;
};

/** A row of GET /v1/werk/baustelle/<projekt>/sensor/ (the fields the page reads). */
export type SensorChoice = {
  id: number;
  sensor: string;
  band: string | null;
  tag_uid: string | null;
  r_werk_ohm: number | null;
  airtable_nr: string | null;
  letzte_messung: { zeit: string; status: Verdict; r_ohm: number | null } | null;
};

export type ProjectSensors = {
  projekt: string;
  toleranz_prozent: number;
  sensoren: SensorChoice[];
};

/** GET /v1/werk/baustelle/<projekt>/sensor/<sensor>/ */
export type SensorInfo = {
  projekt: string;
  sensor: string;
  band: string | null;
  tag_uid: string | null;
  r_werk_ohm: number | null;
};

/** The answer to a measurement - the same for every resend of it. */
export type MeasurementAnswer = {
  mess_id: string;
  r_werk_ohm: number | null;
  delta_prozent: number | null;
  toleranz_prozent: number;
  status: Verdict;
};

export type ApiError = { fehler: string; meldung: string; feld?: string };

/** The page's platform in the measurement (the app: "android" / "ios"). */
const PLATFORM = 'web';
const PAGE_VERSION = '1.0.0';

export type Position = { lat: number; lon: number; genauigkeit_m: number | null };

/** The body of POST .../messungen (SPEC "Datenformat Version 1"). */
export type MeasurementRequest = {
  mess_id: string;
  zeit: string;
  projekt: string;
  sensor: string;
  band: string | null;
  identifizierung: 'nfc' | 'manuell';
  tag_uid: string | null;
  tag_text: string | null;
  ausloeser: 'taster' | 'app';
  r_ohm: number | null;
  r_status: RawMeasurement['status'];
  u_adc_mv: number | null;
  bereich: string | null;
  geraet: { id: string; fw: string | null; seq: number | null; vbat_mv: number | null };
  app: { version: string; plattform: string };
  benutzer: string | null;
  position: Position | null;
};

const TAG_UID = /^[0-9A-F]{8,20}$/;
const cut = (value: string | null, length: number) => (value == null ? null : value.slice(0, length));

export const buildRequest = (
  id: string,
  identification: Identification,
  raw: RawMeasurement,
  user: string | null,
  position: Position | null,
): MeasurementRequest => {
  // The tag on the band when measured beats a typed one - its UID is the band's.
  const tagUid = raw.tagUid ?? identification.tagUid;
  return {
    mess_id: id,
    zeit: raw.time,
    projekt: identification.projekt,
    sensor: identification.sensor,
    band: cut(identification.band, 32),
    identifizierung: identification.method,
    tag_uid: tagUid && TAG_UID.test(tagUid) ? tagUid : null,
    tag_text: cut(identification.tagText ?? raw.tagText, 100),
    ausloeser: raw.trigger,
    r_ohm: raw.status === 'ok' ? raw.r : null,
    r_status: raw.status,
    u_adc_mv: raw.adcMv,
    bereich: cut(raw.range, 10),
    // geraet.id is required - every measurement belongs to a module of the
    // inventory. useModule falls back to the BLE name (XIAO-R-A1B2C3); without
    // either the server refuses it (422) and the log shows why.
    geraet: {
      id: (raw.dev || 'UNBEKANNT').slice(0, 16),
      fw: cut(raw.firmware, 32),
      seq: raw.seq,
      vbat_mv: raw.batteryMv,
    },
    app: { version: PAGE_VERSION, plattform: PLATFORM },
    benutzer: cut(user, 150),
    position,
  };
};

/** The server's {"fehler","meldung"} of a failed request (axios error), else null. */
export const apiError = (error: unknown): ApiError | null => {
  const data = (error as { response?: { data?: unknown } })?.response?.data;
  if (data && typeof data === 'object' && 'fehler' in data && 'meldung' in data) {
    return data as ApiError;
  }
  return null;
};

export const httpStatus = (error: unknown): number | null =>
  (error as { response?: { status?: number } })?.response?.status ?? null;

/** A refusal that sending again won't change (the app's Sender: 400/404/409/422). */
export const isRejected = (error: unknown) => [400, 404, 409, 422].includes(httpStatus(error) ?? 0);
