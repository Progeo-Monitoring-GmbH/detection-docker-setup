import { formatDate } from './dateFormat';

/* Number and time formats of the Admin Panel (AdminPanel.tsx, AdminLogsSection.tsx). */

export const bytesToReadable = (value?: number) => {
  if (!Number.isFinite(value as number) || (value as number) < 0) {
    return '-';
  }
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let val = Number(value);
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val.toFixed(val >= 10 ? 1 : 2)} ${units[idx]}`;
};

export const formatTime = (value?: string | Date | null) =>
  formatDate(value, 'dateTimeSeconds');
