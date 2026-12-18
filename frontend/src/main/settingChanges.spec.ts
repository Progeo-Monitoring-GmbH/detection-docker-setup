import { describe, expect, it } from 'vitest';
import type { TFunction } from 'i18next';
import { changeLines, type SettingChange } from './settingChanges';

const t = ((key: string, options?: Record<string, unknown>) =>
  options ? `${key} ${JSON.stringify(options)}` : key) as unknown as TFunction;

const change = (overrides: Partial<SettingChange>): SettingChange => ({
  id: 1,
  field: 'alarm_threshold',
  ts: 1_700_000_000,
  old_value: 100,
  new_value: 180,
  device_id: null,
  device_name: null,
  ...overrides,
});

describe('changeLines', () => {
  it('turns the changes into lines at their time (ms) with the change as label', () => {
    const [threshold, resistance] = changeLines(
      [
        change({}),
        change({ id: 2, field: 'pull_resistance', old_value: 136, new_value: 72, device_id: 5, device_name: 'Nord' }),
      ],
      t,
    );

    expect(threshold.key).toBe('1');
    expect(threshold.time).toBe(1_700_000_000_000);
    expect(threshold.label).toContain('setting_change_threshold {"from":"100","to":"180"}');
    // The pull resistance codes are shown as their resistance.
    expect(resistance.label).toContain(
      'setting_change_resistance {"device":"Nord","from":"einstell_resistance_100k","to":"einstell_resistance_10k"}',
    );
  });

  it('keeps only the changes within the span', () => {
    const lines = changeLines(
      [change({ id: 1, ts: 100 }), change({ id: 2, ts: 200 }), change({ id: 3, ts: 300 })],
      t,
      { from: 150_000, to: 250_000 },
    );

    expect(lines.map((line) => line.key)).toEqual(['2']);
  });
});
