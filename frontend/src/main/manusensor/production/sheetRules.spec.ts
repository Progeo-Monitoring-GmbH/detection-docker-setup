import { describe, expect, it } from 'vitest';
import {
  flagOf,
  initialsOf,
  isOpenText,
  leadRestM,
  meteringOf,
  parseMeters,
  parseOhm,
  sensorsLeft,
  sheetsOf,
} from './sheetRules';
import type { Roll, WerkSensor } from './werkApi';

const sensor = (n: number, sheet?: number): WerkSensor => ({
  id: `rec${String(n).padStart(14, '0')}`,
  nr: `dm ${n}`,
  sensor: String(n).padStart(6, '0'),
  laenge_m: 29.5,
  vorlauf_gesamt_m: 26.85,
  blatt_nr: sheet,
});

describe('sheetRules', () => {
  it('reads typed resistances as the app does', () => {
    expect(parseOhm('99870')).toBe(99_870);
    expect(parseOhm('99 870')).toBe(99_870);
    expect(parseOhm('99.870')).toBe(99_870);
    expect(parseOhm('99,87k')).toBe(99_870);
    expect(parseOhm('99.87K')).toBe(99_870);
    expect(parseOhm('100k')).toBe(100_000);
    expect(parseOhm('90')).toBe(90);
    expect(parseOhm('')).toBeNull();
    expect(parseOhm('abc')).toBeNull();
    expect(parseOhm('-5k')).toBeNull();
    expect(isOpenText('o')).toBe(true);
    expect(isOpenText('Offen')).toBe(true);
    expect(isOpenText('0')).toBe(false);
    expect(parseMeters('412,5')).toBe(412.5);
    expect(parseMeters('412.50')).toBe(412.5);
    expect(parseMeters('x')).toBeNull();
  });

  it('flags ①② outside 80-120 kΩ and ③ from 150 Ω or open', () => {
    expect(flagOf(false, null)).toBe('none');
    expect(flagOf(false, { ohm: 99_870, status: 'ok' })).toBe('ok');
    expect(flagOf(false, { ohm: 79_999, status: 'ok' })).toBe('warn');
    expect(flagOf(false, { ohm: null, status: 'offen' })).toBe('bad');
    expect(flagOf(true, { ohm: 149, status: 'ok' })).toBe('ok');
    expect(flagOf(true, { ohm: 150, status: 'ok' })).toBe('bad');
  });

  it("uses the backend's sheet numbers, else 20 in a row", () => {
    const numbered = [sensor(1, 1), sensor(2, 2), sensor(3, 1)];
    expect(sheetsOf(numbered).map((sheet) => sheet.map((s) => s.nr))).toEqual([['dm 1', 'dm 3'], ['dm 2']]);
    const plain = Array.from({ length: 45 }, (_, i) => sensor(i + 1));
    expect(sheetsOf(plain).map((sheet) => sheet.length)).toEqual([20, 20, 5]);
  });

  it('counts the Metrierung on from the lead roll, keeps typed values and made bands', () => {
    const rows = [
      { manualM: null, fixedM: null, leadTotalM: 26.85, leadStart: { startM: 412 } },
      { manualM: null, fixedM: null, leadTotalM: 25.35 },
      { manualM: 500, fixedM: null, leadTotalM: 23.85 },
      { manualM: null, fixedM: null, leadTotalM: 22.35 },
      { manualM: null, fixedM: 600, leadTotalM: 20.85 },
      // A new lead roll with an unknown marking: must be typed.
      { manualM: null, fixedM: null, leadTotalM: 19.35, leadStart: { startM: null } },
      { manualM: null, fixedM: null, leadTotalM: 17.85 },
    ];
    expect(meteringOf(rows)).toEqual([438.85, 464.2, 500, 522.35, 600, null, null]);
    // Without any start nothing can be counted.
    expect(meteringOf([{ manualM: null, fixedM: null, leadTotalM: 10 }])).toEqual([null]);
    // A value stored with the entry (counted on the tablet) stands in where nothing is counted - and is counted on.
    expect(
      meteringOf([
        { manualM: null, fixedM: null, leadTotalM: 10, storedM: 512 },
        { manualM: null, fixedM: null, leadTotalM: 10 },
      ]),
    ).toEqual([512, 522]);
    // Counted here beats the stored value.
    expect(meteringOf([{ manualM: null, fixedM: null, leadTotalM: 10, storedM: 1, leadStart: { startM: 100 } }])).toEqual([110]);
  });

  it('knows what is left on the rolls', () => {
    const lead: Roll = {
      nummer: 'VL-0031',
      typ: 'vorlauf',
      nennlaenge_m: 1000,
      start_metrierung_m: 0,
      metrierung_m: 430.6,
      rest_m: null,
      leer: false,
    };
    expect(leadRestM(lead)).toBe(569.4);
    expect(leadRestM({ ...lead, start_metrierung_m: null })).toBeNull();
    expect(sensorsLeft(52.5, [29.5, 29.5])).toBe(1);
    expect(sensorsLeft(59, [29.5, 29.5, 29.5])).toBe(2);
  });

  it('makes a Kürzel of a user name', () => {
    expect(initialsOf('m.muster')).toBe('MM');
    expect(initialsOf('admin')).toBe('AD');
    expect(initialsOf('')).toBe('?');
  });
});
