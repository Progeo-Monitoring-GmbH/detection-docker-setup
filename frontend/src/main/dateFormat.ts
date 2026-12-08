import i18next from 'i18next';
import { parseTimestamp } from './alarmUtils';

/**
 * The one way dates are shown in the frontend: formatDate(value, format) in
 * the user's language (i18next), one of the named formats below so the same
 * kind of date looks the same everywhere. Our pretty format ("19.08.2026,
 * 11:08", de-DE) is only the fallback - for a language Intl doesn't know.
 */

const DAY_MONTH = { day: '2-digit', month: '2-digit' } as const;
const DATE = { ...DAY_MONTH, year: 'numeric' } as const;
const TIME = { hour: '2-digit', minute: '2-digit' } as const;

const DATE_FORMATS = {
  dateTime: { ...DATE, ...TIME },
  dateTimeSeconds: { ...DATE, ...TIME, second: '2-digit' },
  date: DATE,
  time: TIME,
  timeSeconds: { ...TIME, second: '2-digit' },
  /** Without the year - timelines, cursors. */
  dayMonthTime: { ...DAY_MONTH, ...TIME },
  dayMonth: DAY_MONTH,
  weekdayDate: { weekday: 'short', ...DATE },
  weekdayDayMonth: { weekday: 'short', ...DAY_MONTH },
} satisfies Record<string, Intl.DateTimeFormatOptions>;

type DateFormat = keyof typeof DATE_FORMATS;

/** The pretty format's locale - the fallback. */
export const PRETTY_LOCALE = 'de-DE';

/** Placeholder for a missing or unparseable date (never "Invalid Date"). */
const NO_DATE = '–';

/** The user's language for dates, null when Intl doesn't know it. */
export const dateLocale = (
  language: string | undefined = i18next.resolvedLanguage ?? i18next.language,
): string | null => {
  if (!language || language === 'cimode') {
    return null;
  }
  try {
    return Intl.DateTimeFormat.supportedLocalesOf(language).length ? language : null;
  } catch {
    return null;
  }
};

/** Epoch ms of a Date, epoch ms or date string (ISO or our pretty format). */
const toMs = (value: Date | number | string | null | undefined): number | null => {
  if (value == null || value === '') {
    return null;
  }
  const ms = value instanceof Date ? value.getTime() : typeof value === 'number' ? value : parseTimestamp(value);
  return ms != null && !Number.isNaN(new Date(ms).getTime()) ? ms : null;
};

/** `value` (Date, epoch ms or date string) as `format` in the user's language - NO_DATE when it isn't a date. */
export const formatDate = (
  value: Date | number | string | null | undefined,
  format: DateFormat = 'dateTime',
): string => {
  const ms = toMs(value);
  if (ms == null) {
    return NO_DATE;
  }
  const date = new Date(ms);
  const options = DATE_FORMATS[format];
  const locale = dateLocale();
  if (locale) {
    try {
      return date.toLocaleString(locale, options);
    } catch {
      // the pretty format
    }
  }
  return date.toLocaleString(PRETTY_LOCALE, options);
};

/*
 * Time spans - THE three ways to show one, all with the same rule: the
 * largest unit and the next smaller one, a smaller unit of 0 left out. Use
 * them everywhere, no own variants:
 *   formatRelativeTime  how long ago   "vor 7min, 36sec" (short units)
 *   formatTimeUntil     how long until "in 3 Tagen und 2 Stunden"
 *   formatDuration      how long       "3 Tage und 2 Stunden"
 * Three kinds of unit texts: after "in" German needs the dative ("Tagen",
 * relative_<unit>), a plain duration the nominative ("Tage",
 * duration_<unit>), "vor" the short form ("3T", short_<unit>). A month is 30
 * days, a year 12 months.
 */

type TimeUnit = 'years' | 'months' | 'days' | 'hours' | 'minutes' | 'seconds';
type TimePart = [unit: TimeUnit, count: number];

/** `seconds` in its largest unit and the next smaller one - the smaller left out when 0. */
const timeParts = (seconds: number): TimePart[] => {
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  const months = Math.floor(days / 30);
  const parts: TimePart[] =
    minutes < 1
      ? [['seconds', seconds]]
      : hours < 1
        ? [['minutes', minutes], ['seconds', seconds % 60]]
        : days < 1
          ? [['hours', hours], ['minutes', minutes % 60]]
          : months < 1
            ? [['days', days], ['hours', hours % 24]]
            : months < 12
              ? [['months', months], ['days', days % 30]]
              : [['years', Math.floor(months / 12)], ['months', months % 12]];
  return parts.filter(([, count], index) => index === 0 || count > 0);
};

