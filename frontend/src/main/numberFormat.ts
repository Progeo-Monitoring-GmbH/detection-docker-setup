import i18next from 'i18next';

/**
 * Numbers in the user's language: "21,50" in German, "21.50" in English -
 * the same separators Plotly gets (plotly.ts). For text we build ourselves
 * (tooltips, labels); Plotly formats its own ticks and hover values.
 */

const NONE = '–';

/** The user's language; English (not the machine's locale) when i18next has none, e.g. in unit tests. */
const numberLocale = (language: string | undefined = i18next.resolvedLanguage ?? i18next.language) =>
  !language || language === 'cimode' ? 'en' : language;

/** `value` with exactly `digits` decimals ("–" when missing or not finite). */
export const formatNumber = (value: number | null | undefined, digits = 0, language?: string) => {
  if (value == null || !Number.isFinite(value)) {
    return NONE;
  }
  try {
    return value.toLocaleString(numberLocale(language), {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
      // Readings stay compact ("1235 mV"); large values get their own unit (kΩ).
      useGrouping: false,
    });
  } catch {
    return value.toFixed(digits);
  }
};

const BYTE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB'];

/**
 * A size in bytes in its largest unit below 1024 ("512 B", "1.5 MB", "12 GB");
 * `none` when missing, not finite or negative. `decimals` picks the decimals
 * from the scaled value and its unit (0 = B) - by default none from 10 on.
 */
export const formatBytes = (
  bytes: number | null | undefined,
  decimals: (value: number, unit: number) => number = (value, unit) => (value >= 10 || unit === 0 ? 0 : 1),
  none: string = NONE,
) => {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) {
    return none;
  }
  let value = Number(bytes);
  let unit = 0;
  while (value >= 1024 && unit < BYTE_UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(decimals(value, unit))} ${BYTE_UNITS[unit]}`;
};
