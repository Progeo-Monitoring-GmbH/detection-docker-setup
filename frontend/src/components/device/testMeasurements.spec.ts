import { describe, expect, it } from 'vitest';
import { mergeTestState, muxCountOf, muxStates, qualityBg, type TestMeasurement, type TestState } from './testMeasurements';

const row = (id: number, mux: number | null, extra: Partial<TestMeasurement> = {}): TestMeasurement => ({
  id,
  time: `2026-11-0${id % 9}T10:00:00`,
  count: 32,
  max: 100,
  pairs: [],
  png: '',
  check: { status: 'ok', rising: 16, start: 1, end: 16, mux, noise: 0, noise_sensors: 0, quality: 100, outliers: [], reasons: [] },
  ...extra,
});

const state = (measurements: TestMeasurement[], extra: Partial<TestState> = {}): TestState => ({
  measurements,
  expected_rising: 16,
  mux_count: 1,
  pending_commands: [],
  last_command_poll: null,
  ...extra,
});

describe('testMeasurements', () => {
  it('takes the first answer as is and merges later ones newest first, without duplicates', () => {
    const first = state([row(2, 1), row(1, 1)]);
    expect(mergeTestState(null, first)).toBe(first);
    const merged = mergeTestState(first, state([row(3, 2), row(2, 1)], { pending_commands: ['measure'] }));
    expect(merged.measurements.map((entry) => entry.id)).toEqual([3, 2, 1]);
    expect(merged.pending_commands).toEqual(['measure']);
  });

  it('keeps at most 50 measurements', () => {
    const many = Array.from({ length: 60 }, (_, index) => row(index + 1, 1));
    expect(mergeTestState(state([]), state(many)).measurements).toHaveLength(50);
  });

  it('counts the MUXes from the controller, its sensors or the measurements - the most wins', () => {
    expect(muxCountOf(null, [])).toBe(1);
    expect(muxCountOf(state([], { mux_count: 2 }), [])).toBe(2);
    expect(muxCountOf(state([], { sensor_count: 64 }), [])).toBe(4);
    expect(muxCountOf(state([]), [row(1, 1, { count: 444 })])).toBe(28);
  });

  it('colours the quality', () => {
    expect([100, 95, 80, 60, 59].map(qualityBg)).toEqual(['success', 'success', 'info', 'warning', 'danger']);
  });

  it('takes per MUX the newest check by id and the faults of the newest measurement', () => {
    const older = row(1, 1);
    const newer = row(5, 1, { check: { ...row(5, 1).check, status: 'fail' } });
    const { newest, faults } = muxStates([newer, row(3, 2, { mux_faults: [{ mux: 4, missing_channels: 2 }] }), older]);
    expect(newest.get(1)?.status).toBe('fail');
    expect(newest.has(2)).toBe(true);
    expect(faults.size).toBe(0);
    expect(muxStates([row(3, null, { mux_faults: [{ mux: 4, missing_channels: 2 }] })]).faults.get(4)).toBe(2);
  });
});
