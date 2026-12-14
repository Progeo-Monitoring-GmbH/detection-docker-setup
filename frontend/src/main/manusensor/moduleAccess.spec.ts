import { describe, expect, it } from 'vitest';
import { normalizeModuleId, parseLiveMessage, reservationOfError, toastVariant } from './moduleAccess';

describe('normalizeModuleId', () => {
  it.each([
    ['A1B2C3', 'A1B2C3'],
    ['a1b2c3', 'A1B2C3'],
    [' XIAO-R-a1b2c3 ', 'A1B2C3'],
    ['abc', null],
    ['GHIJKL', null],
    ['A1B2-C3', null],
    ['', null],
    [null, null],
  ])('%s -> %s (as the backend)', (value, expected) => {
    expect(normalizeModuleId(value)).toBe(expected);
  });
});

describe('parseLiveMessage', () => {
  it('reads a measurement and a module change', () => {
    expect(
      parseLiveMessage(
        JSON.stringify({
          type: 'manusensor_measurement',
          projekt: '24017',
          sensor: '000001',
          status: 'ok',
          benutzer: 'Ben Muster',
          eigene: false,
        }),
      ),
    ).toEqual({ kind: 'measurement', projekt: '24017', sensor: '000001', status: 'ok', benutzer: 'Ben Muster', eigene: false });
    expect(parseLiveMessage('{"type":"manusensor_module","modul":"A1B2C3"}')).toEqual({ kind: 'module', modul: 'A1B2C3' });
  });

  it('ignores heartbeats, pongs and anything that is no JSON', () => {
    for (const data of ['{"type":"heartbeat"}', '{"type":"pong"}', 'nope', '{"type":"manusensor_module"}', null]) {
      expect(parseLiveMessage(data)).toBeNull();
    }
  });
});

describe('reservationOfError', () => {
  it('takes the holder of a 409 modul_belegt only', () => {
    const reservierung = { modul: 'A1B2C3', frei: false, eigene: false, benutzer: 'Ben Muster', seit: null, gueltig_bis: null };
    expect(reservationOfError({ response: { data: { fehler: 'modul_belegt', meldung: '…', reservierung } } })).toBe(
      reservierung,
    );
    expect(reservationOfError({ response: { data: { fehler: 'ungueltig', meldung: '…' } } })).toBeNull();
    expect(reservationOfError(new Error('Network Error'))).toBeNull();
  });
});

describe('toastVariant', () => {
  it('colours the toast by the verdict', () => {
    expect(toastVariant('ok')).toBe('success');
    expect(toastVariant('pruefen')).toBe('warning');
    expect(toastVariant('defekt')).toBe('warning');
    expect(toastVariant('unbekannt')).toBe('info');
  });
});
