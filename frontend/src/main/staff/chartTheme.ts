/**
 * Helpers of the staff insight pages (database usage, user activity). The
 * chart theme itself is the portal's one (styles/chartTheme.ts).
 */
export {
  ACCENT,
  baseLayout,
  CATEGORICAL,
  OTHER,
  plotConfig,
  SEQUENTIAL,
  SERIES,
  STATUS_COLORS,
} from '../../styles/chartTheme';

export const formatBytes = (bytes: number | null | undefined) => {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) {
    return '–';
  }
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value.toFixed(value >= 10 || index === 0 ? 0 : 1)} ${units[index]}`;
};

/** The middle value (0 without values). */
export const median = (values: number[]) => {
  if (!values.length) {
    return 0;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
