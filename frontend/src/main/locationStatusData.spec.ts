import { describe, expect, it } from 'vitest';
import type {
  SensorHeatmapPoint,
  SensorHeatmapResponse,
} from '../components/device/sensorHeatmapTypes';
import {
  alarmSpansOf,
  finiteValue,
  firstDetectedOf,
  frameValue,
  highestOf,
  historySpecFor,
  planViewsOf,
  sensorLinesOf,
  sensorNameOf,
  sensorRowsOf,
  sensorStatsOf,
  severityColor,
  splitResolved,
  toggledSet,
  viewHeatmapOf,
  viewPointsOf,
  worstSeverityOf,
  anlageStatusOf,
  zonePointsOf,
  type VerdachtsstelleCluster,
} from './locationStatusData';

const DAY_MS = 24 * 60 * 60 * 1000;

const point = (pos: number, extra: Partial<SensorHeatmapPoint> = {}): SensorHeatmapPoint => ({
  pos,
  x: pos / 10,
  y: 0.5,
  ...extra,
});

const heatmapOf = (data: SensorHeatmapResponse['data'], extra: Partial<SensorHeatmapResponse> = {}) =>
  ({ data, timestamps: [100, 200, 300], ...extra }) as SensorHeatmapResponse;

const cluster = (extra: Partial<VerdachtsstelleCluster> = {}): VerdachtsstelleCluster => ({
  id: 'c1',
  sensor_id: 1,
  device_ids: [],
  device_label: null,
  device_type: null,
  alarm_ids: [],
  state: 'neu',
  active: true,
  severity: 'alarm',
  max_value: null,
  since: null,
  resolved_at: null,
  ack_by: null,
  ack_at: null,
  pending_ack_alarm_ids: [],
  alarms: [],
  ...extra,
});

describe('finiteValue / highestOf / toggledSet', () => {
  it('turns readings into finite numbers or null', () => {
    expect(finiteValue(3)).toBe(3);
    expect(finiteValue('4.5')).toBe(4.5);
    expect(finiteValue(null)).toBeNull();
    expect(finiteValue(undefined)).toBeNull();
    expect(finiteValue('x')).toBeNull();
  });

  it('finds the highest value, skipping missing ones', () => {
    expect(highestOf([1, null, 5, undefined, 3])).toBe(5);
    expect(highestOf([null, undefined])).toBeNull();
    expect(highestOf([-2, -7])).toBe(-2);
  });

  it('toggles a value without touching the original set', () => {
    const set = new Set(['a']);
    expect([...toggledSet(set, 'b')]).toEqual(['a', 'b']);
    expect([...toggledSet(set, 'a')]).toEqual([]);
    expect([...set]).toEqual(['a']);
  });
});

describe('frameValue', () => {
  const heatmap = heatmapOf({ '1': [1, null, 3] });

  it('reads the value of a sensor in a frame', () => {
    expect(frameValue(heatmap, 2, 1)).toBe(3);
    expect(frameValue(heatmap, 1, 1)).toBeNull();
  });

  it('is null without heatmap, frame or sensor', () => {
    expect(frameValue(null, 0, 1)).toBeNull();
    expect(frameValue(heatmap, null, 1)).toBeNull();
    expect(frameValue(heatmap, 0, 9)).toBeNull();
  });
});

describe('historySpecFor', () => {
  const now = Date.UTC(2026, 9, 30);

  it('covers the measurement range', () => {
    const spec = historySpecFor(
      { first: '2026-10-01T00:00:00Z', last: '2026-10-29T00:00:00Z' },
      false,
      now,
    );
    expect(spec).not.toBeNull();
    expect(spec!.from).toBeLessThanOrEqual(Date.parse('2026-10-01T00:00:00Z'));
    expect(spec!.to).toBeGreaterThanOrEqual(Date.parse('2026-10-29T00:00:00Z'));
  });

  it('falls back to the last 90 days without measurements or on failure', () => {
    for (const spec of [
      historySpecFor({ first: null, last: null }, false, now),
      historySpecFor(null, true, now),
    ]) {
      expect(spec).not.toBeNull();
      expect(spec!.from).toBeLessThanOrEqual(now - 90 * DAY_MS);
      expect(spec!.to).toBeGreaterThanOrEqual(now);
    }
  });

  it('is null while the range is still loading', () => {
    expect(historySpecFor(null, false, now)).toBeNull();
  });
});

