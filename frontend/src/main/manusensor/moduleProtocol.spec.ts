import { describe, expect, it } from 'vitest';
import {
  averageLive,
  formatOhm,
  hasNfcReader,
  MessageAssembler,
  parseModuleMessage,
  parseTagText,
  tagIdentification,
  warningsOf,
} from './moduleProtocol';

describe('parseModuleMessage', () => {
  it('reads the messages of firmware 2.x', () => {
    expect(
      parseModuleMessage('{"v":1,"evt":"status","dev":"A1B2C3","fw":"2.0.0","vb":3910,"usb":true,"nfc":false}'),
    ).toEqual({
      kind: 'status',
      dev: 'A1B2C3',
      firmware: '2.0.0',
      batteryMv: 3910,
      usb: true,
      nfcReady: false,
      v1: true,
    });
    expect(
      parseModuleMessage('{"v":1,"evt":"tag","dev":"A1B2C3","uid":"04a1b2c3d4e5f6","tag":"DM1;P=24017;S=12"}'),
    ).toEqual({
      kind: 'tag',
      dev: 'A1B2C3',
      uid: '04A1B2C3D4E5F6',
      text: 'DM1;P=24017;S=12',
      v1: true,
    });
    expect(parseModuleMessage('{"v":1,"evt":"live","dev":"A1B2C3","r":null,"rs":"offen","vb":3900}')).toMatchObject({
      kind: 'live',
      r: null,
      status: 'offen',
    });
    expect(
      parseModuleMessage(
        '{"v":1,"evt":"messung","dev":"A1B2C3","seq":17,"src":"taster","uid":"","tag":"","r":87450,"rs":"ok","u":2378,"rb":"22k","n":64,"vb":3910}',
      ),
    ).toEqual({
      kind: 'measurement',
      dev: 'A1B2C3',
      seq: 17,
      trigger: 'taster',
      uid: null,
      text: null,
      textCut: false,
      r: 87450,
      status: 'ok',
      adcMv: 2378,
      range: '22k',
      samples: 64,
      batteryMv: 3910,
    });
    expect(parseModuleMessage('{"v":1,"evt":"antwort","cmd":"messen","ok":false,"msg":"Messung instabil"}')).toEqual({
      kind: 'answer',
      command: 'messen',
      ok: false,
      message: 'Messung instabil',
    });
  });

  it('reads the display module (ESP32S3_LCD349_Rx): "taste" is its button', () => {
    expect(
      parseModuleMessage(
        '{"v":1,"evt":"messung","dev":"567BD8","seq":1,"src":"taste","uid":"","tag":"","r":82268,"rs":"ok","u":691,"rb":"22k","n":64,"vb":3917}',
      ),
    ).toMatchObject({ kind: 'measurement', dev: '567BD8', trigger: 'taster', r: 82268 });
    expect(hasNfcReader('ProGeo_DM_Tester')).toBe(false);
    expect(hasNfcReader('XIAO-R-A1B2C3')).toBe(true);
    expect(hasNfcReader(null)).toBe(true);
  });

  it('drops R of a measurement that is not ok', () => {
    expect(parseModuleMessage('{"v":1,"evt":"messung","r":0,"rs":"kurzschluss"}')).toMatchObject({
      r: null,
      status: 'kurzschluss',
      trigger: 'app',
    });
  });

  it('reads old firmware without "v"', () => {
    expect(parseModuleMessage('{"r":-1,"vbat":3.91}')).toEqual({
      kind: 'live',
      dev: null,
      r: null,
      status: 'offen',
      batteryMv: 3910,
      v1: false,
    });
    expect(parseModuleMessage('{"r":0}')).toMatchObject({ status: 'kurzschluss' });
    expect(parseModuleMessage('{"r":45000}')).toMatchObject({ r: 45000, status: 'ok' });
    expect(parseModuleMessage('{"sid":"04ab","text":"S-12"}')).toMatchObject({
      kind: 'tag',
      uid: '04AB',
      text: 'S-12',
    });
    expect(parseModuleMessage('ok gespeichert')).toEqual({ kind: 'plain', ok: true });
    expect(parseModuleMessage('Fehler: kein Tag')).toEqual({ kind: 'plain', ok: false });
  });

  it('ignores what is no message', () => {
    expect(parseModuleMessage('{"v":1,"evt":')).toBeNull();
    expect(parseModuleMessage('{"v":1,"evt":"plot"}')).toBeNull();
    expect(parseModuleMessage('hallo')).toBeNull();
    expect(parseModuleMessage('[1,2]')).toBeNull();
  });
});

