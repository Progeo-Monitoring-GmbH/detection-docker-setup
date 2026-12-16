/**
 * The manuSensor measuring module (progeo-manusensor, firmware/src/main.cpp):
 * a XIAO ESP32-C3 that talks BLE through the Nordic UART Service. The page
 * writes text commands to RX, the module notifies JSON messages on TX - one
 * message per notification, no framing, no checksum.
 *
 * Pure: parsing, the tag text on a band, the legacy averaging and the checks
 * of the app (shared/.../protocol/ModuleProtocol.kt, model/TagText.kt,
 * measure/Measuring.kt). The connection itself: bleModule.ts.
 */

export const NUS_SERVICE = '6e400001-b5a3-f393-e0a9-e50e24dcca9e';
/** Page -> module (write). */
export const NUS_RX = '6e400002-b5a3-f393-e0a9-e50e24dcca9e';
/** Module -> page (notify). */
export const NUS_TX = '6e400003-b5a3-f393-e0a9-e50e24dcca9e';
/** The XIAO module's name (in its scan response): XIAO-R-<last 3 bytes of the MAC>. */
export const NAME_PREFIX = 'XIAO-R-';
/**
 * The display module (Waveshare ESP32-S3-Touch-LCD-3.49, ESP32S3_LCD349_Rx):
 * emulates the XIAO's protocol, but is named "ProGeo_DM_Tester" - the same for
 * every module, its ID only in the messages ("dev") - and has no NFC reader.
 */
export const DISPLAY_NAME_PREFIX = 'ProGeo_DM';

/** A module without NFC reader (it always reports "nfc":false). */
export const hasNfcReader = (name: string | null) => !name?.startsWith(DISPLAY_NAME_PREFIX);

export type ModuleCommand = 'messen' | 'status' | 'read';

/** How long the module may take for a measurement (app: MEASURE_TIMEOUT_MS). */
export const MEASURE_TIMEOUT_MS = 6_000;

export type RStatus = 'ok' | 'offen' | 'kurzschluss';
export type Trigger = 'app' | 'taster';

export type ModuleMessage =
  | {
      kind: 'status';
      dev: string | null;
      firmware: string | null;
      batteryMv: number | null;
      usb: boolean;
      nfcReady: boolean;
      v1: boolean;
    }
  | { kind: 'tag'; dev: string | null; uid: string | null; text: string | null; v1: boolean }
  | { kind: 'live'; dev: string | null; r: number | null; status: RStatus; batteryMv: number | null; v1: boolean }
  | {
      kind: 'measurement';
      dev: string | null;
      seq: number | null;
      trigger: Trigger;
      uid: string | null;
      text: string | null;
      /** The tag text was left out to stay under 240 bytes - take the tag event's. */
      textCut: boolean;
      r: number | null;
      status: RStatus;
      adcMv: number | null;
      range: string | null;
      samples: number | null;
      batteryMv: number | null;
    }
  | { kind: 'answer'; command: string | null; ok: boolean; message: string | null }
  /** Firmware before 2.0 answering plain text ("ok ..." / "fehler ..."). */
  | { kind: 'plain'; ok: boolean };

type Json = Record<string, unknown>;

const int = (value: unknown): number | null => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.round(value);
  }
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) {
    return Math.round(Number(value));
  }
  return null;
};

const bool = (value: unknown) => value === true || value === 1 || value === '1' || value === 'true';

const text = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);

const rStatus = (value: unknown, r: number | null): RStatus =>
  value === 'ok' || value === 'offen' || value === 'kurzschluss' ? value : statusOf(r);

/** -1 / missing: open, 0: short, else ok (legacy firmware). */
const statusOf = (r: number | null): RStatus => {
  if (r == null || r < 0) {
    return 'offen';
  }
  return r === 0 ? 'kurzschluss' : 'ok';
};

const v1Message = (o: Json): ModuleMessage | null => {
  const dev = text(o.dev);
  switch (o.evt) {
    case 'status':
      return {
        kind: 'status',
        dev,
        firmware: text(o.fw),
        batteryMv: int(o.vb),
        usb: bool(o.usb),
        nfcReady: o.nfc === undefined ? true : bool(o.nfc),
        v1: true,
      };
    case 'tag':
      return { kind: 'tag', dev, uid: text(o.uid)?.toUpperCase() ?? null, text: text(o.tag), v1: true };
    case 'live': {
      const r = int(o.r);
      return { kind: 'live', dev, r, status: rStatus(o.rs, r), batteryMv: int(o.vb), v1: true };
    }
    case 'messung': {
      const raw = int(o.r);
      const status = rStatus(o.rs, raw);
      return {
        kind: 'measurement',
        dev,
        seq: int(o.seq),
        // The display module says "taste" (its touch button or BOOT).
        trigger: o.src === 'taster' || o.src === 'taste' ? 'taster' : 'app',
        uid: text(o.uid)?.toUpperCase() ?? null,
        text: text(o.tag),
        textCut: bool(o.tc),
        r: status === 'ok' ? raw : null,
        status,
        adcMv: int(o.u),
        range: text(o.rb),
        samples: int(o.n),
        batteryMv: int(o.vb),
      };
    }
    case 'antwort':
      return { kind: 'answer', command: text(o.cmd), ok: bool(o.ok), message: text(o.msg) };
    default:
      return null;
  }
};

