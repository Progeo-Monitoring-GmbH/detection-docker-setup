import { describe, expect, it } from 'vitest';
import { buildRequest, isRejected } from './manusensorApi';
import { type LoggedMeasurement, pruneLog, shownVerdict, todaysEntries } from './measurementLog';
import type { Identification, RawMeasurement } from './moduleProtocol';

const identification: Identification = {
  projekt: '24017',
  sensor: '000123',
  band: '4711',
  method: 'manuell',
  tagUid: null,
  tagText: null,
};

const raw = (changes: Partial<RawMeasurement> = {}): RawMeasurement => ({
  r: 87_450,
  status: 'ok',
  trigger: 'app',
  time: '2026-12-14T09:41:12Z',
  dev: 'A1B2C3',
  firmware: '2.0.0',
  seq: 17,
  adcMv: 2378,
  range: '22k',
  samples: 64,
  batteryMv: 3910,
  tagUid: null,
  tagText: null,
  averagedByPage: false,
  ...changes,
});

describe('buildRequest', () => {
  it('builds the body of POST .../messungen', () => {
    expect(buildRequest('id-1', identification, raw(), 'monteur', null)).toEqual({
      mess_id: 'id-1',
      zeit: '2026-12-14T09:41:12Z',
      projekt: '24017',
      sensor: '000123',
      band: '4711',
      identifizierung: 'manuell',
      tag_uid: null,
      tag_text: null,
      ausloeser: 'app',
      r_ohm: 87_450,
      r_status: 'ok',
      u_adc_mv: 2378,
      bereich: '22k',
      geraet: { id: 'A1B2C3', fw: '2.0.0', seq: 17, vbat_mv: 3910 },
      app: { version: '1.0.0', plattform: 'web' },
      benutzer: 'monteur',
      position: null,
    });
  });

  it('sends the tag on the band, no R when open and a device without ID', () => {
    const body = buildRequest(
      'id-2',
      { ...identification, method: 'nfc', tagText: 'DM1;P=24017;S=123' },
      raw({ r: null, status: 'offen', dev: null, tagUid: '04A1B2C3D4E5F6' }),
      null,
      { lat: 48.1, lon: 11.5, genauigkeit_m: 8 },
    );
    expect(body).toMatchObject({
      identifizierung: 'nfc',
      tag_uid: '04A1B2C3D4E5F6',
      tag_text: 'DM1;P=24017;S=123',
      r_ohm: null,
      r_status: 'offen',
      geraet: { id: 'UNBEKANNT' },
      position: { lat: 48.1, lon: 11.5, genauigkeit_m: 8 },
    });
    // The backend takes 8-20 hex digits only.
    expect(buildRequest('id-3', identification, raw({ tagUid: '04AB' }), null, null).tag_uid).toBeNull();
  });

  it('knows a refusal from a passing error', () => {
    expect(isRejected({ response: { status: 422 } })).toBe(true);
    expect(isRejected({ response: { status: 503 } })).toBe(false);
    expect(isRejected(new Error('Network Error'))).toBe(false);
  });
});

const entry = (
  zeit: string,
  state: LoggedMeasurement['state'],
  changes: Partial<LoggedMeasurement> = {},
): LoggedMeasurement => ({
  request: { ...buildRequest(zeit, identification, raw({ time: zeit }), null, null) },
  warnings: [],
  state,
  answer: null,
  error: null,
  attempts: 0,
  ...changes,
});

describe('the log', () => {
  it('keeps waiting ones forever, sent ones 30 days', () => {
    const now = Date.parse('2026-12-14T12:00:00Z');
    const kept = pruneLog(
      [
        entry('2026-10-01T09:00:00Z', 'wartet'),
        entry('2026-10-01T10:00:00Z', 'gesendet'),
        entry('2026-12-01T09:00:00Z', 'gesendet'),
      ],
      now,
    );
    expect(kept.map((e) => e.request.mess_id)).toEqual(['2026-10-01T09:00:00Z', '2026-12-01T09:00:00Z']);
  });

  it("lists today's newest first", () => {
    const now = new Date('2026-12-14T12:00:00');
    const list = todaysEntries(
      [
        entry(new Date('2026-12-14T08:00:00').toISOString(), 'gesendet'),
        entry(new Date('2026-12-13T08:00:00').toISOString(), 'gesendet'),
        entry(new Date('2026-12-14T09:00:00').toISOString(), 'wartet'),
      ],
      now,
    );
    expect(list.map((e) => e.state)).toEqual(['wartet', 'gesendet']);
  });

  it("shows the server's verdict, else defekt for open / short", () => {
    const answer = { mess_id: 'x', r_werk_ohm: 1, delta_prozent: 0, toleranz_prozent: 5, status: 'pruefen' as const };
    expect(shownVerdict(entry('2026-12-14T09:00:00Z', 'gesendet', { answer }))).toBe('pruefen');
    const open = entry('2026-12-14T09:00:00Z', 'wartet');
    open.request.r_status = 'offen';
    expect(shownVerdict(open)).toBe('defekt');
    expect(shownVerdict(entry('2026-12-14T09:00:00Z', 'wartet'))).toBeNull();
  });
});
