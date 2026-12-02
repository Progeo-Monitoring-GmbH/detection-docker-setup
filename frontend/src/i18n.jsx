import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import LanguageDetector from 'i18next-browser-languagedetector';

// The UI texts: one chunk per language in src/locales/, only the active one
// is downloaded. Inline, both languages were ~100 KB gzip of the first page.
const LOCALES = {
  en: () => import('./locales/en'),
  de: () => import('./locales/de'),
  nl: () => import('./locales/nl'),
};

/** i18next backend: imports a language's chunk when i18next needs it. */
const localeBackend = {
  type: 'backend',
  init() {},
  read(language, _namespace, callback) {
    const load = LOCALES[language];
    if (!load) {
      callback(null, {});
      return;
    }
    load().then(
      (module) => callback(null, module.default),
      (error) => callback(error, null),
    );
  },
};

/** Resolves once the active language's texts are loaded (main.jsx renders then). */
export const i18nReady = i18n
  .use(localeBackend)
  // detect user language
  // learn more: https://github.com/i18next/i18next-browser-languageDetector
  .use(LanguageDetector)
  // pass the i18n instance to react-i18next.
  .use(initReactI18next)
  // init i18next
  // for all options read: https://www.i18next.com/overview/configuration-options
  .init({
    // Development only: in production it logged every language change and
    // missing key to the browser console on every page.
    debug: import.meta.env.DEV,
    // German has every English key (src/locales/de.ts is type-checked against
    // en.ts), so a German page never needs the English chunk.
    // Dutch covers the customer pages; the rest (staff pages) shows English.
    fallbackLng: { de: [], nl: ['en'], default: ['en'] },
    // "de-DE" loads "de": there are no regional texts.
    load: 'languageOnly',
    interpolation: {
      escapeValue: false, // not needed for react as it escapes by default
    },
  });

export default i18n;