/** Firmware without "v": {"r", "vbat" (V)} live values, {"sid","text"} tags, {"usb"} status. */
const legacyMessage = (o: Json): ModuleMessage | null => {
  const volts = typeof o.vbat === 'number' ? Math.round(o.vbat * 1000) : null;
  if ('r' in o) {
    const r = int(o.r);
    return {
      kind: 'live',
      dev: null,
      r: statusOf(r) === 'ok' ? r : null,
      status: statusOf(r),
      batteryMv: volts,
      v1: false,
    };
  }
  if ('sid' in o || 'text' in o) {
    return { kind: 'tag', dev: null, uid: text(o.sid)?.toUpperCase() ?? null, text: text(o.text), v1: false };
  }
  if ('usb' in o) {
    return { kind: 'status', dev: null, firmware: null, batteryMv: volts, usb: bool(o.usb), nfcReady: true, v1: false };
  }
  return null;
};

/** One notification of the module - null for what isn't a message of the protocol. */
export const parseModuleMessage = (raw: string): ModuleMessage | null => {
  const trimmed = raw.replace(/\0+$/, '').trim();
  if (!trimmed.startsWith('{')) {
    const lower = trimmed.toLowerCase();
    if (lower.startsWith('ok')) {
      return { kind: 'plain', ok: true };
    }
    return lower.startsWith('fehler') || lower.startsWith('error') ? { kind: 'plain', ok: false } : null;
  }
  let o: unknown;
  try {
    o = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!o || typeof o !== 'object' || Array.isArray(o)) {
    return null;
  }
  return (o as Json).v == null ? legacyMessage(o as Json) : v1Message(o as Json);
};

/**
 * Joins the notifications into messages: one notification is one message,
 * but a link with a small MTU (Web Bluetooth can't ask for one) may cut it -
 * a "{" that doesn't parse yet waits for the next parts (at most 4, 1 KB).
 * Returns the complete messages; `pending` is what still waits.
 */
export class MessageAssembler {
  pending = '';
  /** Messages that never completed - the link cuts them (MTU too small). */
  dropped = 0;
  private parts = 0;

  push(chunk: string): string[] {
    const piece = chunk.replace(/\0+$/, '');
    if (piece.trimStart().startsWith('{') && this.pending) {
      // A new message starts: the cut one never completes.
      this.dropped += 1;
      this.pending = '';
      this.parts = 0;
    }
    const candidate = this.pending + piece;
    if (!candidate.trimStart().startsWith('{') || isJson(candidate)) {
      this.pending = '';
      this.parts = 0;
      return [candidate];
    }
    this.parts += 1;
    if (this.parts > 4 || candidate.length > 1024) {
      this.dropped += 1;
      this.pending = '';
      this.parts = 0;
      return [];
    }
    this.pending = candidate;
    return [];
  }
}

const isJson = (value: string) => {
  try {
    JSON.parse(value);
    return true;
  } catch {
    return false;
  }
};

// ---------------------------------------------------------------------------- identification

export type Identification = {
  projekt: string;
  sensor: string;
  band: string | null;
  method: 'nfc' | 'manuell';
  tagUid: string | null;
  tagText: string | null;
};

/** The backend's project number: digits only (werk/manusensor.py _PROJECT). */
const normalizeProject = (value: string) => {
  const trimmed = value.trim();
  return /^\d{1,9}$/.test(trimmed) ? trimmed : null;
};

/** "123" -> "000123"; null if it isn't 1-6 digits. */
export const normalizeSensor = (value: string) => {
  const trimmed = value.trim();
  return /^\d{1,6}$/.test(trimmed) ? trimmed.padStart(6, '0') : null;
};

export const sameSensor = (
  a: Pick<Identification, 'projekt' | 'sensor'>,
  b: Pick<Identification, 'projekt' | 'sensor'>,
) => a.projekt === b.projekt && a.sensor === b.sensor;

export type TagContent =
  | { kind: 'sensor'; projekt: string | null; sensor: string; band: string | null }
  | { kind: 'empty' }
  | { kind: 'invalid' };

/**
 * The text on a band's tag: "DM1;P=<projekt>;S=<sensor>[;B=<band>]" (fields
 * in any order, unknown ones ignored) or the old "S-<sensor>[;BAND-<band>]"
 * without a project (the project chosen on the page is taken).
 */