describe('plan views', () => {
  const plans = [
    { id: 1, is_active: false },
    { id: 2, is_active: true },
    { id: 3, is_active: true },
  ];

  it('are the active plans, else the newest one', () => {
    expect(planViewsOf(heatmapOf({}, { location: { lageplans: plans } })).map((p) => p.id)).toEqual([2, 3]);
    expect(
      planViewsOf(heatmapOf({}, { location: { lageplans: [{ id: 7 }, { id: 6 }] } })).map((p) => p.id),
    ).toEqual([7]);
    expect(planViewsOf(null)).toEqual([]);
  });

  it('show their own points; unassigned points stay on the first view', () => {
    const views = [plans[1], plans[2]];
    const points = [point(1, { lageplan: 2 }), point(2, { lageplan: 3 }), point(3), point(4, { lageplan: 1 })];
    expect(viewPointsOf(points, views, views[0]).map((p) => p.pos)).toEqual([1, 3, 4]);
    expect(viewPointsOf(points, views, views[1]).map((p) => p.pos)).toEqual([2]);
    // A single view shows everything.
    expect(viewPointsOf(points, [views[0]], views[0])).toBe(points);
  });

  it('cut the heatmap down to the shown plan and points', () => {
    const views = [plans[1], plans[2]];
    const heatmap = heatmapOf({}, { location: { lageplans: views } });
    const viewPoints = [point(2)];
    const viewHeatmap = viewHeatmapOf(heatmap, views, views[1], viewPoints);
    expect(viewHeatmap?.location?.lageplans).toEqual([views[1]]);
    expect(viewHeatmap?.sensor_points).toBe(viewPoints);
    expect(viewHeatmapOf(heatmap, [views[0]], views[0], viewPoints)).toBe(heatmap);
  });
});

describe('sensorLinesOf', () => {
  it('joins the sensors of a grid row, named by their common name', () => {
    const lines = sensorLinesOf(
      [
        point(3, { grid_y: 1, name: 'Nord' }),
        point(1, { grid_y: 1, name: 'Nord' }),
        point(2, { grid_y: 0, name: 'A' }),
        point(4, { grid_y: 0, name: 'B' }),
        point(5, { name: 'Einzeln' }),
        point(6),
      ],
      (row) => `Linie ${row + 1}`,
    );
    expect(lines.map(({ key, label, points }) => [key, label, points.map((p) => p.pos)])).toEqual([
      ['row-0', 'Linie 1', [2, 4]],
      ['row-1', 'Nord', [1, 3]],
      ['single-5', 'Einzeln', [5]],
      ['single-6', '#6', [6]],
    ]);
  });

  it('makes every dm sensor with its band line a line of its own', () => {
    const lines = sensorLinesOf(
      [
        point(4, { grid_y: 0, x_end: 0.9, y_end: 0.5 }),
        point(2, { grid_y: 0, x_end: 0.9, y_end: 0.4, name: 'Attika' }),
        point(3, { grid_y: 0 }), // no band in the plan
      ],
      (row) => `Linie ${row + 1}`,
    );
    expect(lines.map(({ key, label, points }) => [key, label, points.map((p) => p.pos)])).toEqual([
      ['band-2', 'Attika', [2]],
      ['band-4', 'dm 4', [4]],
      ['row-0', 'Linie 1', [3]],
    ]);
  });
});