/** The English short units - the fallback before i18next is up. */
const SHORT_UNITS: Record<TimeUnit, string> = {
  years: 'y',
  months: 'mo',
  days: 'd',
  hours: 'h',
  minutes: 'min',
  seconds: 'sec',
};

/** The parts as texts, e.g. ["3 Tagen", "2 Stunden"] / ["7min", "36sec"] - `kind`: the unit texts (see above). */
const partTexts = (seconds: number, kind: 'relative' | 'duration' | 'short') =>
  timeParts(seconds).map(([unit, count]) =>
    translateTime(
      `${kind}_${unit}`,
      { count },
      kind === 'short'
        ? `{{count}}${SHORT_UNITS[unit]}`
        : `{{count}} ${unit.slice(0, count === 1 ? -1 : undefined)}`,
    ),
  );

/** Below this a moment ago / to come reads "gerade eben" / "gleich". */
const MOMENT_SECONDS = 10;

/**
 * How long ago `value` was, in short units: "vor 7min, 36sec" / "7min, 36sec
 * ago" / "7min, 36sec geleden"; below 10 s, and for future
 * timestamps (clock skew), "gerade eben". Show the exact date (formatDate) as
 * its tooltip where there is room for one.
 */
export const formatRelativeTime = (
  value: Date | number | string | null | undefined,
  now: number = Date.now(),
): string => {
  const ms = toMs(value);
  if (ms == null) {
    return NO_DATE;
  }
  const seconds = Math.max(0, Math.floor((now - ms) / 1000));
  if (seconds < MOMENT_SECONDS) {
    return translateTime('relative_ago_now', {}, 'just now');
  }
  const [first, second] = partTexts(seconds, 'short');
  return second
    ? translateTime('relative_ago_two', { first, second }, '{{first}}, {{second}} ago')
    : translateTime('relative_ago_one', { first }, '{{first}} ago');
};

/**
 * How long until `value`: "in 3 Tagen und 2 Stunden" / "in 3 days and 2
 * hours" / "over 3 dagen en 2 uur" - rounded up, so "in 1 Minute" lasts
 * until it is due; below 10 s, and once it is past, "gleich" - the caller
 * says "overdue" where that matters.
 */
export const formatTimeUntil = (
  value: Date | number | string | null | undefined,
  now: number = Date.now(),
): string => {
  const ms = toMs(value);
  if (ms == null) {
    return NO_DATE;
  }
  const seconds = Math.max(0, Math.ceil((ms - now) / 1000));
  if (seconds < MOMENT_SECONDS) {
    return translateTime('relative_in_now', {}, 'any moment');
  }
  const [first, second] = partTexts(seconds, 'relative');
  return second
    ? translateTime('relative_in_two', { first, second }, 'in {{first}} and {{second}}')
    : translateTime('relative_in_one', { first }, 'in {{first}}');
};

/**
 * How long something lasts, from its length in ms: "3 Tage und 2 Stunden" /
 * "3 days and 2 hours" / "3 dagen en 2 uur"; "0 Sekunden" for nothing, a
 * dash for no (or a negative) length.
 */
export const formatDuration = (ms: number | null | undefined): string => {
  if (ms == null || !Number.isFinite(ms) || ms < 0) {
    return NO_DATE;
  }
  const [first, second] = partTexts(Math.round(ms / 1000), 'duration');
  return second ? translateTime('duration_two', { first, second }, '{{first}} and {{second}}') : first;
};

/** The text through i18next - before it is initialised, the fallback with its values. */
const translateTime = (key: string, options: Record<string, number | string>, fallback: string) => {
  if (!i18next.isInitialized) {
    return fallback.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(options[name] ?? ''));
  }
  return i18next.t(key, { ...options, defaultValue: fallback });
};

/** ms -> naive local ISO string (matches the backend from/to params). */
export const toLocalIso = (ms: number): string => {
  const date = new Date(ms);
  const pad = (value: number) => String(value).padStart(2, '0');
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  );
};