export const parseTagText = (raw: string | null): TagContent => {
  const value = (raw ?? '').trim();
  if (!value) {
    return { kind: 'empty' };
  }
  if (value.length > 100) {
    return { kind: 'invalid' };
  }
  const parts = value.split(';').map((part) => part.trim());
  if (parts[0].toUpperCase() === 'DM1') {
    const fields = new Map<string, string>();
    for (const part of parts.slice(1)) {
      const at = part.indexOf('=');
      if (at > 0) {
        fields.set(part.slice(0, at).trim().toUpperCase(), part.slice(at + 1).trim());
      }
    }
    const projekt = normalizeProject(fields.get('P') ?? '');
    const sensor = normalizeSensor(fields.get('S') ?? '');
    if (!projekt || !sensor) {
      return { kind: 'invalid' };
    }
    return { kind: 'sensor', projekt, sensor, band: fields.get('B') || null };
  }
  const legacy = /^S-(\d{1,6})(?:;BAND-(.+))?$/i.exec(value);
  if (legacy) {
    return { kind: 'sensor', projekt: null, sensor: legacy[1].padStart(6, '0'), band: legacy[2]?.trim() || null };
  }
  return { kind: 'invalid' };
};

/** The sensor a tag names - its project, else `fallbackProject`; null if it names none. */
export const tagIdentification = (
  uid: string | null,
  tagText: string | null,
  fallbackProject: string | null,
): Identification | null => {
  const content = parseTagText(tagText);
  if (content.kind !== 'sensor') {
    return null;
  }
  const projekt = content.projekt ?? fallbackProject;
  if (!projekt) {
    return null;
  }
  return { projekt, sensor: content.sensor, band: content.band, method: 'nfc', tagUid: uid, tagText };
};

// ---------------------------------------------------------------------------- measuring

export type RawMeasurement = {
  r: number | null;
  status: RStatus;
  trigger: Trigger;
  /** ISO 8601 UTC, whole seconds. */
  time: string;
  dev: string | null;
  firmware: string | null;
  seq: number | null;
  adcMv: number | null;
  range: string | null;
  samples: number | null;
  batteryMv: number | null;
  tagUid: string | null;
  tagText: string | null;
  /** Legacy firmware: the page averaged the live values. */
  averagedByPage: boolean;
};

export const isoSeconds = (date: Date) => date.toISOString().replace(/\.\d{3}Z$/, 'Z');

/** Measuring.kt: a sensor reads 1-100 kΩ, the module needs 3.5 V for a true value. */
const R_MIN_OHM = 1_000;
const R_MAX_OHM = 100_000;
export const BATTERY_MIN_MV = 3_500;

export type Warning = 'offen' | 'kurzschluss' | 'unplausibel' | 'akku';

export const warningsOf = (m: Pick<RawMeasurement, 'r' | 'status' | 'batteryMv'>): Warning[] => {
  const warnings: Warning[] = [];
  if (m.status === 'offen' || m.status === 'kurzschluss') {
    warnings.push(m.status);
  } else if (m.r == null || m.r < R_MIN_OHM || m.r > R_MAX_OHM) {
    warnings.push('unplausibel');
  }
  if (m.batteryMv != null && m.batteryMv < BATTERY_MIN_MV) {
    warnings.push('akku');
  }
  return warnings;
};

/** Legacy firmware: the live values are averaged over this window. */
export const AVERAGE_WINDOW_MS = 1_500;
const MIN_SAMPLES = 4;
const MAX_SPREAD = 0.02;

export type LiveSample = { r: number | null; status: RStatus };

export type AverageResult =
  | { kind: 'ok'; r: number; samples: number }
  | { kind: 'defect'; status: 'offen' | 'kurzschluss'; samples: number }
  | { kind: 'too_few' }
  /** The values spread more than 2 % (percent). */
  | { kind: 'unsteady'; spreadPercent: number };

/** StreamAverager of the app: the mean of a steady window, or why there is none. */
export const averageLive = (samples: LiveSample[]): AverageResult => {
  if (samples.length < MIN_SAMPLES) {
    return { kind: 'too_few' };
  }
  for (const status of ['offen', 'kurzschluss'] as const) {
    if (samples.filter((s) => s.status === status).length >= samples.length * 0.8) {
      return { kind: 'defect', status, samples: samples.length };
    }
  }
  const values = samples.filter((s) => s.status === 'ok' && s.r != null).map((s) => s.r as number);
  if (values.length < samples.length * 0.8 || values.length < MIN_SAMPLES) {
    return { kind: 'unsteady', spreadPercent: 100 };
  }
  const sorted = [...values].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  const spread = (sorted[sorted.length - 1] - sorted[0]) / median;
  if (spread > MAX_SPREAD) {
    return { kind: 'unsteady', spreadPercent: spread * 100 };
  }
  return { kind: 'ok', r: Math.round(values.reduce((sum, v) => sum + v, 0) / values.length), samples: values.length };
};

// ---------------------------------------------------------------------------- formatting

/** 87450 -> "87,45 kΩ", 950 -> "950 Ω" (the app's format). */
export const formatOhm = (r: number | null, locale = 'de') => {
  if (r == null) {
    return '–';
  }
  if (Math.abs(r) >= 1000) {
    return `${(r / 1000).toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} kΩ`;
  }
  return `${r.toLocaleString(locale)} Ω`;
};

export const formatVolts = (mv: number | null, locale = 'de') =>
  mv == null ? '–' : `${(mv / 1000).toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} V`;
