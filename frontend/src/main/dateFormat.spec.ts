import i18next from 'i18next';
import { afterEach, describe, expect, it } from 'vitest';
import de from '../locales/de';
import {
  dateLocale,
  formatDate,
  formatDuration,
  formatRelativeTime,
  formatTimeUntil,
  toLocalIso,
} from './dateFormat';

const ms = new Date(2026, 7, 19, 11, 8, 9).getTime();

describe('formatDate', () => {
  afterEach(() => {
    i18next.language = undefined as unknown as string;
  });

  it('returns a dash placeholder for null, undefined and empty strings', () => {
    expect(formatDate(null)).toBe('–');
    expect(formatDate(undefined)).toBe('–');
    expect(formatDate('')).toBe('–');
  });

  it('returns a dash placeholder (not "Invalid Date") for unparseable values', () => {
    expect(formatDate('not a date')).toBe('–');
    expect(formatDate('2026-13-45T99:99:99')).toBe('–');
    expect(formatDate(Number.NaN)).toBe('–');
  });

  it('falls back to our pretty format without a (known) language', () => {
    expect(formatDate(ms)).toBe('19.08.2026, 11:08');
    expect(formatDate(ms, 'dateTimeSeconds')).toBe('19.08.2026, 11:08:09');
    expect(formatDate(ms, 'date')).toBe('19.08.2026');
    expect(formatDate(ms, 'time')).toBe('11:08');
    expect(formatDate(ms, 'dayMonthTime')).toBe('19.08., 11:08');
  });

  it('reads Dates, epoch ms, ISO strings and our pretty strings alike', () => {
    expect(formatDate(new Date(ms))).toBe('19.08.2026, 11:08');
    expect(formatDate('2026-08-19T11:08:09')).toBe('19.08.2026, 11:08');
    expect(formatDate('19.08.2026, 11:08')).toBe('19.08.2026, 11:08');
  });

  it("formats in the user's language", () => {
    i18next.language = 'en-US';
    expect(formatDate(ms)).toBe(new Date(ms).toLocaleString('en-US', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }));
    expect(formatDate(ms, 'date')).toBe('08/19/2026');
  });
});

describe('formatRelativeTime', () => {
  const now = new Date(2026, 7, 19, 11, 8, 9).getTime();
  const day = 24 * 3_600_000;

  it('shows the largest unit and the next smaller one, in short units', () => {
    expect(formatRelativeTime(now - (11 * 30 + 3) * day, now)).toBe('11mo, 3d ago');
    expect(formatRelativeTime(now - (2 * 360 + 30) * day, now)).toBe('2y, 1mo ago');
    expect(formatRelativeTime(now - (24 + 5) * 3_600_000, now)).toBe('1d, 5h ago');
    expect(formatRelativeTime(now - (7 * 60 + 36) * 1_000, now)).toBe('7min, 36sec ago');
    expect(formatRelativeTime(now - 30_000, now)).toBe('30sec ago');
  });

  it('leaves out a smaller unit of 0', () => {
    expect(formatRelativeTime(now - 2 * 360 * day, now)).toBe('2y ago');
    expect(formatRelativeTime(now - 3 * 3_600_000, now)).toBe('3h ago');
  });

  it('writes the German short form', async () => {
    const i18n = i18next.createInstance();
    await i18n.init({ lng: 'de', resources: { de: { translation: de } } });
    const previous = { t: i18next.t, isInitialized: i18next.isInitialized };
    Object.assign(i18next, { t: i18n.t.bind(i18n), isInitialized: true });
    try {
      expect(formatRelativeTime(now - (7 * 60 + 36) * 1_000, now)).toBe('vor 7min, 36sec');
      expect(formatRelativeTime(now - (24 + 5) * 3_600_000, now)).toBe('vor 1T, 5h');
    } finally {
      Object.assign(i18next, previous);
    }
  });

  it('handles just now, future values and missing dates', () => {
    expect(formatRelativeTime(now - 2_000, now)).toBe('just now');
    expect(formatRelativeTime(now + 60_000, now)).toBe('just now');
    expect(formatRelativeTime(null, now)).toBe('–');
  });
});

describe('formatTimeUntil', () => {
  const now = new Date(2026, 7, 19, 11, 8, 9).getTime();

  it('writes out the two largest units, rounded up', () => {
    expect(formatTimeUntil(now + (3 * 24 + 2) * 3_600_000, now)).toBe('in 3 days and 2 hours');
    expect(formatTimeUntil(now + 100 * 60_000, now)).toBe('in 1 hour and 40 minutes');
    expect(formatTimeUntil(now + 4 * 60_000 + 500, now)).toBe('in 4 minutes and 1 second');
    expect(formatTimeUntil(now + 2 * 3_600_000, now)).toBe('in 2 hours');
  });

  it('is "any moment" once close or past, a dash without a date', () => {
    expect(formatTimeUntil(now + 5_000, now)).toBe('any moment');
    expect(formatTimeUntil(now - 60_000, now)).toBe('any moment');
    expect(formatTimeUntil(undefined, now)).toBe('–');
  });
});

describe('formatDuration', () => {
  it('writes out the two largest units, a zero smaller one left out', () => {
    expect(formatDuration(45 * 60_000)).toBe('45 minutes');
    expect(formatDuration((4 * 60 + 20) * 60_000)).toBe('4 hours and 20 minutes');
    expect(formatDuration((3 * 24 + 2) * 3_600_000)).toBe('3 days and 2 hours');
    expect(formatDuration(95_000)).toBe('1 minute and 35 seconds');
    expect(formatDuration(1_000)).toBe('1 second');
    expect(formatDuration(0)).toBe('0 seconds');
  });

  it('is a dash for no, a negative or an endless length', () => {
    expect(formatDuration(null)).toBe('–');
    expect(formatDuration(undefined)).toBe('–');
    expect(formatDuration(-1)).toBe('–');
    expect(formatDuration(Number.NaN)).toBe('–');
    expect(formatDuration(Number.POSITIVE_INFINITY)).toBe('–');
  });
});

describe('dateLocale', () => {
  it('is the language when Intl knows it, else null', () => {
    expect(dateLocale('de')).toBe('de');
    expect(dateLocale('en-GB')).toBe('en-GB');
    expect(dateLocale('cimode')).toBeNull();
    expect(dateLocale('')).toBeNull();
    expect(dateLocale('not a language!')).toBeNull();
  });
});

describe('toLocalIso', () => {
  it('zero-pads every component and uses a 1-based month', () => {
    const ms = new Date(2026, 0, 5, 3, 4, 7).getTime();
    expect(toLocalIso(ms)).toBe('2026-01-05T03:04:07');
  });

  it('keeps two-digit components untouched', () => {
    const ms = new Date(2025, 11, 31, 23, 59, 58).getTime();
    expect(toLocalIso(ms)).toBe('2025-12-31T23:59:58');
  });

  it('drops milliseconds and has no timezone suffix', () => {
    const ms = new Date(2026, 5, 15, 12, 30, 45, 999).getTime();
    const result = toLocalIso(ms);
    expect(result).toBe('2026-06-15T12:30:45');
    expect(result).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/);
  });

  it('formats midnight as 00:00:00', () => {
    const ms = new Date(2026, 9, 1, 0, 0, 0).getTime();
    expect(toLocalIso(ms)).toBe('2026-10-01T00:00:00');
  });

  it('round-trips through the Date constructor as local time', () => {
    const ms = new Date(2026, 2, 9, 8, 7, 6).getTime();
    expect(new Date(toLocalIso(ms)).getTime()).toBe(ms);
  });
});
