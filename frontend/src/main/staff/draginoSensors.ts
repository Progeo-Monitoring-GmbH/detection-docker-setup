/* Types and pure helpers of the Dragino sensor page (DraginoSensorsView.tsx, /v1/dragino/). */

export type SensorType = 'io_point' | 'dm_dragino';

/** A registered sensor (helper/dragino_registry.py) with what it sent last. */
export type DraginoSensor = {
  imei: string;
  iccid: string | null;
  label: string | null;
  sensor_type: SensorType;
  location_id: number;
  location_name: string | null;
  project_id: number | null;
  measure_point: number | null;
  divider_ohm: number | null;
  divider_real_ohm: number | null;
  supply_v: number | null;
  /** Wetness alarm above this IDC (mA); null: the default (DraginoLimits). */
  wet_threshold_ma?: number | null;
  firmware: string | null;
  /** raw_hash of the measuring point's device (another IMEI after a swap). */
  device: string;
  valid_from: string | null;
  valid_until: string | null;
  active: boolean;
  device_id?: number;
  last_seen?: string | null;
  battery_v?: number | null;
  signal?: number | null;
  /** Of the sensor there now (helper/dragino_alarms.py). */
  warnings?: SensorWarning[];
};

export type SensorWarning = 'battery_low' | 'silent';

/** The alarm limits (settings DRAGINO_*), sent with the sensor list. */
export type DraginoLimits = {
  wet_threshold_ma: number;
  battery_low_v: number;
  silent_hint_hours: number;
  silent_alarm_hours: number;
};

/** A Dragino whose IMEI is not registered (placeholder device). */
export type UnassignedSensor = {
  imei: string;
  database: string;
  device_id: number;
  location_id: number | null;
  packets: number;
  last_seen: string | null;
  battery_v: number | null;
  signal: number | null;
};

export type ImportState = {
  enabled: boolean;
  last_run?: string;
  last_report?: { packets: number; stored: number; errors: unknown[] };
};

/** The assign form (strings: straight from the inputs). */
export type AssignForm = {
  imei: string;
  location_id: string;
  label: string;
  sensor_type: SensorType;
  divider_ohm: string;
  divider_real_ohm: string;
  wet_threshold_ma: string;
  firmware: string;
  iccid: string;
  measure_point: string;
};

export const emptyForm = (imei = ''): AssignForm => ({
  imei,
  location_id: '',
  label: '',
  sensor_type: 'io_point',
  divider_ohm: '10000',
  divider_real_ohm: '',
  wet_threshold_ma: '',
  firmware: '',
  iccid: '',
  measure_point: '',
});

export const formOf = (sensor: DraginoSensor): AssignForm => ({
  imei: sensor.imei,
  location_id: String(sensor.location_id),
  label: sensor.label ?? '',
  sensor_type: sensor.sensor_type,
  divider_ohm: sensor.divider_ohm != null ? String(sensor.divider_ohm) : '',
  divider_real_ohm: sensor.divider_real_ohm != null ? String(sensor.divider_real_ohm) : '',
  wet_threshold_ma: sensor.wet_threshold_ma != null ? String(sensor.wet_threshold_ma) : '',
  firmware: sensor.firmware ?? '',
  iccid: sensor.iccid ?? '',
  measure_point: sensor.measure_point != null ? String(sensor.measure_point) : '',
});

const numberOrNull = (text: string) => {
  const value = Number(text.trim().replace(',', '.'));
  return text.trim() === '' || Number.isNaN(value) ? null : value;
};

/** The body of POST /v1/dragino/sensors/. */
export const registerBody = (form: AssignForm) => ({
  imei: form.imei.trim(),
  location_id: numberOrNull(form.location_id),
  label: form.label.trim() || null,
  sensor_type: form.sensor_type,
  divider_ohm: numberOrNull(form.divider_ohm),
  divider_real_ohm: numberOrNull(form.divider_real_ohm),
  wet_threshold_ma: numberOrNull(form.wet_threshold_ma),
  firmware: form.firmware.trim() || null,
  iccid: form.iccid.trim() || null,
  measure_point: numberOrNull(form.measure_point),
});

export const canRegister = (form: AssignForm) =>
  /^\d{15}$/.test(form.imei.trim()) && numberOrNull(form.location_id) != null;

/** CSQ as dBm (-113 + 2 * CSQ), null without signal (99) or value. */
const signalDbm = (csq: number | null | undefined) =>
  csq == null || csq === 99 || csq < 0 || csq > 31 ? null : -113 + 2 * csq;

export const signalText = (csq: number | null | undefined) => {
  const dbm = signalDbm(csq);
  return dbm == null ? '–' : `CSQ ${csq} (${dbm} dBm)`;
};

export const batteryText = (volt: number | null | undefined) =>
  volt == null ? '–' : `${volt.toFixed(3)} V`;

/** Status of a production list row (helper/dragino_onboarding.py). */
export type ListRowStatus = 'new' | 'changed' | 'unchanged' | 'conflict' | 'invalid';

export type SensorListRow = {
  row: number;
  imei: string;
  label: string | null;
  iccid: string | null;
  firmware: string | null;
  divider_ohm: number | null;
  divider_real_ohm: number | null;
  measure_point: number | null;
  status: ListRowStatus;
  changes: string[];
  reason: string | null;
  note: string | null;
  unassigned_packets: number;
  /** IMEI of the other row on the same measuring point (a swap to enter). */
  swap_with: string | null;
  sensor_type: SensorType | null;
};

/** POST /v1/dragino/sensor-list/: the preview, `applied` after apply=1. */
export type SensorListResult = {
  location: { id: number; name: string; project_id: number | null };
  sensor_type: SensorType;
  rows: SensorListRow[];
  counts: Partial<Record<ListRowStatus, number>>;
  applied?: { registered: string[] };
};

export const LIST_STATUSES: ListRowStatus[] = ['new', 'changed', 'unchanged', 'conflict', 'invalid'];

/** Rows apply() registers. */
export const applicableRows = (result: SensorListResult | null) =>
  (result?.counts.new ?? 0) + (result?.counts.changed ?? 0);

export const LIST_FILE_TYPES = '.xlsx,.csv,.txt';

/** The production list's upload (the file, never stored by the server). */
export const sensorListBody = (file: File, locationId: string, sensorType: SensorType, apply: boolean) => {
  const body = new FormData();
  body.append('file', file);
  body.append('location_id', locationId.trim());
  body.append('sensor_type', sensorType);
  if (apply) {
    body.append('apply', '1');
  }
  return body;
};

/** Pairs of rows on one measuring point (each once): [a, b] by row. */
export const swapPairs = (rows: SensorListRow[]) => {
  const byImei = new Map(rows.map((row) => [row.imei, row]));
  return rows.flatMap((row) => {
    const other = row.swap_with ? byImei.get(row.swap_with) : undefined;
    return other && row.row < other.row ? [[row, other] as const] : [];
  });
};

/** The new sensor's fields of a swap in a production list (POST
 * /v1/dragino/replace/): neither IMEI is registered yet, its row says where. */
export const swapFields = (newRow: SensorListRow, locationId: number) => ({
  location_id: locationId,
  label: newRow.label,
  measure_point: newRow.measure_point,
  divider_ohm: newRow.divider_ohm,
  divider_real_ohm: newRow.divider_real_ohm,
  firmware: newRow.firmware,
  iccid: newRow.iccid,
  sensor_type: newRow.sensor_type,
});
