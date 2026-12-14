import { useTranslation } from 'react-i18next';
import { repeatedTestId } from '../../testIds';
import './LanguageSwitch.css';

/** The portal's languages - the one list (switches, menus, profile). Dutch
 * covers the customer pages; staff-only pages fall back to English. */
export const LANGUAGES = [
  { code: 'de', label: 'DE', name: 'Deutsch' },
  { code: 'en', label: 'EN', name: 'English' },
  { code: 'nl', label: 'NL', name: 'Nederlands' },
] as const;

export type LanguageCode = (typeof LANGUAGES)[number]['code'];

/** What the switch of the public pages offers: German and English only.
 * Dutch stays a language of the portal (browser language, profile, menu). */
const SWITCH_LANGUAGES = LANGUAGES.filter((language) => language.code !== 'nl');

/** sessionStorage key: the language was chosen explicitly on a public page
 * (login, ...) - TopBar stores it in the profile after the sign-in. */
export const CHOSEN_LANGUAGE_KEY = 'progeo.languageChosen';

/** `value` if it is one of the portal's languages ("nl-NL" -> "nl"), else null. */
export const languageCode = (value: string | null | undefined): LanguageCode | null => {
  const code = (value || '').slice(0, 2).toLowerCase();
  return LANGUAGES.find((language) => language.code === code)?.code ?? null;
};

/** The portal language of `language`; English for one the portal does not
 * have - the language i18next shows then (fallbackLng in i18n.jsx). */
export const currentLanguage = (language: string | undefined): LanguageCode =>
  languageCode(language) ?? 'en';

/** The explicitly chosen language of a public page, or null (and forgets it). */
export const takeChosenLanguage = (): LanguageCode | null => {
  try {
    const chosen = window.sessionStorage.getItem(CHOSEN_LANGUAGE_KEY);
    window.sessionStorage.removeItem(CHOSEN_LANGUAGE_KEY);
    const code = languageCode(chosen);
    return code !== null && code === chosen ? code : null;
  } catch {
    return null;
  }
};

/**
 * DE | EN switch of the public pages (login, access request, privacy
 * policy). The chosen language is the language of the mails these pages
 * trigger (they send it along), and it is remembered for the profile once
 * the user signs in.
 */
const LanguageSwitch = ({ testId = 'language-switch' }: { testId?: string }) => {
  const { i18n } = useTranslation();
  const active = currentLanguage(i18n.language);

  const choose = (code: LanguageCode) => {
    void i18n.changeLanguage(code);
    try {
      window.sessionStorage.setItem(CHOSEN_LANGUAGE_KEY, code);
    } catch {
      // Storage unavailable: the choice still applies to this page.
    }
  };

  return (
    <div className="language-switch" role="group" aria-label="Sprache / Language" data-testid={testId}>
      {SWITCH_LANGUAGES.map((language) => (
        <button
          key={language.code}
          type="button"
          lang={language.code}
          title={language.name}
          aria-pressed={active === language.code}
          className={active === language.code ? 'language-switch-option is-active' : 'language-switch-option'}
          onClick={() => choose(language.code)}
          {...repeatedTestId(`${testId}-option`, language.code)}
        >
          {language.label}
        </button>
      ))}
    </div>
  );
};

export default LanguageSwitch;