describe('zonePointsOf', () => {
  const points = [point(1, { grid_y: 0, last_value: 7, x_m: 1, y_m: 2 }), point(2, { threshold: 50 })];
  const heatmap = heatmapOf({ '1': [10, 20, 30] });

  it('takes the shown frame, else the newest value, and the threshold override', () => {
    const zones = zonePointsOf({ points, lines: null, heatmap, frameIndex: 1, threshold: 100 });
    expect(zones.map((zone) => [zone.value, zone.threshold, zone.meters])).toEqual([
      [20, 100, [1, 2]],
      [null, 50, null],
    ]);
    expect(zones[0]).not.toHaveProperty('group');
    expect(zonePointsOf({ points, lines: null, heatmap, frameIndex: null, threshold: 100 })[0].value).toBe(7);
  });

  it('makes the sensors of an mx-va measuring field one segment drawn as the field', () => {
    const field = { id: 'f1', name: 'mx 01, mx 02', points: [[0, 0], [1, 0], [1, 1]] as Array<[number, number]>, sensors: [1, 2] };
    const zones = zonePointsOf({ points, lines: null, fields: [field], heatmap, frameIndex: 1, threshold: 100 });
    expect(zones.map((zone) => [zone.group, zone.groupLabel, zone.shape])).toEqual([
      ['field-f1', 'mx 01, mx 02', field.points],
      ['field-f1', 'mx 01, mx 02', field.points],
    ]);
  });

  it('passes disabled on to the plan overlay', () => {
    const zones = zonePointsOf({
      points: [point(1, { disabled: true }), point(2)], lines: null, heatmap, frameIndex: 1, threshold: 100,
    });
    expect(zones.map((zone) => zone.disabled ?? false)).toEqual([true, false]);
  });

  it('groups the points of a line', () => {
    const lines = sensorLinesOf(points, () => 'Linie');
    const zones = zonePointsOf({ points, lines, heatmap, frameIndex: 0, threshold: null });
    expect(zones.map((zone) => [zone.group, zone.groupLabel])).toEqual([
      ['row-0', 'Linie'],
      [null, '#2'],
    ]);
  });

  it('hands a dm band its end', () => {
    const bandPoints = [point(1, { x_end: 0.8, y_end: 0.5 }), point(2)];
    const lines = sensorLinesOf(bandPoints, () => 'Linie');
    const zones = zonePointsOf({ points: bandPoints, lines, heatmap, frameIndex: 2, threshold: null });
    expect(zones.map((zone) => [zone.group, zone.groupLabel, zone.end, zone.value])).toEqual([
      ['band-1', 'dm 1', [0.8, 0.5], 30],
      [null, '#2', null, null],
    ]);
  });
});

describe('sensorStatsOf / sensorRowsOf', () => {
  const heatmap = heatmapOf({ '1': [10, 40, null], '2': [5, 'x' as never, 8], '10': [1, 1, 1] });
  const stats = sensorStatsOf(heatmap);

  it('collects the newest and the highest value per sensor', () => {
    expect(stats.get('1')).toEqual({ latest: 40, max: 40 });
    expect(stats.get('2')).toEqual({ latest: 8, max: 8 });
  });

  const base = { heatmap, stats, threshold: 100, lines: [] };

  it('lists the heatmap series without placed measure points', () => {
    const rows = sensorRowsOf({ ...base, frameIndex: null, hasMeasurePoints: false, points: [] });
    expect(rows.map((row) => [row.key, row.label, row.value, row.max])).toEqual([
      ['1', '#1', 40, 40],
      ['2', '#2', 8, 8],
      ['10', '#10', 1, 1],
    ]);
  });

  it('lists the placed sensors at the shown frame', () => {
    const points = [point(1, { name: 'Ecke', threshold: 30 }), point(2)];
    const rows = sensorRowsOf({ ...base, frameIndex: 0, hasMeasurePoints: true, points });
    expect(rows.map((row) => [row.label, row.value, row.threshold])).toEqual([
      ['Ecke', 10, 30],
      ['#2', 5, 100],
    ]);
  });

  it('prefers the last value of a point over the series without a frame', () => {
    const rows = sensorRowsOf({
      ...base,
      frameIndex: null,
      hasMeasurePoints: true,
      points: [point(1, { last_value: 3 }), point(2)],
    });
    expect(rows.map((row) => row.value)).toEqual([3, 8]);
  });

  it('gives a line its strongest reading and strictest threshold', () => {
    const points = [point(1, { grid_y: 0, threshold: 60 }), point(2, { grid_y: 0, threshold: 40 })];
    const lines = sensorLinesOf(points, () => 'Linie 1');
    const [row] = sensorRowsOf({ ...base, frameIndex: 2, hasMeasurePoints: true, points, lines });
    expect(row).toEqual({ key: 'row-0', label: 'Linie 1', value: 8, max: 40, threshold: 40, pulldown: null });
  });

  it('marks disabled sensors - a line by its enabled ones, disabled only when all are', () => {
    const rows = sensorRowsOf({
      ...base,
      frameIndex: null,
      hasMeasurePoints: true,
      points: [point(1, { disabled: true }), point(2)],
    });
    expect(rows.map((row) => row.disabled ?? false)).toEqual([true, false]);

    const mixed = [point(1, { grid_y: 0, disabled: true }), point(2, { grid_y: 0, threshold: 40 })];
    const [line] = sensorRowsOf({
      ...base, frameIndex: null, hasMeasurePoints: true, points: mixed, lines: sensorLinesOf(mixed, () => 'L'),
    });
    // Sensor 1 (max 40) is off: the line reads sensor 2 only (max 8).
    expect([line.max, line.threshold, line.disabled]).toEqual([8, 40, undefined]);

    const off = [point(1, { grid_y: 0, disabled: true }), point(2, { grid_y: 0, disabled: true })];
    const [offLine] = sensorRowsOf({
      ...base, frameIndex: null, hasMeasurePoints: true, points: off, lines: sensorLinesOf(off, () => 'L'),
    });
    expect(offLine.disabled).toBe(true);
  });
});

