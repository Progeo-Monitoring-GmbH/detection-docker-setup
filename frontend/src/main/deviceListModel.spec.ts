import type { TFunction } from 'i18next';
import { describe, expect, it } from 'vitest';
import { deviceStatus, filterDevices, kpiTiles, locationQuery, type OverviewDevice, projectExampleOf } from './deviceListModel';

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

  it('builds the project example and the location query', () => {
    expect(projectExampleOf(null)).toBe('1312-01');
    expect(locationQuery(7)).toBe('?location=7');
    expect(locationQuery(null)).toBe('');
  });
});
