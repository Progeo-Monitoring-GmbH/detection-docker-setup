import { describe, expect, it } from 'vitest';
import {
  CHUNK_DAYS,
  DAY_MS,
  findOverlaps,
  measureDurationMs,
  mergeAnswer,
  missingChunks,
  type TimelineAnswer,
  type TimelineMeasurement,
} from './measureTimelineModel';

const at = (device: number, end: number, sensors: number): TimelineMeasurement => ({
  device,
  start: end - measureDurationMs(sensors),
  end,
  sensors,
});

describe('measureDurationMs', () => {
  it('takes 3 s per MUX board of 16 sensors', () => {
    expect(measureDurationMs(16)).toBe(3000);
    expect(measureDurationMs(64)).toBe(12_000);
    expect(measureDurationMs(8)).toBe(1500);
    expect(measureDurationMs(0)).toBe(0);
  });
});

describe('findOverlaps', () => {
  it('finds measurements of two devices running at the same time', () => {
    // Device 1: 10 s - 22 s (64 sensors), device 2: 20 s - 23 s (16 sensors).
    const first = at(1, 22_000, 64);
    const second = at(2, 23_000, 16);
    const apart = at(2, 100_000, 16);

    const { spans, measurements } = findOverlaps({ 1: [first], 2: [second, apart] });

    expect(spans).toEqual([{ start: 20_000, end: 22_000, devices: [1, 2] }]);
    expect(measurements).toEqual(new Set([first, second]));
  });

  it('ignores touching measurements and those of one device', () => {
    const { spans, measurements } = findOverlaps({
      // Device 1 overlaps itself (7 s - 10 s, 6 s - 9 s); device 2 starts exactly as it ends.
      1: [at(1, 9_000, 16), at(1, 10_000, 16)],
      2: [at(2, 13_000, 16)],
    });

    expect(spans).toEqual([]);
    expect(measurements.size).toBe(0);
  });

  it('merges overlapping spans of three devices into one', () => {
    const { spans } = findOverlaps({
      1: [at(1, 30_000, 160)], // 0 s - 30 s
      2: [at(2, 12_000, 16)], // 9 s - 12 s
      3: [at(3, 13_000, 16)], // 10 s - 13 s
    });

    expect(spans).toEqual([{ start: 9_000, end: 13_000, devices: [1, 2, 3] }]);
  });
});

describe('mergeAnswer', () => {
  const answer = (from: number, to: number, series: TimelineAnswer['series']): TimelineAnswer => ({
    from,
    to,
    devices: [
      { id: 1, label: 'smartex dm · 4700-01' },
      { id: 2, label: 'smartex dm · 4700-02' },
    ],
    series,
  });

  it('adds an older chunk before the loaded measurements', () => {
    const newest = mergeAnswer(null, answer(100, 200, { 1: [[150, 16]], 2: [] }));
    const merged = mergeAnswer(newest, answer(0, 100, { 1: [[50, 32]], 2: [[60, 16]] }));

    expect([merged.from, merged.to]).toEqual([0, 200]);
    expect(merged.measurements[1].map((measurement) => [measurement.end, measurement.sensors])).toEqual([
      [50, 32],
      [150, 16],
    ]);
    expect(merged.measurements[2]).toEqual([{ device: 2, start: 60 - 3000, end: 60, sensors: 16 }]);
  });
});

describe('missingChunks', () => {
  it('loads backwards in steps of CHUNK_DAYS', () => {
    const now = 1_000 * DAY_MS;
    const loadedFrom = now - 7 * DAY_MS;

    const chunks = missingChunks(loadedFrom, now - 90 * DAY_MS);

    expect(chunks).toEqual([
      [loadedFrom - CHUNK_DAYS * DAY_MS, loadedFrom],
      [loadedFrom - 2 * CHUNK_DAYS * DAY_MS, loadedFrom - CHUNK_DAYS * DAY_MS],
      [now - 90 * DAY_MS, loadedFrom - 2 * CHUNK_DAYS * DAY_MS],
    ]);
    expect(missingChunks(loadedFrom, loadedFrom)).toEqual([]);
  });
});
