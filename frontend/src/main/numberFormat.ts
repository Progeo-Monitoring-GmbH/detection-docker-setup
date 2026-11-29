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
