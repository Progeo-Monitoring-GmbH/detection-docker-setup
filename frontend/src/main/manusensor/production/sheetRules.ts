/**
 * The rules of the paper form "Fertigungsprotokoll dm" - as the manuSensor
 * app's SheetRules.kt: sheets of 20 bands, the hints for ①②③, typed
 * resistances, the Metrierung counted on along the lead roll, what is left
 * on the rolls.
 */
import type { Entry, Reading, Roll, WerkSensor } from './werkApi';

/** One sheet of the protocol = one box of bands. */
const SHEET_SIZE = 20;

export const round2 = (value: number) => Math.round(value * 100) / 100;

/**
 * The sheets of an order: the backend's sheet numbers when every sensor has
 * one, else 20 in a row (the list comes sorted as on the paper form).
 */
export const sheetsOf = (sensors: WerkSensor[]): WerkSensor[][] => {
  if (sensors.length && sensors.every((sensor) => sensor.blatt_nr != null)) {
    const bySheet = new Map<number, WerkSensor[]>();
    for (const sensor of sensors) {
      const sheet = sensor.blatt_nr as number;
      bySheet.set(sheet, [...(bySheet.get(sheet) ?? []), sensor]);
    }
    return [...bySheet.entries()].sort(([a], [b]) => a - b).map(([, rows]) => rows);
  }
  const sheets: WerkSensor[][] = [];
  for (let start = 0; start < sensors.length; start += SHEET_SIZE) {
    sheets.push(sensors.slice(start, start + SHEET_SIZE));
  }
  return sheets;
};

/** How a value looks: a hint only, nothing is blocked. */
export type Flag = 'none' | 'ok' | 'warn' | 'bad';

const BOARD_MIN_OHM = 80_000;
const BOARD_MAX_OHM = 120_000;
const SHORT_MAX_OHM = 150;

/** ① and ② outside 80-120 kΩ: a warning; ③ from 150 Ω or "offen": bad. */
export const flagOf = (shorted: boolean, reading: Reading | null | undefined): Flag => {
  if (!reading) {
    return 'none';
  }
  if (reading.status === 'offen' || reading.ohm == null) {
    return 'bad';
  }
  if (shorted) {
    return reading.ohm < SHORT_MAX_OHM ? 'ok' : 'bad';
  }
  return reading.ohm >= BOARD_MIN_OHM && reading.ohm <= BOARD_MAX_OHM ? 'ok' : 'warn';
};

/**
 * A typed resistance in ohm: "99870", "99 870", "99.870" (thousands point),
 * "99,87k" / "99.87k", "100k". Null if it isn't one.
 */
export const parseOhm = (text: string): number | null => {
  const value = text.trim().replace(/[\s  ]/g, '');
  if (!value) {
    return null;
  }
  if (/k$/i.test(value)) {
    const kilo = value.slice(0, -1).replace(',', '.');
    if (!/^\d+(\.\d+)?$/.test(kilo)) {
      return null;
    }
    return Math.round(Number(kilo) * 1000);
  }
  // Without "k": points and commas only group thousands.
  const digits = value.replace(/[.,]/g, '');
  return /^\d+$/.test(digits) ? Number(digits) : null;
};

/** "offen", "o" (any case): the measurement is open. */
export const isOpenText = (text: string) => /^(o|of|off|offen|open)$/i.test(text.trim());

/** A typed Metrierung in m: "412", "412,5", "412.50". Null if it isn't one. */
export const parseMeters = (text: string): number | null => {
  const value = text.trim().replace(/[\s  ]/g, '').replace(',', '.');
  return /^\d+(\.\d+)?$/.test(value) ? round2(Number(value)) : null;
};

/** 99870 -> "99 870" (the form's notation, without the unit). */
export const formatOhmPlain = (ohm: number) => ohm.toLocaleString('de-DE').replace(/\./g, ' ');

export const formatMeters2 = (meters: number | null | undefined, locale: string) =>
  meters == null ? '' : meters.toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** ①, ② and ③ measured (a value or "offen") - the backend's is_complete. */
export const isComplete = (entry: Entry | null | undefined) =>
  Boolean(entry?.r_platine && entry.r_aufgespult && entry.r_kurzschluss);

/** Nothing typed (any more): shown like no entry. */
export const isBlank = (entry: Entry | null | undefined) =>
  !entry || (!entry.r_platine && !entry.r_aufgespult && !entry.r_kurzschluss && !entry.metrierung_manuell);

/**
 * One row as the Metrierung needs it. `leadStartM`: a lead roll was put in
 * before this row with that marking (null: unknown - the value must be typed);
 * `fixedM`: the value of a band already made (complete), which never moves;
 * `storedM`: the counted value stored with its entry (by the tablet or another
 * browser) - used only where nothing can be counted here.
 */
export type MeteringRow = {
  manualM: number | null;
  fixedM: number | null;
  leadTotalM: number | null;
  leadStart?: { startM: number | null };
  storedM?: number | null;
};

/**
 * The Metrierung (marking at the lead's end) of each row: a typed value
 * stays, a made band keeps its value; otherwise the previous row's value plus
 * this row's total lead length (the marking counts upwards). After a lead
 * roll was put in, counting starts again from its marking. Where no start is
 * known here, a value stored with the entry stands in (and is counted on).
 */
export const meteringOf = (rows: MeteringRow[]): (number | null)[] => {
  let previous: number | null = null;
  return rows.map((row) => {
    const base = row.leadStart ? row.leadStart.startM : previous;
    let value: number | null = null;
    if (row.manualM != null) {
      value = row.manualM;
    } else if (row.fixedM != null) {
      value = row.fixedM;
    } else if (base != null && row.leadTotalM != null) {
      value = round2(base + row.leadTotalM);
    } else if (row.storedM != null) {
      value = row.storedM;
    }
    previous = value;
    return value;
  });
};

/** The marking a lead roll stands at now: its current Metrierung, or its start for a new roll. */
export const markingOf = (roll: Roll) => roll.metrierung_m ?? roll.start_metrierung_m;

/** What is left on a lead roll: start marking + nominal length − current marking. */
export const leadRestM = (roll: Roll): number | null => {
  if (roll.start_metrierung_m == null) {
    return null;
  }
  return round2(roll.start_metrierung_m + roll.nennlaenge_m - (roll.metrierung_m ?? roll.start_metrierung_m));
};

/** How many of the next sensors (their lengths) still fit on a roll with `restM`. */
export const sensorsLeft = (restM: number, nextLengthsM: number[]) => {
  let left = restM;
  let count = 0;
  for (const length of nextLengthsM) {
    if (length > left + 1e-9) {
      break;
    }
    left -= length;
    count += 1;
  }
  return count;
};

/** "m.muster" -> "MM", "admin" -> "AD": the Kürzel when the backend has none. */
export const initialsOf = (user: string) => {
  const parts = user.split(/[._\- ]/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return parts.length === 1 ? parts[0].slice(0, 2).toUpperCase() : '?';
};
