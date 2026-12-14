/**
 * The endpoints of the digital production record dm (docs/specs/fertigung.md,
 * progeo/werk/views.py) - the same the manuSensor app's Produktion area uses.
 * Factory accounts only (staff, superuser or group "Werk"): every other
 * account gets 403. Errors as {"fehler", "meldung"[, "feld"]}.
 */

export const ME_URL = '/v1/werk/ich/';
export const ORDERS_URL = '/v1/werk/auftraege/';
const order = (id: string) => `${ORDERS_URL}${encodeURIComponent(id)}/`;
export const orderUrl = order;
export const entriesUrl = (id: string) => `${order(id)}eintraege/`;
export const releaseUrl = (id: string, sheet: number) => `${order(id)}blaetter/${sheet}/freigabe/`;
export const progressUrl = (id: string) => `${order(id)}fortschritt/`;
export const ROLLS_URL = '/v1/werk/rollen/';

/** The filter of the order list (dm_orders.parse_status). */
export type OrderStatus = 'zu Produzieren' | 'Produziert' | 'alle';
export const ORDER_STATUSES: OrderStatus[] = ['zu Produzieren', 'Produziert', 'alle'];
export const STATUS_PRODUCED = 'Produziert';

/** GET /v1/werk/ich/ */
export type WerkMe = { benutzer: string; name: string | null; kuerzel: string | null; werk: boolean };

export type WerkSensor = {
  /** The Airtable record id of the sensor ("dm Sensoren") = sensor_record_id. */
  id: string;
  sensor_id?: string | null;
  /** "dm 1130" */
  nr: string | null;
  /** The sensor number (digits). */
  sensor: string;
  laenge_m: number | null;
  vorlauf_m?: number | null;
  vorlauf_zusatz_m?: number | null;
  vorlauf_gesamt_m: number | null;
  blatt_nr?: number | null;
  produktionsstatus?: string | null;
};

export type DeviceHolder = { id: string; benutzer: string | null; zuletzt: string | null };

/** A row of GET /v1/werk/auftraege/ - the detail adds sensors and the production state. */
export type WerkOrder = {
  id: string;
  auftrag_id: string;
  nr?: number | string | null;
  projekt?: string | null;
  objekt?: string | null;
  dm_typ?: string | null;
  produktionsstatus?: string | null;
  anzahl_sensoren?: number | null;
  liefertermin?: string | null;
  kabeltyp_vorlauf?: string[] | null;
  bemerkung?: string | null;
  hinweis?: string | null;
  pdf_auftrag?: { name: string | null; url: string | null }[] | null;
  blaetter?: number | null;
  freigegebene_blaetter?: number[];
  eintraege_erfasst?: number | null;
  produziert_papier?: number | null;
  geraet?: DeviceHolder | null;
  sensoren?: WerkSensor[];
};

export type Reading = { ohm: number | null; status: 'ok' | 'offen' };

export type Measure = 'r_platine' | 'r_aufgespult' | 'r_kurzschluss';
export const MEASURES: Measure[] = ['r_platine', 'r_aufgespult', 'r_kurzschluss'];

/** An entry as PUT /eintraege/ takes it and GET /eintraege/ gives it. */
export type Entry = {
  sensor_record_id: string;
  sensor: string;
  r_platine: Reading | null;
  r_aufgespult: Reading | null;
  r_kurzschluss: Reading | null;
  metrierung_m: number | null;
  metrierung_manuell: boolean;
  messband_rolle: string | null;
  vorlauf_rolle: string | null;
  tag_uid?: string | null;
  tag_text?: string | null;
  erfasst_von: string;
  erfasst_am: string;
  quelle: 'manuell' | 'modul';
  /** The measuring module of the last measured value (werk/modules.py) - null: typed only. */
  messmodul?: string | null;
};

export type EntryResult = { sensor_record_id: string; ergebnis: 'gespeichert' | 'unveraendert' | 'veraltet' };

export type RollType = 'messband' | 'vorlauf';
export const NOMINAL_M: Record<RollType, number> = { messband: 200, vorlauf: 1000 };

export type Roll = {
  nummer: string;
  typ: RollType;
  kabeltyp?: string | null;
  nennlaenge_m: number;
  start_metrierung_m: number | null;
  metrierung_m: number | null;
  rest_m: number | null;
  leer: boolean;
};

/** A roll in the progress report: rest_m only for Messband, metrierung_m only for Vorlauf. */
export type RollReport = { nummer: string; typ: RollType; rest_m?: number; metrierung_m?: number };

export type ProgressReport = {
  geraet_id: string;
  benutzer: string;
  zeitpunkt: string;
  aktives_blatt: number | null;
  erfasst: number;
  ungesendet: number;
  freigegebene_blaetter: number[];
  rollen: RollReport[];
};

const DEVICE_KEY = 'progeo_werk_geraet';

/**
 * The browser's device id ("WEB-…") for geraet_id - kept, so the backend
 * tells this browser from the tablets ("anderes_geraet").
 */
export const deviceId = () => {
  try {
    const stored = localStorage.getItem(DEVICE_KEY);
    if (stored) {
      return stored;
    }
    const id = `WEB-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
    localStorage.setItem(DEVICE_KEY, id);
    return id;
  } catch {
    return 'WEB';
  }
};
