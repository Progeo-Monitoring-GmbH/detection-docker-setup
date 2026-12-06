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
import { formatBytes as formatBytesIn } from '../numberFormat';

/** A size as "512 B" / "1.5 MB" / "12 GB" ("–" without one). */
export const formatBytes = (bytes: number | null | undefined) => formatBytesIn(bytes);

/** The middle value (0 without values). */
export const median = (values: number[]) => {
  if (!values.length) {
    return 0;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
