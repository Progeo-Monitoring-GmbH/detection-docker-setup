import type { TFunction } from 'i18next';
import { RESISTANCE_OPTIONS } from '../components/device/deviceParams';
import { formatDate } from './dateFormat';

/** A change of the location's alarm threshold or a device's pull resistance
 * (ProgeoSettingChange, GET /v1/location/<pk>/setting-changes/) - from then
 * on the plots read differently, so they draw a vertical line at `ts`. */
export type SettingChange = {
  id: number;
  field: 'alarm_threshold' | 'pull_resistance';
  /** Epoch seconds. */
  ts: number;
  old_value: number | null;
  new_value: number | null;
  device_id: number | null;
  device_name: string | null;
};

/** A vertical line of a time plot: at `time` (epoch ms), `label` on hover. */
export type ChangeLine = { key: string; time: number; label: string };

const resistanceLabel = (value: number | null, t: TFunction) => {
  if (value == null) {
    return '–';
  }
  const option = RESISTANCE_OPTIONS.find((entry) => entry.value === value);
  return option ? t(option.labelKey) : String(value);
};

const thresholdLabel = (value: number | null) =>
  value == null ? '–' : String(value);

/** "18.12.2026, 10:15 · Schwellwert: 100 → 180" - the text of a change's line. */
export const settingChangeLabel = (change: SettingChange, t: TFunction) => {
  const when = formatDate(change.ts * 1000, 'dateTime');
  const what =
    change.field === 'alarm_threshold'
      ? t('setting_change_threshold', {
          from: thresholdLabel(change.old_value),
          to: thresholdLabel(change.new_value),
        })
      : t('setting_change_resistance', {
          device: change.device_name ?? `#${change.device_id ?? '?'}`,
          from: resistanceLabel(change.old_value, t),
          to: resistanceLabel(change.new_value, t),
        });
  return `${when} · ${what}`;
};

/** The changes as lines - only those within [from, to] (epoch ms) when
 * given: a line outside the plotted span would stretch the time axis. */
export const changeLines = (
  changes: readonly SettingChange[],
  t: TFunction,
  span?: { from: number; to: number } | null,
): ChangeLine[] =>
  changes
    .map((change) => ({
      key: String(change.id),
      time: change.ts * 1000,
      label: settingChangeLabel(change, t),
    }))
    .filter(
      (line) => !span || (line.time >= span.from && line.time <= span.to),
    );