describe('anlageStatusOf', () => {
  const now = Date.parse('2026-11-04T12:00:00Z');

  it('is online with a measurement in the last 24 h', () => {
    expect(anlageStatusOf({ last: '2026-11-03T12:30:00Z' }, false, now)).toEqual({
      state: 'online',
      last: Date.parse('2026-11-03T12:30:00Z'),
      next: null,
      online: null,
      total: null,
    });
  });

  it('is offline when the newest measurement is older', () => {
    expect(anlageStatusOf({ last: '2026-11-03T11:59:00Z' }, false, now).state).toBe('offline');
  });

  it('is offline once three expected measurements are missing', () => {
    // Every 5 min: newest 18 h 24 min ago, next overdue since 18 h 19 min.
    const last = now - (18 * 60 + 24) * 60_000;
    const range = {
      last: new Date(last).toISOString(),
      next: new Date(last + 5 * 60_000).toISOString(),
      offline_after: new Date(last + 15 * 60_000).toISOString(),
    };
    expect(anlageStatusOf(range, false, now).state).toBe('offline');
    // Two missed: still online.
    expect(anlageStatusOf(range, false, last + 14 * 60_000).state).toBe('online');
  });

  it('follows the send interval, not 24 h, when it is known', () => {
    // Every 12 h: 30 h after the newest the third one is not due yet.
    const last = now - 30 * 60 * 60_000;
    const range = {
      last: new Date(last).toISOString(),
      offline_after: new Date(last + 36 * 60 * 60_000).toISOString(),
    };
    expect(anlageStatusOf(range, false, now).state).toBe('online');
  });

  it('is unknown without measurements or when the range failed, loading before', () => {
    expect(anlageStatusOf({ last: null }, false, now)).toEqual({
      state: 'unknown',
      last: null,
      next: null,
      online: null,
      total: null,
    });
    expect(anlageStatusOf(null, true, now).state).toBe('unknown');
    expect(anlageStatusOf(null, false, now).state).toBe('loading');
  });

  describe('with several devices', () => {
    const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
    // Every 10 min: offline 30 min after its newest measurement.
    const reporting = (minutes: number) => ({
      last: ago(minutes),
      next: ago(minutes - 10),
      offline_after: ago(minutes - 30),
    });
    const silent = { last: ago(120), next: ago(110), offline_after: ago(90) };
    const never = { last: null, next: null, offline_after: null };
    const rangeOf = (devices: (typeof silent | typeof never)[]) => ({ last: ago(2), devices });

    it('is online when every device reports, with the count', () => {
      expect(anlageStatusOf(rangeOf([reporting(2), reporting(4)]), false, now)).toMatchObject({
        state: 'online',
        online: 2,
        total: 2,
      });
    });

    it('is mostly online when more than half report', () => {
      const devices = [reporting(2), reporting(3), reporting(4), reporting(5), silent];
      expect(anlageStatusOf(rangeOf(devices), false, now)).toMatchObject({
        state: 'mostly',
        online: 4,
        total: 5,
      });
    });

    it('is partially online when at most half report - a device that never measured counts', () => {
      expect(anlageStatusOf(rangeOf([reporting(2), never]), false, now)).toMatchObject({
        state: 'partial',
        online: 1,
        total: 2,
      });
    });

    it('is offline when none reports', () => {
      expect(anlageStatusOf(rangeOf([silent, never]), false, now)).toMatchObject({
        state: 'offline',
        online: 0,
        total: 2,
      });
    });

    it('expects the next measurement from a reporting device, not an overdue silent one', () => {
      expect(anlageStatusOf(rangeOf([silent, reporting(4)]), false, now).next).toBe(now + 6 * 60_000);
    });
  });
});

