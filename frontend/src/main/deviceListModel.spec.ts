import type { TFunction } from 'i18next';
import { describe, expect, it } from 'vitest';
import {
  type DeviceMux,
  deviceStatus,
  filterDevices,
  formatRanges,
  kpiTiles,
  locationQuery,
  muxDetails,
  muxProblems,
  muxSummary,
  type OverviewDevice,
  projectExampleOf,
} from './deviceListModel';

const t = ((key: string) => key) as unknown as TFunction;

const device = (id: number, extra: Partial<OverviewDevice> = {}): OverviewDevice => ({
  id,
  location: 7,
  raw_hash: `1312-0${id}`,
  model: null,
  last_measurement_at: null,
  last_seen_at: null,
  online: false,
  hash_kind: 'project',
  ip: null,
  ping: null,
  ...extra,
});

const stats = { total: 2, online: 2, offline: 0, never_seen: 0, hash_kinds: { project: 1, mac: 1, legacy: 0 }, ping: null };

describe('deviceListModel', () => {
  it('filters by status and hash schema', () => {
    const devices = [device(1, { online: true }), device(2, { hash_kind: 'mac', last_seen_at: '2026-11-01' })];
    expect(filterDevices(devices, 'all')).toHaveLength(2);
    expect(filterDevices(devices, 'online').map((entry) => entry.id)).toEqual([1]);
    expect(filterDevices(devices, 'offline').map((entry) => entry.id)).toEqual([2]);
    expect(filterDevices(devices, 'project').map((entry) => entry.id)).toEqual([1]);
  });

  it('tells online, offline and never seen apart', () => {
    expect(deviceStatus(device(1, { online: true }))).toBe('online');
    expect(deviceStatus(device(1, { last_seen_at: '2026-11-01' }))).toBe('offline');
    expect(deviceStatus(device(1))).toBe('never');
  });

  it('shows the ping tile to staff only, "…" while pinging', () => {
    const options = { isStaff: false, pinging: false, projectExample: '1312-01' };
    expect(kpiTiles(t, stats, options)).toHaveLength(3);
    const staff = kpiTiles(t, stats, { ...options, isStaff: true, pinging: true });
    expect(staff[2]).toMatchObject({ label: 'devices_kpi_ping', value: '…', note: 'devices_pinging' });
    expect(staff[1].valueColor).toBe('#3F7A1C');
    const pinged = kpiTiles(t, { ...stats, ping: { reachable: 1, unreachable: 1, no_ip: 0 } }, { ...options, isStaff: true });
    expect(pinged[2]).toMatchObject({ value: '1', unit: '/ 2' });
  });

  it('joins runs of numbers', () => {
    expect(formatRanges([1, 2, 3, 5, 7, 8])).toBe('1–3, 5, 7–8');
    expect(formatRanges([])).toBe('');
  });

  it('summarizes the MUXes and lists their problems', () => {
    const list = ((key: string, { list: value }: { list: string }) => `${key} ${value}`) as unknown as TFunction;
    const fine: DeviceMux = { count: 4, found: [1, 2, 3, 4], missing: [], unexpected: [], faults: [] };
    expect([muxSummary(fine), muxProblems(fine), muxProblems(null)]).toEqual(['4/4', 0, -1]);
    expect(muxDetails(list, fine).map(({ text }) => text)).toEqual(['devices_mux_found 1–4']);

    // MUX 2 is set to address 7, MUX 3 answers on some channels only.
    const broken: DeviceMux = {
      count: 4,
      found: [1, 3, 4, 7],
      missing: [2],
      unexpected: [7],
      faults: [{ mux: 2, missing_channels: 16 }, { mux: 3, missing_channels: 5 }],
    };
    expect([muxSummary(broken), muxProblems(broken)]).toEqual(['2/4', 3]);
    expect(muxDetails(list, broken).map(({ text }) => text)).toEqual([
      'devices_mux_found 1, 3–4, 7',
      'devices_mux_missing 2',
      'devices_mux_unexpected 7',
      'devices_mux_faults MUX 2 (16), MUX 3 (5)',
    ]);

    // An older measurement: only the faults were kept.
    const old: DeviceMux = { ...fine, found: null, faults: [{ mux: 1, missing_channels: 2 }] };
    expect(muxSummary(old)).toBe('3/4');
    expect(muxDetails(list, old).map(({ key }) => key)).toEqual(['faults']);
  });

  it('builds the project example and the location query', () => {
    expect(projectExampleOf(null)).toBe('1312-01');
    expect(locationQuery(7)).toBe('?location=7');
    expect(locationQuery(null)).toBe('');
  });
});
