import { heatRgb } from '../styles/chartTheme';

export type AlarmMaxValueEntry = {
  ts?: string | null;
  value?: number | null;
  sensor_id?: number | null;
};

export type AlarmSensorMaxValue = {
  sensor_id?: number | null;
  max_value?: number | null;
};

/**
 * A rain event of a location (ProgeoRainEvent, /v1/alarm/ `rain_events`):
 * [start, end) as ISO datetimes, amount in mm.
 */
export type RainEvent = {
  id?: number;
  location?: number | null;
  start?: string | null;
  end?: string | null;
  duration_hours?: number | null;
  amount?: number | null;
};

/** Format a duration in seconds as "1d 2h 3m 4s" (skips empty units). */
export const formatDuration = (seconds: number): string => {
  if (!Number.isFinite(seconds) || seconds < 0) {
    return '-';
  }
  const total = Math.floor(seconds);
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;

  const parts: string[] = [];
  if (days > 0) {parts.push(`${days}d`);}
  if (hours > 0) {parts.push(`${hours}h`);}
  if (minutes > 0) {parts.push(`${minutes}m`);}
  if (parts.length === 0 || secs > 0) {parts.push(`${secs}s`);}
  return parts.join(' ');
};

/** A finite number, or null for null/undefined/''/NaN (Number(null) is 0). */
const finiteOrNull = (value: unknown): number | null => {
  if (value == null || value === '') {
    return null;
  }
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};

export const parseTimestamp = (raw?: string | null): number | null => {
  if (!raw) {
    return null;
  }
  // The project-wide pretty format "%d.%m.%Y, %H:%M" (e.g. "19.08.2026,
  // 11:08") from stale/cached payloads. Checked before Date.parse, which
  // would read "01.02.2026" US-style as 2 January.
  const prettyMatch =
    /^(\d{2})\.(\d{2})\.(\d{4}),\s*(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(
      raw.trim(),
    );
  if (prettyMatch) {
    const [, day, month, year, hour, minute, second] = prettyMatch;
    const date = new Date(
      Number(year),
      Number(month) - 1,
      Number(day),
      Number(hour),
      Number(minute),
      second ? Number(second) : 0,
    );
    // Reject impossible dates (e.g. 31.02.) instead of rolling them over.
    const valid =
      date.getFullYear() === Number(year) &&
      date.getMonth() === Number(month) - 1 &&
      date.getDate() === Number(day);
    return valid ? date.getTime() : null;
  }
  // ISO-8601 (preferred, emitted by ProgeoAlarmSerializer).
  const ms = Date.parse(raw);
  return Number.isNaN(ms) ? null : ms;
};

/**
 * Rain events as (start/end in ms, amount) spans, in input order - events
 * without a valid start or with an end not after the start are skipped.
 */
export const rainSpans = (
  events: RainEvent[] | null | undefined,
): Array<{ start: number; end: number; amount: number | null }> => {
  const spans: Array<{ start: number; end: number; amount: number | null }> =
    [];
  for (const event of Array.isArray(events) ? events : []) {
    const start = parseTimestamp(event.start);
    const end = parseTimestamp(event.end);
    if (start == null || end == null || end <= start) {
      continue;
    }
    spans.push({ start, end, amount: finiteOrNull(event.amount) });
  }
  return spans;
};

/**
 * Every sensor that was above the alarm threshold, as (sensor_id, max_value)
 * pairs. Falls back to the single strongest sensor when the pair list is
 * missing (e.g. legacy alarms).
 */
export const alarmSensors = (alarm: {
  sensor_id?: number | null;
  max_value?: number | null;
  sensor_max_values?: AlarmSensorMaxValue[];
}): AlarmSensorMaxValue[] => {
  const pairs = Array.isArray(alarm.sensor_max_values)
    ? alarm.sensor_max_values
    : [];
  if (pairs.length > 0) {
    return pairs;
  }
  if (alarm.sensor_id != null || alarm.max_value != null) {
    return [
      {
        sensor_id: alarm.sensor_id ?? null,
        max_value: alarm.max_value ?? null,
      },
    ];
  }
  return [];
};

/**
 * Highest value ever recorded for this alarm (from the per-measurement
 * development history, then the over-threshold sensor pairs, falling back to
 * the single `max_value` snapshot).
 */
export const alarmPeakValue = (alarm: {
  max_value?: number | null;
  max_values?: AlarmMaxValueEntry[];
  sensor_max_values?: AlarmSensorMaxValue[];
}): number | null => {
  const history = Array.isArray(alarm.max_values) ? alarm.max_values : [];
  const peak = history.reduce<number | null>((best, entry) => {
    const value = finiteOrNull(entry?.value);
    if (value == null) {
      return best;
    }
    return best == null || value > best ? value : best;
  }, null);
  const sensorPeak = alarmSensors(alarm).reduce<number | null>((best, pair) => {
    const value = finiteOrNull(pair?.max_value);
    if (value == null) {
      return best;
    }
    return best == null || value > best ? value : best;
  }, null);
  return peak ?? sensorPeak ?? finiteOrNull(alarm.max_value);
};

/** [r, g, b] -> hex color. */
const toHex = (rgb: [number, number, number]): string =>
  `#${rgb.map((c) => Math.round(c).toString(16).padStart(2, '0')).join('')}`;

/**
 * Interpolate along the same colorscale the 2D heatmap uses
 * (light -> dark brand orange, chartTheme HEAT_STOPS) based on how far the peak value is
 * above the alarm threshold. `heat` 0 = at threshold, 1 = HEAT_FULL_MULTIPLIER
 * times the threshold (matching SensorHeatmap2D's saturation point).
 */
export const alarmHeatColor = (alarm: {
  threshold?: number | null;
  max_value?: number | null;
  max_values?: AlarmMaxValueEntry[];
}): string => {
  const rawThreshold = Number(alarm.threshold);
  const threshold =
    Number.isFinite(rawThreshold) && rawThreshold > 0 ? rawThreshold : 100;
  const peak = alarmPeakValue(alarm);
  const heat =
    peak == null ? 0 : Math.min(1, Math.max(0, peak / (threshold * 3)));

  // The heat scale of the heatmap (opaque - a marker never fades).
  return toHex(heatRgb(heat));
};