describe('alarmSpansOf', () => {
  it('runs active alarms until now and skips ones without a start', () => {
    const since = '2026-10-01T00:00:00Z';
    const resolved = '2026-10-02T00:00:00Z';
    const spans = alarmSpansOf(
      [
        cluster({ id: 'a', since }),
        cluster({ id: 'b', since, resolved_at: resolved }),
        cluster({ id: 'c' }),
      ],
      5_000_000_000_000,
      (entry, _from, to) => `${entry.id}:${to == null ? 'active' : 'resolved'}`,
    );
    // With their state - the lane's colour - and whether still running.
    expect(spans).toEqual([
      { key: 'a', from: Date.parse(since), to: 5_000_000_000_000, label: 'a:active', state: 'neu', active: true },
      { key: 'b', from: Date.parse(since), to: Date.parse(resolved), label: 'b:resolved', state: 'neu', active: false },
    ]);
  });
});

describe('worstSeverityOf / severityColor', () => {
  it('picks the worst severity and its colour', () => {
    expect(worstSeverityOf([])).toBeNull();
    expect(
      worstSeverityOf([
        cluster({ severity: 'beobachten' }),
        cluster({ severity: 'kritisch' }),
        cluster({ severity: 'alarm' }),
      ]),
    ).toBe('kritisch');
    expect(severityColor(null)).toBe('#3F7A1C');
    expect(severityColor('kritisch')).toBe('#C44D26');
  });
});

describe('next measurement', () => {
  const now = Date.parse('2026-11-04T12:00:00Z');

  it('passes the expected next measurement through', () => {
    expect(anlageStatusOf({ last: '2026-11-04T11:50:00Z', next: '2026-11-04T12:20:00Z' }, false, now).next).toBe(
      Date.parse('2026-11-04T12:20:00Z'),
    );
  });

});

describe('splitResolved', () => {
  it('keeps resolved clusters out of the default view, both lists in their order', () => {
    const clusters = [
      { id: 'a', state: 'neu' },
      { id: 'b', state: 'geloest' },
      { id: 'c', state: 'quittiert' },
      { id: 'd', state: 'geloest' },
    ] as Pick<VerdachtsstelleCluster, 'id' | 'state'>[];
    const { open, resolved } = splitResolved(clusters);
    expect(open.map((cluster) => cluster.id)).toEqual(['a', 'c']);
    expect(resolved.map((cluster) => cluster.id)).toEqual(['b', 'd']);
  });

  it('gives two empty lists without clusters', () => {
    expect(splitResolved([])).toEqual({ open: [], resolved: [] });
  });

  it('keeps the resolved ones in the default view with keepResolved (mx systems)', () => {
    const clusters = [
      { id: 'a', state: 'geloest' },
      { id: 'b', state: 'neu' },
    ] as Pick<VerdachtsstelleCluster, 'id' | 'state'>[];
    const { open, resolved } = splitResolved(clusters, true);
    expect(open.map((cluster) => cluster.id)).toEqual(['a', 'b']);
    expect(resolved).toEqual([]);
  });
});

describe('sensorNameOf', () => {
  const line = (row: number) => `Linie ${row + 1}`;

  it('takes the own name of the sensor first', () => {
    expect(sensorNameOf(point(7, { name: 'Hauptdach', grid_y: 2 }), line)).toBe('Hauptdach');
  });

  it('on a plan of lines: the dm band, else the line with the sensor', () => {
    expect(sensorNameOf(point(7, { x_end: 0.9, y_end: 0.5 }), line)).toBe('dm 7');
    expect(sensorNameOf(point(79, { grid_y: 5 }), line)).toBe('Linie 6 · #79');
  });

  it('has none without a name off a plan of lines, or without the point', () => {
    expect(sensorNameOf(point(79, { grid_y: 5 }), null)).toBeNull();
    expect(sensorNameOf(undefined, line)).toBeNull();
  });
});

describe('firstDetectedOf', () => {
  const alarm = (id: number, at: string | null) => ({ id, triggered_at: at, value: 150, state: 'neu' as const });

  it('is the oldest alarm of the history', () => {
    const detected = firstDetectedOf(
      cluster({
        since: '2026-11-20T10:00:00Z',
        alarms: [alarm(3, '2026-11-20T10:00:00Z'), alarm(1, '2026-11-02T08:00:00Z'), alarm(2, null)],
      }),
    );
    expect(detected).toBe('2026-11-02T08:00:00Z');
  });

  it('falls back to the start of the latest episode without a dated alarm', () => {
    expect(firstDetectedOf(cluster({ since: '2026-11-20T10:00:00Z', alarms: [alarm(2, null)] }))).toBe(
      '2026-11-20T10:00:00Z',
    );
    expect(firstDetectedOf(cluster())).toBeNull();
  });
});
