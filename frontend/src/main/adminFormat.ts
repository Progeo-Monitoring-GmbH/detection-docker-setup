import { formatDate } from './dateFormat';
import { formatBytes } from './numberFormat';

/* Number and time formats of the Admin Panel (AdminPanel.tsx, AdminLogsSection.tsx). */

/** A size with one decimal from 10 on, else two ("12.5 MB", "1.25 GB"; "-" without one). */
export const bytesToReadable = (value?: number) =>
  formatBytes(value, (scaled) => (scaled >= 10 ? 1 : 2), '-');

export const formatTime = (value?: string | Date | null) =>
  formatDate(value, 'dateTimeSeconds');
