import { describe, expect, it } from 'vitest';
import { bytesToReadable } from './adminFormat';
import { formatBytes } from './numberFormat';
import { formatBytes as formatInsightBytes } from './staff/chartTheme';

const KB = 1024;
const MB = 1024 * KB;
const GB = 1024 * MB;

describe('formatBytes', () => {
  it('uses the largest unit below 1024', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(5 * MB)).toBe('5.0 MB');
    expect(formatBytes(12 * GB)).toBe('12 GB');
    expect(formatBytes(3000 * 1024 * GB)).toBe('3000 TB');
  });

  it('shows a dash without a usable size', () => {
    expect(formatBytes(null)).toBe('–');
    expect(formatBytes(undefined)).toBe('–');
    expect(formatBytes(Number.NaN)).toBe('–');
    expect(formatBytes(-1)).toBe('–');
  });

  it('takes the decimals and the placeholder of its caller', () => {
    const oneDecimal = (_value: number, unit: number) => (unit === 0 ? 0 : 1);
    // 5 MiB was shown as "5.0 GB" by the legacy import's own formatter.
    expect(formatBytes(5 * MB, oneDecimal, '-')).toBe('5.0 MB');
    expect(formatBytes(2.5 * GB, oneDecimal, '-')).toBe('2.5 GB');
    expect(formatBytes(700, oneDecimal, '-')).toBe('700 B');
    expect(formatBytes(null, oneDecimal, '-')).toBe('-');
  });

  it('keeps the formats of the admin panel and the staff insight pages', () => {
    expect(bytesToReadable(1536)).toBe('1.50 KB');
    expect(bytesToReadable(12 * MB)).toBe('12.0 MB');
    expect(bytesToReadable(undefined)).toBe('-');
    expect(formatInsightBytes(1536)).toBe('1.5 KB');
    expect(formatInsightBytes(12 * MB)).toBe('12 MB');
    expect(formatInsightBytes(null)).toBe('–');
  });
});