describe('MessageAssembler', () => {
  it('passes whole messages and joins cut ones', () => {
    const assembler = new MessageAssembler();
    expect(assembler.push('{"v":1,"evt":"live","r":5}')).toEqual(['{"v":1,"evt":"live","r":5}']);
    expect(assembler.push('{"v":1,"evt":"mess')).toEqual([]);
    expect(assembler.push('ung","r":5}\0')).toEqual(['{"v":1,"evt":"messung","r":5}']);
    expect(assembler.dropped).toBe(0);
  });

  it('counts a message that never completes', () => {
    const assembler = new MessageAssembler();
    assembler.push('{"v":1,"evt":"mess');
    expect(assembler.push('{"v":1,"evt":"live","r":5}')).toEqual(['{"v":1,"evt":"live","r":5}']);
    expect(assembler.dropped).toBe(1);
  });
});

describe('parseTagText', () => {
  it('reads DM1 in any order and the old format', () => {
    expect(parseTagText('DM1;S=12;B=4711;X=1;P=24017')).toEqual({
      kind: 'sensor',
      projekt: '24017',
      sensor: '000012',
      band: '4711',
    });
    expect(parseTagText('s-123;BAND-7')).toEqual({ kind: 'sensor', projekt: null, sensor: '000123', band: '7' });
    expect(parseTagText('')).toEqual({ kind: 'empty' });
    expect(parseTagText('DM1;P=ABC;S=1')).toEqual({ kind: 'invalid' });
    expect(parseTagText('Hallo')).toEqual({ kind: 'invalid' });
  });

  it('takes the chosen project for a tag without one', () => {
    expect(tagIdentification('04AB', 'S-5', '24017')).toEqual({
      projekt: '24017',
      sensor: '000005',
      band: null,
      method: 'nfc',
      tagUid: '04AB',
      tagText: 'S-5',
    });
    expect(tagIdentification('04AB', 'S-5', null)).toBeNull();
  });
});

describe('checks', () => {
  it('warns about open, short, implausible values and a low battery', () => {
    expect(warningsOf({ r: 50_000, status: 'ok', batteryMv: 3900 })).toEqual([]);
    expect(warningsOf({ r: 500, status: 'ok', batteryMv: 3400 })).toEqual(['unplausibel', 'akku']);
    expect(warningsOf({ r: null, status: 'offen', batteryMv: null })).toEqual(['offen']);
  });

  it('averages a steady window of live values (old firmware)', () => {
    const ok = (r: number) => ({ r, status: 'ok' as const });
    expect(averageLive([ok(1000), ok(1001)])).toEqual({ kind: 'too_few' });
    expect(averageLive([ok(50_000), ok(50_100), ok(50_200), ok(50_100)])).toEqual({
      kind: 'ok',
      r: 50_100,
      samples: 4,
    });
    expect(averageLive([ok(50_000), ok(55_000), ok(50_000), ok(50_000)])).toMatchObject({ kind: 'unsteady' });
    const open = { r: null, status: 'offen' as const };
    expect(averageLive([open, open, open, open, ok(1)])).toEqual({ kind: 'defect', status: 'offen', samples: 5 });
  });

  it('formats Ohm as the app', () => {
    expect(formatOhm(87_450)).toBe('87,45 kΩ');
    expect(formatOhm(950)).toBe('950 Ω');
    expect(formatOhm(null)).toBe('–');
  });
});
